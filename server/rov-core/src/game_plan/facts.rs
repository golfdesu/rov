//! Hero facts for the game plan and Ranked: macro knowledge, per-hero macro scores and kit traits
//! (port of `src/backend/game_plan_facts.py`; tables in `data/game_plan_facts.json`).

use crate::combat::skill_mechanics::{Effect, extract_all, truthy};
use crate::pyfloat::py_sum;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::LazyLock;

pub const DAMAGE_TYPES: [&str; 3] = ["physical", "magic", "true"];
pub const MACRO_CORE: [&str; 3] = ["Mid", "Jungle", "Roam"];
const EARLY_SKILL_SLOTS: [&str; 3] = ["Passive", "Skill 1", "Skill 2"];
const EARLY_AP_LV1_2: f64 = 45.0;

#[derive(Deserialize)]
pub struct FactTables {
    pub macro_overrides: IndexMap<String, IndexMap<String, f64>>,
    pub team_healer_heroes: BTreeSet<String>,
    pub anti_heal_heroes: BTreeSet<String>,
    pub split_push_heroes: BTreeSet<String>,
    pub global_pressure_heroes: BTreeSet<String>,
    pub global_join_heroes: BTreeSet<String>,
    pub mid_clear_tier_bonus: IndexMap<String, f64>,
}

pub static TABLES: LazyLock<FactTables> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../data/game_plan_facts.json")).expect("game_plan_facts.json")
});

/// `configs/macro_knowledge.json`, or an empty object when missing or invalid.
pub fn load_macro_knowledge(base: &Path) -> Value {
    std::fs::read_to_string(base.join("configs/macro_knowledge.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| Value::Object(Map::new()))
}

/// `(win rate - 0.5, games)` for `ally` against `enemy` in `lane`, from either direction.
pub fn lookup_lane_matchup(knowledge: &Value, lane: &str, ally: &str, enemy: &str) -> Option<(f64, i64)> {
    let entries = knowledge.get("lane_matchups")?.get(lane)?;
    let read = |e: &Value| {
        (e.get("wr").and_then(Value::as_f64).unwrap_or(0.0), e.get("games").and_then(Value::as_i64).unwrap_or(0))
    };
    if let Some(d) = entries.get(format!("{ally}|{enemy}")) {
        let (wr, g) = read(d);
        return Some((wr - 0.5, g));
    }
    let inv = entries.get(format!("{enemy}|{ally}"))?;
    let (wr, g) = read(inv);
    Some((0.5 - wr, g))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HeroMacroProfile {
    pub waveclear_lv1: f64,
    pub skirmish_lv1_2: f64,
    pub invade_power: f64,
    pub objective_burn: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HeroFacts {
    pub carry: bool,
    pub engage: bool,
    pub diver: bool,
    pub poke: bool,
    pub heal: bool,
    pub team_healer: bool,
    pub shield: bool,
    pub control: bool,
    pub suppress: bool,
    pub mobile: bool,
    pub damage: [f64; 3],
    pub macro_: HeroMacroProfile,
}

/// Python `a or b or default` over numeric JSON fields.
fn first_num(vals: &[Option<&Value>], default: f64) -> f64 {
    vals.iter().find(|v| truthy(**v)).and_then(|v| v.and_then(Value::as_f64)).unwrap_or(default)
}

fn first_of(v: Option<&Value>, default: f64) -> f64 {
    match v {
        Some(Value::Array(a)) if !a.is_empty() => a[0].as_f64().unwrap_or(0.0),
        _ => default,
    }
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

pub fn score_hero_macro(
    hero: &Value,
    skills: &[Value],
    status: &Value,
    effects: &IndexMap<(String, String), Effect>,
    macro_profile: Option<&Value>,
) -> HeroMacroProfile {
    let empty = Value::Object(Map::new());
    let base = hero.get("base_stats").filter(|v| truthy(Some(v))).unwrap_or(&empty);
    let hp = first_num(&[status.get("hp"), base.get("max_hp")], 3500.0);
    let attack = first_num(&[status.get("attack_damage"), base.get("attack_damage")], 170.0);
    let armor = first_num(&[status.get("armor"), base.get("armor")], 140.0);
    let attack_speed = first_num(&[status.get("attack_speed"), base.get("attack_speed")], 0.0);
    let ranged = s(hero, "attack_range") == "Ranged";
    let role = s(hero, "primary_role");
    let secondary = s(hero, "secondary_role");
    let ap = if role == "Mage" || secondary == "Mage" || (role == "Support" && ranged) { EARLY_AP_LV1_2 } else { 0.0 };
    let bulk = (hp / 3500.0 + armor / 140.0) / 2.0;
    let (mut waveclear, mut passive_clear, mut true_damage, mut hp_damage) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    let mut active: Vec<f64> = Vec::new();
    let (mut control, mut mobility, mut sustain, mut speed_buff) = (false, false, false, false);
    let name = s(hero, "name");
    let no_effect = Effect::new();
    for sk in skills {
        let slot = s(sk, "slot");
        if !EARLY_SKILL_SLOTS.contains(&slot) {
            continue;
        }
        let kind = s(sk, "type").to_lowercase();
        let tags: Vec<&str> = kind.split('/').map(str::trim).collect();
        let scaling = sk.get("scaling").filter(|v| truthy(Some(v))).unwrap_or(&empty);
        let effect = effects.get(&(name.to_string(), slot.to_string())).unwrap_or(&no_effect);
        let has = |words: &[&str]| words.iter().any(|w| kind.contains(w));
        control |= tags.contains(&"cc")
            || has(&["stun", "knock", "airborne", "control", "immobilize", "freeze", "silence", "suppress", "taunt"]);
        mobility |= has(&["mobility", "movement", "dash", "teleport", "speed up", "speed boost"]);
        sustain |= kind.contains("heal")
            || kind.contains("shield")
            || effect.keys().any(|k| k.starts_with("heal_") || k.starts_with("shield_"));
        speed_buff |= kind.contains("attack speed") || effect.contains_key("as_pct");
        let dtype = s(sk, "damage_type");
        if !matches!(dtype, "physical" | "magic" | "true" | "mixed") {
            continue;
        }
        let sc = |k: &str| scaling.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        let base_dmg = first_of(sk.get("base_damage"), 0.0);
        let damage = base_dmg + attack * sc("ad_pct") / 100.0 + ap * sc("ap_pct") / 100.0;
        let cooldown = first_of(sk.get("cooldown"), 8.0).max(3.0);
        let rate = (damage / 350.0 * (8.0 / cooldown).powf(0.5)).min(2.0);
        let area = has(&["aoe", "area dmg", "area damage", "bombardment", "piercing attack"]);
        let clear = rate
            * if area {
                1.0
            } else if ranged {
                0.55
            } else {
                0.35
            };
        if slot == "Passive" {
            passive_clear = clear;
        } else {
            waveclear = waveclear.max(clear);
            active.push(rate);
        }
        if dtype == "true" {
            true_damage = true_damage.max(rate.min(1.2));
        }
        for k in ["target_hp_pct", "target_max_hp_pct", "target_current_hp_pct"] {
            hp_damage = hp_damage.max(sc(k).min(6.0));
        }
    }
    let strongest = active.iter().copied().fold(0.0f64, |a, b| if b > a { b } else { a });
    let strongest = if active.is_empty() { 0.0 } else { strongest };
    let total: f64 = py_sum(active.iter().copied());
    let burst = strongest + 0.35 * (total - strongest);
    let b = |x: bool| if x { 1.0 } else { 0.0 };
    let scores = [
        ("waveclear_lv1", 1.4 + 2.7 * waveclear + 0.65 * passive_clear + 0.8 * b(ranged) + 0.55 * b(role == "Mage")),
        (
            "skirmish_lv1_2",
            1.6 * bulk
                + 0.65 * attack / 170.0
                + 1.55 * burst
                + 1.1 * b(control)
                + 0.65 * b(mobility)
                + 0.65 * b(sustain),
        ),
        ("invade_power", 1.15 * bulk + 1.65 * burst + 1.0 * b(control) + 1.2 * b(mobility) + 0.45 * b(sustain)),
        (
            "objective_burn",
            1.55 * attack / 170.0
                + 1.05 * burst
                + 0.65 * true_damage
                + 0.24 * hp_damage
                + 1.1 * b(matches!(role, "Carry" | "Marksman"))
                + 0.65 * b(speed_buff)
                + 0.02 * attack_speed,
        ),
    ];
    let overrides = TABLES.macro_overrides.get(name);
    let tier = macro_profile.and_then(|p| p.get("mid_clear_tier")).filter(|v| truthy(Some(v)));
    let tier_key = match tier {
        Some(Value::String(t)) => t.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    };
    let clear_bonus = TABLES.mid_clear_tier_bonus.get(&tier_key).copied().unwrap_or(0.0);
    let fin = |k: &str, v: f64| {
        let o = overrides.and_then(|m| m.get(k)).copied().unwrap_or(0.0);
        let bonus = if k == "waveclear_lv1" { clear_bonus } else { 0.0 };
        (v + o + bonus).clamp(0.0, 10.0)
    };
    HeroMacroProfile {
        waveclear_lv1: fin(scores[0].0, scores[0].1),
        skirmish_lv1_2: fin(scores[1].0, scores[1].1),
        invade_power: fin(scores[2].0, scores[2].1),
        objective_burn: fin(scores[3].0, scores[3].1),
    }
}

/// `_hero_facts`: traits of every hero in `heroes_130_full.json`.
pub fn hero_facts(
    heroes_path: &Path,
    skills_path: &Path,
    knowledge: &Value,
) -> anyhow::Result<IndexMap<String, HeroFacts>> {
    let catalog: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(heroes_path)?)?;
    let skills_doc: Value = serde_json::from_str(&std::fs::read_to_string(skills_path)?)?;
    let empty_map = Map::new();
    let skills_by_hero = skills_doc.get("heroes").and_then(Value::as_object).unwrap_or(&empty_map);
    let mechanics = extract_all(skills_by_hero);
    let status_doc: Value = std::fs::read_to_string(heroes_path.with_file_name("hero_status_lv1.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let statuses = status_doc.get("heroes").cloned().unwrap_or(Value::Object(Map::new()));
    let profiles = knowledge.get("hero_macro_profiles").cloned().unwrap_or(Value::Object(Map::new()));
    let empty_status = Value::Object(Map::new());
    let mut facts = IndexMap::new();
    for hero in &catalog {
        let name = s(hero, "name").to_string();
        let role = s(hero, "primary_role");
        let features = hero.get("features").unwrap_or(&empty_status);
        let feat = |k: &str| features.get(k).and_then(Value::as_bool).unwrap_or(false);
        let specialty = s(hero, "specialty").to_lowercase();
        let skills: Vec<Value> = match skills_by_hero.get(&name) {
            Some(v) => v.as_array().cloned().unwrap_or_default(),
            None => hero.get("skills").and_then(Value::as_array).cloned().unwrap_or_default(),
        };
        let mut sources: HashMap<String, i64> = HashMap::new();
        for sk in &skills {
            *sources.entry(s(sk, "damage_type").to_string()).or_insert(0) += 1;
        }
        let carry = matches!(role, "Carry" | "Marksman");
        let control = feat("has_hard_cc") || feat("has_suppress");
        let mobile = feat("has_mobility");
        let get = |m: &HashMap<String, i64>, k: &str| m.get(k).copied().unwrap_or(0);
        if carry {
            let key = if get(&sources, "magic") > 0 && get(&sources, "physical") == 0 { "magic" } else { "physical" };
            *sources.entry(key.to_string()).or_insert(0) += 1;
        }
        let total = DAMAGE_TYPES.iter().map(|d| get(&sources, d)).sum::<i64>();
        let total = if total == 0 { 1 } else { total } as f64;
        let shield = feat("has_shield")
            || skills.iter().any(|sk| {
                mechanics.get(&(name.clone(), s(sk, "slot").to_string())).is_some_and(|e| e.contains_key("shield_base"))
            });
        let status = statuses.get(&name).unwrap_or(&empty_status);
        facts.insert(
            name.clone(),
            HeroFacts {
                carry,
                engage: control && (role == "Tank" || specialty.contains("initiat")),
                diver: mobile && (role == "Assassin" || s(hero, "secondary_role") == "Assassin"),
                poke: s(hero, "attack_range") == "Ranged"
                    && (role == "Mage" || specialty.contains("harass") || specialty.contains("poke") || name == "Elsu"),
                heal: TABLES.anti_heal_heroes.contains(&name),
                team_healer: TABLES.team_healer_heroes.contains(&name),
                shield,
                control,
                suppress: feat("has_suppress"),
                mobile,
                damage: DAMAGE_TYPES.map(|d| get(&sources, d) as f64 / total),
                macro_: score_hero_macro(hero, &skills, status, &mechanics, profiles.get(&name)),
            },
        );
    }
    Ok(facts)
}
