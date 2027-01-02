//! Duel side state and its live helpers.
//!
//! All live combat timers, stacks, and flags live in the zero-allocation typed [`SideState`] struct.

use super::data::{
    ATTACK_SPEED_CAP, BASE_ATTACKS_PER_SEC, BASE_CRIT_DAMAGE, DUEL_MAX_SECONDS, MAX_LEVEL, TABLES, lerp,
    mitigation_multiplier,
};
use super::engine::CombatEngine;
use super::skill_damage::{BasicAttack, Proc, SkillRow};
use crate::combat::build::BuildStats;
use indexmap::IndexMap;
use serde_json::{Map, Value};
use std::collections::HashSet;

const CC_KEYWORDS: [&str; 19] = [
    "stun",
    "knock",
    "slow",
    "root",
    "pull",
    "freeze",
    "taunt",
    "silence",
    "petrif",
    "สตั๊น",
    "ลอย",
    "ผลัก",
    "ลดความเร็ว",
    "วิ่งช้า",
    "ล็อก",
    "ดึง",
    "ยั่วยุ",
    "ใบ้",
    "หิน",
];
const MOBILITY_KEYWORDS: [&str; 12] =
    ["dash", "blink", "leap", "lunge", "teleport", "charge", "roll", "พุ่ง", "กระโดด", "เทเลพอร์ต", "กลิ้ง", "ถอยหลัง"];

fn skill_has_keyword(sk: &SkillRow, keywords: &[&str]) -> bool {
    let text = format!("{} {}", sk.description.as_str().unwrap_or_default(), sk.desc_th.as_str().unwrap_or_default())
        .to_lowercase();
    keywords.iter().any(|k| text.contains(k))
}

/// The duel metadata `duel()` passes for each side.
#[derive(Clone, Debug, Default)]
pub struct SimMeta {
    pub hero: String,
    pub level: i64,
    pub items: Vec<String>,
    pub enchantments: Vec<String>,
    pub enable_actives: bool,
    pub has_hard_cc: bool,
    pub has_mobility: bool,
    pub dual_form: bool,
    pub yan_recast_config: Map<String, Value>,
}

#[derive(Clone, Debug)]
pub struct Shield {
    pub amount: f64,
    pub expires_at: f64,
    pub kind: &'static str,
}

#[derive(Clone, Copy, Debug)]
pub struct Hot {
    pub per_dt: f64,
    pub until: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct HeroHot {
    pub per_dt: f64,
    pub lost_hp_pct_per_dt: f64,
    pub until: f64,
}

/// A skill the duel can cast (`skill_damage` row plus cooldown and charge state).
#[derive(Clone, Debug)]
pub struct SimSkill {
    pub row: SkillRow,
    pub cooldown: f64,
    pub ready: f64,
    pub is_cc: bool,
    pub is_mobility: bool,
    pub charges: Option<i64>,
    pub max_charges: i64,
    pub recharge_cd: f64,
    pub recharge_at: Option<f64>,
}

impl SimSkill {
    pub fn slot(&self) -> &str {
        &self.row.slot
    }
    pub fn level_slot(&self) -> &str {
        &self.row.level_slot
    }
}

/// The skill that landed this step, as `_handle_post_hit_effects` reads it.
#[derive(Clone, Debug)]
pub struct UsedSkill {
    pub slot: String,
    pub level_slot: String,
    pub raw_damage: f64,
    pub hits: i64,
    pub is_cc: bool,
    pub is_mobility: bool,
}

impl UsedSkill {
    pub fn of(sk: &SimSkill) -> Self {
        UsedSkill {
            slot: sk.row.slot.clone(),
            level_slot: sk.row.level_slot.clone(),
            raw_damage: sk.row.raw_damage,
            hits: sk.row.hits,
            is_cc: sk.is_cc,
            is_mobility: sk.is_mobility,
        }
    }
}

/// Typed per-side live combat state (replaces the 3 runtime HashMaps from the Python port).
#[derive(Clone, Debug, Default)]
pub struct SideState {
    pub k_delay: f64,
    pub next_attack: f64,
    pub next_cast: f64,
    pub phys_immune_until: f64,
    pub hero_dr_pct: f64,
    pub hero_dr_until: f64,
    pub hero_opp_debuff_pct: f64,
    pub hero_opp_debuff_until: f64,
    pub hero_dmg_dealt_pct: f64,
    pub hero_dmg_dealt_until: f64,
    pub hero_bonus_def: f64,
    pub hero_bonus_def_until: f64,
    pub hero_bonus_ad: f64,
    pub hero_temp_ad: f64,
    pub hero_temp_ad_until: f64,
    pub hero_as_pct: f64,
    pub hero_as_until: f64,
    pub hero_ls_pct: f64,
    pub hero_ls_until: f64,
    pub hero_pierce_flat: f64,
    pub hero_pierce_until: f64,
    pub opp_armor_shred: f64,
    pub opp_armor_shred_until: f64,
    pub opp_mdef_shred: f64,
    pub opp_mdef_shred_until: f64,
    pub opp_def_shred_pct: f64,
    pub opp_def_shred_until: f64,
    pub baldum_vuln_until: f64,
    pub rourke_stacks: f64,
    pub rourke_until: f64,
    pub thane_passive_ready: f64,
    pub dirak_mana: f64,
    pub maloch_plunder_until: f64,
    pub lauriel_zone_until: f64,
    pub yue_stacks: f64,
    pub ilumia_stacks: f64,
    pub tachi_hits: f64,
    pub ignis_until: f64,
    pub laville_stacks: f64,
    pub laville_until: f64,
    pub celica_stacks: f64,
    pub celica_until: f64,
    pub thorne_s1_level: f64,
    pub sinestrea_stacks: f64,
    pub sinestrea_until: f64,
    pub edras_hits: f64,
    pub allain_stacks: f64,
    pub allain_until: f64,
    pub zanis_stacks: f64,
    pub zanis_until: f64,
    pub omen_thirst: f64,
    pub omen_thirst_until: f64,
    pub kilgroth_fanatic: f64,
    pub kilgroth_fanatic_until: f64,
    pub kilgroth_enrage_until: f64,
    pub kilgroth_on_hit_magic: f64,
    pub kilgroth_on_hit_heal: f64,
    pub stuart_stacks: f64,
    pub stuart_empowered_until: f64,
    pub errol_stacks: f64,
    pub errol_until: f64,
    pub dextra_stacks: f64,
    pub dextra_until: f64,
    pub mina_stacks: f64,
    pub mina_until: f64,
    pub mina_spin_ready: f64,
    pub marja_spirits: f64,
    pub marja_spirit_decay: f64,
    pub bolt_baron_hits: f64,
    pub bright_marks: f64,
    pub bright_marks_until: f64,
    pub qi_stacks: f64,
    pub qi_until: f64,
    pub arduin_bloodlust_ready: f64,
    pub arduin_bloodlust_until: f64,
    pub lubu_on_hit_heal_until: f64,
    pub lubu_on_hit_heal_base: f64,
    pub lubu_on_hit_heal_ad_pct: f64,
    pub zanis_ultimate_until: f64,
    pub zanis_on_hit_target_hp_pct: f64,
    pub butterfly_enhanced_attacks: f64,
    pub butterfly_enhanced_magic_base: f64,
    pub butterfly_enhanced_magic_ad_pct: f64,
    pub yan_empowered_until: f64,
    pub yan_armor_pierce_pct: f64,
    pub yan_energy: f64,
    pub yan_empowered_rank: f64,
    pub yan_ms_bonus_start: f64,
    pub yan_ms_bonus_peak: f64,
    pub yan_ms_bonus_duration: f64,
    pub yan_recast_ready: f64,
    pub yan_recast_uses: f64,
    pub skud_s2_ms_start: f64,
    pub skud_s2_ms_until: f64,
    pub skud_s2_ms_peak_pct: f64,
    pub skud_s2_empowered_until: f64,
    pub skud_s2_bonus_raw: f64,
    pub skud_s2_skill_level: f64,
    pub skud_s2_hits: f64,
    pub skud_s2_expirations: f64,
    pub skud_s2_misses: f64,
    pub slow_pct: f64,
    pub slow_until: f64,
    pub max_shock_until: f64,
    pub anti_heal_until: f64,
    pub invuln_until: f64,
    pub stasis_until: f64,
    pub silence_until: f64,
    pub death_sickle_ready: f64,
    pub death_sickle_as_until: f64,
    pub hercules_ready: f64,
    pub hercules_ls_until: f64,
    pub uriel_ready: f64,
    pub carano_ready: f64,
    pub beast_ready: f64,
    pub light_shield_ready: f64,
    pub rock_shield_ready: f64,
    pub rock_shield_ad_until: f64,
    pub barrier_ready: f64,
    pub rejuv_ready: f64,
    pub magic_eye_ready: f64,
    pub magic_eye_ticks_left: f64,
    pub arctic_ready: f64,
    pub bow_ready: f64,
    pub bow_ls_until: f64,
    pub diminisher_sturdy_ready: f64,
    pub sturdy_until: f64,
    pub counter_stab_ready: f64,
    pub counter_stab_until: f64,
    pub odin_stacks: f64,
    pub gaia_ready: f64,
    pub sb_apoc_ready: f64,
    pub sb_loki_ready: f64,
    pub sb_trick_ready: f64,
    pub sb_frost_ready: f64,
    pub fafnir_ready: f64,
    pub blitz_ready: f64,
    pub blitz_counter: f64,
    pub eclipsing_ready: f64,
    pub eclipsing_active_until: f64,
    pub shuriken_ready: f64,
    pub zweihander_ready: f64,
    pub sudden_strike_ready: f64,
    pub sudden_strike_stacks: f64,
    pub sudden_strike_until: f64,
    pub ifrit_stacks: f64,
    pub ifrit_until: f64,
    pub boomstick_ready: f64,
    pub frost_hammer_ready: f64,
    pub firestorm_ready: f64,
    pub firestorm_stacks: f64,
    pub berith_until: f64,
    pub cripple_ready: f64,
    pub cripple_until: f64,
    pub longinus_ready: f64,
    pub longinus_stacks: f64,
    pub longinus_until: f64,
    pub soaring_stacks: f64,
    pub soaring_until: f64,
    pub soaring_per_stack: f64,
    pub evil_curse_until: f64,
    pub sentinel_until: f64,
    pub sacred_prot_ready: f64,
    pub sacred_prot_ls_until: f64,
    pub desperate_stacks: f64,
    pub desperate_until: f64,
    pub devils_ready: f64,
    pub devils_until: f64,
    pub shadow_blade_stacks: f64,
    pub shadow_blade_until: f64,
    pub nature_rage_ready: f64,
    pub nature_rage_burn_until: f64,
    pub nature_rage_debuff_until: f64,
    pub nature_rage_mdef_shred: f64,
    pub fairy_until: f64,
    pub exp_shield_icd_until: f64,
    pub marja_spirit_next: Option<f64>,
    pub max_shock_next: Option<f64>,
    pub revive_pending_until: Option<f64>,
    pub magic_eye_next_tick: Option<f64>,
    pub arctic_shield_at: Option<f64>,
    pub berith_next: Option<f64>,
    pub aura_next: Option<f64>,
    pub vital_aid_ready: Option<f64>,
    pub nature_rage_next: Option<f64>,
    pub fairy_next: Option<f64>,
    pub curse_detonate_at: Option<f64>,
    pub yue_empowered: bool,
    pub ilumia_empowered: bool,
    pub edras_normal_passive: bool,
    pub omen_s2_reflect_ready: bool,
    pub yan_recast_unlocked: bool,
    pub boe_used: bool,
    pub spellblade_armed: bool,
    pub cripple_armed: bool,
    pub desperate_active: bool,
    pub desperate_healed: bool,
}

impl SideState {
    /// Clear stacks/slows whose duration has expired at time `t`.
    pub fn expire_stacks(&mut self, t: f64) {
        if self.longinus_until <= t {
            self.longinus_stacks = 0.0;
        }
        if self.soaring_until <= t {
            self.soaring_stacks = 0.0;
        }
        if self.ifrit_until <= t {
            self.ifrit_stacks = 0.0;
        }
        if self.sudden_strike_until <= t {
            self.sudden_strike_stacks = 0.0;
        }
        if self.shadow_blade_until <= t {
            self.shadow_blade_stacks = 0.0;
        }
        if self.slow_until <= t {
            self.slow_pct = 0.0;
        }
    }
}

pub struct Side {
    pub hero: String,
    pub level: i64,
    pub is_ranged: bool,
    pub raw: IndexMap<String, f64>,
    pub bonus_hp: f64,
    pub items: HashSet<String>,
    pub enchs: HashSet<String>,
    pub opp_items: HashSet<String>,
    pub enable_actives: bool,
    pub dual_form: bool,
    pub hp: f64,
    pub max_hp: f64,
    pub steal_physical: f64,
    pub steal_magic: f64,
    pub skills: Vec<SimSkill>,
    pub ba_raw_per_hit: f64,
    pub ba_crit_mult: Option<f64>,
    pub kiting: (f64, f64),
    pub k_mult: f64,
    pub procs: Vec<Proc>,
    pub dealt: f64,
    pub breakdown: IndexMap<String, f64>,
    pub shields: Vec<Shield>,
    pub hots: Vec<Hot>,
    pub hero_hots: Vec<HeroHot>,
    pub dmg_history: Vec<(f64, f64)>,
    pub yan_recast_events: Vec<Value>,
    pub yan_recast_config: Map<String, Value>,
    /// Index into `skills` (Python keeps a reference to the skill dict).
    pub yan_enhanced_attack: Option<usize>,
    pub skud_s2_skill_ref: Option<usize>,
    pub skud_s2_refunds: Vec<Value>,
    pub s: SideState,
}

impl Side {
    /// `raw_stats[k]`.
    pub fn rs(&self, k: &str) -> f64 {
        self.raw.get(k).copied().unwrap_or(0.0)
    }
    pub fn reviving(&self) -> bool {
        self.s.revive_pending_until.is_some()
    }
    pub fn has_item(&self, name: &str) -> bool {
        self.items.contains(name)
    }
    pub fn has_ench(&self, name: &str) -> bool {
        self.enchs.contains(name)
    }
}

/// `_init_sim_side`.
pub fn init_sim_side(
    eng: &CombatEngine,
    stats: &BuildStats,
    skills: &[SkillRow],
    ba: &BasicAttack,
    procs: &[Proc],
    kite: (f64, f64),
    m: &SimMeta,
) -> Side {
    let st = |k: &str| stats.s(k);
    let (k_delay, k_mult) = kite;
    let items: HashSet<String> = m.items.iter().cloned().collect();
    let enchs: HashSet<String> = m.enchantments.iter().cloned().collect();
    let lv = if m.level != 0 { m.level } else { stats.level };
    let bonus_hp = 0.0f64.max(st("max_hp") - stats.sources.level_f("max_hp"));
    let hero = if m.hero.is_empty() { stats.hero.clone() } else { m.hero.clone() };
    let stateful = TABLES.stateful_passive_heroes.contains(&hero);
    let edras_normal_passive = skills.iter().any(|sk| sk.slot == "Passive");
    let mut thorne_s1_level = 0;
    let mut sim_skills = Vec::new();
    for sk in skills {
        if sk.skill_level <= 0 {
            continue;
        }
        if hero == "Thorne" && sk.slot == "Skill 1" {
            thorne_s1_level = sk.skill_level;
            continue;
        }
        let passive = sk.slot.starts_with("Passive");
        if passive && stateful {
            continue;
        }
        if sk.final_damage <= 0.0 && eng.skill_effect(&hero, &sk.slot).is_none() {
            continue;
        }
        let cd = if sk.cooldown > 0.0 {
            sk.cooldown
        } else if passive {
            5.0
        } else {
            0.5
        };
        let mut entry = SimSkill {
            row: sk.clone(),
            cooldown: cd,
            ready: k_delay,
            is_cc: m.has_hard_cc && skill_has_keyword(sk, &CC_KEYWORDS),
            is_mobility: m.has_mobility && skill_has_keyword(sk, &MOBILITY_KEYWORDS) && !passive,
            charges: None,
            max_charges: 0,
            recharge_cd: 0.0,
            recharge_at: None,
        };
        if let Some(rc) = sk.recharge_cooldown.filter(|v| *v != 0.0) {
            entry.charges = Some(2);
            entry.max_charges = 2;
            entry.recharge_cd = 0.5f64.max(rc);
        } else if hero == "Elsu" && sk.slot == "Skill 2" {
            let cdr = st("cooldown_reduction");
            entry.charges = Some(2);
            entry.max_charges = 3;
            entry.recharge_cd = 7.0f64.max(14.0 * (1.0 - cdr / 100.0));
            entry.recharge_at = Some(crate::pyfloat::py_round(entry.recharge_cd, 4));
        }
        sim_skills.push(entry);
    }

    let mut shields = Vec::new();
    if items.contains("Medallion of Troy") {
        shields.push(Shield { amount: 400.0 + lv as f64 * 60.0, expires_at: DUEL_MAX_SECONDS + 10.0, kind: "magic" });
    }
    if hero == "Diao Chan" {
        shields.push(Shield {
            amount: 400.0 + 0.50 * st("ability_power"),
            expires_at: DUEL_MAX_SECONDS + 10.0,
            kind: "all",
        });
    }

    let mut raw_per_hit = ba.raw_per_hit;
    let mut crit_mult_out: Option<f64> = None;
    let (steal_phys, mut steal_magic) = (st("life_steal") / 100.0, st("magic_life_steal") / 100.0);
    let mut hero_as_interval_mult = 1.0;
    let mut hero_static_bonus_ad = 0.0;
    let mut hero_static_as_pct = 0.0;
    let crit_dmg_mult = st("critical_damage") / 100.0;
    let crit_ratio = st("critical_chance") / 100.0;
    match hero.as_str() {
        "Keera" => steal_magic += 0.20,
        "Flowborn (Marksman)" => hero_static_as_pct = 10.0 + 9.9 * (lv - 1) as f64 / (MAX_LEVEL - 1) as f64,
        "Flowborn (Mage)" => hero_static_as_pct = 5.0,
        "Wukong" => {
            let w_crit = 1.0f64.min((st("critical_chance") + 22.0) / 100.0);
            let w_cdmg = 1.75f64.max(if st("critical_damage") == BASE_CRIT_DAMAGE {
                crit_dmg_mult - 0.25
            } else {
                crit_dmg_mult
            });
            raw_per_hit = st("attack_damage") * (1.0 + w_crit * (w_cdmg - 1.0));
            crit_mult_out = Some(1.0 + w_crit * (w_cdmg - 1.0));
        }
        "Elsu" => {
            let extra_ad = 3.0 * st("critical_chance");
            hero_static_bonus_ad = extra_ad;
            raw_per_hit = 1.80 * (st("attack_damage") + extra_ad);
            crit_mult_out = Some(1.80);
            hero_as_interval_mult = 1.40;
        }
        "Allain" => {
            hero_static_bonus_ad = 2.0 * 0.0f64.max(st("attack_speed"));
            crit_mult_out = Some(1.0 + crit_ratio * (crit_dmg_mult - 1.0));
        }
        "Thorne" => {
            let extra_ad = 4.0 * st("cooldown_reduction");
            hero_static_bonus_ad = extra_ad;
            raw_per_hit = 0.85 * (st("attack_damage") + extra_ad) * (1.0 + crit_ratio * (crit_dmg_mult - 1.0));
            crit_mult_out = Some(0.85 * (1.0 + crit_ratio * (crit_dmg_mult - 1.0)));
        }
        _ => crit_mult_out = Some(1.0 + crit_ratio * (crit_dmg_mult - 1.0)),
    }

    let is_marja = hero == "Marja";
    let aura = items.contains("Mantle of Ra") || items.contains("Leviathan") || items.contains("Heart of Incubus");
    let state = SideState {
        k_delay,
        next_attack: k_delay,
        next_cast: k_delay,
        phys_immune_until: -1.0,
        hero_dr_until: -1.0,
        hero_opp_debuff_until: -1.0,
        hero_dmg_dealt_until: -1.0,
        hero_bonus_def_until: -1.0,
        hero_bonus_ad: hero_static_bonus_ad,
        hero_temp_ad_until: -1.0,
        hero_as_pct: hero_static_as_pct,
        hero_as_until: if hero_static_as_pct > 0.0 { DUEL_MAX_SECONDS + 10.0 } else { -1.0 },
        hero_ls_until: -1.0,
        hero_pierce_until: -1.0,
        opp_armor_shred_until: -1.0,
        opp_mdef_shred_until: -1.0,
        opp_def_shred_until: -1.0,
        baldum_vuln_until: -1.0,
        rourke_until: -1.0,
        dirak_mana: if hero == "Dirak" { st("max_mana") } else { 0.0 },
        maloch_plunder_until: -1.0,
        lauriel_zone_until: -1.0,
        ignis_until: -1.0,
        laville_until: -1.0,
        celica_until: -1.0,
        thorne_s1_level: thorne_s1_level as f64,
        sinestrea_until: -1.0,
        allain_until: -1.0,
        zanis_until: -1.0,
        omen_thirst_until: -1.0,
        kilgroth_fanatic_until: -1.0,
        kilgroth_enrage_until: -1.0,
        stuart_empowered_until: -1.0,
        errol_until: -1.0,
        dextra_until: -1.0,
        mina_until: -1.0,
        marja_spirits: if is_marja { 2.0 } else { 0.0 },
        marja_spirit_decay: if is_marja { 6.0 } else { -1.0 },
        bright_marks_until: -1.0,
        qi_until: -1.0,
        arduin_bloodlust_until: -1.0,
        lubu_on_hit_heal_until: -1.0,
        zanis_ultimate_until: -1.0,
        yan_empowered_until: -1.0,
        yan_ms_bonus_start: -1.0,
        yan_ms_bonus_duration: 1.0,
        skud_s2_ms_start: -1.0,
        skud_s2_ms_until: -1.0,
        skud_s2_empowered_until: -1.0,
        slow_until: -1.0,
        max_shock_until: -1.0,
        anti_heal_until: -1.0,
        invuln_until: -1.0,
        stasis_until: -1.0,
        silence_until: -1.0,
        death_sickle_as_until: -1.0,
        hercules_ls_until: -1.0,
        rock_shield_ad_until: -1.0,
        bow_ls_until: -1.0,
        sturdy_until: -1.0,
        counter_stab_until: -1.0,
        eclipsing_active_until: -1.0,
        sudden_strike_until: -1.0,
        ifrit_until: -1.0,
        berith_until: -1.0,
        cripple_until: -1.0,
        longinus_until: -1.0,
        soaring_until: -1.0,
        soaring_per_stack: lerp(10.0, 24.0, lv),
        evil_curse_until: -1.0,
        sentinel_until: -1.0,
        sacred_prot_ls_until: -1.0,
        desperate_until: -1.0,
        devils_until: -1.0,
        shadow_blade_until: -1.0,
        nature_rage_burn_until: -1.0,
        nature_rage_debuff_until: -1.0,
        nature_rage_mdef_shred: lerp(30.0, 72.0, lv),
        fairy_until: -1.0,
        exp_shield_icd_until: -1.0,
        marja_spirit_next: is_marja.then_some(1.0),
        aura_next: aura.then_some(1.0),
        vital_aid_ready: enchs.contains("Vital Aid").then_some(15.0),
        edras_normal_passive,
        ..SideState::default()
    };
    Side {
        hero,
        level: lv,
        is_ranged: stats.is_ranged,
        raw: stats.stats.clone(),
        bonus_hp,
        items,
        enchs,
        opp_items: HashSet::new(),
        enable_actives: m.enable_actives,
        dual_form: m.dual_form,
        hp: st("max_hp"),
        max_hp: st("max_hp"),
        steal_physical: steal_phys,
        steal_magic,
        skills: sim_skills,
        ba_raw_per_hit: raw_per_hit,
        ba_crit_mult: crit_mult_out,
        kiting: (k_delay, k_mult),
        k_mult: k_mult * hero_as_interval_mult,
        procs: procs.iter().map(|p| Proc { ready: 0.0, hits: 0.0, ..p.clone() }).collect(),
        dealt: 0.0,
        breakdown: IndexMap::new(),
        shields,
        hots: vec![],
        hero_hots: vec![],
        dmg_history: vec![],
        yan_recast_events: vec![],
        yan_recast_config: m.yan_recast_config.clone(),
        yan_enhanced_attack: None,
        skud_s2_skill_ref: None,
        skud_s2_refunds: vec![],
        s: state,
    }
}

/// `_calc_live_damage`: final damage with live shreds, buffs and mitigation.
pub fn calc_live_damage(attacker: &Side, defender: &Side, raw: f64, dtype: &str, t: f64) -> f64 {
    if raw <= 0.0 {
        return 0.0;
    }
    let (a, d) = (attacker, defender);
    let mut dealt_pct = a.rs("damage_dealt_pct") + a.s.odin_stacks * 2.0;
    if a.s.hero_dmg_dealt_until > t {
        dealt_pct += a.s.hero_dmg_dealt_pct;
    }
    if a.hero == "Amily" {
        dealt_pct += 50.0;
    } else if a.hero == "Enzo" || (a.hero == "Billow" && d.hp < 0.30 * d.max_hp) {
        dealt_pct += 15.0;
    }
    if a.has_item("Fenrir's Tooth") && d.hp < 0.5 * d.max_hp {
        dealt_pct += 30.0;
    }
    if a.s.cripple_until > t {
        dealt_pct -= 20.0;
    }
    if a.s.hero_opp_debuff_until > t {
        dealt_pct += a.s.hero_opp_debuff_pct;
    }
    let mut taken_pct = d.rs("damage_taken_pct");
    if d.s.baldum_vuln_until > t {
        taken_pct += 8.0;
    }
    if d.s.sturdy_until > t {
        taken_pct -= 40.0;
    }
    if d.s.hero_dr_until > t {
        taken_pct -= d.s.hero_dr_pct;
    }
    if d.hero == "Allain" && d.s.allain_until > t {
        taken_pct -= d.s.allain_stacks * 2.0;
    }
    if d.hero == "Zephys" && d.max_hp > 0.0 {
        let missing_pct = 100.0 * 0.0f64.max(1.0 - d.hp / d.max_hp);
        taken_pct -= 33.3f64.min(missing_pct / 3.0);
    }
    let dealt_mult = 0.0f64.max((1.0 + dealt_pct / 100.0) * (1.0 + taken_pct / 100.0));
    if dtype == "true" {
        return raw * dealt_mult;
    }
    let mut bonus_def = if d.s.hero_bonus_def_until > t { d.s.hero_bonus_def } else { 0.0 };
    if d.s.qi_stacks > 0.0 && d.s.qi_until > t {
        bonus_def += d.s.qi_stacks * (30.0 + 5.0 * d.level as f64);
    }
    let pct_shred = if d.s.opp_def_shred_until > t { d.s.opp_def_shred_pct } else { 0.0 };
    let allain_pierce = if a.hero == "Allain" && a.s.allain_until > t { a.s.allain_stacks * 3.0 } else { 0.0 };
    let desperate = if a.s.desperate_active { 15.0 } else { 0.0 };
    if dtype == "physical" {
        let shred = 24.0f64.min(a.s.longinus_stacks * 6.0);
        let armor_flat_shred = (if d.s.opp_armor_shred_until > t { d.s.opp_armor_shred } else { 0.0 })
            + (if d.s.rourke_until > t { d.s.rourke_stacks * 10.0 } else { 0.0 });
        let eff_armor = 0.0f64
            .max((d.rs("armor") + bonus_def - armor_flat_shred) * (1.0 - shred / 100.0) * (1.0 - pct_shred / 100.0));
        let flat_p = a.rs("armor_pierce_flat") + if a.s.hero_pierce_until > t { a.s.hero_pierce_flat } else { 0.0 };
        let pierce_pct = 100.0f64.min(
            a.rs("armor_pierce_pct")
                + allain_pierce
                + desperate
                + if a.s.yan_empowered_until > t { a.s.yan_armor_pierce_pct } else { 0.0 },
        );
        let mit = mitigation_multiplier(eff_armor, flat_p, pierce_pct);
        let phys_taken = 1.0 + d.rs("physical_damage_taken_pct") / 100.0;
        return raw * mit * dealt_mult * phys_taken;
    }
    let mut mdef = 0.0f64.max((d.rs("magic_defense") + bonus_def) * (1.0 - pct_shred / 100.0));
    if d.s.evil_curse_until > t {
        mdef = 0.0f64.max(mdef - 100.0);
    }
    if d.s.nature_rage_debuff_until > t {
        mdef = 0.0f64.max(mdef - a.s.nature_rage_mdef_shred);
    }
    if d.s.opp_mdef_shred_until > t {
        mdef = 0.0f64.max(mdef - d.s.opp_mdef_shred);
    }
    let m_flat = a.rs("magic_pierce_flat") + a.s.soaring_stacks * a.s.soaring_per_stack;
    let m_pct = 100.0f64.min(a.rs("magic_pierce_pct") + allain_pierce + desperate);
    let mit = mitigation_multiplier(mdef, m_flat, m_pct);
    raw * mit * dealt_mult
}

fn regrowth_mult(side: &Side) -> f64 {
    let mut mult = 1.0;
    if side.has_ench("Regrowth") {
        mult += if side.hp < 0.5 * side.max_hp { 0.20 } else { 0.10 };
    }
    mult
}

fn heal_multiplier(side: &Side, t: f64) -> f64 {
    let mut mult = regrowth_mult(side);
    if side.has_item("Gaia's Standard") && side.max_hp > 0.0 {
        let missing_ratio = 0.0f64.max(1.0 - side.hp / side.max_hp);
        mult += 0.50 * missing_ratio;
    }
    if side.s.anti_heal_until > t {
        mult *= 0.60;
    }
    mult
}

/// `_apply_heal`.
pub fn apply_heal(side: &mut Side, amount: f64, t: f64) {
    if amount <= 0.0 || side.reviving() || side.hp <= 0.0 {
        return;
    }
    let gained = amount * heal_multiplier(side, t);
    side.hp = side.max_hp.min(side.hp + gained);
}

/// `_add_shield`.
pub fn add_shield(side: &mut Side, amount: f64, expires_at: f64, kind: &'static str) {
    if amount <= 0.0 {
        return;
    }
    let mult = regrowth_mult(side);
    side.shields.push(Shield { amount: amount * mult, expires_at, kind });
}

/// `_live_move_speed`: movement speed with flat/percent bursts, decay curves and slows.
pub fn live_move_speed(side: &Side, t: f64) -> f64 {
    let base_ms = side.raw.get("movement_speed").copied().unwrap_or(360.0);
    let mut flat_bonus = 0.0;
    if side.s.yan_ms_bonus_start >= 0.0 {
        let elapsed = t - side.s.yan_ms_bonus_start;
        let dur = 0.05f64.max(side.s.yan_ms_bonus_duration);
        if (0.0..dur).contains(&elapsed) {
            flat_bonus += side.s.yan_ms_bonus_peak * (1.0 - elapsed / dur);
        }
    }
    let mut pct_bonus = 0.0;
    if side.s.skud_s2_ms_start >= 0.0 && t < side.s.skud_s2_ms_until - 1e-9 {
        let elapsed = 0.0f64.max(t - side.s.skud_s2_ms_start);
        let peak = side.s.skud_s2_ms_peak_pct;
        if elapsed <= 3.0 + 1e-9 {
            pct_bonus += peak;
        } else if elapsed < 5.0 - 1e-9 {
            pct_bonus += peak * (5.0 - elapsed) / 2.0;
        }
    }
    let slow_mult = if side.s.slow_until > t { 1.0 - (side.s.slow_pct / 100.0) } else { 1.0 };
    120.0f64.max((base_ms + flat_bonus) * (1.0 + pct_bonus / 100.0) * slow_mult)
}

/// `_attack_interval_for`.
pub fn attack_interval_for(side: &Side, t: f64) -> f64 {
    let base_as = side.rs("attack_speed");
    let lvl = side.level;
    let mut bonus = 0.0;
    if side.s.ifrit_until > t {
        bonus += side.s.ifrit_stacks * 10.0;
    }
    if side.s.sudden_strike_until > t {
        bonus += side.s.sudden_strike_stacks * 15.0;
    }
    if side.s.death_sickle_as_until > t {
        bonus += 25.0;
    }
    if side.s.hero_as_until > t {
        bonus += side.s.hero_as_pct;
    }
    if side.s.omen_thirst_until > t {
        bonus += 25.0 + 2.0 * lvl as f64;
    }
    if side.s.kilgroth_fanatic_until > t {
        bonus += side.s.kilgroth_fanatic * lerp(8.0, 14.0, lvl);
    }
    if side.s.stuart_empowered_until > t {
        bonus += lerp(50.0, 80.0, lvl);
    }
    if side.s.errol_until > t {
        bonus += side.s.errol_stacks * lerp(7.0, 14.0, lvl);
    }
    if side.s.dextra_until > t {
        bonus += side.s.dextra_stacks * lerp(4.0, 5.0, lvl);
    }
    if side.s.ignis_until > t {
        bonus += 20.0;
    }
    if side.s.laville_until > t {
        bonus += side.s.laville_stacks * 10.0;
    }
    if side.s.sinestrea_until > t {
        bonus += side.s.sinestrea_stacks * lerp(7.0, 14.0, lvl);
    }
    if side.s.sentinel_until > t || side.opp_items.contains("The Aegis") {
        bonus -= 30.0;
    }
    let eff_as = (-50.0f64).max(ATTACK_SPEED_CAP.min(base_as + bonus));
    let aps = BASE_ATTACKS_PER_SEC * (1.0 + eff_as / 100.0);
    let mut k_mult = side.k_mult;
    if side.hero == "Skud" && k_mult > 1.0 {
        let base_ms = 1.0f64.max(side.raw.get("movement_speed").copied().unwrap_or(360.0));
        let live_ms = live_move_speed(side, t);
        if live_ms > base_ms {
            let ms_ratio = 0.6f64.min((live_ms - base_ms) / base_ms);
            k_mult = 1.0 + (k_mult - 1.0) * (1.0 - ms_ratio);
        }
    }
    (1.0 / 0.2f64.max(aps)) * k_mult
}

/// `_current_ba_raw`: live normal-attack raw physical damage before mitigation.
pub fn current_ba_raw(me: &Side, t: f64, allow_crit: bool) -> f64 {
    let mut extra_ad = me.s.hero_bonus_ad + if me.s.hero_temp_ad_until > t { me.s.hero_temp_ad } else { 0.0 };
    if me.hero == "Celica" && me.s.celica_until > t {
        extra_ad += me.s.celica_stacks * 8.0;
    }
    if me.hero == "Zanis" && me.s.zanis_until > t {
        extra_ad += me.s.zanis_stacks * lerp(15.0, 29.0, me.level);
    }
    if me.hero == "Taara" && me.max_hp > 0.0 {
        let missing_pct = 0.0f64.max(100.0 * (1.0 - me.hp / me.max_hp));
        extra_ad += missing_pct * lerp(3.0, 7.0, me.level);
    }
    let mut base_raw = if allow_crit {
        me.ba_raw_per_hit + extra_ad * me.ba_crit_mult.unwrap_or(1.0)
    } else {
        me.rs("attack_damage") + extra_ad
    };
    if me.hero == "Omen" && me.s.omen_thirst_until > t {
        base_raw *= 1.25;
    }
    if me.hero == "Laville" && me.s.laville_stacks >= 3.0 && me.s.laville_until > t {
        base_raw *= 1.20;
    }
    if me.s.rock_shield_ad_until > t {
        base_raw *= 0.30;
    }
    base_raw
}
