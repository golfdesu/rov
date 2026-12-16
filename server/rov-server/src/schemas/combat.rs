//! Combat lab models (`schemas_combat.py`).

use serde_json::{Map, Value, json};

use super::common::*;
use crate::model::*;

static ARCANA_COUNT: Ty = Ty::Int(int_c(true, Some(0), Some(30)));
static SKILL_LEVEL: Ty = Ty::Int(int_c(true, Some(0), Some(10)));
static SKILL_HITS: Ty = Ty::Int(int_c(true, Some(1), Some(50)));
static CHARGE: Ty = Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.0), lt: None, le: Some(1.0) });
static COMBO_SLOTS: Ty = list(&SHORT_STR, 16);

fn yes() -> Value {
    json!(true)
}

pub static COMBAT_BUILD: Model = Model {
    name: "CombatBuildRequest",
    fields: &[
        field("hero", Ty::Str(str_c(Some(1), Some(64)))),
        opt("level", Ty::Int(int_c(true, Some(1), Some(15))), one),
        opt("items", list(&SHORT_STR, 6), empty_list),
        opt("arcana", Ty::Dict { key: &SHORT_STR, val: &ARCANA_COUNT, max: Some(30) }, empty_obj)
            .doc("Tier 3 arcana name -> slot count"),
        opt("primary_faction", Ty::Opt(&SHORT_STR), null),
        opt("primary_enchantments", list(&SHORT_STR, 3), empty_list),
        opt("secondary_faction", Ty::Opt(&SHORT_STR), null),
        opt("secondary_enchantments", list(&SHORT_STR, 2), empty_list),
        opt("skill_levels", Ty::Dict { key: &SHORT_STR, val: &SKILL_LEVEL, max: Some(16) }, empty_obj)
            .doc("Override auto skill point allocation"),
        opt("skill_hits", Ty::Dict { key: &SHORT_STR, val: &SKILL_HITS, max: Some(16) }, empty_obj)
            .doc("Hits per cast for multi-hit skills"),
        opt("skill_charges", Ty::Dict { key: &SHORT_STR, val: &CHARGE, max: Some(16) }, empty_obj)
            .doc("Charge ratio (0.0 to 1.0) for charging skills"),
        opt("active_combo_slots", Ty::Opt(&COMBO_SLOTS), null).doc("Active skill slots included in combo/duel"),
        opt("enable_kiting", Ty::Bool, yes).doc("Whether ranged heroes kite melee opponents in 1v1 duels"),
        opt("enable_actives", Ty::Bool, yes).doc(
            "Whether active item effects (Rock Shield, Bow of Slaughter, etc.) trigger automatically in 1v1 duels",
        ),
    ],
    extra: Extra::Ignore,
    after: None,
};
static BUILD_TY: Ty = Ty::Model(&COMBAT_BUILD);

pub static COMBAT_STATS_REQ: Model = Model {
    name: "CombatStatsRequest",
    fields: &[
        field("build", Ty::Model(&COMBAT_BUILD)),
        opt("target", Ty::Opt(&BUILD_TY), null).doc("Optional target for skill damage"),
    ],
    extra: Extra::Ignore,
    after: None,
};

static COORD: Ty = Ty::Float(FloatC { finite: true, gt: None, ge: Some(-10000.0), lt: None, le: Some(10000.0) });
static POINT: Ty = Ty::Tuple(&[&COORD, &COORD]);
static RANGE: Ty = Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.5), lt: None, le: Some(20.0) });

fn abstract_wall() -> Value {
    json!("abstract_wall")
}
fn open() -> Value {
    json!("open")
}
fn open_terrain() -> Value {
    json!("open_terrain")
}
fn origin() -> Value {
    json!([0.0, 0.0])
}
fn two() -> Value {
    json!(2.0)
}
fn three_half() -> Value {
    json!(3.5)
}

fn normalize_bounds(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    for (lo, hi) in [("x_min", "x_max"), ("y_min", "y_max")] {
        if m[lo].as_f64() > m[hi].as_f64() {
            let (a, b) = (m[lo].clone(), m[hi].clone());
            m.insert(lo.into(), b);
            m.insert(hi.into(), a);
        }
    }
    Ok(())
}

pub static WALL: Model = Model {
    name: "WallSegmentSchema",
    fields: &[
        field("x_min", Ty::Float(FloatC { finite: true, gt: None, ge: Some(-10000.0), lt: None, le: Some(10000.0) })),
        field("y_min", Ty::Float(FloatC { finite: true, gt: None, ge: Some(-10000.0), lt: None, le: Some(10000.0) })),
        field("x_max", Ty::Float(FloatC { finite: true, gt: None, ge: Some(-10000.0), lt: None, le: Some(10000.0) })),
        field("y_max", Ty::Float(FloatC { finite: true, gt: None, ge: Some(-10000.0), lt: None, le: Some(10000.0) })),
        opt("label", Ty::Str(str_c(None, Some(64))), abstract_wall),
    ],
    extra: Extra::Ignore,
    after: Some(normalize_bounds),
};
static WALL_TY: Ty = Ty::Model(&WALL);
static DASH_VALUE: Ty = Ty::Dict { key: &ANY_KEY, val: &ANY, max: None };
static ANY_KEY: Ty = Ty::Str(str_c(None, None));

pub static SCENARIO: Model = Model {
    name: "CombatScenarioRequest",
    fields: &[
        opt("terrain_type", Ty::Str(str_c(None, Some(64))), open),
        opt("label", Ty::Str(str_c(None, Some(64))), open_terrain),
        opt("pos_a", Ty::Tuple(&[&COORD, &COORD]), origin),
        opt("pos_b", Ty::Tuple(&[&COORD, &COORD]), origin),
        opt("walls", list(&WALL_TY, 32), empty_list),
        opt("detour_waypoints", list(&POINT, 32), empty_list),
        opt("attack_range_a", Ty::Opt(&RANGE), null),
        opt("attack_range_b", Ty::Opt(&RANGE), null),
        opt(
            "normal_wall_thickness_limit",
            Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.0), lt: None, le: Some(20.0) }),
            two,
        ),
        opt(
            "thick_wall_thickness_limit",
            Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.0), lt: None, le: Some(20.0) }),
            three_half,
        ),
        opt("dash_overrides", Ty::Dict { key: &SHORT_STR, val: &DASH_VALUE, max: Some(16) }, empty_obj),
    ],
    extra: Extra::Ignore,
    after: None,
};
static SCENARIO_TY: Ty = Ty::Model(&SCENARIO);

pub static COMBAT_DUEL_REQ: Model = Model {
    name: "CombatDuelRequest",
    fields: &[
        field("a", Ty::Model(&COMBAT_BUILD)),
        field("b", Ty::Model(&COMBAT_BUILD)),
        opt("scenario", Ty::Opt(&SCENARIO_TY), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

static FLOAT: Ty = Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None });
static STR: Ty = Ty::Str(str_c(None, None));
static ANY_DICT: Ty = Ty::Dict { key: &ANY_KEY, val: &ANY, max: None };
static DICT_LIST: Ty = Ty::List { item: &ANY_DICT, min: None, max: None };
static FLOAT_DICT: Ty = Ty::Dict { key: &ANY_KEY, val: &FLOAT, max: None };

pub static CATALOG_RESP: Model = Model {
    name: "CombatCatalogResponse",
    fields: &[
        field("heroes", Ty::List { item: &ANY_DICT, min: None, max: None }),
        field("max_level", Ty::Int(int_c(false, None, None))),
        field("skills", Ty::Dict { key: &ANY_KEY, val: &DICT_LIST, max: None }),
        field("items", Ty::List { item: &ANY_DICT, min: None, max: None }),
        field("arcana", Ty::List { item: &ANY_DICT, min: None, max: None }),
        field("arcana_slots_per_color", Ty::Int(int_c(false, None, None))),
        field("factions", Ty::List { item: &STR, min: None, max: None }),
        field("enchantments", Ty::List { item: &ANY_DICT, min: None, max: None }),
    ],
    extra: Extra::Allow,
    after: None,
};

pub static STATS_RESP: Model = Model {
    name: "CombatStatsResponse",
    fields: &[
        field("hero", Ty::Str(str_c(None, None))),
        field("level", Ty::Int(int_c(false, None, None))),
        field("is_ranged", Ty::Bool),
        field("stats", Ty::Dict { key: &ANY_KEY, val: &FLOAT, max: None }),
        field("sources", Ty::Dict { key: &ANY_KEY, val: &FLOAT_DICT, max: None }),
        field("build_cost", Ty::Int(int_c(false, None, None))),
        opt("items_missing_price", Ty::List { item: &STR, min: None, max: None }, empty_list),
        opt("item_warnings", Ty::List { item: &STR, min: None, max: None }, empty_list),
        opt("enchantments_modeled", Ty::List { item: &STR, min: None, max: None }, empty_list),
        opt("enchantments_unmodeled", Ty::List { item: &STR, min: None, max: None }, empty_list),
        opt("skills", Ty::Opt(&DICT_LIST), null),
        opt("basic_attack", Ty::Opt(&FLOAT_DICT), null),
        opt("burst", Ty::Opt(&FLOAT), null),
        opt("procs", Ty::Opt(&DICT_LIST), null),
    ],
    extra: Extra::Allow,
    after: None,
};

pub static DUEL_RESP: Model = Model {
    name: "CombatDuelResponse",
    fields: &[
        field("a", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("b", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("simulation", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("assumptions", Ty::List { item: &STR, min: None, max: None }),
    ],
    extra: Extra::Allow,
    after: None,
};

pub static RUNE_RESP: Model = Model {
    name: "CombatRuneRecommendationResponse",
    fields: &[
        field("my_hero", Ty::Str(str_c(None, None))),
        field("enemy_hero", Ty::Str(str_c(None, None))),
        field("lane", Ty::Str(str_c(None, None))),
        field("level", Ty::Int(int_c(false, None, None))),
        field("standard_preset", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("recommended_preset", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("hp_advantage", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })),
        field("trade_verdict", Ty::Str(str_c(None, None))),
        field("detailed_runes", Ty::List { item: &ANY_DICT, min: None, max: None }),
    ],
    extra: Extra::Allow,
    after: None,
};

pub static BUILDS_SYNC: Model = Model {
    name: "CombatBuildsSyncSchema",
    fields: &[
        opt("a", Ty::Opt(&BUILD_TY), null),
        opt("b", Ty::Opt(&BUILD_TY), null),
        opt("enable_kiting", Ty::Bool, yes),
        opt("enable_actives", Ty::Bool, yes),
        opt("updatedAt", Ty::Int(int_c(false, Some(0), Some(MAX_EPOCH_MS))), zero),
    ],
    extra: Extra::Ignore,
    after: None,
};
