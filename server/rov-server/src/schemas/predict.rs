//! Draft prediction, Ranked Helper, game plan and saved-game lane request models (`schemas.py`,
//! `schemas_game_plan.py`).

use std::collections::BTreeSet;

use serde_json::{Map, Value, json};

use super::common::*;
use crate::model::*;

fn keys(v: &Value) -> Vec<String> {
    strs(v).iter().map(|s| canon_hero_key(s)).collect()
}

fn py_list(set: &BTreeSet<String>) -> String {
    let items: Vec<String> = set.iter().map(|s| format!("'{s}'")).collect();
    format!("[{}]", items.join(", "))
}

/// Python's `repr` of a str (enough for hero names: single quotes unless the text holds one).
fn py_repr(s: &str) -> String {
    if s.contains('\'') && !s.contains('"') {
        format!("\"{s}\"")
    } else {
        format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
    }
}

fn distinct(m: &Map<String, Value>, field: &str) -> Result<BTreeSet<String>, String> {
    let mut seen = BTreeSet::new();
    for raw in strs(&m[field]) {
        let key = canon_hero_key(&raw);
        if key.is_empty() {
            return Err(format!("Empty hero name in {field}"));
        }
        if !seen.insert(key) {
            return Err(format!("Duplicate hero {} in {field}", py_repr(&raw)));
        }
    }
    Ok(seen)
}

fn draft_checks(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    let ap = distinct(m, "ally_picks")?;
    let ep = distinct(m, "enemy_picks")?;
    let ab = distinct(m, "ally_bans")?;
    let eb = distinct(m, "enemy_bans")?;
    for f in ["global_bans", "blue_global_bans", "red_global_bans", "series_winning_heroes"] {
        distinct(m, f)?;
    }
    let both: BTreeSet<String> = ap.intersection(&ep).cloned().collect();
    if !both.is_empty() {
        return Err(format!("Overlapping heroes between ally_picks and enemy_picks: {}", py_list(&both)));
    }
    let both: BTreeSet<String> = ab.intersection(&eb).cloned().collect();
    if !both.is_empty() {
        return Err(format!("Overlapping heroes between ally_bans and enemy_bans: {}", py_list(&both)));
    }
    let picked: BTreeSet<String> = ap.union(&ep).cloned().collect();
    let banned: BTreeSet<String> = ab.union(&eb).cloned().collect();
    let both: BTreeSet<String> = picked.intersection(&banned).cloned().collect();
    if !both.is_empty() {
        return Err(format!("Heroes cannot be both picked and banned: {}", py_list(&both)));
    }
    Ok(())
}

fn pick() -> Value {
    json!("pick")
}
fn blue() -> Value {
    json!("blue")
}
fn five() -> Value {
    json!(5)
}
fn six() -> Value {
    json!(6)
}
fn global() -> Value {
    json!("GLOBAL")
}
fn boost() -> Value {
    json!("boost")
}
fn th() -> Value {
    json!("th")
}

static POOL_LIST: Ty = list(&HERO_STR, 130);
static POOL_MODE: Ty = Ty::StrLit(&["off", "low", "high"]);

pub static DRAFT_STATE_REQ: Model = Model {
    name: "DraftStateRequest",
    fields: &[
        opt("mode", Ty::StrLit(&["pick", "ban"]), pick).doc("Current draft action type: 'pick' or 'ban'"),
        opt("side", Ty::StrLit(&["blue", "red"]), blue).doc("Acting team side: 'blue' or 'red'"),
        opt("phase", Ty::Int(int_c(false, Some(1), Some(2))), one).doc("Draft phase: 1 (first ban/pick phase) or 2 (second ban/pick phase)"),
        opt("ally_picks", list(&HERO_STR, 5), empty_list).doc("Heroes already picked by the acting team (0 to 4 heroes if mode='pick', up to 5 if mode='ban')"),
        opt("enemy_picks", list(&HERO_STR, 5), empty_list).doc("Heroes already picked by the opposing team (0 to 5 heroes)"),
        opt("ally_bans", list(&HERO_STR, 4), empty_list).doc("Heroes already banned by the acting team (0 to 4 heroes)"),
        opt("enemy_bans", list(&HERO_STR, 4), empty_list).doc("Heroes already banned by the opposing team (0 to 4 heroes)"),
        opt("global_bans", list(&HERO_STR, 60), empty_list).doc("Heroes unavailable due to Global Ban Pick rule from previous games in the series"),
        opt("blue_global_bans", list(&HERO_STR, 35), empty_list).doc("Heroes unavailable specifically for Blue team due to being used in previous games"),
        opt("red_global_bans", list(&HERO_STR, 35), empty_list).doc("Heroes unavailable specifically for Red team due to being used in previous games"),
        opt("top_k", Ty::Int(int_c(false, Some(1), Some(60))), five).doc("Number of top hero recommendations to return"),
        opt("league", Ty::StrLit(&["RPL", "AOG", "GCS", "INTL", "APL", "AIC", "GLOBAL"]), global).doc("Target regional pro league meta conditioning: 'RPL' (TH), 'AOG' (VN), 'GCS' (TW), 'INTL'/'APL'/'AIC' (international), or 'GLOBAL' (performance-adjusted global blend)"),
        opt("series_winning_heroes", list(&HERO_STR, 35), empty_list).doc("Heroes that won previous games in the current series and remain available for steal-pick or target-ban adaptation"),
        opt("ally_pick_lanes", Ty::Dict { key: &HERO_STR, val: &LANE_KEY, max: Some(5) }, empty_obj).doc("Optional manual lane overrides for acting team's picked heroes"),
        opt("enemy_pick_lanes", Ty::Dict { key: &HERO_STR, val: &LANE_KEY, max: Some(5) }, empty_obj).doc("Optional manual lane overrides for opposing team's picked heroes"),
        opt("ally_pool", list(&HERO_STR, 130), empty_list).doc("Optional acting team's Hero Pool for pick prioritization or strict pool filtering"),
        opt("enemy_pool", list(&HERO_STR, 130), empty_list).doc("Optional opponent's Hero Pool for target-ban prioritization"),
        opt("pool_only", Ty::Bool, f_false).doc("When true with available ally_pool (pick) or enemy_pool (ban) heroes, restrict recommendations strictly to that pool"),
        opt("pool_mode", Ty::Opt(&POOL_MODE), null).doc("Hero Pool influence mode: 'off' (pure meta), 'low' (mixture prior boost), 'high' (strict pool filter in pick/ban modes)"),
        opt("ally_pool_lanes", Ty::Dict { key: &LANE_KEY, val: &POOL_LIST, max: None }, empty_obj).doc("Optional acting team's 5-lane Hero Pool mapping so flex picks match the team's assigned lanes"),
        opt("enemy_pool_lanes", Ty::Dict { key: &LANE_KEY, val: &POOL_LIST, max: None }, empty_obj).doc("Optional opponent's 5-lane Hero Pool mapping; only used for the lanes shown on their picks"),
    ],
    extra: Extra::Ignore,
    after: Some(draft_checks),
};

fn ranked_checks(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    for f in ["enemy_picks", "ally_picks", "excluded_heroes", "pool_heroes"] {
        let k = keys(&m[f]);
        let set: BTreeSet<&String> = k.iter().collect();
        if set.contains(&String::new()) || set.len() != k.len() {
            return Err("Each Ranked hero list must contain distinct, non-empty names".into());
        }
    }
    let enemy: BTreeSet<String> = keys(&m["enemy_picks"]).into_iter().collect();
    let ally: BTreeSet<String> = keys(&m["ally_picks"]).into_iter().collect();
    if enemy.intersection(&ally).next().is_some() {
        return Err("A hero cannot be picked by both teams".into());
    }
    for (label, team, field) in [("Enemy", &enemy, "enemy_pick_lanes"), ("Ally", &ally, "ally_pick_lanes")] {
        let lanes = m[field].as_object().cloned().unwrap_or_default();
        let heroes: BTreeSet<String> = lanes.keys().map(|k| canon_hero_key(k)).collect();
        if heroes.len() != lanes.len() || !heroes.is_subset(team) {
            return Err(format!("{label} lane assignments must refer to distinct picked heroes"));
        }
        let values: BTreeSet<String> = lanes.values().map(|v| v.as_str().unwrap_or("").to_string()).collect();
        if values.len() != lanes.len() {
            return Err(format!("Each {} lane can hold only one hero", label.to_lowercase()));
        }
    }
    Ok(())
}

pub static RANKED_REQ: Model = Model {
    name: "RankedPredictRequest",
    fields: &[
        field("position", Ty::StrLit(&["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"])),
        opt("enemy_picks", list(&HERO_STR, 5), empty_list),
        opt("enemy_pick_lanes", Ty::Dict { key: &HERO_STR, val: &LANE_KEY, max: Some(5) }, empty_obj),
        opt("ally_picks", list(&HERO_STR, 4), empty_list),
        opt("ally_pick_lanes", Ty::Dict { key: &HERO_STR, val: &LANE_KEY, max: Some(4) }, empty_obj),
        opt("excluded_heroes", list(&HERO_STR, 40), empty_list),
        opt("pool_heroes", list(&HERO_STR, 60), empty_list),
        opt("pool_mode", Ty::StrLit(&["off", "boost", "only"]), boost),
        opt("top_k", Ty::Int(int_c(true, Some(3), Some(12))), six),
    ],
    extra: Extra::Ignore,
    after: Some(ranked_checks),
};

pub static GAME_PLAN_REQ: Model = Model {
    name: "GamePlanRequest",
    fields: &[
        field("blue_picks", Ty::List { item: &HERO_STR, min: Some(5), max: Some(5) }),
        field("red_picks", Ty::List { item: &HERO_STR, min: Some(5), max: Some(5) }),
        opt("blue_bans", list(&HERO_STR, 4), empty_list),
        opt("red_bans", list(&HERO_STR, 4), empty_list),
        opt("pick_lanes", Ty::After(&PICK_LANES_DICT, check_pick_lanes), empty_obj),
        opt("perspective", Ty::StrLit(&["blue", "red"]), blue),
        opt("lang", Ty::StrLit(&["th", "en"]), th),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_LANES_ITEM: Model = Model {
    name: "GameLanesItem",
    fields: &[
        opt("blue_picks", list(&SHORT_STR, 5), empty_list),
        opt("red_picks", list(&SHORT_STR, 5), empty_list),
        opt("pick_lanes", Ty::After(&PICK_LANES_DICT, check_pick_lanes), empty_obj),
    ],
    extra: Extra::Ignore,
    after: None,
};
static GAME_LANES_ITEM_TY: Ty = Ty::Model(&GAME_LANES_ITEM);

pub static GAME_LANES_REQ: Model = Model {
    name: "GameLanesRequest",
    fields: &[field("games", Ty::List { item: &GAME_LANES_ITEM_TY, min: Some(1), max: Some(200) })],
    extra: Extra::Ignore,
    after: None,
};

fn replay_review_checks(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    let bp = distinct(m, "blue_picks")?;
    let rp = distinct(m, "red_picks")?;
    let bb = distinct(m, "blue_bans")?;
    let rb = distinct(m, "red_bans")?;
    for f in ["global_bans", "blue_global_bans", "red_global_bans"] {
        distinct(m, f)?;
    }
    let both: BTreeSet<String> = bp.intersection(&rp).cloned().collect();
    if !both.is_empty() {
        return Err(format!("Overlapping heroes between blue_picks and red_picks: {}", py_list(&both)));
    }
    let both: BTreeSet<String> = bb.intersection(&rb).cloned().collect();
    if !both.is_empty() {
        return Err(format!("Overlapping heroes between blue_bans and red_bans: {}", py_list(&both)));
    }
    let picked: BTreeSet<String> = bp.union(&rp).cloned().collect();
    let banned: BTreeSet<String> = bb.union(&rb).cloned().collect();
    let both: BTreeSet<String> = picked.intersection(&banned).cloned().collect();
    if !both.is_empty() {
        return Err(format!("Heroes cannot be both picked and banned: {}", py_list(&both)));
    }
    Ok(())
}

pub static REPLAY_REVIEW_REQ: Model = Model {
    name: "ReplayReviewRequest",
    fields: &[
        opt("blue_bans", list(&HERO_STR, 4), empty_list),
        opt("red_bans", list(&HERO_STR, 4), empty_list),
        opt("blue_picks", list(&HERO_STR, 5), empty_list),
        opt("red_picks", list(&HERO_STR, 5), empty_list),
        opt("global_bans", list(&HERO_STR, 60), empty_list),
        opt("blue_global_bans", list(&HERO_STR, 35), empty_list),
        opt("red_global_bans", list(&HERO_STR, 35), empty_list),
        opt("league", Ty::StrLit(&["RPL", "AOG", "GCS", "INTL", "APL", "AIC", "GLOBAL"]), global),
    ],
    extra: Extra::Ignore,
    after: Some(replay_review_checks),
};
