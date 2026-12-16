//! Skill, basic attack, proc and burst damage of a build (port of `src/backend/combat_skill_damage.py`).
//! Float expressions keep the Python operation order so results match to the last bit.

use super::build::{Build, BuildStats};
use super::data::{
    CDR_CAP, MAX_LEVEL, TABLES, auto_skill_levels, default_skill_hits, ef, lerp_by_level, mitigation_multiplier,
    normalize_ratio, vf,
};
use super::engine::{CombatEngine, s};
use super::skill_mechanics::{Effect, truthy};
use crate::pyfloat::{py_round, py_sum};
use indexmap::IndexMap;
use serde::Serialize;
use serde_json::{Map, Value};

const NON_DAMAGE_OWN_HP_SKILLS: [(&str, &str); 8] = [
    ("Charlotte", "Skill 2"),
    ("Edras", "Skill 2"),
    ("Edras", "Skill 2 (Berserker Mode)"),
    ("Ming", "Passive"),
    ("Omega", "Skill 1"),
    ("Roxie", "Skill 2"),
    ("Tachi", "Passive"),
    ("Volkath", "Passive"),
];

/// One `skill_damage` row (field order matches the Python dict).
#[derive(Clone, Debug, Serialize)]
pub struct SkillRow {
    pub name: Value,
    pub slot: String,
    pub level_slot: String,
    #[serde(rename = "type")]
    pub kind: Value,
    pub damage_type: String,
    pub skill_level: i64,
    pub hits: i64,
    pub has_charge: bool,
    pub charge_ratio: Option<f64>,
    pub max_damage: Value,
    pub max_scaling: Value,
    pub components: IndexMap<String, f64>,
    pub raw_damage: f64,
    pub mitigation_multiplier: f64,
    pub final_damage: f64,
    pub pct_target_hp: f64,
    pub cooldown: f64,
    pub recharge_cooldown: Option<f64>,
    pub target_current_hp_pct: f64,
    pub target_lost_hp_pct: f64,
    pub mana_cost: Value,
    pub description: Value,
    pub desc_th: Value,
    pub icon_url: Value,
    pub base_damage: Value,
    pub scaling: Value,
    pub base_cooldown: f64,
    pub warnings: Vec<String>,
}

impl SkillRow {
    pub fn name_str(&self) -> &str {
        self.name.as_str().unwrap_or_default()
    }
}

/// One proc of an enchantment or a hero stack passive (`_procs` entry plus duel counters).
#[derive(Clone, Debug)]
pub struct Proc {
    pub name: String,
    pub canonical_name: Option<String>,
    pub damage: f64,
    pub damage_type: String,
    pub cooldown: f64,
    pub hits_needed: f64,
    pub trigger: String,
    /// Heal/shield keys copied from the stack passive (empty for enchantment procs).
    pub heal: Effect,
    pub ready: f64,
    pub hits: f64,
}

impl Proc {
    /// The `_procs` dict for `hero`'s build: cooldown and hits_needed keep the table's int or float type.
    pub fn to_json(&self, hero: &str) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("name".into(), self.name.clone().into());
        let (cooldown, hits_needed) = match &self.canonical_name {
            Some(name) => {
                m.insert("canonical_name".into(), name.clone().into());
                let p = TABLES.enchantment_effects.get(name).and_then(|e| e.get("proc"));
                let cd = p.and_then(|p| p.get("cooldown")).cloned().unwrap_or(Value::Null);
                (cd, p.and_then(|p| p.get("hits_needed")).cloned().unwrap_or_else(|| Value::from(1)))
            }
            None => {
                let info = TABLES.hero_stack_passives.get(hero);
                let cd = info.and_then(|i| i.get("cooldown")).cloned().unwrap_or_else(|| Value::from(0.0));
                (cd, info.and_then(|i| i.get("hits_needed")).cloned().unwrap_or(Value::Null))
            }
        };
        m.insert("damage".into(), Value::from(self.damage));
        m.insert("damage_type".into(), self.damage_type.clone().into());
        m.insert("cooldown".into(), cooldown);
        m.insert("hits_needed".into(), hits_needed);
        m.insert("trigger".into(), self.trigger.clone().into());
        for (k, v) in &self.heal {
            m.insert(k.clone(), v.clone());
        }
        Value::Object(m)
    }
}

/// `{"raw_per_hit", "final_per_hit", "attacks_per_sec", "dps"}`.
#[derive(Clone, Debug, Serialize)]
pub struct BasicAttack {
    pub raw_per_hit: f64,
    pub final_per_hit: f64,
    pub attacks_per_sec: f64,
    pub dps: f64,
}

/// `_pick`: hero-level tables have 15 entries, the rest are indexed by skill level.
pub fn pick(values: Option<&Value>, skill_level: i64, hero_level: i64) -> Value {
    let Some(arr) = values.and_then(Value::as_array).filter(|a| !a.is_empty()) else {
        return Value::from(0);
    };
    let n = arr.len() as i64;
    let i = if n == MAX_LEVEL { (hero_level - 1).clamp(0, MAX_LEVEL - 1) } else { (skill_level - 1).clamp(0, n - 1) };
    arr[i as usize].clone()
}

fn pickf(values: Option<&Value>, skill_level: i64, hero_level: i64) -> f64 {
    vf(&pick(values, skill_level, hero_level))
}

fn scf(sc: &Map<String, Value>, k: &str) -> f64 {
    sc.get(k).map_or(0.0, vf)
}

fn r1(x: f64) -> f64 {
    py_round(x, 1)
}

impl CombatEngine {
    pub fn skill_levels_for(&self, build: &Build) -> IndexMap<String, i64> {
        let mut levels = auto_skill_levels(build.level);
        let hero_skills = self.hero_skills(&build.hero);
        for sk in hero_skills {
            let slot = s(sk, "slot").unwrap_or_default();
            if slot.starts_with("Passive") {
                levels.insert(slot.into(), 1);
            } else if let Some(ls) = s(sk, "level_slot") {
                let v = levels.get(ls).copied().unwrap_or(0);
                levels.insert(slot.into(), v);
            }
        }
        let by_slot: IndexMap<&str, &Value> =
            hero_skills.iter().map(|sk| (s(sk, "slot").unwrap_or_default(), sk)).collect();
        for (slot, val) in &build.skill_levels {
            let sk = by_slot.get(slot.as_str());
            let lv_slot = sk.and_then(|x| s(x, "level_slot")).unwrap_or(slot);
            let bd_len = sk.and_then(|x| x.get("base_damage")).and_then(Value::as_array).map_or(0, Vec::len);
            let cap = if lv_slot == "Ultimate" || bd_len == 3 { 3 } else { 6 };
            levels.insert(slot.clone(), (*val).clamp(0, cap));
        }
        levels
    }

    pub fn skill_damage(
        &self,
        attacker: &BuildStats,
        defender: &BuildStats,
        build: &Build,
        target_hp_ratio: f64,
    ) -> Vec<SkillRow> {
        let a = |k: &str| attacker.s(k);
        let d = |k: &str| defender.s(k);
        let base_hp = attacker.sources.level_f("max_hp");
        let bonus_hp = 0.0f64.max(a("max_hp") - base_hp);
        let bonus_armor = 0.0f64.max(a("armor") - attacker.sources.level_f("armor"));
        let levels = self.skill_levels_for(build);
        let ratio = 0.0f64.max(1.0f64.min(target_hp_ratio));
        let dealt_mult = (1.0 + a("damage_dealt_pct") / 100.0) * (1.0 + d("damage_taken_pct") / 100.0);
        let phys_taken_mult = 1.0 + d("physical_damage_taken_pct") / 100.0;
        let type_mult = |dtype: &str| match dtype {
            "physical" => mitigation_multiplier(d("armor"), a("armor_pierce_flat"), a("armor_pierce_pct")),
            "magic" => mitigation_multiplier(d("magic_defense"), a("magic_pierce_flat"), a("magic_pierce_pct")),
            "true" => 1.0,
            _ => 0.0,
        };
        let hero = build.hero.as_str();
        let lvl = build.level;
        let mut rows = Vec::new();
        for skill in self.hero_skills(hero) {
            let slot = s(skill, "slot").unwrap_or_default().to_string();
            let dtype = s(skill, "damage_type").unwrap_or_default().to_string();
            let level_slot = if build.skill_levels.contains_key(&slot) {
                slot.clone()
            } else {
                s(skill, "level_slot").unwrap_or(&slot).to_string()
            };
            let sl = if slot.starts_with("Passive") { 1 } else { levels.get(&level_slot).copied().unwrap_or(0) };
            let mut warnings = Vec::new();
            let has_charge = skill.get("max_damage").is_some() || skill.get("max_scaling").is_some();
            let charge_ratio = if has_charge {
                1.0f64.min(0.0f64.max(build.skill_charges.get(&slot).copied().unwrap_or(0.0)))
            } else {
                0.0
            };
            let bd = skill.get("base_damage");
            if let Some(arr) = bd.and_then(Value::as_array).filter(|a| !a.is_empty())
                && dtype != "none"
            {
                let mx = arr.iter().map(vf).fold(f64::NEG_INFINITY, f64::max);
                if ![1, 3, 6, MAX_LEVEL as usize].contains(&arr.len()) || mx > 2000.0 {
                    warnings.push("ข้อมูล base damage ผิดปกติ ควรตรวจกับในเกม".to_string());
                }
            }
            let min_base = pickf(bd, sl, lvl);
            let effective_base = if skill.get("max_damage").is_some() {
                let max_base = pickf(skill.get("max_damage"), sl, lvl);
                (1.0 - charge_ratio) * min_base + charge_ratio * max_base
            } else {
                min_base
            };
            let mut sc: Map<String, Value> =
                skill.get("scaling").and_then(Value::as_object).cloned().unwrap_or_default();
            if let Some(ms) = skill.get("max_scaling").and_then(Value::as_object)
                && charge_ratio > 0.0
            {
                for (k, max_v) in ms {
                    let min_v = scf(&sc, k);
                    sc.insert(k.clone(), Value::from((1.0 - charge_ratio) * min_v + charge_ratio * vf(max_v)));
                }
            }
            let has = |k: &str| sc.contains_key(k);
            let mut parts: IndexMap<String, f64> = IndexMap::new();
            parts.insert("base".into(), effective_base);
            if has("level_scaling") {
                parts["base"] += scf(&sc, "level_scaling") * (lvl - 1) as f64;
            }
            if has("ad_pct") {
                parts.insert("ad".into(), normalize_ratio(scf(&sc, "ad_pct")) / 100.0 * a("attack_damage"));
            }
            if has("bonus_ad_pct") {
                parts.insert(
                    "bonus_ad".into(),
                    normalize_ratio(scf(&sc, "bonus_ad_pct")) / 100.0 * a("bonus_attack_damage"),
                );
            }
            if has("as_to_ad") {
                let bonus_as = 0.0f64.max(a("attack_speed") - attacker.sources.level_f("attack_speed"));
                parts.insert("as_to_ad".into(), scf(&sc, "as_to_ad") * bonus_as);
            }
            let ap_pct_total = normalize_ratio(scf(&sc, "ap_pct")) + normalize_ratio(scf(&sc, "bonus_ap_pct"));
            if ap_pct_total != 0.0 {
                parts.insert("ap".into(), ap_pct_total / 100.0 * a("ability_power"));
            }
            if !NON_DAMAGE_OWN_HP_SKILLS.contains(&(hero, slot.as_str())) {
                let own_hp = if has("bonus_dmg_hp_pct") {
                    pickf(sc.get("bonus_dmg_hp_pct"), sl, lvl)
                } else {
                    ["own_hp_pct", "hp_pct", "max_hp_pct"]
                        .iter()
                        .map(|k| scf(&sc, k))
                        .find(|v| *v != 0.0)
                        .unwrap_or(0.0)
                };
                let bonus_hp_pct = scf(&sc, "bonus_hp_pct") + scf(&sc, "bonus_max_hp_pct");
                if own_hp != 0.0 || bonus_hp_pct != 0.0 {
                    parts.insert("own_hp".into(), (own_hp / 100.0 * a("max_hp")) + (bonus_hp_pct / 100.0 * bonus_hp));
                    if has("hp_pct") {
                        warnings.push("hp_pct ตีความเป็น % HP สูงสุดของตัวเอง".to_string());
                    }
                }
            }
            if has("bonus_armor_pct") {
                parts.insert("armor".into(), scf(&sc, "bonus_armor_pct") / 100.0 * bonus_armor);
            }
            let target_hp_pct = scf(&sc, "target_hp_pct")
                + scf(&sc, "target_max_hp_pct")
                + scf(&sc, "target_hp_ap_pct") * (a("ability_power") / 100.0)
                + scf(&sc, "target_hp_per_100_ad_pct") * (a("attack_damage") / 100.0)
                + scf(&sc, "target_hp_per_100_bonus_ad_pct") * (a("bonus_attack_damage") / 100.0)
                + scf(&sc, "target_hp_per_100_ap_pct") * (a("ability_power") / 100.0);
            if target_hp_pct != 0.0 {
                parts.insert("target_hp".into(), target_hp_pct / 100.0 * d("max_hp"));
            }
            let mut cur_hp_pct = scf(&sc, "target_current_hp_pct");
            if cur_hp_pct != 0.0 {
                parts.insert("target_current_hp".into(), cur_hp_pct / 100.0 * d("max_hp") * ratio);
            }
            let mut lost_hp_pct = scf(&sc, "target_lost_hp_pct");
            if (hero, slot.as_str()) != ("Bijan", "Passive") {
                lost_hp_pct += scf(&sc, "lost_hp_pct");
            }
            if matches!((hero, slot.as_str()), ("Veres", "Ultimate") | ("Moren", "Ultimate")) && sl > 1 {
                lost_hp_pct += 3.0 * (sl - 1) as f64;
            }
            lost_hp_pct += scf(&sc, "lost_hp_ap_pct") * (a("ability_power") / 100.0);
            lost_hp_pct += scf(&sc, "lost_hp_bonus_ad_pct") * (a("bonus_attack_damage") / 100.0);
            if lost_hp_pct != 0.0 && ratio < 1.0 {
                parts.insert("target_lost_hp".into(), lost_hp_pct / 100.0 * d("max_hp") * (1.0 - ratio));
            }

            let mut extra_cast = 0.0;
            if hero == "Mortos" && slot == "Ultimate" {
                parts["base"] *= 5.0;
                if let Some(v) = parts.get_mut("ad") {
                    *v *= 5.0;
                }
            } else if hero == "Riktor" && slot == "Ultimate" && sl > 0 {
                let det_base = [300.0, 450.0, 600.0][(sl - 1).clamp(0, 2) as usize];
                let det_ad_pct = sc.get("bonus_ad_pct").map_or(120.0, vf) / 100.0;
                parts["base"] = parts["base"] * 10.0 + det_base;
                parts.insert(
                    "ad".into(),
                    (sc.get("ad_pct").map_or(20.0, vf) / 100.0 * 10.0 + det_ad_pct) * a("attack_damage"),
                );
                parts.shift_remove("bonus_ad");
            }
            let pk = |k: &str| pickf(sc.get(k).filter(|v| truthy(Some(v))), sl, lvl);
            let ap = a("ability_power");
            if has("explosion_damage") || has("explosion_ap_pct") {
                extra_cast += pk("explosion_damage");
                extra_cast += normalize_ratio(scf(&sc, "explosion_ap_pct")) / 100.0 * ap;
            }
            if has("detonation_base") || has("detonation_ap_pct") {
                extra_cast += pk("detonation_base");
                extra_cast += normalize_ratio(scf(&sc, "detonation_ap_pct")) / 100.0 * ap;
            }
            if has("touch_base") || has("touch_ap_pct") || has("touch_ad_pct") {
                extra_cast += pk("touch_base");
                extra_cast += normalize_ratio(scf(&sc, "touch_ap_pct")) / 100.0 * ap;
                extra_cast += normalize_ratio(scf(&sc, "touch_ad_pct")) / 100.0 * a("attack_damage");
            }
            if has("initial_damage_base") || has("initial_damage_ap_pct") {
                extra_cast += pk("initial_damage_base");
                extra_cast += normalize_ratio(scf(&sc, "initial_damage_ap_pct")) / 100.0 * ap;
            }
            if has("first_beams_damage") || has("first_beams_ap_pct") {
                let mut beam = pk("first_beams_damage");
                beam += normalize_ratio(scf(&sc, "first_beams_ap_pct")) / 100.0 * ap;
                extra_cast += 2.0 * beam;
            }
            if hero == "Flowborn (Mage)" && slot == "Skill 2" {
                let mut tick = pk("dot_base");
                tick += normalize_ratio(scf(&sc, "dot_ap_pct")) / 100.0 * ap;
                extra_cast += 3.0 * tick;
            }
            if hero == "Keera" && slot == "Skill 2" {
                let mut clone = pk("clone_base");
                clone += normalize_ratio(scf(&sc, "clone_ap_pct")) / 100.0 * ap;
                extra_cast += 2.0 * clone;
            }
            if has("sustained_damage") {
                extra_cast += pk("sustained_damage");
            }
            if has("burn_max_hp_pct") {
                extra_cast += 5.0 * (scf(&sc, "burn_max_hp_pct") / 100.0 * a("max_hp"));
            }

            if sl == 0 || dtype == "none" {
                for v in parts.values_mut() {
                    *v = 0.0;
                }
                extra_cast = 0.0;
                cur_hp_pct = 0.0;
                lost_hp_pct = 0.0;
            }
            let raw: f64 = py_sum(parts.values().copied());
            let lost_hp_dmg = parts.get("target_lost_hp").copied().unwrap_or(0.0);
            let mult = type_mult(&dtype);
            let default_hits = default_skill_hits(hero, &slot, skill, a("attack_speed"));
            let hits = build.skill_hits.get(&slot).copied().unwrap_or(default_hits).clamp(1, 50);
            if extra_cast > 0.0 {
                parts.insert("extra".into(), extra_cast);
            }
            let raw_total = (raw - lost_hp_dmg) * hits as f64 + lost_hp_dmg + extra_cast;
            let eff_dealt_mult = dealt_mult * if dtype == "physical" { phys_taken_mult } else { 1.0 };
            let fin = raw_total * mult * eff_dealt_mult;
            let cd = pickf(skill.get("cooldown"), sl.max(1), lvl);
            let eff_level_slot = s(skill, "level_slot").unwrap_or(&slot).to_string();
            let cdr = if eff_level_slot == "Ultimate" {
                CDR_CAP.min(a("cooldown_reduction") + attacker.stats.get("ultimate_cdr_bonus").copied().unwrap_or(0.0))
            } else {
                a("cooldown_reduction")
            };
            let recharge_cooldown = has("recharge_cooldown")
                .then(|| py_round(pickf(sc.get("recharge_cooldown"), sl.max(1), lvl) * (1.0 - cdr / 100.0), 2));
            let dmax = d("max_hp");
            rows.push(SkillRow {
                name: skill.get("name").cloned().unwrap_or(Value::Null),
                slot,
                level_slot: eff_level_slot,
                kind: skill.get("type").cloned().unwrap_or(Value::Null),
                damage_type: dtype,
                skill_level: sl,
                hits,
                has_charge,
                charge_ratio: has_charge.then(|| py_round(charge_ratio, 2)),
                max_damage: skill.get("max_damage").cloned().unwrap_or(Value::Null),
                max_scaling: skill.get("max_scaling").cloned().unwrap_or(Value::Null),
                components: parts.iter().map(|(k, v)| (k.clone(), r1(*v))).collect(),
                raw_damage: r1(raw_total),
                mitigation_multiplier: py_round(mult, 4),
                final_damage: r1(fin),
                pct_target_hp: if dmax != 0.0 { r1(100.0 * fin / dmax) } else { 0.0 },
                cooldown: py_round(cd * (1.0 - cdr / 100.0), 2),
                recharge_cooldown,
                target_current_hp_pct: py_round(cur_hp_pct, 3),
                target_lost_hp_pct: py_round(lost_hp_pct, 3),
                mana_cost: pick(skill.get("mana_cost"), sl.max(1), lvl),
                description: skill.get("description").cloned().unwrap_or(Value::Null),
                desc_th: skill.get("desc_th").cloned().unwrap_or(Value::Null),
                icon_url: skill.get("icon_url").cloned().unwrap_or(Value::Null),
                base_damage: skill.get("base_damage").cloned().unwrap_or(Value::Null),
                scaling: skill.get("scaling").cloned().unwrap_or(Value::Null),
                base_cooldown: py_round(cd, 2),
                warnings,
            });
        }
        rows
    }

    pub fn basic_attack(attacker: &BuildStats, defender: &BuildStats) -> BasicAttack {
        let a = |k: &str| attacker.s(k);
        let d = |k: &str| defender.s(k);
        let crit = a("critical_chance") / 100.0;
        let expected = a("attack_damage") * (1.0 + crit * (a("critical_damage") / 100.0 - 1.0));
        let mut mult = mitigation_multiplier(d("armor"), a("armor_pierce_flat"), a("armor_pierce_pct"));
        mult *= (1.0 + a("damage_dealt_pct") / 100.0) * (1.0 + d("damage_taken_pct") / 100.0);
        mult *= 1.0 + d("physical_damage_taken_pct") / 100.0;
        let per_hit = expected * mult;
        BasicAttack {
            raw_per_hit: r1(expected),
            final_per_hit: r1(per_hit),
            attacks_per_sec: a("attacks_per_sec"),
            dps: r1(per_hit * a("attacks_per_sec")),
        }
    }

    pub fn procs(&self, attacker: &BuildStats, build: &Build, defender: &BuildStats, skills: &[SkillRow]) -> Vec<Proc> {
        let a = |k: &str| attacker.s(k);
        let d = |k: &str| defender.s(k);
        let dealt_mult = (1.0 + a("damage_dealt_pct") / 100.0) * (1.0 + d("damage_taken_pct") / 100.0);
        let phys_taken_mult = 1.0 + d("physical_damage_taken_pct") / 100.0;
        let mut out = Vec::new();
        for raw_name in build.enchantments() {
            let name = self.canonical_enchantment(raw_name);
            let Some(proc_) = TABLES
                .enchantment_effects
                .get(&name)
                .and_then(|e| e.get("proc"))
                .and_then(Value::as_object)
                .filter(|p| !p.is_empty())
            else {
                continue;
            };
            let p = |k: &str| proc_.get(k);
            let pf = |k: &str| p(k).map_or(0.0, vf);
            let mut raw = if truthy(p("base")) { lerp_by_level(&proc_["base"], build.level) } else { 0.0 };
            raw += pf("ap") * a("ability_power") + pf("bonus_ad") * a("bonus_attack_damage");
            if truthy(p("target_hp_pct")) {
                raw += pf("target_hp_pct") * d("max_hp") / 100.0;
            }
            if truthy(p("own_hp_pct")) {
                raw += pf("own_hp_pct") * a("max_hp") / 100.0;
            }
            let dtype = p("type").and_then(Value::as_str).unwrap_or("magic").to_string();
            let (mult, eff_mult) = match dtype.as_str() {
                "magic" => (
                    mitigation_multiplier(d("magic_defense"), a("magic_pierce_flat"), a("magic_pierce_pct")),
                    dealt_mult,
                ),
                "physical" => (
                    mitigation_multiplier(d("armor"), a("armor_pierce_flat"), a("armor_pierce_pct")),
                    dealt_mult * phys_taken_mult,
                ),
                _ => (1.0, dealt_mult),
            };
            out.push(Proc {
                name: raw_name.clone(),
                trigger: if name == "Explosive Shield" { "damage_taken" } else { "any" }.into(),
                canonical_name: Some(name),
                damage: raw * mult * eff_mult,
                damage_type: dtype,
                cooldown: pf("cooldown"),
                hits_needed: p("hits_needed").map_or(1.0, vf),
                heal: Effect::new(),
                ready: 0.0,
                hits: 0.0,
            });
        }

        const HEAL_KEYS: [&str; 7] = [
            "heal_base",
            "heal_ad",
            "heal_ap",
            "heal_bonus_hp_pct",
            "heal_lost_hp_pct",
            "heal_max_hp_pct",
            "shield_own_hp_pct",
        ];
        if let Some(p_info) = TABLES.hero_stack_passives.get(&build.hero)
            && !skills.is_empty()
        {
            let p_slot = p_info.get("slot").and_then(Value::as_str).unwrap_or_default();
            let active = build.active_combo_slots.as_ref().is_none_or(|v| v.iter().any(|x| x == p_slot));
            if active {
                let has_heal = HEAL_KEYS.iter().any(|k| ef(p_info, k, 0.0) > 0.0);
                for sk in skills {
                    if sk.slot == p_slot && (sk.final_damage > 0.0 || has_heal) {
                        let mult_trigger = ef(p_info, "procs_per_trigger", 1.0);
                        let dmg = if sk.final_damage > 0.0 {
                            (sk.final_damage / sk.hits.max(1) as f64) * mult_trigger
                        } else {
                            0.0
                        };
                        let heal: Effect = HEAL_KEYS
                            .iter()
                            .filter_map(|k| p_info.get(*k).map(|v| (k.to_string(), v.clone())))
                            .collect();
                        out.push(Proc {
                            name: format!("{} (Passive)", sk.name_str()),
                            canonical_name: None,
                            damage: dmg,
                            damage_type: sk.damage_type.clone(),
                            cooldown: ef(p_info, "cooldown", 0.0),
                            hits_needed: ef(p_info, "hits_needed", 0.0),
                            trigger: p_info.get("trigger").and_then(Value::as_str).unwrap_or("any").into(),
                            heal,
                            ready: 0.0,
                            hits: 0.0,
                        });
                        break;
                    }
                }
            }
        }
        out
    }

    /// Total combo damage of the active slots against `enemy`.
    pub fn burst(&self, build: &mut Build, enemy: &BuildStats) -> anyhow::Result<PySum> {
        let stats = self.build_stats(build)?;
        let rows = self.skill_damage(&stats, enemy, build, 1.0);
        Ok(combo_sum(&rows, build))
    }
}

/// Python `sum(...)` of floats: an empty sum is the integer 0, which `round()` keeps as an integer.
#[derive(Clone, Copy, Debug)]
pub struct PySum {
    pub value: f64,
    pub empty: bool,
}

impl PySum {
    /// `round(sum, nd)` as JSON (integer 0 for an empty sum).
    pub fn round_json(self, nd: usize) -> Value {
        if self.empty { Value::from(0) } else { Value::from(py_round(self.value, nd)) }
    }
}

/// `sum(sk["final_damage"] for sk in rows if sk["slot"] in combo)`.
pub fn combo_sum(rows: &[SkillRow], build: &Build) -> PySum {
    let picked: Vec<f64> = rows.iter().filter(|r| combo_has(build, &r.slot)).map(|r| r.final_damage).collect();
    PySum { value: py_sum(picked.iter().copied()), empty: picked.is_empty() }
}

/// Whether `slot` is in the build's combo (`ACTIVE_SLOTS` when unset).
pub fn combo_has(build: &Build, slot: &str) -> bool {
    match &build.active_combo_slots {
        Some(v) => v.iter().any(|x| x == slot),
        None => TABLES.active_slots.iter().any(|x| x == slot),
    }
}
