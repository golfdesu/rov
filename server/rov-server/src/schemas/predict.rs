//! Draft prediction, Ranked Helper, game plan, saved-game lanes, and replay review schemas.

use std::collections::BTreeSet;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::common::*;
use crate::extract::{Validate, ValidationErrors, de_bounded_vec};

fn default_pick() -> String {
    "pick".into()
}
fn default_blue() -> String {
    "blue".into()
}
fn default_one_u8() -> u8 {
    1
}
fn default_five_usize() -> usize {
    5
}
fn default_six_usize() -> usize {
    6
}
fn default_global() -> String {
    "GLOBAL".into()
}
fn default_boost() -> String {
    "boost".into()
}
fn default_th() -> String {
    "th".into()
}

fn py_list(set: &BTreeSet<String>) -> String {
    let items: Vec<String> = set.iter().map(|s| format!("'{s}'")).collect();
    format!("[{}]", items.join(", "))
}

fn check_distinct_heroes(
    items: &[String],
    field: &str,
    allow_empty: bool,
    errs: &mut ValidationErrors,
) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    for raw in items {
        if allow_empty && raw.is_empty() {
            continue;
        }
        let key = canon_hero_key(raw);
        if key.is_empty() {
            errs.push("value_error", &["body", field], format!("Empty hero name in {field}"));
            return seen;
        }
        if !seen.insert(key) {
            errs.push("value_error", &["body", field], format!("Duplicate hero '{raw}' in {field}"));
            return seen;
        }
    }
    seen
}

fn check_pool_lanes(map: &IndexMap<String, Vec<String>>, field: &str, errs: &mut ValidationErrors) {
    for (lane, heroes) in map {
        if !rov_core::predictor::tables::LANE_KEYS.contains(&lane.as_str()) {
            errs.push("literal_error", &["body", field], format!("Invalid lane '{lane}'"));
            return;
        }
        errs.check_str_list(field, heroes, None, Some(130), Some(1), Some(64));
    }
}

// --- Requests ---

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct DraftStateRequest {
    #[serde(default = "default_pick")]
    #[schema(value_type = DraftMode, inline)]
    pub mode: String,
    #[serde(default = "default_blue")]
    #[schema(value_type = DraftSide, inline)]
    pub side: String,
    #[serde(default = "default_one_u8")]
    pub phase: u8,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub ally_picks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub enemy_picks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub ally_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub enemy_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub global_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 35>")]
    pub blue_global_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 35>")]
    pub red_global_bans: Vec<String>,
    #[serde(default = "default_five_usize")]
    pub top_k: usize,
    #[serde(default = "default_global")]
    #[schema(value_type = LeagueCode, inline)]
    pub league: String,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 35>")]
    pub series_winning_heroes: Vec<String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub ally_pick_lanes: IndexMap<String, String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub enemy_pick_lanes: IndexMap<String, String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 130>")]
    pub ally_pool: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 130>")]
    pub enemy_pool: Vec<String>,
    #[serde(default)]
    pub pool_only: bool,
    #[serde(default)]
    #[schema(value_type = Option<DraftPoolMode>, inline)]
    pub pool_mode: Option<String>,
    #[serde(default)]
    pub ally_pool_lanes: IndexMap<String, Vec<String>>,
    #[serde(default)]
    pub enemy_pool_lanes: IndexMap<String, Vec<String>>,
}

impl Validate for DraftStateRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !DRAFT_MODES.contains(&self.mode.as_str()) {
            errs.push("literal_error", &["body", "mode"], "mode must be 'pick' or 'ban'");
        }
        if !DRAFT_SIDES.contains(&self.side.as_str()) {
            errs.push("literal_error", &["body", "side"], "side must be 'blue' or 'red'");
        }
        if !(1..=2).contains(&self.phase) {
            errs.push("value_error", &["body", "phase"], "phase must be 1 or 2");
        }
        if !(1..=60).contains(&self.top_k) {
            errs.push("value_error", &["body", "top_k"], "top_k must be between 1 and 60");
        }
        if !LEAGUES.contains(&self.league.as_str()) {
            errs.push("literal_error", &["body", "league"], "Invalid league");
        }
        if let Some(ref pm) = self.pool_mode
            && !DRAFT_POOL_MODES.contains(&pm.as_str())
        {
            errs.push("literal_error", &["body", "pool_mode"], "pool_mode must be 'off', 'low', or 'high'");
        }
        errs.check_str_list("ally_picks", &self.ally_picks, None, Some(5), Some(1), Some(64));
        errs.check_str_list("enemy_picks", &self.enemy_picks, None, Some(5), Some(1), Some(64));
        errs.check_str_list("ally_bans", &self.ally_bans, None, Some(4), Some(1), Some(64));
        errs.check_str_list("enemy_bans", &self.enemy_bans, None, Some(4), Some(1), Some(64));
        errs.check_str_list("global_bans", &self.global_bans, None, Some(60), Some(1), Some(64));
        errs.check_str_list("blue_global_bans", &self.blue_global_bans, None, Some(35), Some(1), Some(64));
        errs.check_str_list("red_global_bans", &self.red_global_bans, None, Some(35), Some(1), Some(64));
        errs.check_str_list("series_winning_heroes", &self.series_winning_heroes, None, Some(35), Some(1), Some(64));
        errs.check_str_list("ally_pool", &self.ally_pool, None, Some(130), Some(1), Some(64));
        errs.check_str_list("enemy_pool", &self.enemy_pool, None, Some(130), Some(1), Some(64));
        errs.check_pick_lanes("ally_pick_lanes", &self.ally_pick_lanes, 5);
        errs.check_pick_lanes("enemy_pick_lanes", &self.enemy_pick_lanes, 5);
        check_pool_lanes(&self.ally_pool_lanes, "ally_pool_lanes", &mut errs);
        check_pool_lanes(&self.enemy_pool_lanes, "enemy_pool_lanes", &mut errs);
        if !errs.is_empty() {
            return Err(errs);
        }

        let ap = check_distinct_heroes(&self.ally_picks, "ally_picks", false, &mut errs);
        let ep = check_distinct_heroes(&self.enemy_picks, "enemy_picks", false, &mut errs);
        let ab = check_distinct_heroes(&self.ally_bans, "ally_bans", false, &mut errs);
        let eb = check_distinct_heroes(&self.enemy_bans, "enemy_bans", false, &mut errs);
        check_distinct_heroes(&self.global_bans, "global_bans", false, &mut errs);
        check_distinct_heroes(&self.blue_global_bans, "blue_global_bans", false, &mut errs);
        check_distinct_heroes(&self.red_global_bans, "red_global_bans", false, &mut errs);
        check_distinct_heroes(&self.series_winning_heroes, "series_winning_heroes", false, &mut errs);
        if !errs.is_empty() {
            return Err(errs);
        }

        let both: BTreeSet<String> = ap.intersection(&ep).cloned().collect();
        if !both.is_empty() {
            errs.push(
                "value_error",
                &["body"],
                format!("Overlapping heroes between ally_picks and enemy_picks: {}", py_list(&both)),
            );
        }
        let both: BTreeSet<String> = ab.intersection(&eb).cloned().collect();
        if !both.is_empty() {
            errs.push(
                "value_error",
                &["body"],
                format!("Overlapping heroes between ally_bans and enemy_bans: {}", py_list(&both)),
            );
        }
        let picked: BTreeSet<String> = ap.union(&ep).cloned().collect();
        let banned: BTreeSet<String> = ab.union(&eb).cloned().collect();
        let both: BTreeSet<String> = picked.intersection(&banned).cloned().collect();
        if !both.is_empty() {
            errs.push("value_error", &["body"], format!("Heroes cannot be both picked and banned: {}", py_list(&both)));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

impl From<DraftStateRequest> for rov_core::predictor::types::DraftStateRequest {
    fn from(r: DraftStateRequest) -> Self {
        Self {
            mode: r.mode,
            side: r.side,
            phase: r.phase,
            ally_picks: r.ally_picks,
            enemy_picks: r.enemy_picks,
            ally_bans: r.ally_bans,
            enemy_bans: r.enemy_bans,
            global_bans: r.global_bans,
            blue_global_bans: r.blue_global_bans,
            red_global_bans: r.red_global_bans,
            top_k: r.top_k,
            league: r.league,
            series_winning_heroes: r.series_winning_heroes,
            ally_pick_lanes: r.ally_pick_lanes,
            enemy_pick_lanes: r.enemy_pick_lanes,
            ally_pool: r.ally_pool,
            enemy_pool: r.enemy_pool,
            pool_only: r.pool_only,
            pool_mode: r.pool_mode,
            ally_pool_lanes: r.ally_pool_lanes,
            enemy_pool_lanes: r.enemy_pool_lanes,
            skip_forecasts: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct RankedPredictRequest {
    #[schema(value_type = LaneKey, inline)]
    pub position: String,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub enemy_picks: Vec<String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub enemy_pick_lanes: IndexMap<String, String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub ally_picks: Vec<String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub ally_pick_lanes: IndexMap<String, String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 40>")]
    #[schema(max_items = 40)]
    pub excluded_heroes: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub pool_heroes: Vec<String>,
    #[serde(default = "default_boost")]
    #[schema(value_type = RankedPoolMode, inline)]
    pub pool_mode: String,
    #[serde(default = "default_six_usize")]
    pub top_k: usize,
}

impl Validate for RankedPredictRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !rov_core::predictor::tables::LANE_KEYS.contains(&self.position.as_str()) {
            errs.push("literal_error", &["body", "position"], "Invalid lane key");
        }
        if !RANKED_POOL_MODES.contains(&self.pool_mode.as_str()) {
            errs.push("literal_error", &["body", "pool_mode"], "pool_mode must be 'off', 'boost', or 'only'");
        }
        if !(3..=12).contains(&self.top_k) {
            errs.push("value_error", &["body", "top_k"], "top_k must be between 3 and 12");
        }
        errs.check_str_list("enemy_picks", &self.enemy_picks, None, Some(5), Some(1), Some(64));
        errs.check_str_list("ally_picks", &self.ally_picks, None, Some(4), Some(1), Some(64));
        errs.check_str_list("excluded_heroes", &self.excluded_heroes, None, Some(40), Some(1), Some(64));
        errs.check_str_list("pool_heroes", &self.pool_heroes, None, Some(60), Some(1), Some(64));
        errs.check_pick_lanes("enemy_pick_lanes", &self.enemy_pick_lanes, 5);
        errs.check_pick_lanes("ally_pick_lanes", &self.ally_pick_lanes, 4);
        if !errs.is_empty() {
            return Err(errs);
        }

        for list in [&self.enemy_picks, &self.ally_picks, &self.excluded_heroes, &self.pool_heroes] {
            let keys: Vec<String> = list.iter().map(|s| canon_hero_key(s)).collect();
            let set: BTreeSet<&String> = keys.iter().collect();
            if set.contains(&String::new()) || set.len() != keys.len() {
                errs.push("value_error", &["body"], "Each Ranked hero list must contain distinct, non-empty names");
                return Err(errs);
            }
        }
        let enemy: BTreeSet<String> = self.enemy_picks.iter().map(|s| canon_hero_key(s)).collect();
        let ally: BTreeSet<String> = self.ally_picks.iter().map(|s| canon_hero_key(s)).collect();
        if enemy.intersection(&ally).next().is_some() {
            errs.push("value_error", &["body"], "A hero cannot be picked by both teams");
            return Err(errs);
        }
        for (label, team, lanes) in [("Enemy", &enemy, &self.enemy_pick_lanes), ("Ally", &ally, &self.ally_pick_lanes)]
        {
            let heroes: BTreeSet<String> = lanes.keys().map(|k| canon_hero_key(k)).collect();
            if heroes.len() != lanes.len() || !heroes.is_subset(team) {
                errs.push(
                    "value_error",
                    &["body"],
                    format!("{label} lane assignments must refer to distinct picked heroes"),
                );
                return Err(errs);
            }
            let values: BTreeSet<&str> = lanes.values().map(String::as_str).collect();
            if values.len() != lanes.len() {
                errs.push(
                    "value_error",
                    &["body"],
                    format!("Each {} lane can hold only one hero", label.to_lowercase()),
                );
                return Err(errs);
            }
        }
        Ok(())
    }
}

impl From<&RankedPredictRequest> for rov_core::ranked::types::RankedPredictRequest {
    fn from(r: &RankedPredictRequest) -> Self {
        Self {
            position: r.position.clone(),
            enemy_picks: r.enemy_picks.clone(),
            enemy_pick_lanes: r.enemy_pick_lanes.clone(),
            ally_picks: r.ally_picks.clone(),
            ally_pick_lanes: r.ally_pick_lanes.clone(),
            excluded_heroes: r.excluded_heroes.clone(),
            pool_heroes: r.pool_heroes.clone(),
            pool_mode: r.pool_mode.clone(),
            top_k: r.top_k,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct GamePlanRequest {
    #[serde(deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub blue_picks: Vec<String>,
    #[serde(deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub red_picks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub blue_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub red_bans: Vec<String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub pick_lanes: IndexMap<String, String>,
    #[serde(default = "default_blue")]
    #[schema(value_type = DraftSide, inline)]
    pub perspective: String,
    #[serde(default = "default_th")]
    pub lang: String,
}

impl Validate for GamePlanRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str_list("blue_picks", &self.blue_picks, Some(5), Some(5), Some(1), Some(64));
        errs.check_str_list("red_picks", &self.red_picks, Some(5), Some(5), Some(1), Some(64));
        errs.check_str_list("blue_bans", &self.blue_bans, None, Some(4), None, Some(64));
        errs.check_str_list("red_bans", &self.red_bans, None, Some(4), None, Some(64));
        errs.check_pick_lanes("pick_lanes", &self.pick_lanes, 10);
        if !DRAFT_SIDES.contains(&self.perspective.as_str()) {
            errs.push("literal_error", &["body", "perspective"], "perspective must be 'blue' or 'red'");
        }
        if !matches!(self.lang.as_str(), "th" | "en") {
            errs.push("literal_error", &["body", "lang"], "lang must be 'th' or 'en'");
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

impl From<GamePlanRequest> for rov_core::game_plan::types::GamePlanRequest {
    fn from(r: GamePlanRequest) -> Self {
        Self {
            blue_picks: r.blue_picks,
            red_picks: r.red_picks,
            blue_bans: r.blue_bans,
            red_bans: r.red_bans,
            pick_lanes: r.pick_lanes,
            perspective: r.perspective,
            lang: r.lang,
        }
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct GameLanesItem {
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub blue_picks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub red_picks: Vec<String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub pick_lanes: IndexMap<String, String>,
}

impl Validate for GameLanesItem {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str_list("blue_picks", &self.blue_picks, None, Some(5), None, Some(64));
        errs.check_str_list("red_picks", &self.red_picks, None, Some(5), None, Some(64));
        errs.check_pick_lanes("pick_lanes", &self.pick_lanes, 10);
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct GameLanesRequest {
    #[serde(deserialize_with = "de_bounded_vec::<_, GameLanesItem, 200>")]
    #[schema(min_items = 1, max_items = 200)]
    pub games: Vec<GameLanesItem>,
}

impl Validate for GameLanesRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if self.games.is_empty() {
            errs.push("too_short", &["body", "games"], "List should have at least 1 item");
        }
        for game in &mut self.games {
            if let Err(e) = game.validate() {
                errs.merge_prefix("games", e);
                break;
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ReplayReviewRequest {
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub blue_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub red_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub blue_picks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub red_picks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub global_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 35>")]
    pub blue_global_bans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 35>")]
    pub red_global_bans: Vec<String>,
    #[serde(default = "default_global")]
    #[schema(value_type = LeagueCode, inline)]
    pub league: String,
}

impl Validate for ReplayReviewRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !LEAGUES.contains(&self.league.as_str()) {
            errs.push("literal_error", &["body", "league"], "Invalid league");
        }
        errs.check_str_list("blue_bans", &self.blue_bans, None, Some(4), None, Some(64));
        errs.check_str_list("red_bans", &self.red_bans, None, Some(4), None, Some(64));
        errs.check_str_list("blue_picks", &self.blue_picks, None, Some(5), Some(1), Some(64));
        errs.check_str_list("red_picks", &self.red_picks, None, Some(5), Some(1), Some(64));
        errs.check_str_list("global_bans", &self.global_bans, None, Some(60), Some(1), Some(64));
        errs.check_str_list("blue_global_bans", &self.blue_global_bans, None, Some(35), Some(1), Some(64));
        errs.check_str_list("red_global_bans", &self.red_global_bans, None, Some(35), Some(1), Some(64));
        if !errs.is_empty() {
            return Err(errs);
        }

        let bp = check_distinct_heroes(&self.blue_picks, "blue_picks", false, &mut errs);
        let rp = check_distinct_heroes(&self.red_picks, "red_picks", false, &mut errs);
        // Tournament-mode ban timeouts leave exact "" placeholders to preserve chronological step slots.
        let bb = check_distinct_heroes(&self.blue_bans, "blue_bans", true, &mut errs);
        let rb = check_distinct_heroes(&self.red_bans, "red_bans", true, &mut errs);
        check_distinct_heroes(&self.global_bans, "global_bans", false, &mut errs);
        check_distinct_heroes(&self.blue_global_bans, "blue_global_bans", false, &mut errs);
        check_distinct_heroes(&self.red_global_bans, "red_global_bans", false, &mut errs);
        if !errs.is_empty() {
            return Err(errs);
        }

        let both: BTreeSet<String> = bp.intersection(&rp).cloned().collect();
        if !both.is_empty() {
            errs.push(
                "value_error",
                &["body"],
                format!("Overlapping heroes between blue_picks and red_picks: {}", py_list(&both)),
            );
        }
        let both: BTreeSet<String> = bb.intersection(&rb).cloned().collect();
        if !both.is_empty() {
            errs.push(
                "value_error",
                &["body"],
                format!("Overlapping heroes between blue_bans and red_bans: {}", py_list(&both)),
            );
        }
        let picked: BTreeSet<String> = bp.union(&rp).cloned().collect();
        let banned: BTreeSet<String> = bb.union(&rb).cloned().collect();
        let both: BTreeSet<String> = picked.intersection(&banned).cloned().collect();
        if !both.is_empty() {
            errs.push("value_error", &["body"], format!("Heroes cannot be both picked and banned: {}", py_list(&both)));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

// --- OpenAPI response schemas ---

#[derive(Debug, Serialize, ToSchema)]
pub struct PredictQuota {
    pub used: i64,
    pub limit: i64,
    pub reset_at: i64,
    #[schema(inline)]
    pub scope: PredictQuotaScope,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct MatchupExplanation {
    pub opponent: String,
    #[schema(inline)]
    pub reasons: Vec<ReasonCode>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct HeroRecommendation {
    pub rank: i64,
    pub hero_name: String,
    pub probability_pct: f64,
    pub predicted_win_rate_pct: f64,
    pub primary_lane: String,
    pub flex_lanes: Option<Vec<String>>,
    pub primary_role: String,
    pub synergy_edge_pct: f64,
    pub counter_edge_pct: f64,
    pub capabilities: Vec<String>,
    pub triggered_by: Option<Vec<String>>,
    #[schema(inline)]
    pub trigger_reason: Option<TriggerReason>,
    pub matchup_explanations: Option<Vec<MatchupExplanation>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DraftPredictionResponse {
    pub quota: Option<PredictQuota>,
    pub architecture: String,
    #[schema(inline)]
    pub mode: DraftMode,
    #[schema(inline)]
    pub side: DraftSide,
    pub phase: i64,
    pub missing_ally_lanes: Vec<String>,
    pub recommendations: Vec<HeroRecommendation>,
    pub board_win_rate_pct: f64,
    #[schema(inline)]
    pub blue_pick_lanes: Option<IndexMap<String, LaneKey>>,
    #[schema(inline)]
    pub red_pick_lanes: Option<IndexMap<String, LaneKey>>,
    #[schema(inline)]
    pub blue_pick_flex_lanes: Option<IndexMap<String, Vec<LaneKey>>>,
    #[schema(inline)]
    pub red_pick_flex_lanes: Option<IndexMap<String, Vec<LaneKey>>>,
    pub blue_next_picks: Option<Vec<HeroRecommendation>>,
    pub red_next_picks: Option<Vec<HeroRecommendation>>,
    pub blue_next_bans: Option<Vec<HeroRecommendation>>,
    pub red_next_bans: Option<Vec<HeroRecommendation>>,
    pub ban_unlocked_heroes: Option<Vec<HeroRecommendation>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GameLanesResponse {
    #[schema(inline)]
    pub lanes: Vec<IndexMap<String, LaneKey>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanTempo {
    #[schema(inline)]
    pub phase: GamePlanTempoPhase,
    #[schema(inline)]
    pub advantage: GamePlanTempoAdvantage,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanCombo {
    pub heroes: (String, String),
    #[schema(inline)]
    pub kind: GamePlanComboKind,
    pub note: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanLane {
    #[schema(inline)]
    pub lane: LaneKey,
    #[schema(required = true)]
    pub ally: Option<String>,
    #[schema(required = true)]
    pub enemy: Option<String>,
    #[schema(inline)]
    pub edge: GamePlanLaneEdge,
    #[schema(inline)]
    pub reasons: Option<Vec<ReasonCode>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanAlert {
    #[schema(inline)]
    pub kind: GamePlanAlertKind,
    pub heroes: Option<Vec<String>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanMacroCall {
    #[schema(inline)]
    pub kind: GamePlanMacroKind,
    #[schema(inline)]
    pub status: GamePlanMacroStatus,
    pub headline: String,
    pub detail: String,
    pub heroes: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanLateMacroCall {
    #[schema(inline)]
    pub kind: GamePlanLateMacroKind,
    #[schema(inline)]
    pub status: GamePlanMacroStatus,
    pub headline: String,
    pub detail: String,
    pub heroes: Option<Vec<String>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanItemTip {
    pub hero: String,
    pub opponent: String,
    pub item: String,
    pub reason: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanQuota {
    pub used: i64,
    pub limit: i64,
    pub reset_at: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GamePlanViewResponse {
    #[schema(inline)]
    pub perspective: DraftSide,
    pub tempo: Vec<GamePlanTempo>,
    pub timing_advice: String,
    #[schema(inline)]
    pub ally_archetype: GamePlanArchetype,
    #[schema(inline)]
    pub enemy_archetype: GamePlanArchetype,
    pub teamfight_plan: String,
    pub combos: Vec<GamePlanCombo>,
    pub lanes: Vec<GamePlanLane>,
    pub alerts: Vec<GamePlanAlert>,
    pub item_tips: Option<Vec<GamePlanItemTip>>,
    pub early_macro: Option<Vec<GamePlanMacroCall>>,
    pub mid_late_macro: Option<Vec<GamePlanLateMacroCall>>,
    #[schema(inline)]
    pub locked: Option<GamePlanLock>,
    pub quota: Option<GamePlanQuota>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RankedCounterItem {
    pub item_name: String,
    pub against_hero: String,
    pub reason: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RankedPowerCurve {
    #[schema(inline)]
    pub lv4: RankedVerdict,
    #[schema(inline)]
    pub lv10: RankedVerdict,
    #[schema(inline)]
    pub lv15: RankedVerdict,
    pub focus_opponent: Option<String>,
}

/// Pro 1v1 Lv.4/10/15 verdicts against one enemy on the board, selectable in the UI.
#[derive(Debug, Serialize, ToSchema)]
pub struct RankedEnemyMatchup {
    pub opponent: String,
    #[schema(inline)]
    pub lv4: RankedVerdict,
    #[schema(inline)]
    pub lv10: RankedVerdict,
    #[schema(inline)]
    pub lv15: RankedVerdict,
    pub same_lane: Option<bool>,
    pub counter_item: Option<RankedCounterItem>,
    #[schema(inline)]
    pub reasons: Option<Vec<ReasonCode>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RankedRecommendation {
    pub rank: i64,
    pub hero_name: String,
    pub score: f64,
    pub early_safety_pct: f64,
    pub matchup_delta_pct: f64,
    pub synergy_delta_pct: f64,
    pub in_pool: bool,
    pub is_flex_pick: bool,
    #[schema(inline)]
    pub reason_code: RankedReasonCode,
    pub reason_heroes: Option<Vec<String>>,
    pub strong_against: Option<Vec<String>>,
    pub lane_strong_against: Option<Vec<String>>,
    pub watch_out: Option<Vec<String>>,
    pub synergizes_with: Option<Vec<String>>,
    pub strong_against_on_board: Option<bool>,
    pub watch_out_on_board: Option<bool>,
    pub synergizes_with_on_board: Option<bool>,
    pub power_curve: Option<RankedPowerCurve>,
    pub counter_items: Option<Vec<RankedCounterItem>>,
    pub enemy_matchups: Option<Vec<RankedEnemyMatchup>>,
    pub team_power_curve: Option<RankedPowerCurve>,
    pub has_pro_matchup_tips: Option<bool>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RankedPredictResponse {
    #[schema(inline)]
    pub position: LaneKey,
    pub enemy_count: i64,
    pub ally_count: i64,
    #[schema(inline)]
    pub open_enemy_lanes: Vec<LaneKey>,
    pub needs_magic_damage: bool,
    pub needs_physical_damage: Option<bool>,
    pub needs_frontline: bool,
    pub recommendations: Vec<RankedRecommendation>,
}
