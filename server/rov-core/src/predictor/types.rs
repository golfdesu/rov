//! `/predict` request and response. Field order follows the old Pydantic models, so the JSON keeps
//! the same key order.

use crate::matchup_reasons::ReasonCode;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

fn default_mode() -> String {
    "pick".into()
}
fn default_side() -> String {
    "blue".into()
}
fn default_phase() -> u8 {
    1
}
fn default_top_k() -> usize {
    5
}
fn default_league() -> String {
    "GLOBAL".into()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DraftStateRequest {
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_side")]
    pub side: String,
    #[serde(default = "default_phase")]
    pub phase: u8,
    #[serde(default)]
    pub ally_picks: Vec<String>,
    #[serde(default)]
    pub enemy_picks: Vec<String>,
    #[serde(default)]
    pub ally_bans: Vec<String>,
    #[serde(default)]
    pub enemy_bans: Vec<String>,
    #[serde(default)]
    pub global_bans: Vec<String>,
    #[serde(default)]
    pub blue_global_bans: Vec<String>,
    #[serde(default)]
    pub red_global_bans: Vec<String>,
    #[serde(default = "default_top_k")]
    pub top_k: usize,
    #[serde(default = "default_league")]
    pub league: String,
    #[serde(default)]
    pub series_winning_heroes: Vec<String>,
    #[serde(default)]
    pub ally_pick_lanes: IndexMap<String, String>,
    #[serde(default)]
    pub enemy_pick_lanes: IndexMap<String, String>,
    #[serde(default)]
    pub ally_pool: Vec<String>,
    #[serde(default)]
    pub enemy_pool: Vec<String>,
    #[serde(default)]
    pub pool_only: bool,
    #[serde(default)]
    pub pool_mode: Option<String>,
    #[serde(default)]
    pub ally_pool_lanes: IndexMap<String, Vec<String>>,
    #[serde(default)]
    pub enemy_pool_lanes: IndexMap<String, Vec<String>>,
    /// Internal fast path (e.g. replay review): skip next-pick/ban forecast passes.
    #[serde(skip)]
    pub skip_forecasts: bool,
}

impl Default for DraftStateRequest {
    fn default() -> Self {
        serde_json::from_str("{}").unwrap_or_else(|_| unreachable!())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MatchupExplanation {
    pub opponent: String,
    pub reasons: Vec<ReasonCode>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HeroRecommendation {
    pub rank: usize,
    pub hero_name: String,
    pub probability_pct: f64,
    pub predicted_win_rate_pct: f64,
    pub primary_lane: String,
    pub flex_lanes: Vec<String>,
    pub primary_role: String,
    pub synergy_edge_pct: f64,
    pub counter_edge_pct: f64,
    pub capabilities: Vec<String>,
    pub triggered_by: Vec<String>,
    pub trigger_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub matchup_explanations: Vec<MatchupExplanation>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DraftPredictionResponse {
    pub architecture: String,
    pub mode: String,
    pub side: String,
    pub phase: u8,
    pub missing_ally_lanes: Vec<String>,
    pub recommendations: Vec<HeroRecommendation>,
    /// Blue's win chance for the board as it stands (0..=100): 50 on an empty board, otherwise the
    /// model's value of the last ban or pick, read from the position just before it.
    pub board_win_rate_pct: f64,
    pub blue_pick_lanes: IndexMap<String, String>,
    pub red_pick_lanes: IndexMap<String, String>,
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub blue_pick_flex_lanes: IndexMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    pub red_pick_flex_lanes: IndexMap<String, Vec<String>>,
    pub blue_next_picks: Vec<HeroRecommendation>,
    pub red_next_picks: Vec<HeroRecommendation>,
    pub blue_next_bans: Vec<HeroRecommendation>,
    pub red_next_bans: Vec<HeroRecommendation>,
    pub ban_unlocked_heroes: Vec<HeroRecommendation>,
}
