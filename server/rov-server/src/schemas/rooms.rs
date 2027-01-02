//! Live Draft Room request and response schemas.

use rov_core::draft_room::{AiMode, BAN_TIMER_SECONDS, ROOM_LEAGUES, RoomConfig, TeamId, TimeoutMode};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::common::*;
use crate::error::{ApiError, ApiResult};
use crate::extract::{Validate, ValidationErrors};

fn default_best_of() -> BestOfCount {
    BestOfCount(3)
}
fn default_timer() -> Option<u16> {
    Some(BAN_TIMER_SECONDS)
}
fn default_ai_mode() -> String {
    "off".into()
}
fn default_timeout_mode() -> String {
    "hover_or_pause".into()
}
fn default_team_a() -> String {
    "Team A".into()
}
fn default_team_b() -> String {
    "Team B".into()
}
fn default_side_a() -> String {
    "A".into()
}
fn default_global_league() -> String {
    "GLOBAL".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct LiveRoomConfig {
    #[schema(inline)]
    pub best_of: BestOfCount,
    pub global_ban: bool,
    #[schema(required = true)]
    pub timer_seconds: Option<u16>,
    #[schema(inline)]
    pub ai_mode: RoomAiMode,
    #[schema(inline)]
    pub timeout_mode: RoomTimeoutMode,
    pub team_a_name: String,
    pub team_b_name: String,
    #[schema(inline)]
    pub blue_side_team: SideTeam,
    #[schema(inline)]
    pub league: RoomLeague,
    pub reveal_hover: bool,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CreateLiveRoomRequest {
    #[serde(default = "default_best_of")]
    #[schema(inline)]
    pub best_of: BestOfCount,
    #[serde(default = "default_true")]
    pub global_ban: bool,
    #[serde(default = "default_timer")]
    pub timer_seconds: Option<u16>,
    #[serde(default = "default_ai_mode")]
    #[schema(value_type = RoomAiMode, inline)]
    pub ai_mode: String,
    #[serde(default = "default_timeout_mode")]
    #[schema(value_type = RoomTimeoutMode, inline)]
    pub timeout_mode: String,
    #[serde(default = "default_team_a")]
    #[schema(min_length = 1, max_length = 32)]
    pub team_a_name: String,
    #[serde(default = "default_team_b")]
    #[schema(min_length = 1, max_length = 32)]
    pub team_b_name: String,
    #[serde(default = "default_side_a")]
    #[schema(value_type = SideTeam, inline)]
    pub blue_side_team: String,
    #[serde(default = "default_global_league")]
    #[schema(value_type = RoomLeague, inline)]
    pub league: String,
    #[serde(default)]
    pub reveal_hover: bool,
}

impl Validate for CreateLiveRoomRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Some(secs) = self.timer_seconds
            && !(15..=120).contains(&secs)
        {
            errs.push("value_error", &["body", "timer_seconds"], "timer_seconds must be between 15 and 120");
        }
        if !ROOM_AI_MODES.contains(&self.ai_mode.as_str()) {
            errs.push("literal_error", &["body", "ai_mode"], "ai_mode must be 'off' or 'private'");
        }
        if !ROOM_TIMEOUT_MODES.contains(&self.timeout_mode.as_str()) {
            errs.push(
                "literal_error",
                &["body", "timeout_mode"],
                "timeout_mode must be 'hover_or_pause' or 'tournament'",
            );
        }
        self.team_a_name = self.team_a_name.trim().to_string();
        self.team_b_name = self.team_b_name.trim().to_string();
        errs.check_str("team_a_name", &self.team_a_name, Some(1), Some(32), None);
        errs.check_str("team_b_name", &self.team_b_name, Some(1), Some(32), None);
        if !SIDE_TEAMS.contains(&self.blue_side_team.as_str()) {
            errs.push("literal_error", &["body", "blue_side_team"], "blue_side_team must be 'A' or 'B'");
        }
        if !ROOM_LEAGUES.contains(&self.league.as_str()) {
            errs.push("literal_error", &["body", "league"], "Invalid league");
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

impl CreateLiveRoomRequest {
    pub fn into_room_config(self) -> ApiResult<RoomConfig> {
        let raw = RoomConfig {
            best_of: self.best_of.0,
            global_ban: self.global_ban,
            timer_seconds: self.timer_seconds,
            ai_mode: if self.ai_mode == "private" { AiMode::Private } else { AiMode::Off },
            timeout_mode: if self.timeout_mode == "tournament" {
                TimeoutMode::Tournament
            } else {
                TimeoutMode::HoverOrPause
            },
            team_a_name: self.team_a_name,
            team_b_name: self.team_b_name,
            blue_side_team: if self.blue_side_team == "B" { TeamId::B } else { TeamId::A },
            league: self.league,
            reveal_hover: self.reveal_hover,
        };
        raw.validate().map_err(|e| ApiError::new(422, e.message()))
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CreateLiveRoomResponse {
    pub room_code: String,
    pub expires_at: i64,
    pub host_token: String,
    pub blue_token: String,
    pub red_token: String,
    pub spectator_token: String,
    pub config: LiveRoomConfig,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct LiveRoomPublicInfo {
    pub room_code: String,
    #[schema(inline)]
    pub status: RoomStatusEnum,
    pub team_a_name: String,
    pub team_b_name: String,
    #[schema(inline)]
    pub best_of: BestOfCount,
    pub global_ban: bool,
    #[schema(inline)]
    pub ai_mode: RoomAiMode,
    pub expires_at: i64,
    pub active_connections: i64,
}
