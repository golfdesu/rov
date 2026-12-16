//! `CombatEngine.duel`: both builds, the simulation and per-side summaries (port of
//! `combat_calculator.py` `_sim_skills_for` and `duel`).

use super::build::{Build, BuildStats};
use super::data::{
    BASE_ATTACKS_PER_SEC, KiteMeta, MAX_LEVEL, SKILL_CAST_GAP, TABLES, compute_kite_params, mitigation_multiplier,
};
use super::engine::{CombatEngine, HeroMeta};
use super::side::SimMeta;
use super::sim::{SimInput, simulate_duel};
use super::skill_damage::{PySum, SkillRow, combo_sum};
use crate::pyfloat::py_round;
use anyhow::Result;
use indexmap::IndexMap;
use serde_json::{Map, Value, json};

/// The skill rows the duel simulator casts: the build's combo slots, without stack passives.
pub fn sim_skills_for(rows: &[SkillRow], build: &Build) -> Vec<SkillRow> {
    let proc_slot = TABLES.hero_stack_passives.get(&build.hero).and_then(|p| p.get("slot")).and_then(Value::as_str);
    let stateful = TABLES.stateful_passive_heroes.contains(&build.hero);
    rows.iter()
        .filter(|sk| {
            super::skill_damage::combo_has(build, &sk.slot)
                && Some(sk.slot.as_str()) != proc_slot
                && !(sk.slot.starts_with("Passive") && stateful)
        })
        .cloned()
        .collect()
}

pub fn kite_meta(m: Option<&HeroMeta>) -> KiteMeta<'_> {
    KiteMeta {
        primary_role: m.map_or(Some("Fighter"), |m| m.primary_role.as_deref()),
        has_mobility: m.is_some_and(|m| m.has_mobility),
    }
}

/// `1000 * burst / build_cost` rounded, or null without a cost.
fn per_gold(burst: PySum, cost: &Value) -> Value {
    let c = cost.as_f64().unwrap_or(0.0);
    if c == 0.0 { Value::Null } else { json!(py_round(1000.0 * burst.value / c, 1)) }
}

impl CombatEngine {
    fn sim_rows_with_default_charge(
        &self,
        build: &Build,
        st_self: &BuildStats,
        st_opp: &BuildStats,
        base: &[SkillRow],
    ) -> Vec<SkillRow> {
        if !build.skill_charges.is_empty() {
            return base.to_vec();
        }
        let charge_slots: IndexMap<String, f64> = self
            .hero_skills(&build.hero)
            .iter()
            .filter(|sk| sk.get("max_damage").is_some() || sk.get("max_scaling").is_some())
            .filter_map(|sk| sk.get("slot").and_then(Value::as_str).map(|s| (s.to_string(), 0.65)))
            .collect();
        if charge_slots.is_empty() {
            return base.to_vec();
        }
        let mut charged = build.clone();
        charged.skill_charges = charge_slots;
        self.skill_damage(st_self, st_opp, &charged, 1.0)
    }

    pub fn sim_meta(&self, b: &Build) -> SimMeta {
        let meta = self.hero_meta.get(&b.hero);
        SimMeta {
            hero: b.hero.clone(),
            level: b.level,
            items: b.items.clone(),
            enchantments: b.enchantments().map(|e| self.canonical_enchantment(e)).collect(),
            enable_actives: b.enable_actives,
            has_hard_cc: meta.is_some_and(|m| m.has_hard_cc),
            has_mobility: meta.is_some_and(|m| m.has_mobility),
            dual_form: b.active_combo_slots.is_none(),
            yan_recast_config: b.yan_recast_config.clone().map(|m| m.into_iter().collect()).unwrap_or_default(),
        }
    }

    fn duel_summary(
        &self,
        stats: &BuildStats,
        skills: &[SkillRow],
        enemy: &BuildStats,
        build: &Build,
    ) -> Result<Value> {
        let (s, e) = (|k: &str| stats.s(k), |k: &str| enemy.s(k));
        let active: Vec<String> = build.active_combo_slots.clone().unwrap_or_else(|| TABLES.active_slots.clone());
        let burst = combo_sum(skills, build);
        let phys = mitigation_multiplier(s("armor"), e("armor_pierce_flat"), e("armor_pierce_pct"));
        let mag = mitigation_multiplier(s("magic_defense"), e("magic_pierce_flat"), e("magic_pierce_pct"));
        let mut sweep = Vec::new();
        for lv in 1..=MAX_LEVEL {
            let mut b = build.clone();
            b.level = lv;
            b.skill_levels = IndexMap::new();
            let dmg = self.burst(&mut b, enemy)?;
            sweep.push(json!({
                "level": lv,
                "burst": dmg.round_json(1),
                "pct_enemy_hp": py_round(100.0 * dmg.value / e("max_hp"), 1),
            }));
        }
        Ok(json!({
            "build": stats,
            "skills": skills,
            "basic_attack": Self::basic_attack(stats, enemy),
            "burst_combo": burst.round_json(1),
            "burst_pct_enemy_hp": py_round(100.0 * burst.value / e("max_hp"), 1),
            "combo_kills": burst.value >= e("max_hp"),
            "active_combo_slots": active,
            "effective_hp_physical": py_round(s("max_hp") / phys, 1),
            "effective_hp_magic": py_round(s("max_hp") / mag, 1),
            "burst_per_1000_gold": per_gold(burst, &stats.build_cost),
            "level_sweep": sweep,
        }))
    }

    /// Full duel: validates both builds in place, simulates, and (optionally) summarizes each side.
    pub fn duel(
        &self,
        build_a: &mut Build,
        build_b: &mut Build,
        include_summary: bool,
        scenario: Option<&Value>,
    ) -> Result<Value> {
        let stats_a = self.build_stats(build_a)?;
        let stats_b = self.build_stats(build_b)?;
        let skills_a = self.skill_damage(&stats_a, &stats_b, build_a, 1.0);
        let skills_b = self.skill_damage(&stats_b, &stats_a, build_b, 1.0);
        let sim_a = self.sim_rows_with_default_charge(build_a, &stats_a, &stats_b, &skills_a);
        let sim_b = self.sim_rows_with_default_charge(build_b, &stats_b, &stats_a, &skills_b);
        let (meta_a, meta_b) = (self.hero_meta.get(&build_a.hero), self.hero_meta.get(&build_b.hero));
        let (km_a, km_b) = (kite_meta(meta_a), kite_meta(meta_b));
        let ms = |st: &BuildStats| st.s("movement_speed");
        let kite_a = compute_kite_params(
            &stats_a.hero,
            stats_a.is_ranged,
            ms(&stats_a),
            &stats_b.hero,
            stats_b.is_ranged,
            ms(&stats_b),
            &km_a,
            &km_b,
            build_b.enable_kiting,
        );
        let kite_b = compute_kite_params(
            &stats_b.hero,
            stats_b.is_ranged,
            ms(&stats_b),
            &stats_a.hero,
            stats_a.is_ranged,
            ms(&stats_a),
            &km_b,
            &km_a,
            build_a.enable_kiting,
        );
        let input_a = SimInput {
            stats: &stats_a,
            skills: sim_skills_for(&sim_a, build_a),
            ba: Self::basic_attack(&stats_a, &stats_b),
            procs: self.procs(&stats_a, build_a, &stats_b, &sim_a),
        };
        let input_b = SimInput {
            stats: &stats_b,
            skills: sim_skills_for(&sim_b, build_b),
            ba: Self::basic_attack(&stats_b, &stats_a),
            procs: self.procs(&stats_b, build_b, &stats_a, &sim_b),
        };
        let sim = simulate_duel(
            self,
            input_a,
            input_b,
            kite_a,
            kite_b,
            &self.sim_meta(build_a),
            &self.sim_meta(build_b),
            scenario,
        );
        if !include_summary {
            return Ok(json!({ "simulation": sim }));
        }
        let kiting_active = kite_a != (0.0, 1.0) || kite_b != (0.0, 1.0);
        let actives_note = if build_a.enable_actives || build_b.enable_actives {
            "คำนวณพาสซีฟไอเทม Tier 3 + สกิลกดใช้ + พลังแฝง + ฟื้นฟู HP/5 วิ"
        } else {
            "คำนวณพาสซีฟไอเทม Tier 3 + พลังแฝง + ฟื้นฟู HP/5 วิ (ปิดสกิลกดใช้ของไอเทม)"
        };
        let first = if kiting_active {
            format!(
                "คำนวณระยะยิงตอดและจังหวะ Kiting ของฮีโร่ตีไกลเทียบความเร็วเคลื่อนที่/สายอาชีพกับตัวประชิด; {actives_note} (ไม่คิดการหลบสกิลและมานา)"
            )
        } else {
            format!("ยืนตีกันตรงๆ ไม่คิดระยะ การหลบและมานา; {actives_note}")
        };
        let mut out = Map::new();
        out.insert("a".into(), self.duel_summary(&stats_a, &skills_a, &stats_b, build_a)?);
        out.insert("b".into(), self.duel_summary(&stats_b, &skills_b, &stats_a, build_b)?);
        out.insert("simulation".into(), sim);
        out.insert(
            "assumptions".into(),
            json!([
                first,
                format!("ความเร็วโจมตีพื้นฐาน {BASE_ATTACKS_PER_SEC} ครั้ง/วินาที รวมค่าเติบโตตามเลเวลและไอเทม (แคป 200%)"),
                format!("ใช้สกิลทันทีที่คูลดาวน์หมด (เว้น {SKILL_CAST_GAP} วินาทีระหว่างสกิล) และตีปกติไปพร้อมกัน"),
                "คริติคอลคิดเป็นค่าเฉลี่ย, สกิล Passive ไม่ถูกนับในคอมโบเว้นแต่ระบุไว้",
            ]),
        );
        Ok(Value::Object(out))
    }
}
