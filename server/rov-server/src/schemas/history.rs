//! Draft session, saved games, trash, and Draft vs AI history schemas.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use super::common::*;
use crate::extract::{PatchField, Validate, ValidationErrors, de_bounded_vec, de_opt_bounded_vec};

fn default_one_i64() -> i64 {
    1
}
fn default_fifty_f64() -> f64 {
    50.0
}
fn default_team_a() -> String {
    "TEAM A".into()
}
fn default_team_b() -> String {
    "TEAM B".into()
}
fn default_side_a() -> String {
    "A".into()
}
fn default_sota() -> String {
    "sota".into()
}
fn default_global_league() -> String {
    "GLOBAL".into()
}
fn default_blue() -> String {
    "blue".into()
}

/// Normalize any incoming `engine` field to `"sota"` (legacy clients sent other values).
fn de_engine_sota<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let _ = serde::de::IgnoredAny::deserialize(deserializer)?;
    Ok("sota".into())
}

/// Keep only `{game_id: "game" | "series"}` pairs, retaining at most the last 500.
/// Oversized keys (> 128 chars) are preserved here so `Validate` rejects them with 422.
fn de_removed_games<'de, D: Deserializer<'de>>(deserializer: D) -> Result<IndexMap<String, String>, D::Error> {
    let val = Value::deserialize(deserializer)?;
    let Some(map) = val.as_object() else {
        return Ok(IndexMap::new());
    };
    let valid: Vec<(String, String)> = map
        .iter()
        .filter(|(_, v)| matches!(v.as_str(), Some("game" | "series")))
        .map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string()))
        .collect();
    let start = valid.len().saturating_sub(500);
    Ok(valid.into_iter().skip(start).collect())
}

fn validate_and_dedupe_tags(field: &str, tags: &mut Vec<String>, errs: &mut ValidationErrors) {
    if tags.len() > 8 {
        errs.push("too_long", &["body", field], "List should have at most 8 items");
        return;
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(tags.len());
    for raw in tags.iter() {
        let s = raw.trim().to_string();
        let n = s.chars().count();
        if !(1..=24).contains(&n) {
            errs.push("string_too_long", &["body", field], "Each tag must be between 1 and 24 characters");
            return;
        }
        if seen.insert(s.to_lowercase()) {
            out.push(s);
        }
    }
    *tags = out;
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct TournamentRefSchema {
    #[schema(min_length = 1, max_length = 64)]
    pub id: String,
    #[schema(min_length = 1, max_length = 64)]
    pub name: String,
}

impl Validate for TournamentRefSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("id", &self.id, Some(1), Some(64), Some("^[a-zA-Z0-9_-]+$"));
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            errs.push("value_error", &["body", "name"], "Tournament name is required");
        } else {
            errs.check_str("name", &self.name, Some(1), Some(64), None);
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct GlobalBanListsSchema {
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub teamAUsed: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub teamBUsed: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub universalBans: Vec<String>,
}

impl Validate for GlobalBanListsSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str_list("teamAUsed", &self.teamAUsed, None, Some(60), None, Some(64));
        errs.check_str_list("teamBUsed", &self.teamBUsed, None, Some(60), None, Some(64));
        errs.check_str_list("universalBans", &self.universalBans, None, Some(60), None, Some(64));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct GlobalBanStateSchema {
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub teamAUsed: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub teamBUsed: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 60>")]
    pub universalBans: Vec<String>,
    /// Optional custom or derived series matchup name e.g. BRU vs FS.
    #[serde(default)]
    pub seriesName: String,
    #[serde(default)]
    pub seriesId: Option<String>,
    #[serde(default)]
    pub seriesTitle: Option<String>,
    #[serde(default)]
    pub tournament: Option<TournamentRefSchema>,
    #[serde(default = "default_team_a")]
    pub teamAName: String,
    #[serde(default = "default_team_b")]
    pub teamBName: String,
    #[serde(default = "default_side_a")]
    #[schema(value_type = SideTeam, inline)]
    pub blueSideTeam: String,
    #[serde(default = "default_one_i64")]
    pub gameNumber: i64,
}

impl Default for GlobalBanStateSchema {
    fn default() -> Self {
        Self {
            teamAUsed: Vec::new(),
            teamBUsed: Vec::new(),
            universalBans: Vec::new(),
            seriesName: String::new(),
            seriesId: None,
            seriesTitle: None,
            tournament: None,
            teamAName: default_team_a(),
            teamBName: default_team_b(),
            blueSideTeam: default_side_a(),
            gameNumber: 1,
        }
    }
}

impl Validate for GlobalBanStateSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str_list("teamAUsed", &self.teamAUsed, None, Some(60), None, Some(64));
        errs.check_str_list("teamBUsed", &self.teamBUsed, None, Some(60), None, Some(64));
        errs.check_str_list("universalBans", &self.universalBans, None, Some(60), None, Some(64));
        errs.check_str("seriesName", &self.seriesName, None, Some(132), None);
        if let Some(ref id) = self.seriesId {
            errs.check_str("seriesId", id, Some(1), Some(64), Some("^[a-zA-Z0-9_-]+$"));
        }
        if let Some(ref mut title) = self.seriesTitle {
            *title = title.trim().to_string();
            errs.check_str("seriesTitle", title, Some(1), Some(64), None);
        }
        if let Some(ref mut t) = self.tournament
            && let Err(e) = t.validate()
        {
            errs.merge_prefix("tournament", e);
        }
        errs.check_str("teamAName", &self.teamAName, None, Some(64), None);
        errs.check_str("teamBName", &self.teamBName, None, Some(64), None);
        if !SIDE_TEAMS.contains(&self.blueSideTeam.as_str()) {
            errs.push("literal_error", &["body", "blueSideTeam"], "blueSideTeam must be 'A' or 'B'");
        }
        errs.check_i64("gameNumber", self.gameNumber, None, Some(1), Some(7));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct DraftHistoryItemSchema {
    #[serde(default)]
    pub stepIndex: i64,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub bluePicks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub redPicks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub blueBans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub redBans: Vec<String>,
    #[serde(default)]
    #[schema(value_type = Option<IndexMap<String, LaneKey>>, inline)]
    pub pickLanes: Option<IndexMap<String, String>>,
}

impl Validate for DraftHistoryItemSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("stepIndex", self.stepIndex, None, Some(0), Some(20));
        errs.check_str_list("bluePicks", &self.bluePicks, None, Some(5), None, Some(64));
        errs.check_str_list("redPicks", &self.redPicks, None, Some(5), None, Some(64));
        errs.check_str_list("blueBans", &self.blueBans, None, Some(4), None, Some(64));
        errs.check_str_list("redBans", &self.redBans, None, Some(4), None, Some(64));
        if let Some(ref lanes) = self.pickLanes {
            errs.check_pick_lanes("pickLanes", lanes, 10);
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

/// Tag item schema (`1..=24` chars) for OpenAPI array item bounds.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct GameTagStr(pub String);

impl utoipa::__dev::ComposeSchema for GameTagStr {
    fn compose(
        _: Vec<utoipa::openapi::RefOr<utoipa::openapi::schema::Schema>>,
    ) -> utoipa::openapi::RefOr<utoipa::openapi::schema::Schema> {
        utoipa::openapi::RefOr::T(utoipa::openapi::schema::Schema::Object(
            utoipa::openapi::schema::ObjectBuilder::new()
                .schema_type(utoipa::openapi::schema::SchemaType::Type(utoipa::openapi::schema::Type::String))
                .min_length(Some(1))
                .max_length(Some(24))
                .build(),
        ))
    }
}

impl utoipa::ToSchema for GameTagStr {}

/// A saved snapshot whose pick and ban slots are preserved for history sync.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct ArchivedDraftGameSchema {
    pub id: String,
    #[serde(default = "default_one_i64")]
    pub gameNumber: i64,
    pub timestamp: String,
    /// Group or series matchup name e.g. BRU vs FS.
    #[serde(default)]
    #[schema(max_length = 132)]
    pub seriesName: String,
    #[serde(default)]
    pub seriesId: Option<String>,
    #[serde(default)]
    #[schema(max_length = 64)]
    pub seriesTitle: Option<String>,
    #[serde(default)]
    #[schema(max_length = 64)]
    pub gameName: Option<String>,
    #[serde(default)]
    pub gameNameShared: bool,
    #[serde(default)]
    pub teamNamesShared: bool,
    #[serde(default)]
    pub tournament: Option<TournamentRefSchema>,
    #[schema(max_length = 64)]
    pub blueTeamName: String,
    #[schema(max_length = 64)]
    pub redTeamName: String,
    #[serde(default = "default_side_a")]
    #[schema(value_type = SideTeam, inline)]
    pub blueSideTeam: String,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    #[schema(max_items = 4)]
    pub blueBans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    #[schema(max_items = 4)]
    pub redBans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    #[schema(max_items = 5)]
    pub bluePicks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    #[schema(max_items = 5)]
    pub redPicks: Vec<String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub pickLanes: IndexMap<String, String>,
    #[serde(default)]
    #[schema(value_type = Option<IndexMap<String, LaneKey>>, inline)]
    pub shownLanes: Option<IndexMap<String, String>>,
    #[serde(default)]
    pub globalBans: Option<GlobalBanListsSchema>,
    #[serde(default = "default_fifty_f64")]
    pub blueWinRate: f64,
    #[serde(default)]
    #[schema(value_type = Option<SideTeam>, inline)]
    pub winner: Option<String>,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    #[schema(max_length = 500)]
    pub notes: Option<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 8>")]
    #[schema(value_type = Vec<GameTagStr>, inline, max_items = 8)]
    pub tags: Vec<String>,
    #[serde(default, deserialize_with = "de_opt_bounded_vec::<_, Option<f64>, 25>")]
    #[schema(max_items = 25)]
    pub winHistory: Option<Vec<Option<f64>>>,
}

impl Validate for ArchivedDraftGameSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("id", &self.id, None, Some(64), None);
        errs.check_i64("gameNumber", self.gameNumber, None, Some(1), Some(7));
        errs.check_str("timestamp", &self.timestamp, None, Some(32), None);
        errs.check_str("seriesName", &self.seriesName, None, Some(132), None);
        if let Some(ref id) = self.seriesId {
            errs.check_str("seriesId", id, Some(1), Some(64), Some("^[a-zA-Z0-9_-]+$"));
        }
        if let Some(ref mut title) = self.seriesTitle {
            *title = title.trim().to_string();
            errs.check_str("seriesTitle", title, Some(1), Some(64), None);
        }
        if let Some(ref mut name) = self.gameName {
            *name = name.trim().to_string();
            errs.check_str("gameName", name, Some(1), Some(64), None);
        }
        if let Some(ref mut t) = self.tournament
            && let Err(e) = t.validate()
        {
            errs.merge_prefix("tournament", e);
        }
        errs.check_str("blueTeamName", &self.blueTeamName, None, Some(64), None);
        errs.check_str("redTeamName", &self.redTeamName, None, Some(64), None);
        if !SIDE_TEAMS.contains(&self.blueSideTeam.as_str()) {
            errs.push("literal_error", &["body", "blueSideTeam"], "blueSideTeam must be 'A' or 'B'");
        }
        errs.check_str_list("blueBans", &self.blueBans, None, Some(4), None, Some(64));
        errs.check_str_list("redBans", &self.redBans, None, Some(4), None, Some(64));
        errs.check_str_list("bluePicks", &self.bluePicks, None, Some(5), None, Some(64));
        errs.check_str_list("redPicks", &self.redPicks, None, Some(5), None, Some(64));
        errs.check_pick_lanes("pickLanes", &self.pickLanes, 10);
        if let Some(ref lanes) = self.shownLanes {
            errs.check_pick_lanes("shownLanes", lanes, 10);
        }
        if let Some(ref mut gb) = self.globalBans
            && let Err(e) = gb.validate()
        {
            errs.merge_prefix("globalBans", e);
        }
        errs.check_finite("blueWinRate", self.blueWinRate, Some(0.0), Some(100.0));
        if let Some(ref w) = self.winner
            && !SIDE_TEAMS.contains(&w.as_str())
        {
            errs.push("literal_error", &["body", "winner"], "winner must be 'A' or 'B'");
        }
        if let Some(ref mut notes) = self.notes {
            *notes = notes.trim().to_string();
            errs.check_str("notes", notes, None, Some(500), None);
        }
        validate_and_dedupe_tags("tags", &mut self.tags, &mut errs);
        if let Some(ref wh) = self.winHistory {
            for v in wh.iter().flatten() {
                errs.check_finite("winHistory", *v, Some(0.0), Some(100.0));
                if !errs.is_empty() {
                    break;
                }
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

/// A saved game validated to contain no duplicate hero across its bans and picks.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RecordedDraftGameSchema(pub ArchivedDraftGameSchema);

impl utoipa::__dev::ComposeSchema for RecordedDraftGameSchema {
    fn compose(
        _: Vec<utoipa::openapi::RefOr<utoipa::openapi::schema::Schema>>,
    ) -> utoipa::openapi::RefOr<utoipa::openapi::schema::Schema> {
        <ArchivedDraftGameSchema as utoipa::PartialSchema>::schema()
    }
}

impl utoipa::ToSchema for RecordedDraftGameSchema {}

impl Validate for RecordedDraftGameSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        self.0.validate()?;
        let mut errs = ValidationErrors::new();
        let mut seen = HashSet::new();
        for list in [&self.0.blueBans, &self.0.redBans, &self.0.bluePicks, &self.0.redPicks] {
            for raw in list {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if !seen.insert(canon_hero_key(trimmed)) {
                    errs.push("value_error", &["body"], format!("Duplicate hero within draft game: {trimmed}"));
                    return Err(errs);
                }
            }
        }
        Ok(())
    }
}

/// Normalize and validate a JSON value through `RecordedDraftGameSchema` (used by `rov_db::UserDatabase::game_normalizer`).
pub fn normalize_recorded_game(raw: &Value) -> Result<Value, String> {
    let mut game: RecordedDraftGameSchema = serde_json::from_value(raw.clone()).map_err(|e| e.to_string())?;
    game.validate().map_err(|e| rov_core::pyjson::dumps(&serde_json::json!(e.0)))?;
    serde_json::to_value(&game).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct HistoryGameNotesEdit {
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub notes: PatchField<String>,
    #[serde(default)]
    #[schema(value_type = Option<Vec<String>>)]
    pub tags: PatchField<Vec<String>>,
}

impl Validate for HistoryGameNotesEdit {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let PatchField::Value(ref mut notes) = self.notes {
            *notes = notes.trim().to_string();
            errs.check_str("notes", notes, None, Some(500), None);
        }
        match &mut self.tags {
            PatchField::Missing => {}
            PatchField::Null => errs.push("list_type", &["body", "tags"], "Input should be a valid list"),
            PatchField::Value(tags) => validate_and_dedupe_tags("tags", tags, &mut errs),
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct DraftSessionStateSchema {
    #[serde(default)]
    pub stepIndex: i64,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub bluePicks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub redPicks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub blueBans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub redBans: Vec<String>,
    #[serde(default)]
    #[schema(value_type = IndexMap<String, LaneKey>, inline)]
    pub pickLanes: IndexMap<String, String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, DraftHistoryItemSchema, 25>")]
    pub history: Vec<DraftHistoryItemSchema>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, Option<f64>, 25>")]
    pub winHistory: Vec<Option<f64>>,
    #[serde(default = "default_fifty_f64")]
    pub blueWinRate: f64,
    #[serde(default = "default_sota", deserialize_with = "de_engine_sota")]
    #[schema(value_type = EngineKind, inline)]
    pub engine: String,
    #[serde(default = "default_global_league")]
    #[schema(value_type = LeagueCode, inline)]
    pub league: String,
    #[serde(default)]
    pub globalBans: GlobalBanStateSchema,
    #[serde(default)]
    pub fromTeamHistory: bool,
    #[serde(default)]
    #[schema(value_type = Option<IndexMap<String, LaneKey>>, inline)]
    pub shownLanes: Option<IndexMap<String, String>>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, ArchivedDraftGameSchema, 500>")]
    pub seriesGames: Vec<ArchivedDraftGameSchema>,
    /// Epoch milliseconds of last state update.
    #[serde(default)]
    pub updatedAt: i64,
}

impl Default for DraftSessionStateSchema {
    fn default() -> Self {
        Self {
            stepIndex: 0,
            bluePicks: Vec::new(),
            redPicks: Vec::new(),
            blueBans: Vec::new(),
            redBans: Vec::new(),
            pickLanes: IndexMap::new(),
            history: Vec::new(),
            winHistory: Vec::new(),
            blueWinRate: 50.0,
            engine: default_sota(),
            league: default_global_league(),
            globalBans: GlobalBanStateSchema::default(),
            fromTeamHistory: false,
            shownLanes: None,
            seriesGames: Vec::new(),
            updatedAt: 0,
        }
    }
}

impl Validate for DraftSessionStateSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("stepIndex", self.stepIndex, None, Some(0), Some(20));
        errs.check_str_list("bluePicks", &self.bluePicks, None, Some(5), None, Some(64));
        errs.check_str_list("redPicks", &self.redPicks, None, Some(5), None, Some(64));
        errs.check_str_list("blueBans", &self.blueBans, None, Some(4), None, Some(64));
        errs.check_str_list("redBans", &self.redBans, None, Some(4), None, Some(64));
        errs.check_pick_lanes("pickLanes", &self.pickLanes, 10);
        for h in &mut self.history {
            if let Err(e) = h.validate() {
                errs.merge_prefix("history", e);
                break;
            }
        }
        for v in self.winHistory.iter().flatten() {
            errs.check_finite("winHistory", *v, Some(0.0), Some(100.0));
            if !errs.is_empty() {
                break;
            }
        }
        errs.check_finite("blueWinRate", self.blueWinRate, Some(0.0), Some(100.0));
        if !LEAGUES.contains(&self.league.as_str()) {
            errs.push("literal_error", &["body", "league"], "Invalid league");
        }
        if let Err(e) = self.globalBans.validate() {
            errs.merge_prefix("globalBans", e);
        }
        if let Some(ref lanes) = self.shownLanes {
            errs.check_pick_lanes("shownLanes", lanes, 10);
        }
        for g in &mut self.seriesGames {
            if let Err(e) = g.validate() {
                errs.merge_prefix("seriesGames", e);
                break;
            }
        }
        errs.check_i64("updatedAt", self.updatedAt, None, Some(0), Some(MAX_EPOCH_MS));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Default, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct DraftSessionSaveRequest {
    #[serde(flatten)]
    pub session: DraftSessionStateSchema,
    #[serde(default)]
    pub baseUpdatedAt: Option<i64>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, i64, 20>")]
    pub sentVersions: Vec<i64>,
    #[serde(default, deserialize_with = "de_removed_games")]
    pub removedGames: IndexMap<String, String>,
}

impl Validate for DraftSessionSaveRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = match self.session.validate() {
            Ok(()) => ValidationErrors::new(),
            Err(e) => e,
        };
        if let Some(base) = self.baseUpdatedAt {
            errs.check_i64("baseUpdatedAt", base, None, Some(0), Some(MAX_EPOCH_MS));
        }
        for &v in &self.sentVersions {
            errs.check_i64("sentVersions", v, None, Some(0), Some(MAX_EPOCH_MS));
            if !errs.is_empty() {
                break;
            }
        }
        for k in self.removedGames.keys() {
            if k.chars().count() > 128 {
                errs.push(
                    "string_too_long",
                    &["body", "removedGames"],
                    "Removed game key must be at most 128 characters",
                );
                break;
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct RestoreGamesRequest {
    #[schema(value_type = HistoryScope, inline)]
    pub scope: String,
    #[serde(deserialize_with = "de_bounded_vec::<_, i64, 500>")]
    pub ids: Vec<i64>,
}

impl Validate for RestoreGamesRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !HISTORY_SCOPES.contains(&self.scope.as_str()) {
            errs.push("literal_error", &["body", "scope"], "scope must be 'personal' or 'team'");
        }
        if self.ids.is_empty() {
            errs.push("too_short", &["body", "ids"], "List should have at least 1 item");
        }
        for &id in &self.ids {
            if id <= 0 {
                errs.push("greater_than", &["body", "ids"], "Each ID must be greater than 0");
                break;
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

/// A deleted saved game as the trash lists it. `lost` means no button explains why it is gone.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct DeletedGame {
    pub id: i64,
    pub deleted_at: i64,
    pub expires_at: i64,
    #[serde(deserialize_with = "de_sqlite_bool")]
    pub lost: bool,
    #[schema(inline)]
    pub status: DeletedGameStatus,
    pub series: String,
    pub game_number: i64,
    pub blue_team: String,
    pub red_team: String,
    pub blue_picks: Vec<String>,
    pub red_picks: Vec<String>,
}

/// Ids of the games that are back, how many were skipped, and the new session for the personal history.
#[derive(Debug, Serialize, ToSchema)]
pub struct RestoreGamesResponse {
    pub restored: Vec<String>,
    pub skipped: i64,
    pub session: Option<DraftSessionStateSchema>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct PracticeHistoryEntrySchema {
    pub id: String,
    pub signature: String,
    pub recordedAt: String,
    #[serde(default = "default_one_i64")]
    pub gameNumber: i64,
    #[serde(default = "default_one_i64")]
    #[schema(value_type = BestOfCount, inline)]
    pub gameCount: i64,
    #[serde(default = "default_blue")]
    #[schema(value_type = DraftSide, inline)]
    pub startingSide: String,
    #[serde(default = "default_blue")]
    #[schema(value_type = DraftSide, inline)]
    pub playerSide: String,
    #[serde(deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub bluePicks: Vec<String>,
    #[serde(deserialize_with = "de_bounded_vec::<_, String, 5>")]
    pub redPicks: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub blueBans: Vec<String>,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 4>")]
    pub redBans: Vec<String>,
    #[serde(default = "default_fifty_f64")]
    pub playerEstimate: f64,
    #[serde(default)]
    pub previousEstimates: Option<IndexMap<String, Option<f64>>>,
    #[serde(default)]
    pub globalBans: Option<GlobalBanStateSchema>,
    #[serde(default, deserialize_with = "de_opt_bounded_vec::<_, RecordedDraftGameSchema, 7>")]
    pub seriesGames: Option<Vec<RecordedDraftGameSchema>>,
}

impl Validate for PracticeHistoryEntrySchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("id", &self.id, None, Some(64), None);
        errs.check_str("signature", &self.signature, Some(1), Some(512), None);
        errs.check_str("recordedAt", &self.recordedAt, Some(1), Some(64), None);
        errs.check_i64("gameNumber", self.gameNumber, None, Some(1), Some(7));
        if !matches!(self.gameCount, 1 | 3 | 5 | 7) {
            errs.push("literal_error", &["body", "gameCount"], "gameCount must be 1, 3, 5, or 7");
        }
        if !DRAFT_SIDES.contains(&self.startingSide.as_str()) {
            errs.push("literal_error", &["body", "startingSide"], "startingSide must be 'blue' or 'red'");
        }
        if !DRAFT_SIDES.contains(&self.playerSide.as_str()) {
            errs.push("literal_error", &["body", "playerSide"], "playerSide must be 'blue' or 'red'");
        }
        errs.check_str_list("bluePicks", &self.bluePicks, Some(5), Some(5), None, Some(64));
        errs.check_str_list("redPicks", &self.redPicks, Some(5), Some(5), None, Some(64));
        errs.check_str_list("blueBans", &self.blueBans, None, Some(4), None, Some(64));
        errs.check_str_list("redBans", &self.redBans, None, Some(4), None, Some(64));
        errs.check_finite("playerEstimate", self.playerEstimate, Some(0.0), Some(100.0));
        if let Some(ref prev) = self.previousEstimates {
            if prev.len() > 7 {
                errs.push("too_long", &["body", "previousEstimates"], "At most 7 previous estimates");
            }
            for (k, v) in prev {
                if k.parse::<i64>().map_or(true, |n| !(1..=7).contains(&n)) {
                    errs.push(
                        "value_error",
                        &["body", "previousEstimates"],
                        "Game number in previousEstimates must be between 1 and 7",
                    );
                    break;
                }
                if let Some(val) = v {
                    errs.check_finite("previousEstimates", *val, Some(0.0), Some(100.0));
                }
            }
        }
        if let Some(ref mut gb) = self.globalBans
            && let Err(e) = gb.validate()
        {
            errs.merge_prefix("globalBans", e);
        }
        if let Some(ref mut games) = self.seriesGames {
            for g in games {
                if let Err(e) = g.validate() {
                    errs.merge_prefix("seriesGames", e);
                    break;
                }
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
#[allow(non_snake_case)]
pub struct PracticeHistorySyncSchema {
    #[serde(default, deserialize_with = "de_bounded_vec::<_, PracticeHistoryEntrySchema, 1000>")]
    pub entries: Vec<PracticeHistoryEntrySchema>,
    #[serde(default)]
    pub updatedAt: i64,
    #[serde(default, deserialize_with = "de_bounded_vec::<_, String, 100>")]
    pub deletedIds: Vec<String>,
    #[serde(default)]
    pub clearedAt: i64,
}

impl Validate for PracticeHistorySyncSchema {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        for entry in &mut self.entries {
            if let Err(e) = entry.validate() {
                errs.merge_prefix("entries", e);
                break;
            }
        }
        errs.check_i64("updatedAt", self.updatedAt, None, Some(0), Some(MAX_EPOCH_MS));
        errs.check_str_list("deletedIds", &self.deletedIds, None, Some(100), None, Some(64));
        errs.check_i64("clearedAt", self.clearedAt, None, Some(0), Some(MAX_EPOCH_MS));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::ArchivedDraftGameSchema;
    use crate::extract::Validate;

    /// Old saves have no `shownLanes` and keep it unset; new ones keep what the board showed.
    #[test]
    fn saved_games_keep_shown_lanes_and_old_games_stay_unset() {
        let game = json!({"id": "1", "timestamp": "", "blueTeamName": "A", "redTeamName": "B", "bluePicks": ["Murad"]});
        let mut parsed: ArchivedDraftGameSchema = serde_json::from_value(game.clone()).unwrap();
        parsed.validate().unwrap();
        assert_eq!(parsed.shownLanes, None);

        let mut shown = game;
        shown["shownLanes"] = json!({"Murad": "Jungle"});
        let mut parsed: ArchivedDraftGameSchema = serde_json::from_value(shown).unwrap();
        parsed.validate().unwrap();
        assert_eq!(parsed.shownLanes.as_ref().and_then(|m| m.get("Murad")).map(String::as_str), Some("Jungle"));
        assert!(parsed.pickLanes.is_empty());
    }
}
