//! Ranked comfort pool and custom tier list sync schemas.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::common::*;
use crate::extract::{Validate, ValidationErrors, de_bounded_vec};

pub use rov_db::RANKED_POOL_LANE_LIMIT;

fn default_ds_lane() -> String {
    "DS_Lane".into()
}
fn default_boost() -> String {
    "boost".into()
}
fn default_slate() -> String {
    "slate".into()
}
fn default_tier_title() -> String {
    "RoV Tier List".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RankedPoolSyncSchema {
    #[serde(default = "default_ds_lane")]
    #[schema(value_type = LaneKey, inline)]
    pub position: String,
    #[serde(default = "default_boost")]
    #[schema(value_type = RankedPoolMode, inline)]
    pub mode: String,
    #[serde(default)]
    pub lanes: IndexMap<String, Vec<String>>,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub base_updated_at: Option<i64>,
}

impl Default for RankedPoolSyncSchema {
    fn default() -> Self {
        Self {
            position: default_ds_lane(),
            mode: default_boost(),
            lanes: IndexMap::new(),
            updated_at: 0,
            base_updated_at: None,
        }
    }
}

impl Validate for RankedPoolSyncSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !rov_core::predictor::tables::LANE_KEYS.contains(&self.position.as_str()) {
            errs.push("literal_error", &["body", "position"], "Invalid lane key");
        }
        if !RANKED_POOL_MODES.contains(&self.mode.as_str()) {
            errs.push("literal_error", &["body", "mode"], "mode must be 'off', 'boost', or 'only'");
        }
        for (lane, heroes) in &self.lanes {
            if !rov_core::predictor::tables::LANE_KEYS.contains(&lane.as_str()) {
                errs.push("literal_error", &["body", "lanes"], format!("Invalid lane '{lane}'"));
                break;
            }
            errs.check_str_list("lanes", heroes, None, Some(RANKED_POOL_LANE_LIMIT), Some(1), Some(64));
        }
        errs.check_i64("updated_at", self.updated_at, None, Some(0), Some(MAX_EPOCH_MS));
        if let Some(base) = self.base_updated_at {
            errs.check_i64("base_updated_at", base, None, Some(0), Some(MAX_EPOCH_MS));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CustomTierRowSchema {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default = "default_slate")]
    #[schema(value_type = TierColor, inline)]
    pub color: String,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 130>")]
    pub heroes: Vec<String>,
}

impl Validate for CustomTierRowSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("id", &self.id, Some(1), Some(64), None);
        errs.check_str("label", &self.label, None, Some(12), None);
        if !TIER_COLORS.contains(&self.color.as_str()) {
            errs.push("literal_error", &["body", "color"], "Invalid tier color");
        }
        errs.check_str_list("heroes", &self.heroes, None, Some(130), Some(1), Some(64));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct CustomTierListSchema {
    pub id: String,
    #[serde(default = "default_tier_title")]
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, CustomTierRowSchema, 12>")]
    #[schema(min_items = 1, max_items = 12)]
    pub rows: Vec<CustomTierRowSchema>,
    #[serde(default)]
    pub updatedAt: i64,
}

impl Validate for CustomTierListSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("id", &self.id, Some(1), Some(64), None);
        errs.check_str("title", &self.title, None, Some(60), None);
        errs.check_str("subtitle", &self.subtitle, None, Some(80), None);
        if self.rows.is_empty() || self.rows.len() > 12 {
            errs.push("value_error", &["body", "rows"], "Tier list must have between 1 and 12 rows");
        }
        for row in &mut self.rows {
            if let Err(e) = row.validate() {
                errs.merge_prefix("rows", e);
                break;
            }
        }
        errs.check_i64("updatedAt", self.updatedAt, None, Some(0), Some(MAX_EPOCH_MS));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct TierListsSyncSchema {
    #[serde(default, deserialize_with = "de_bounded_vec::<_, CustomTierListSchema, 30>")]
    pub lists: Vec<CustomTierListSchema>,
    #[serde(default)]
    pub activeId: String,
    #[serde(default)]
    pub updatedAt: i64,
}

impl Validate for TierListsSyncSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("activeId", &self.activeId, None, Some(64), None);
        errs.check_i64("updatedAt", self.updatedAt, None, Some(0), Some(MAX_EPOCH_MS));
        for list in &mut self.lists {
            if let Err(e) = list.validate() {
                errs.merge_prefix("lists", e);
                break;
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct TierListsSaveRequest {
    #[serde(default, deserialize_with = "de_bounded_vec::<_, CustomTierListSchema, 30>")]
    #[schema(max_items = 30)]
    pub lists: Vec<CustomTierListSchema>,
    #[serde(default)]
    pub activeId: String,
    #[serde(default)]
    pub updatedAt: i64,
    #[serde(default)]
    pub baseUpdatedAt: Option<i64>,
}

impl Validate for TierListsSaveRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("activeId", &self.activeId, None, Some(64), None);
        errs.check_i64("updatedAt", self.updatedAt, None, Some(0), Some(MAX_EPOCH_MS));
        if let Some(base) = self.baseUpdatedAt {
            errs.check_i64("baseUpdatedAt", base, None, Some(0), Some(MAX_EPOCH_MS));
        }
        for list in &mut self.lists {
            if let Err(e) = list.validate() {
                errs.merge_prefix("lists", e);
                break;
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

impl TierListsSaveRequest {
    pub fn into_sync_and_base(self) -> (TierListsSyncSchema, Option<i64>) {
        (
            TierListsSyncSchema { lists: self.lists, activeId: self.activeId, updatedAt: self.updatedAt },
            self.baseUpdatedAt,
        )
    }
}
