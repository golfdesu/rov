//! Ranked comfort pool and custom tier list models (`schemas.py`).

use serde_json::{Value, json};

use super::common::*;
use crate::model::*;

/// Comfort picks per lane in the Ranked Helper.
pub const RANKED_POOL_LANE_LIMIT: usize = 10;

static POOL_LANE: Ty = list(&HERO_STR, RANKED_POOL_LANE_LIMIT);

fn ds_lane() -> Value {
    json!("DS_Lane")
}
fn boost() -> Value {
    json!("boost")
}

pub static RANKED_POOL: Model = Model {
    name: "RankedPoolSyncSchema",
    fields: &[
        opt("position", Ty::StrLit(&["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"]), ds_lane),
        opt("mode", Ty::StrLit(&["off", "boost", "only"]), boost),
        opt("lanes", Ty::Dict { key: &LANE_KEY, val: &POOL_LANE, max: None }, empty_obj),
        opt("updated_at", Ty::Int(int_c(true, Some(0), Some(MAX_EPOCH_MS))), zero),
        // Version the client last loaded; required once a pool exists (stale writes get 409).
        opt("base_updated_at", Ty::Opt(&STRICT_EPOCH_MS), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

fn slate() -> Value {
    json!("slate")
}
fn tier_title() -> Value {
    json!("RoV Tier List")
}

pub static TIER_ROW: Model = Model {
    name: "CustomTierRowSchema",
    fields: &[
        field("id", Ty::Str(str_c(Some(1), Some(64)))),
        opt("label", Ty::Str(str_c(None, Some(12))), empty_str),
        opt("color", Ty::StrLit(&["gold", "amber", "sky", "emerald", "violet", "rose", "slate"]), slate),
        opt("heroes", list(&HERO_STR, 130), empty_list),
    ],
    extra: Extra::Ignore,
    after: None,
};
static TIER_ROW_TY: Ty = Ty::Model(&TIER_ROW);

pub static TIER_LIST: Model = Model {
    name: "CustomTierListSchema",
    fields: &[
        field("id", Ty::Str(str_c(Some(1), Some(64)))),
        opt("title", Ty::Str(str_c(None, Some(60))), tier_title),
        opt("subtitle", Ty::Str(str_c(None, Some(80))), empty_str),
        opt("rows", Ty::List { item: &TIER_ROW_TY, min: Some(1), max: Some(12) }, empty_list),
        opt("updatedAt", Ty::Int(int_c(true, Some(0), Some(MAX_EPOCH_MS))), zero),
    ],
    extra: Extra::Ignore,
    after: None,
};
static TIER_LIST_TY: Ty = Ty::Model(&TIER_LIST);

macro_rules! tier_lists_fields {
    ($($extra:expr),*) => {
        [
            opt("lists", list(&TIER_LIST_TY, 30), empty_list),
            opt("activeId", Ty::Str(str_c(None, Some(64))), empty_str),
            opt("updatedAt", Ty::Int(int_c(true, Some(0), Some(MAX_EPOCH_MS))), zero),
            $($extra),*
        ]
    };
}

pub static TIER_LISTS: Model =
    Model { name: "TierListsSyncSchema", fields: &tier_lists_fields!(), extra: Extra::Ignore, after: None };

pub static TIER_LISTS_SAVE: Model = Model {
    name: "TierListsSaveRequest",
    fields: &tier_lists_fields!(opt("baseUpdatedAt", Ty::Opt(&STRICT_EPOCH_MS), null)),
    extra: Extra::Ignore,
    after: None,
};
