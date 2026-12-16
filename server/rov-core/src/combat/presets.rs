//! Hero build presets: loading, lane selection, composition and stage-budget items (port of
//! `src/backend/combat_presets.py`, used by the offline matchup tools).
//!
//! Presets come from an owner-provided catalog such as `data/hero_meta_builds.json` (optional and gitignored).
//! When a lane has no complete preset, lane-matched AIC runes and enchantments are combined with a complete
//! 6-item build from another lane, and the result is marked `composed`.

use std::path::Path;

use indexmap::IndexMap;
use serde_json::{Map, Value, json};

use super::Build;

/// Gold budgets for early and mid stages when no observed purchase list exists.
pub const STAGE_GOLD_BUDGETS: [(&str, i64); 2] = [("lv4", 1600), ("lv10", 5200)];

/// Tier-1 component used when only boots fit under the Lv.4 budget.
const STARTER_ITEM_BY_CATEGORY: [(&str, &str); 5] = [
    ("Attack", "Short Sword"),
    ("Magic", "Spell Tome"),
    ("Defense", "Light Armor"),
    ("Jungle", "Kukri"),
    ("Support", "Earth Gem"),
];

pub type Preset = Map<String, Value>;
pub type PresetsByHero = IndexMap<String, Vec<Preset>>;

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
    }
}

/// `a or b`: the first truthy value, else the last.
fn or<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    if truthy(a) { a } else { b }
}

fn py_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn str_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter(|x| truthy(Some(x))).map(py_str).collect()).unwrap_or_default()
}

/// Display or canonical lane label -> canonical lane key ("DS Lane" -> DS_Lane, "support" -> Roam).
pub fn normalize_lane_key(lane: Option<&str>) -> String {
    let raw = lane.unwrap_or("").trim();
    if raw.is_empty() {
        return String::new();
    }
    match raw.to_lowercase().as_str() {
        "ds lane" | "ds_lane" => "DS_Lane".into(),
        "dragon lane" | "dragon_lane" => "Dragon_Lane".into(),
        "jungle" => "Jungle".into(),
        "mid" => "Mid".into(),
        "roam" | "support" => "Roam".into(),
        _ => raw.replace(' ', "_"),
    }
}

fn lane_of(set: &Preset) -> String {
    normalize_lane_key(set.get("lane").and_then(Value::as_str))
}

/// Presets by hero from a local JSON file; an empty map when the file is missing or malformed.
pub fn load_hero_meta_builds(path: &Path) -> PresetsByHero {
    let Ok(text) = std::fs::read_to_string(path) else { return IndexMap::new() };
    let Ok(raw) = serde_json::from_str::<Value>(&text) else { return IndexMap::new() };
    let Some(heroes) = raw.get("heroes").and_then(Value::as_object) else { return IndexMap::new() };
    let sets_of = |list: &Vec<Value>| list.iter().filter_map(|s| s.as_object().cloned()).collect::<Vec<_>>();
    heroes
        .iter()
        .filter_map(|(hero, entry)| match entry {
            Value::Object(o) => o.get("sets").and_then(Value::as_array).map(|l| (hero.clone(), sets_of(l))),
            Value::Array(l) => Some((hero.clone(), sets_of(l))),
            _ => None,
        })
        .collect()
}

fn preferred(sets: &[&Preset]) -> Preset {
    (*sets.iter().find(|s| truthy(s.get("is_default"))).unwrap_or(&sets[0])).clone()
}

fn has_rune_setup(set: &Preset) -> bool {
    truthy(set.get("arcana")) || truthy(set.get("primary_enchantments")) || truthy(set.get("secondary_enchantments"))
}

fn item_count(set: &Preset) -> usize {
    set.get("items").and_then(Value::as_array).map_or(0, |a| a.iter().filter(|x| truthy(Some(x))).count())
}

fn source(set: &Preset, fallback: &str) -> (String, String) {
    let id = [set.get("id"), set.get("name")]
        .into_iter()
        .find(|v| truthy(*v))
        .flatten()
        .map_or(fallback.to_string(), py_str);
    let name = if truthy(set.get("name")) { py_str(&set["name"]) } else { id.clone() };
    (id, name)
}

fn with_sources(mut chosen: Preset, hero: &str, target_lane: &str, build_source: &str) -> Preset {
    let (id, name) = source(&chosen, "preset");
    let preset_lane = lane_of(&chosen);
    for (k, v) in [
        ("hero", json!(hero)),
        ("target_lane", json!(target_lane)),
        ("preset_lane", json!(preset_lane)),
        ("build_source", json!(build_source)),
        ("item_source_id", json!(id)),
        ("item_source_name", json!(name)),
        ("rune_source_id", json!(id)),
        ("rune_source_name", json!(name)),
    ] {
        chosen.insert(k.into(), v);
    }
    chosen
}

/// The best preset for (hero, lane): a complete set for the lane, else lane runes plus another lane's items,
/// else a complete set from another lane.
pub fn select_hero_preset(hero: &str, lane: &str, presets: &PresetsByHero) -> Option<Preset> {
    let sets = presets.get(hero).filter(|s| !s.is_empty())?;
    let target = normalize_lane_key(Some(lane));
    let complete: Vec<&Preset> = sets.iter().filter(|s| item_count(s) >= 6).collect();
    let rune_only: Vec<&Preset> = sets.iter().filter(|s| item_count(s) == 0 && has_rune_setup(s)).collect();

    let matching: Vec<&Preset> = complete.iter().copied().filter(|s| lane_of(s) == target).collect();
    if !matching.is_empty() {
        return Some(with_sources(preferred(&matching), hero, &target, "complete"));
    }
    let matching_rune: Vec<&Preset> = rune_only.iter().copied().filter(|s| lane_of(s) == target).collect();
    if !matching_rune.is_empty() && !complete.is_empty() {
        let (runes, items) = (preferred(&matching_rune), preferred(&complete));
        let (item_id, item_name) = source(&items, "item_preset");
        let (rune_id, rune_name) = source(&runes, "rune_preset");
        let pick = |k: &str| or(runes.get(k), items.get(k)).cloned().unwrap_or(Value::Null);
        let list = |set: &Preset, k: &str| set.get(k).filter(|v| truthy(Some(v))).cloned().unwrap_or(json!([]));
        let mut out = Map::new();
        for (k, v) in [
            ("id", json!(format!("composed:{rune_id}+{item_id}"))),
            ("name", json!(format!("{rune_name} + {item_name}"))),
            ("hero", json!(hero)),
            ("lane", json!(target)),
            ("target_lane", json!(target)),
            ("preset_lane", json!(lane_of(&runes))),
            ("item_preset_lane", json!(lane_of(&items))),
            ("items", list(&items, "items")),
            ("arcana", runes.get("arcana").filter(|v| truthy(Some(v))).cloned().unwrap_or(json!({}))),
            ("primary_faction", runes.get("primary_faction").cloned().unwrap_or(Value::Null)),
            ("primary_enchantments", list(&runes, "primary_enchantments")),
            ("secondary_faction", runes.get("secondary_faction").cloned().unwrap_or(Value::Null)),
            ("secondary_enchantments", list(&runes, "secondary_enchantments")),
            ("stage_items", pick("stage_items")),
            ("items_lv4", pick("items_lv4")),
            ("items_lv10", pick("items_lv10")),
            ("build_source", json!("composed")),
            ("item_source_id", json!(item_id)),
            ("item_source_name", json!(item_name)),
            ("rune_source_id", json!(rune_id)),
            ("rune_source_name", json!(rune_name)),
        ] {
            out.insert(k.into(), v);
        }
        return Some(out);
    }
    if !complete.is_empty() {
        return Some(with_sources(preferred(&complete), hero, &target, "complete_fallback_lane"));
    }
    None
}

fn item_price(name: &str, items: &IndexMap<String, Value>) -> i64 {
    match items.get(name).and_then(|i| i.get("price")) {
        Some(Value::Number(n)) => n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0) as i64),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

fn is_boot(name: &str, items: &IndexMap<String, Value>) -> bool {
    if items.get(name).and_then(|i| i.get("category")).and_then(Value::as_str) == Some("Movement") {
        return true;
    }
    let lower = name.to_lowercase();
    lower.contains("boots") || lower.contains("greaves") || lower.contains("kicks")
}

/// Items for a stage (lv4, lv10, lv15) with where they came from ("observed", "estimated_budget",
/// "full_preset") and their gold cost.
pub fn derive_stage_items(preset: &Preset, stage: &str, items: &IndexMap<String, Value>) -> (Vec<String>, String, i64) {
    let full = str_list(preset.get("items"));
    let cost = |list: &[String]| list.iter().map(|x| item_price(x, items)).sum::<i64>();
    let Some(&(_, budget)) = STAGE_GOLD_BUDGETS.iter().find(|(s, _)| *s == stage) else {
        let chosen: Vec<String> = full.into_iter().take(6).collect();
        let spent = cost(&chosen);
        return (chosen, "full_preset".into(), spent);
    };

    let key = format!("items_{stage}");
    let observed = match preset.get(&key) {
        Some(v) if !v.is_null() => Some(v),
        _ => preset.get("stage_items").and_then(Value::as_object).and_then(|s| s.get(stage)),
    };
    if let Some(list) = observed.and_then(Value::as_array).filter(|l| !l.is_empty()) {
        let chosen: Vec<String> = list.iter().filter(|x| truthy(Some(x))).map(py_str).collect();
        let spent = cost(&chosen);
        return (chosen, "observed".into(), spent);
    }

    let max_items = if stage == "lv4" { 2 } else { 3 };
    let (boots, core): (Vec<&String>, Vec<&String>) = full.iter().partition(|x| is_boot(x, items));
    let mut selected: Vec<String> = Vec::new();
    let mut spent = 0;
    // Boots first, then core items in preset order, under the gold budget.
    for candidate in boots.iter().take(1).chain(core.iter()) {
        if selected.len() >= max_items {
            break;
        }
        let price = item_price(candidate, items);
        if price > 0 && spent + price <= budget {
            selected.push((*candidate).clone());
            spent += price;
        }
    }
    // If Lv.4 only afforded boots, add the Tier-1 component of the first core item's category.
    if stage == "lv4" && selected.len() < 2 && !core.is_empty() {
        let category = items.get(core[0].as_str()).and_then(|i| i.get("category")).filter(|c| truthy(Some(c)));
        let category = category.map_or("Attack".to_string(), py_str);
        let starter =
            STARTER_ITEM_BY_CATEGORY.iter().find(|(c, _)| *c == category).map_or("Short Sword", |(_, item)| item);
        if items.contains_key(starter) && !selected.iter().any(|s| s == starter) {
            let price = item_price(starter, items);
            if spent + price <= budget {
                selected.push(starter.to_string());
                spent += price;
            }
        }
    }
    if selected.is_empty() && !full.is_empty() {
        let key = |x: &String| match item_price(x, items) {
            0 => 99999,
            p => p,
        };
        let cheapest = full.iter().fold(&full[0], |best, x| if key(x) < key(best) { x } else { best });
        spent = item_price(cheapest, items);
        selected = vec![cheapest.clone()];
    }
    (selected, "estimated_budget".into(), spent)
}

/// A Build for the stage plus where its parts came from. `custom_items` replaces the stage items but keeps the
/// preset's runes.
pub fn preset_to_build(
    hero: &str,
    preset: &Preset,
    stage: &str,
    items: &IndexMap<String, Value>,
    custom_items: Option<&[String]>,
) -> (Build, Map<String, Value>) {
    let level = match stage {
        "lv4" => 4,
        "lv10" => 10,
        _ => 15,
    };
    let (chosen, stage_source, cost) = match custom_items {
        Some(list) => (list.to_vec(), "custom_override".to_string(), list.iter().map(|x| item_price(x, items)).sum()),
        None => derive_stage_items(preset, stage, items),
    };
    let text = |k: &str| preset.get(k).filter(|v| truthy(Some(v))).map(py_str);
    let mut build = Build::new(hero, level);
    build.items = chosen;
    build.arcana = preset
        .get("arcana")
        .and_then(Value::as_object)
        .map(|m| m.iter().filter_map(|(k, v)| v.as_i64().map(|n| (k.clone(), n))).collect())
        .unwrap_or_default();
    build.primary_faction = text("primary_faction");
    build.primary_enchantments = str_list(preset.get("primary_enchantments"));
    build.secondary_faction = text("secondary_faction");
    build.secondary_enchantments = str_list(preset.get("secondary_enchantments"));
    let get = |k: &str| preset.get(k).cloned().unwrap_or(Value::Null);
    let preset_lane =
        text("preset_lane").unwrap_or_else(|| normalize_lane_key(preset.get("lane").and_then(Value::as_str)));
    let mut provenance = Map::new();
    for (k, v) in [
        ("build_source", json!(text("build_source").unwrap_or_else(|| "preset".into()))),
        ("stage_items_source", json!(stage_source)),
        ("item_source_id", get("item_source_id")),
        ("item_source_name", get("item_source_name")),
        ("rune_source_id", get("rune_source_id")),
        ("rune_source_name", get("rune_source_name")),
        ("preset_lane", json!(preset_lane)),
        ("estimated_cost", json!(cost)),
    ] {
        provenance.insert(k.into(), v);
    }
    (build, provenance)
}
