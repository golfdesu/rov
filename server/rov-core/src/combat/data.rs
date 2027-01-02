//! Combat constants, stat/arcana/enchantment tables and pure helpers (tables in
//! `data/combat_data.json`).
//!
//! Mitigation: effective_def = max(0, (def - flat_pierce) * (1 - pct_pierce)); damage *= 600 / (600 + effective_def).

use super::skill_mechanics::{Effect, TABLES as MECH};
use crate::pyfloat::py_round;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::sync::LazyLock;

pub const MAX_LEVEL: i64 = 15;
pub const CDR_CAP: f64 = 40.0;
pub const ATTACK_SPEED_CAP: f64 = 200.0;
pub const BASE_CRIT_DAMAGE: f64 = 200.0;
pub const BASE_ATTACKS_PER_SEC: f64 = 1.0;
pub const ARCANA_SLOTS_PER_COLOR: i64 = 10;
pub const DEFENSE_CONSTANT: f64 = 600.0;
pub const SKILL_CAST_GAP: f64 = 0.3;
pub const DUEL_DT: f64 = 0.05;
pub const DUEL_MAX_SECONDS: f64 = 60.0;
// A duel request must stay cheap to serve: never simulate more than two minutes.
const _: () = assert!(DUEL_MAX_SECONDS <= 120.0);
pub const VALID_LANES: [&str; 6] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam", "Support"];

#[derive(Deserialize)]
pub struct CombatTables {
    pub hero_aliases: IndexMap<String, String>,
    pub default_item_aliases: IndexMap<String, String>,
    pub active_slots: Vec<String>,
    pub arcana_key_map: IndexMap<String, String>,
    pub arcana_aliases: IndexMap<String, String>,
    pub stat_keys: Vec<String>,
    pub enchantment_aliases: IndexMap<String, String>,
    pub faction_aliases: IndexMap<String, String>,
    pub hero_stack_passives: IndexMap<String, Effect>,
    pub stateful_passive_heroes: BTreeSet<String>,
    /// Curated effects keyed `"Hero|Slot"`, before the engine merges auto-extracted mechanics in.
    pub hero_skill_effects: IndexMap<String, Effect>,
    pub enchantment_effects: IndexMap<String, Effect>,
}

pub static TABLES: LazyLock<CombatTables> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../data/combat_data.json")).expect("combat_data.json"));

pub fn long_range_poke(hero: &str) -> bool {
    MECH.long_range_poke_heroes.contains(hero)
}
pub fn short_immobile_ranged(hero: &str) -> bool {
    MECH.short_immobile_ranged_heroes.contains(hero)
}

/// Python `float(v)` for a JSON number or bool (anything else is 0).
pub fn vf(v: &Value) -> f64 {
    match v {
        Value::Bool(b) => f64::from(u8::from(*b)),
        other => other.as_f64().unwrap_or(0.0),
    }
}

/// `eff.get(key)` as a float, or `default` when missing.
pub fn ef(e: &Effect, key: &str, default: f64) -> f64 {
    e.get(key).map_or(default, vf)
}

/// Python truthiness of `eff.get(key)`.
pub fn etrue(e: &Effect, key: &str) -> bool {
    crate::pyjson::truthy_opt(e.get(key))
}

/// `_pick_effect_val`: list values scale by skill level (1-based, clamped).
pub fn pick_effect_val(v: &Value, skill_level: i64) -> f64 {
    match v {
        Value::Array(a) if !a.is_empty() => {
            let i = (skill_level - 1).clamp(0, a.len() as i64 - 1) as usize;
            vf(&a[i])
        }
        Value::Array(_) => 0.0,
        other => vf(other),
    }
}

pub fn is_enchantment_modeled(effect: Option<&Effect>) -> bool {
    effect.is_some_and(|e| {
        !e.is_empty()
            && ["stats", "ranged_stats", "melee_stats", "item_multipliers", "proc", "duel_effect"]
                .iter()
                .any(|k| e.contains_key(*k))
    })
}

pub fn lerp(lo: f64, hi: f64, level: i64) -> f64 {
    lo + (hi - lo) * (level - 1) as f64 / (MAX_LEVEL - 1) as f64
}

/// `lerp_by_level`: `[lo, hi]` scales with hero level, a number is used as is.
pub fn lerp_by_level(v: &Value, level: i64) -> f64 {
    match v {
        Value::Array(a) if a.len() == 2 => lerp(vf(&a[0]), vf(&a[1]), level),
        other => vf(other),
    }
}

pub fn mitigation_multiplier(defense: f64, flat_pierce: f64, pct_pierce: f64) -> f64 {
    let effective = 0.0f64.max(0.0f64.max(defense - 0.0f64.max(flat_pierce)) * 0.0f64.max(1.0 - pct_pierce / 100.0));
    DEFENSE_CONSTANT / (DEFENSE_CONSTANT + effective)
}

/// Skill catalog mixes ratios (1.45) and percents (145.0); return percent.
pub fn normalize_ratio(v: f64) -> f64 {
    if 0.0 < v && v < 2.0 { v * 100.0 } else { v }
}

const NUM: &str = r"(\d+(?:\.\d+)?)";
const ARMOR: &str = r"(?:Armor Pierce|armor penetration)";

/// Pre-parsed pierce rule from an item passive string (compiled once at `CombatEngine::load()`).
#[derive(Clone, Debug)]
pub enum PierceRule {
    Fixed { stat: &'static str, value: f64, ranged_doubled: bool },
    Range { stat: &'static str, lo: f64, hi: f64, bonus_hp_pct: Option<f64>, cap: Option<f64>, ranged_doubled: bool },
}

impl PierceRule {
    pub fn eval(&self, level: i64, is_ranged: bool, bonus_hp: f64) -> (&'static str, f64) {
        match *self {
            PierceRule::Fixed { stat, value, ranged_doubled } => {
                let mult = if is_ranged && ranged_doubled { 2.0 } else { 1.0 };
                (stat, value * mult)
            }
            PierceRule::Range { stat, lo, hi, bonus_hp_pct, cap, ranged_doubled } => {
                let mult = if is_ranged && ranged_doubled { 2.0 } else { 1.0 };
                let mut value = lerp(lo, hi, level);
                if let Some(pct) = bonus_hp_pct {
                    value += bonus_hp * pct / 100.0;
                }
                if let Some(c) = cap {
                    value = value.min(c);
                }
                (stat, value * mult)
            }
        }
    }
}

struct PiercePattern {
    re: regex::Regex,
    stat: &'static str,
    is_range: bool,
    reject_trailing_pct: bool,
}

static PIERCE_PATTERNS: LazyLock<Vec<PiercePattern>> = LazyLock::new(|| {
    let fixed = |s: String, stat: &'static str, reject_trailing_pct: bool| PiercePattern {
        re: regex::Regex::new(&s).expect("pierce regex"),
        stat,
        is_range: false,
        reject_trailing_pct,
    };
    let range = |s: String, stat: &'static str| PiercePattern {
        re: regex::Regex::new(&s).expect("pierce regex"),
        stat,
        is_range: true,
        reject_trailing_pct: false,
    };
    vec![
        fixed(format!(r"(?i){ARMOR} \+{NUM}%"), "armor_pierce_pct", false),
        fixed(format!(r"(?i)\+{NUM}% {ARMOR}"), "armor_pierce_pct", false),
        fixed(format!(r"(?i){ARMOR} by {NUM}%"), "armor_pierce_pct", false),
        range(format!(r"(?i){ARMOR} by (\d+)\s*-\s*(\d+)"), "armor_pierce_flat"),
        range(format!(r"(?i)Gains? (\d+)\s*-\s*(\d+) {ARMOR}"), "armor_pierce_flat"),
        fixed(format!(r"(?i){ARMOR} \+{NUM}"), "armor_pierce_flat", true),
        fixed(format!(r"(?i)\+{NUM} {ARMOR}"), "armor_pierce_flat", true),
        fixed(format!(r"\+{NUM}% Magic Pierce"), "magic_pierce_pct", false),
        fixed(format!(r"Magic Pierce \+{NUM}%"), "magic_pierce_pct", false),
        fixed(format!(r"Magic Pierce \+{NUM}"), "magic_pierce_flat", true),
        fixed(format!(r"\+{NUM} Magic Pierce"), "magic_pierce_flat", true),
        range(r"(?i)Magic Pierce by (\d+)\s*-\s*(\d+)".into(), "magic_pierce_flat"),
        range(
            r"Gain (\d+)\s*-\s*(\d+) (?:\(\+(\d+)% bonus HP\) )?Magic Pierce(?:, up to a maximum of (\d+))?".into(),
            "magic_pierce_flat",
        ),
    ]
});
static RANGED_DOUBLED: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)doubled for ranged heroes").expect("regex"));
static STACKING: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)\bup to\s+\d+\s+stacks?\b").expect("regex"));

fn has_valid_flat_boundary(text: &str, end: usize) -> bool {
    let rest = text.as_bytes().get(end..).unwrap_or(&[]);
    !matches!(rest.first(), Some(b'%' | b'0'..=b'9'))
        && !(rest.first() == Some(&b'.') && rest.get(1).is_some_and(u8::is_ascii_digit))
}

/// Compile one passive description into reusable pierce rules (runs once per item at engine load).
pub fn compile_item_pierce_rules(text: &str) -> Vec<PierceRule> {
    if STACKING.is_match(text) {
        return Vec::new();
    }
    let ranged_doubled = RANGED_DOUBLED.is_match(text);
    let mut rules = Vec::new();
    for pat in PIERCE_PATTERNS.iter() {
        let Some(m) = pat.re.captures(text) else { continue };
        if pat.reject_trailing_pct && m.get(1).is_some_and(|cap| !has_valid_flat_boundary(text, cap.end())) {
            continue;
        }
        let g = |i: usize| m.get(i).map(|x| x.as_str().parse::<f64>().unwrap_or(0.0));
        if pat.is_range {
            let (lo, hi) = (g(1).unwrap_or(0.0), g(2).unwrap_or(0.0));
            let (bonus_hp_pct, cap) = if m.len() - 1 == 4 { (g(3), g(4)) } else { (None, None) };
            rules.push(PierceRule::Range { stat: pat.stat, lo, hi, bonus_hp_pct, cap, ranged_doubled });
        } else {
            rules.push(PierceRule::Fixed { stat: pat.stat, value: g(1).unwrap_or(0.0), ranged_doubled });
        }
    }
    rules
}

/// Pierce from item passive text: `(stat key, value)` pairs in pattern order.
pub fn parse_item_pierce(passives: &[String], level: i64, is_ranged: bool, bonus_hp: f64) -> Vec<(String, f64)> {
    let mut found = Vec::new();
    for text in passives {
        for rule in compile_item_pierce_rules(text) {
            let (stat, val) = rule.eval(level, is_ranged, bonus_hp);
            found.push((stat.to_string(), val));
        }
    }
    found
}

/// Auto skill points: Ultimate at 4/8/12, alternating Skill 1 and Skill 2.
pub fn auto_skill_levels(level: i64) -> IndexMap<String, i64> {
    let (mut s1, mut s2, mut ult) = (0i64, 0i64, 0i64);
    for lv in 1..=level {
        if [4, 8, 12].contains(&lv) && ult < 3 {
            ult += 1;
        } else if (s1 <= s2 && s1 < 6) || s2 >= 6 {
            s1 = (s1 + 1).min(6);
        } else if s2 < 6 {
            s2 = (s2 + 1).min(6);
        }
    }
    [
        ("Skill 1", s1),
        ("Skill 2", s2),
        ("Ultimate", ult),
        ("Skill 3", s1),
        ("Skill 4", ult),
        ("Skill 5", ult),
        ("Skill 1 (Berserker Mode)", s1),
        ("Skill 2 (Berserker Mode)", s2),
        ("Ultimate (Berserker Mode)", ult),
        ("Skill 4 (Berserker Mode)", ult),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect()
}

/// Default hits per cast, with Hayate's attack-speed breakpoints.
pub fn default_skill_hits(hero: &str, slot: &str, skill: &Value, attack_speed: f64) -> i64 {
    if hero == "Hayate" {
        let tier = |a: i64, b: i64, c: i64| {
            if attack_speed >= 150.0 {
                a
            } else if attack_speed >= 75.0 {
                b
            } else {
                c
            }
        };
        if slot == "Skill 1" {
            return tier(9, 7, 5);
        }
        if slot == "Ultimate" {
            return tier(16, 13, 10);
        }
    }
    skill.get("hits").map_or(1, |v| vf(v) as i64)
}

/// What `compute_kite_params` reads from a hero's catalog entry.
pub struct KiteMeta<'a> {
    pub primary_role: Option<&'a str>,
    pub has_mobility: bool,
}

/// `(initial gap-close delay, attack interval multiplier)` for melee-vs-ranged and artillery-vs-immobile.
#[allow(clippy::too_many_arguments)]
pub fn compute_kite_params(
    me_hero: &str,
    me_ranged: bool,
    me_ms: f64,
    en_hero: &str,
    en_ranged: bool,
    en_ms: f64,
    me_meta: &KiteMeta,
    en_meta: &KiteMeta,
    enable_kiting: bool,
) -> (f64, f64) {
    if !enable_kiting {
        return (0.0, 1.0);
    }
    if me_ranged && en_ranged {
        if long_range_poke(en_hero) && short_immobile_ranged(me_hero) {
            return (1.2, 1.18);
        }
        return (0.0, 1.0);
    }
    if me_ranged || !en_ranged {
        return (0.0, 1.0);
    }
    let ms_diff = en_ms - me_ms;
    let (mut delay, mut mult) = match me_meta.primary_role {
        Some("Assassin") => (0.6, 1.15),
        Some("Tank" | "Support") => (1.6, 1.45),
        _ => (1.1, 1.28),
    };
    if en_meta.has_mobility {
        delay += 0.25;
        mult += 0.10;
    }
    let delay = 0.3f64.max(2.5f64.min(delay + ms_diff * 0.005));
    let mult = 1.05f64.max(1.85f64.min(mult + ms_diff * 0.002));
    (py_round(delay, 2), py_round(mult, 3))
}
