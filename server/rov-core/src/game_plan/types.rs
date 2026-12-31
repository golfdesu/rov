//! `/draft/game-plan` request and response.

use crate::matchup_reasons::ReasonCode;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

fn blue() -> String {
    "blue".into()
}
fn th() -> String {
    "th".into()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct GamePlanRequest {
    pub blue_picks: Vec<String>,
    pub red_picks: Vec<String>,
    #[serde(default)]
    pub blue_bans: Vec<String>,
    #[serde(default)]
    pub red_bans: Vec<String>,
    #[serde(default)]
    pub pick_lanes: IndexMap<String, String>,
    #[serde(default = "blue")]
    pub perspective: String,
    #[serde(default = "th")]
    pub lang: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GamePlanTempo {
    pub phase: String,
    pub advantage: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GamePlanCombo {
    pub heroes: (String, String),
    pub kind: String,
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GamePlanLane {
    pub lane: String,
    pub ally: Option<String>,
    pub enemy: Option<String>,
    pub edge: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasons: Vec<ReasonCode>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GamePlanAlert {
    pub kind: String,
    pub heroes: Vec<String>,
}

/// Both `GamePlanMacroCall` and `GamePlanLateMacroCall` (same fields).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GamePlanMacroCall {
    pub kind: String,
    pub status: String,
    pub headline: String,
    pub detail: String,
    pub heroes: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GamePlanItemTip {
    pub hero: String,
    pub opponent: String,
    pub item: String,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GamePlanResponse {
    pub perspective: String,
    pub tempo: Vec<GamePlanTempo>,
    pub timing_advice: String,
    pub ally_archetype: String,
    pub enemy_archetype: String,
    pub teamfight_plan: String,
    pub combos: Vec<GamePlanCombo>,
    pub lanes: Vec<GamePlanLane>,
    pub alerts: Vec<GamePlanAlert>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub item_tips: Vec<GamePlanItemTip>,
    pub early_macro: Vec<GamePlanMacroCall>,
    pub mid_late_macro: Vec<GamePlanMacroCall>,
}
