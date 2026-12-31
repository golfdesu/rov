//! `/predict/ranked` request and response.

use crate::matchup_reasons::ReasonCode;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

fn default_pool_mode() -> String {
    "boost".into()
}
fn default_top_k() -> usize {
    6
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RankedPredictRequest {
    pub position: String,
    #[serde(default)]
    pub enemy_picks: Vec<String>,
    #[serde(default)]
    pub enemy_pick_lanes: IndexMap<String, String>,
    #[serde(default)]
    pub ally_picks: Vec<String>,
    #[serde(default)]
    pub ally_pick_lanes: IndexMap<String, String>,
    #[serde(default)]
    pub excluded_heroes: Vec<String>,
    #[serde(default)]
    pub pool_heroes: Vec<String>,
    #[serde(default = "default_pool_mode")]
    pub pool_mode: String,
    #[serde(default = "default_top_k")]
    pub top_k: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RankedCounterItem {
    pub item_name: String,
    pub against_hero: String,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RankedPowerCurve {
    pub lv4: String,
    pub lv10: String,
    pub lv15: String,
    pub focus_opponent: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RankedEnemyMatchup {
    pub opponent: String,
    pub lv4: String,
    pub lv10: String,
    pub lv15: String,
    pub same_lane: bool,
    pub counter_item: Option<RankedCounterItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasons: Vec<ReasonCode>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RankedRecommendation {
    pub rank: usize,
    pub hero_name: String,
    pub score: f64,
    pub early_safety_pct: f64,
    pub matchup_delta_pct: f64,
    pub synergy_delta_pct: f64,
    pub in_pool: bool,
    pub is_flex_pick: bool,
    pub reason_code: String,
    pub reason_heroes: Vec<String>,
    pub strong_against: Vec<String>,
    pub lane_strong_against: Vec<String>,
    pub watch_out: Vec<String>,
    pub synergizes_with: Vec<String>,
    pub strong_against_on_board: bool,
    pub watch_out_on_board: bool,
    pub synergizes_with_on_board: bool,
    pub power_curve: Option<RankedPowerCurve>,
    pub counter_items: Vec<RankedCounterItem>,
    pub enemy_matchups: Vec<RankedEnemyMatchup>,
    pub team_power_curve: Option<RankedPowerCurve>,
    pub has_pro_matchup_tips: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RankedPredictResponse {
    pub position: String,
    pub enemy_count: usize,
    pub ally_count: usize,
    pub open_enemy_lanes: Vec<String>,
    pub needs_magic_damage: bool,
    pub needs_physical_damage: bool,
    pub needs_frontline: bool,
    pub recommendations: Vec<RankedRecommendation>,
}
