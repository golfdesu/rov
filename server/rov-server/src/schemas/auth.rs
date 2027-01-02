//! Account, profile, usage, inbox, and health schemas.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use super::billing::BillingPackage;
use super::common::*;
use crate::extract::{PatchField, Validate, ValidationErrors, de_opt_bounded_vec};

#[derive(Debug, Deserialize, ToSchema)]
pub struct AuthLoginRequest {
    pub username: String,
    pub password: String,
}

impl Validate for AuthLoginRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("username", &self.username, Some(3), Some(32), None);
        errs.check_str("password", &self.password, Some(1), Some(128), None);
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct AuthRegisterRequest {
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub display_name: Option<String>,
}

impl Validate for AuthRegisterRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("username", &self.username, Some(3), Some(32), Some("^[a-zA-Z0-9_.-]+$"));
        errs.check_str("password", &self.password, Some(6), Some(128), None);
        if let Some(ref name) = self.display_name {
            errs.check_str("display_name", name, None, Some(40), None);
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AuthProfileRequest {
    pub user_id: i64,
    pub display_name: String,
}

impl Validate for AuthProfileRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("user_id", self.user_id, Some(0), None, None);
        self.display_name = self.display_name.trim().to_string();
        errs.check_str("display_name", &self.display_name, Some(1), Some(40), None);
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AuthUsernameRequest {
    pub user_id: i64,
    pub username: String,
}

impl Validate for AuthUsernameRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("user_id", self.user_id, Some(0), None, None);
        self.username = self.username.trim().to_string();
        errs.check_str("username", &self.username, Some(3), Some(32), Some("^[a-zA-Z0-9_.-]+$"));
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AuthAppearanceRequest {
    pub user_id: i64,
    #[serde(default)]
    #[schema(value_type = Option<ThemeName>, inline)]
    pub theme: PatchField<String>,
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub name_frame_color: PatchField<String>,
}

impl Validate for AuthAppearanceRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_i64("user_id", self.user_id, Some(0), None, None);
        if let PatchField::Value(ref mut t) = self.theme {
            *t = t.trim().to_string();
            errs.check_str("theme", t, Some(1), Some(32), None);
            if !rov_db::VALID_THEMES.contains(&t.as_str()) {
                errs.push("literal_error", &["body", "theme"], format!("Invalid theme '{t}'"));
            }
        }
        if let PatchField::Value(ref mut color) = self.name_frame_color {
            *color = color.trim().to_string();
            errs.check_str("name_frame_color", color, Some(7), Some(7), Some("^#[0-9a-fA-F]{6}$"));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct InboxReadRequest {
    #[serde(default, deserialize_with = "de_opt_bounded_vec::<_, i64, 30>")]
    pub message_ids: Option<Vec<i64>>,
}

impl Validate for InboxReadRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Some(ref ids) = self.message_ids {
            for &id in ids {
                if id <= 0 {
                    errs.push("greater_than", &["body", "message_ids"], "Input should be greater than 0");
                    break;
                }
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

// --- OpenAPI response schemas ---

#[derive(Debug, Serialize, ToSchema)]
pub struct UsageCounts {
    pub predict: i64,
    pub draft_saves: i64,
    pub practice: i64,
    pub ranked_games: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct UsageWeek {
    pub week_start: String,
    pub predict: i64,
    pub draft_saves: i64,
    pub practice: i64,
    pub ranked_games: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct UserUsageResponse {
    pub totals: UsageCounts,
    pub weeks: Vec<UsageWeek>,
    pub game_plan_week_used: i64,
    pub reset_at: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PlanGroupSeats {
    pub duo: i64,
    pub business: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PlanLimits {
    pub free_weekly_predict: i64,
    pub guest_daily_predict: i64,
    pub free_weekly_practice: i64,
    pub guest_weekly_practice: i64,
    pub free_weekly_game_plan: i64,
    pub guest_history: i64,
    pub free_history: i64,
    pub paid_history: i64,
    pub free_hero_pools: i64,
    pub paid_hero_pools: i64,
    pub team_history: i64,
    pub team_hero_pools: i64,
    pub group_seats: PlanGroupSeats,
    pub free_rooms: i64,
    pub paid_rooms: i64,
    pub free_room_hours: i64,
    pub paid_room_hours: i64,
    pub free_room_best_of: i64,
    pub room_best_of: i64,
    pub free_ranked_pool_per_lane: i64,
    pub ranked_pool_per_lane: i64,
    pub free_rank_hide: i64,
    pub trash_retention_days: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PlanCatalog {
    pub packages: Vec<BillingPackage>,
    pub limits: PlanLimits,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AuthUserSchema {
    pub id: i64,
    pub username: String,
    pub display_name: String,
    pub email: Option<String>,
    #[schema(inline)]
    pub auth_provider: AuthProvider,
    pub display_name_is_custom: bool,
    pub display_label: String,
    pub display_name_changes_remaining: i64,
    pub display_name_next_change_at: Option<i64>,
    pub username_next_change_at: Option<i64>,
    #[schema(inline)]
    pub theme: ThemeName,
    pub name_frame_color: Option<String>,
    pub stripe_sandbox_enabled: bool,
    pub stripe_livemode: bool,
    pub draft_history_limit: Option<i64>,
    pub practice_history_limit: Option<i64>,
    pub practice_weekly_used: Option<i64>,
    pub practice_weekly_limit: Option<i64>,
    pub practice_weekly_reset_at: Option<i64>,
    pub predict_weekly_used: Option<i64>,
    pub predict_weekly_limit: Option<i64>,
    pub predict_weekly_reset_at: Option<i64>,
    pub is_paid: bool,
    #[schema(inline)]
    pub pass_tier: Option<BillingTier>,
    #[schema(inline)]
    pub pass_source: Option<PassSource>,
    pub pass_expires_at: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AuthStatusResponse {
    pub authenticated: bool,
    pub user: Option<AuthUserSchema>,
    pub google_login_enabled: bool,
    pub discord_login_enabled: bool,
    pub pricing_survey_answered: bool,
    #[schema(inline)]
    pub pricing_survey_choice: Option<SurveyChoice>,
    pub is_admin: bool,
    pub stripe_sandbox_enabled: bool,
    pub stripe_livemode: bool,
    pub free_promo_until: Option<i64>,
    pub plan_catalog: Option<PlanCatalog>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct InboxMessageSchema {
    pub id: i64,
    #[schema(inline)]
    pub category: InboxCategory,
    pub title: String,
    pub body: String,
    pub title_th: Option<String>,
    pub body_th: Option<String>,
    pub created_at: String,
    pub reply_to_feedback_id: Option<i64>,
    pub quoted_feedback: Option<String>,
    pub is_read: bool,
    pub is_broadcast: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct InboxResponse {
    pub messages: Vec<InboxMessageSchema>,
    pub unread_count: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct HealthResponse {
    pub status: String,
    pub model_loaded: bool,
    pub architecture: Option<String>,
    pub num_heroes: Option<i64>,
    pub val_loss: Option<f64>,
    pub dataset_metadata: Option<serde_json::Map<String, Value>>,
}
