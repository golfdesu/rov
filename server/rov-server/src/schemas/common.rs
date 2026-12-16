//! Field types shared by the models (`schemas_common.py`).

use serde_json::Value;

use crate::model::{FloatC, IntC, StrC, Ty};

pub const MAX_EPOCH_MS: i64 = 32_503_680_000_000;
pub const SQLITE_MAX_INT: i64 = i64::MAX;

pub const fn str_c(min: Option<usize>, max: Option<usize>) -> StrC {
    StrC { min, max, pattern: None, strip: false }
}

pub const fn int_c(strict: bool, ge: Option<i64>, le: Option<i64>) -> IntC {
    IntC { strict, gt: None, ge, lt: None, le }
}

/// `HeroStr`: 1 to 64 characters.
pub static HERO_STR: Ty = Ty::Str(str_c(Some(1), Some(64)));
/// `ShortStr`: at most 64 characters.
pub static SHORT_STR: Ty = Ty::Str(str_c(None, Some(64)));
/// `FinitePct`: a finite float from 0 to 100.
pub static FINITE_PCT: Ty = Ty::Float(FloatC { finite: true, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) });
pub static OPT_FINITE_PCT: Ty = Ty::Opt(&FINITE_PCT);
pub static LANE_KEY: Ty = Ty::StrLit(&["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"]);
pub static EPOCH_MS: Ty = Ty::Int(int_c(false, Some(0), Some(MAX_EPOCH_MS)));
pub static STRICT_EPOCH_MS: Ty = Ty::Int(int_c(true, Some(0), Some(MAX_EPOCH_MS)));
pub static OPT_STRICT_EPOCH_MS: Ty = Ty::Opt(&STRICT_EPOCH_MS);
pub static BOOL: Ty = Ty::Bool;
pub static ANY: Ty = Ty::Any;

pub static PICK_LANES_DICT: Ty = Ty::Dict { key: &HERO_STR, val: &LANE_KEY, max: Some(10) };
/// `PickLaneAssignments`: hero to lane, at most 10, no blank hero names.
pub static PICK_LANES: Ty = Ty::After(&PICK_LANES_DICT, check_pick_lanes);

pub fn check_pick_lanes(v: Value) -> Result<Value, String> {
    if v.as_object().is_some_and(|m| m.keys().any(|k| k.trim().is_empty())) {
        Err("Empty hero name in pickLanes".into())
    } else {
        Ok(v)
    }
}
pub static OPT_PICK_LANES: Ty = Ty::Opt(&PICK_LANES);

pub const fn list(item: &'static Ty, max: usize) -> Ty {
    Ty::List { item, min: None, max: Some(max) }
}

const HERO_ALIASES: [(&str, &str); 23] = [
    ("riktor", "riktor"),
    ("richter", "riktor"),
    ("mortos", "mortos"),
    ("arthur", "mortos"),
    ("celica", "celica"),
    ("brunhilda", "celica"),
    ("diaochan", "diaochan"),
    ("batman", "kaine"),
    ("joker", "stuart"),
    ("thejoker", "stuart"),
    ("payna", "helen"),
    ("peura", "helen"),
    ("kilgrooth", "kilgroth"),
    ("flowborn", "flowbornmarksman"),
    ("flowbornmm", "flowbornmarksman"),
    ("flowbornarcher", "flowbornmarksman"),
    ("doria", "dolia"),
    ("jinna", "jinnar"),
    ("illumia", "ilumia"),
    ("wiro", "wiro"),
    ("wirosableng", "wiro"),
    ("mingshiyin", "ming"),
    ("sikongzhen", "boltbaron"),
];

/// `_canon_hero_key`: lowercase letters and digits only, with the schema aliases applied.
pub fn canon_hero_key(name: &str) -> String {
    let cleaned: String =
        name.trim().to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect();
    HERO_ALIASES.iter().find(|(k, _)| *k == cleaned).map_or(cleaned, |(_, v)| v.to_string())
}

pub fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}
