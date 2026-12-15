//! Per-(hero, slot) skill mechanics from `hero_skills_full.json` plus curated rules
//! (port of `src/backend/skill_mechanics.py`; tables in `data/skill_mechanics.json`).

use indexmap::IndexMap;
use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::BTreeSet;
use std::sync::LazyLock;

/// One skill's mechanics: the Python dict, keys in insertion order.
pub type Effect = IndexMap<String, Value>;

#[derive(Deserialize)]
pub struct SkillMechanicsTables {
    pub extended_stateful_passives: BTreeSet<String>,
    pub extended_stack_passives: IndexMap<String, Effect>,
    pub long_range_poke_heroes: BTreeSet<String>,
    pub short_immobile_ranged_heroes: BTreeSet<String>,
    /// Keyed `"Hero|Slot"`.
    pub curated_skill_effects: IndexMap<String, Effect>,
}

pub static TABLES: LazyLock<SkillMechanicsTables> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../data/skill_mechanics.json")).expect("skill_mechanics.json")
});

/// Python `_num_val`: a float, or a list of floats.
pub fn num_val(v: &Value) -> Value {
    match v {
        Value::Array(a) => Value::Array(a.iter().map(|x| Value::from(x.as_f64().unwrap_or(0.0))).collect()),
        other => Value::from(other.as_f64().unwrap_or(0.0)),
    }
}

/// Apply `f` to a float or to every float in a list.
pub fn map_num(v: &Value, f: impl Fn(f64) -> f64) -> Value {
    match v {
        Value::Array(a) => Value::Array(a.iter().map(|x| Value::from(f(x.as_f64().unwrap_or(0.0)))).collect()),
        other => Value::from(f(other.as_f64().unwrap_or(0.0))),
    }
}

/// Python truthiness of a JSON value.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
    }
}

fn set_default(e: &mut Effect, k: &str, v: f64) {
    e.entry(k.to_string()).or_insert(Value::from(v));
}

static DUR_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"for (\d+(?:\.\d+)?)s").expect("regex"));

/// `extract_all_hero_skill_mechanics`: keys are `(hero, slot)`.
pub fn extract_all(skills_by_hero: &Map<String, Value>) -> IndexMap<(String, String), Effect> {
    let mut effects: IndexMap<(String, String), Effect> = IndexMap::new();
    let empty = Map::new();
    for (hero, list) in skills_by_hero {
        for sk in list.as_array().into_iter().flatten() {
            let slot = sk.get("slot").and_then(Value::as_str).unwrap_or("");
            if slot.is_empty() || slot.starts_with("Passive") {
                continue;
            }
            let sc = sk.get("scaling").and_then(Value::as_object).unwrap_or(&empty);
            let text = |k: &str| sk.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            let dl = format!("{} {}", text("description"), text("desc_th")).to_lowercase();
            let mut e = Effect::new();

            for (src, dst) in [
                ("heal_base", "heal_base"),
                ("heal_max_hp_pct", "heal_max_hp_pct"),
                ("heal_own_max_hp_pct", "heal_max_hp_pct"),
                ("heal_bonus_hp_pct", "heal_bonus_hp_pct"),
                ("heal_lost_hp_pct", "heal_lost_hp_pct"),
                ("heal_ad_pct", "heal_ad"),
                ("heal_bonus_ad_pct", "heal_bonus_ad"),
                ("heal_ap_pct", "heal_ap"),
                ("heal_bonus_ap_pct", "heal_ap"),
            ] {
                if let Some(raw) = sc.get(src) {
                    let v = num_val(raw);
                    if src == "heal_bonus_ad_pct" && (dl.contains("per 100 bonus ad") || dl.contains("ทุกๆ 100"))
                    {
                        e.insert("heal_max_hp_per_100_bad".into(), v);
                        continue;
                    }
                    let v = if matches!(dst, "heal_ad" | "heal_bonus_ad" | "heal_ap") {
                        map_num(&v, |x| x / 100.0)
                    } else {
                        v
                    };
                    e.insert(dst.into(), v);
                }
            }

            if sk.get("damage_type").and_then(Value::as_str) == Some("none") && truthy(sk.get("base_damage")) {
                if (dl.contains("shield") || dl.contains("โล่")) && !e.contains_key("shield_base") {
                    e.insert("shield_base".into(), num_val(&sk["base_damage"]));
                    if let Some(ap) = sc.get("ap_pct")
                        && !e.contains_key("shield_ap")
                    {
                        e.insert("shield_ap".into(), map_num(&num_val(ap), |x| x / 100.0));
                    }
                    if let Some(bh) = sc.get("bonus_hp_pct")
                        && !e.contains_key("shield_bonus_hp_pct")
                    {
                        e.insert("shield_bonus_hp_pct".into(), num_val(bh));
                    }
                    set_default(&mut e, "duration", 3.0);
                } else if (dl.contains("restore") || dl.contains("recover") || dl.contains("ฟื้นฟู"))
                    && !e.contains_key("heal_base")
                {
                    e.insert("heal_base".into(), num_val(&sk["base_damage"]));
                }
            }

            for (src, dst) in [
                ("shield_base", "shield_base"),
                ("shield_ad_pct", "shield_ad"),
                ("shield_ap_pct", "shield_ap"),
                ("shield_own_hp_pct", "shield_own_hp_pct"),
                ("bonus_shield_hp_pct", "shield_own_hp_pct"),
            ] {
                if let Some(raw) = sc.get(src) {
                    let v = num_val(raw);
                    let v = if matches!(dst, "shield_ad" | "shield_ap") { map_num(&v, |x| x / 100.0) } else { v };
                    e.insert(dst.into(), v);
                    set_default(&mut e, "duration", 3.0);
                }
            }

            if let Some(v) = sc.get("atk_speed_pct") {
                e.insert("as_pct".into(), num_val(v));
                set_default(&mut e, "duration", 4.0);
            }
            if let Some(v) = sc.get("damage_reduction_pct") {
                e.insert("dr_pct".into(), num_val(v));
                set_default(&mut e, "duration", 3.0);
            }
            if let Some(v) = sc.get("lifesteal_pct") {
                e.insert("lifesteal_pct".into(), num_val(v));
                set_default(&mut e, "duration", 5.0);
            }
            if let Some(v) = sc.get("ad_buff") {
                e.insert("bonus_ad".into(), num_val(v));
                set_default(&mut e, "duration", 5.0);
            }
            if let Some(v) = sc.get("penetrate_base") {
                e.insert("as_pct".into(), Value::from(30.0));
                e.insert("bonus_pierce_flat".into(), num_val(v));
                set_default(&mut e, "duration", 4.0);
            }
            if sc.contains_key("hp_regen_pct") || sc.contains_key("hero_hp_regen_pct") {
                let pick = [sc.get("hero_hp_regen_pct"), sc.get("hp_regen_pct")]
                    .into_iter()
                    .find(|v| truthy(*v))
                    .flatten()
                    .and_then(Value::as_f64)
                    .unwrap_or(2.0);
                e.insert("heal_max_hp_pct".into(), Value::from(pick));
            }

            let mut extra = Effect::new();
            for (base_k, ap_k, ad_k, mult) in [
                (Some("blast_damage"), Some("blast_ap_pct"), None, 1.0),
                (Some("burst_damage"), Some("burst_ap_pct"), None, 1.0),
                (None, Some("tick_ap_pct"), Some("tick_ad_pct"), 3.0),
                (None, None, Some("slash_ad_pct"), 1.0),
                (None, None, Some("enhanced_ad_pct"), 0.5),
                (None, Some("claw_ap_pct"), None, 1.0),
                (None, Some("linked_ap_pct"), None, 1.0),
                (None, None, Some("curse_ad_pct"), 2.0),
                (None, None, Some("shadow_ad_pct"), 1.0),
                (None, None, Some("clash_ad_pct"), 1.0),
            ] {
                if let Some(v) = base_k.and_then(|k| sc.get(k)) {
                    extra.insert("base".into(), num_val(v));
                }
                if let Some(v) = ap_k.and_then(|k| sc.get(k)) {
                    extra.insert("ap".into(), map_num(&num_val(v), |x| x * mult / 100.0));
                }
                if let Some(v) = ad_k.and_then(|k| sc.get(k)) {
                    extra.insert("ad".into(), map_num(&num_val(v), |x| x * mult / 100.0));
                }
            }
            if let Some(v) = sc.get("bonus_true_dmg")
                && (dl.contains("true") || dl.contains("จริง"))
            {
                extra.insert("true_base".into(), Value::from(v.as_f64().unwrap_or(0.0)));
            }
            if !extra.is_empty() {
                e.insert("extra_sim".into(), Value::Object(extra.into_iter().collect()));
            }

            if (dl.contains("untargetable") || dl.contains("invulnerable") || dl.contains("ไม่ตกเป็นเป้าหมาย"))
                && !dl.contains("not untargetable")
            {
                let dur = DUR_RE.captures(&dl).and_then(|c| c[1].parse::<f64>().ok()).map_or(0.75, |d| d.min(2.5));
                set_default(&mut e, "invuln_duration", dur);
            }
            if !e.is_empty() {
                effects.insert((hero.clone(), slot.to_string()), e);
            }
        }
    }
    for (key, cur) in &TABLES.curated_skill_effects {
        let (hero, slot) = key.split_once('|').unwrap_or((key, ""));
        let k = (hero.to_string(), slot.to_string());
        let merged = effects.entry(k).or_default();
        for (ck, cv) in cur {
            merged.insert(ck.clone(), cv.clone());
        }
    }
    effects
}
