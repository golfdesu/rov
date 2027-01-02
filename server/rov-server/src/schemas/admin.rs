//! Telemetry, survey, feedback, inbox, announcement, and owner dashboard schemas.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use super::common::*;
use crate::extract::{Validate, ValidationErrors, de_opt_bounded_vec};

pub const TELEMETRY_KEYS: &[&str] = &[
    "draft_completed_18",
    "practice_completed_18",
    "ai_adopt_top1",
    "ai_adopt_top2_5",
    "ai_adopt_top6_10",
    "ai_adopt_offmeta",
    "league_GLOBAL",
    "league_RPL",
    "league_GCS",
    "league_AOG",
    "league_INTL",
    "mode_bo1",
    "mode_bo3",
    "mode_bo5",
    "mode_bo7",
    "feat_timer_start",
    "feat_pick_lane",
    "feat_replace_hero",
    "feat_practice_hints_off",
    "tab_practice",
    "tab_rank",
    "tab_room",
    "tab_tier",
    "rank_hide_hero",
    "rank_game_started",
    "tab_analytics",
    "tab_plans",
    "tab_profile",
    "feat_scouting_pdf",
    "feat_scouting_report",
    "feat_opponent_prep",
    "feat_hero_pools",
    "feat_global_ban",
    "feat_tier_custom",
    "feat_meta_explorer",
    "feat_replay_open",
    "feat_history_export",
    "feat_history_import",
    "feat_practice_history",
    "feat_practice_review",
    "game_plan_vote_up",
    "game_plan_vote_down",
    "draft_save_limit_blocked",
    "plans_cta_shown",
    "plans_cta_clicked",
    "rank_upgrade_toast_shown",
    "rank_upgrade_cta_clicked",
    "rank_engaged",
    "rank_inspect_opened",
    "rank_results_failed",
    "feat_share_card",
    "feat_share_scrim_card",
    "ui_error_boundary",
    "client_runtime_error",
    "draft_started",
    "practice_started",
    "auth_skip_guest",
];

const CLIENT_ID_PATTERN: &str = "^[a-zA-Z0-9_-]+$";
const MAX_SCHEDULE_EPOCH_S: i64 = rov_db::MAX_EPOCH_MS / 1000;

fn default_update() -> String {
    "update".into()
}
fn default_all() -> String {
    "all".into()
}

// --- Requests ---

#[derive(Debug, Deserialize, ToSchema)]
pub struct DailyVisitRequest {
    pub client_id: String,
    #[serde(default)]
    #[schema(value_type = Option<DeviceType>, inline)]
    pub device_type: Option<String>,
}

impl Validate for DailyVisitRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("client_id", &self.client_id, Some(8), Some(64), Some(CLIENT_ID_PATTERN));
        if let Some(ref dt) = self.device_type
            && !DEVICE_TYPES.contains(&dt.as_str())
        {
            errs.push("literal_error", &["body", "device_type"], "device_type must be 'mobile' or 'desktop'");
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PageVisitRequest {
    pub client_id: String,
    #[schema(value_type = TrackedPage, inline)]
    pub page: String,
}

impl Validate for PageVisitRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("client_id", &self.client_id, Some(8), Some(64), Some(CLIENT_ID_PATTERN));
        if !TRACKED_PAGES.contains(&self.page.as_str()) {
            errs.push("literal_error", &["body", "page"], "Invalid page name");
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PricingSurveyRequest {
    #[schema(value_type = SurveyChoice, inline)]
    pub choice: String,
    #[serde(default)]
    pub client_id: Option<String>,
}

impl Validate for PricingSurveyRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !SURVEY_CHOICES.contains(&self.choice.as_str()) {
            errs.push("literal_error", &["body", "choice"], "choice must be 'willing' or 'not_willing'");
        }
        if let Some(ref cid) = self.client_id {
            errs.check_str("client_id", cid, Some(8), Some(64), Some(CLIENT_ID_PATTERN));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct FeedbackSubmitRequest {
    pub message: String,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub page_context: Option<String>,
}

impl Validate for FeedbackSubmitRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        errs.check_str("message", &self.message, Some(2), Some(1500), None);
        if errs.is_empty() {
            let clean = rov_db::py_strip(&self.message).to_string();
            let n = clean.chars().count();
            if n < 2 {
                errs.push("value_error", &["body", "message"], "Feedback message must be at least 2 characters");
            } else if n > 1500 {
                errs.push("value_error", &["body", "message"], "Feedback message must not exceed 1500 characters");
            } else {
                self.message = clean;
            }
        }
        if let Some(ref cid) = self.client_id {
            errs.check_str("client_id", cid, Some(8), Some(64), Some(CLIENT_ID_PATTERN));
        }
        if let Some(ref pc) = self.page_context {
            errs.check_str("page_context", pc, None, Some(32), Some(CLIENT_ID_PATTERN));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

fn telemetry_events_schema() -> utoipa::openapi::RefOr<utoipa::openapi::schema::Schema> {
    use utoipa::openapi::schema::{AdditionalProperties, ObjectBuilder, Schema, SchemaType, Type};
    utoipa::openapi::RefOr::T(Schema::Object(
        ObjectBuilder::new()
            .schema_type(SchemaType::Type(Type::Object))
            .max_properties(Some(20))
            .additional_properties(Some(AdditionalProperties::RefOr(
                ObjectBuilder::new().schema_type(SchemaType::Type(Type::Integer)).into(),
            )))
            .build(),
    ))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TelemetryEventRequest {
    #[serde(default)]
    #[schema(schema_with = telemetry_events_schema)]
    pub events: IndexMap<String, i64>,
    #[serde(default)]
    pub client_id: Option<String>,
}

impl Validate for TelemetryEventRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if self.events.len() > 20 {
            errs.push("too_long", &["body", "events"], "At most 20 telemetry events per request");
        }
        for (k, &n) in &self.events {
            if !TELEMETRY_KEYS.contains(&k.as_str()) {
                errs.push("literal_error", &["body", "events"], format!("Unknown telemetry key '{k}'"));
                break;
            }
            if !(1..=50).contains(&n) {
                errs.push("value_error", &["body", "events"], format!("Invalid event increment for {k}"));
                break;
            }
        }
        if let Some(ref cid) = self.client_id {
            errs.check_str("client_id", cid, Some(8), Some(64), Some(CLIENT_ID_PATTERN));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct InboxMessageCreate {
    #[serde(default)]
    pub target_user_id: Option<i64>,
    #[serde(default)]
    pub target_username: Option<String>,
    #[serde(default)]
    pub reply_to_feedback_id: Option<i64>,
    #[serde(default = "default_update")]
    #[schema(value_type = InboxCategory, inline)]
    pub category: String,
    pub title: String,
    pub body: String,
}

impl Validate for InboxMessageCreate {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Some(id) = self.target_user_id {
            errs.check_i64("target_user_id", id, Some(0), None, Some(SQLITE_MAX_INT));
        }
        if let Some(ref uname) = self.target_username {
            errs.check_str("target_username", uname, None, Some(33), Some(r"^@?[a-zA-Z0-9_.-]{3,32}$"));
        }
        if let Some(id) = self.reply_to_feedback_id {
            errs.check_i64("reply_to_feedback_id", id, Some(0), None, Some(SQLITE_MAX_INT));
        }
        if !INBOX_CATEGORIES.contains(&self.category.as_str()) {
            errs.push("literal_error", &["body", "category"], "Invalid inbox category");
        }
        self.title = self.title.trim().to_string();
        self.body = self.body.trim().to_string();
        errs.check_str("title", &self.title, Some(1), Some(160), None);
        errs.check_str("body", &self.body, Some(1), Some(2000), None);
        let (by_id, by_name) = (self.target_user_id.is_some(), self.target_username.is_some());
        if by_id && by_name {
            errs.push("value_error", &["body"], "Specify a single recipient");
        } else if !(by_id || by_name) {
            errs.push("value_error", &["body"], "A personal inbox message requires a recipient");
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct AdminNotificationsReadRequest {
    #[serde(default, deserialize_with = "de_opt_bounded_vec::<_, i64, 100>")]
    pub notification_ids: Option<Vec<i64>>,
}

impl Validate for AdminNotificationsReadRequest {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if let Some(ref ids) = self.notification_ids {
            for &id in ids {
                if id < 1 {
                    errs.push("greater_than_equal", &["body", "notification_ids"], "Each ID must be >= 1");
                    break;
                }
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AnnouncementWrite {
    #[serde(default = "default_update")]
    #[schema(value_type = AnnouncementTone, inline)]
    pub tone: String,
    #[serde(default = "default_all")]
    #[schema(value_type = AnnouncementAudience, inline)]
    pub audience: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub cta_label: Option<String>,
    #[serde(default)]
    pub cta_url: Option<String>,
    #[serde(default = "default_true")]
    pub is_active: bool,
    #[serde(default)]
    pub starts_at: Option<i64>,
    #[serde(default)]
    pub ends_at: Option<i64>,
}

impl Validate for AnnouncementWrite {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        let mut errs = ValidationErrors::new();
        if !rov_db::ANNOUNCEMENT_TONES.contains(&self.tone.as_str()) {
            errs.push("literal_error", &["body", "tone"], "Invalid announcement tone");
        }
        if !rov_db::ANNOUNCEMENT_AUDIENCES.contains(&self.audience.as_str()) {
            errs.push("literal_error", &["body", "audience"], "Invalid announcement audience");
        }
        self.title = self.title.trim().to_string();
        self.body = self.body.trim().to_string();
        errs.check_str("title", &self.title, Some(1), Some(160), None);
        errs.check_str("body", &self.body, Some(1), Some(2000), None);
        if let Some(ref mut label) = self.cta_label {
            *label = label.trim().to_string();
            errs.check_str("cta_label", label, None, Some(60), None);
        }
        if let Some(ref mut url) = self.cta_url {
            *url = url.trim().to_string();
            errs.check_str("cta_url", url, None, Some(300), None);
        }
        if let Some(ts) = self.starts_at {
            errs.check_i64("starts_at", ts, Some(0), None, Some(MAX_SCHEDULE_EPOCH_S));
        }
        if let Some(ts) = self.ends_at {
            errs.check_i64("ends_at", ts, Some(0), None, Some(MAX_SCHEDULE_EPOCH_S));
        }
        if errs.is_empty() { Ok(()) } else { Err(errs) }
    }
}

// --- OpenAPI response schemas ---

#[derive(Debug, Serialize, ToSchema)]
pub struct DailyVisitResponse {
    pub recorded: bool,
    pub visit_date: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PricingSurveyResponse {
    pub recorded: bool,
    #[schema(inline)]
    pub choice: SurveyChoice,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FeedbackSubmitResponse {
    pub recorded: bool,
    pub id: i64,
    pub created_at_th: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TelemetryEventResponse {
    pub recorded: bool,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AdminInboxMessageSchema {
    pub id: i64,
    #[schema(required = true)]
    pub target_user_id: Option<i64>,
    #[schema(required = true)]
    pub target_username: Option<String>,
    #[schema(required = true)]
    pub reply_to_feedback_id: Option<i64>,
    #[schema(inline)]
    pub category: InboxCategory,
    pub title: String,
    pub body: String,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AdminNotificationSchema {
    pub id: i64,
    #[schema(inline)]
    pub kind: AdminNotifKind,
    pub title: String,
    pub body: String,
    pub title_th: String,
    pub body_th: String,
    #[serde(default)]
    pub actor_username: Option<String>,
    #[schema(inline)]
    pub target_section: AdminNotifSection,
    pub created_at: String,
    #[serde(deserialize_with = "de_sqlite_bool")]
    pub is_read: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AdminNotificationsResponse {
    pub notifications: Vec<AdminNotificationSchema>,
    pub unread_count: i64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AnnouncementSchema {
    pub id: i64,
    #[schema(inline)]
    pub tone: AnnouncementTone,
    #[schema(inline)]
    pub audience: AnnouncementAudience,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub cta_label: Option<String>,
    #[serde(default)]
    pub cta_url: Option<String>,
    #[serde(deserialize_with = "de_sqlite_bool")]
    pub is_active: bool,
    #[serde(default)]
    pub starts_at: Option<i64>,
    #[serde(default)]
    pub ends_at: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AnnouncementsResponse {
    pub announcements: Vec<AnnouncementSchema>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AdminUserActivitySchema {
    pub id: i64,
    pub username: String,
    pub display_name: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default = "default_password")]
    pub auth_provider: String,
    pub created_at_th: String,
    #[serde(default)]
    pub active_days: i64,
    #[serde(default)]
    pub first_visit: Option<String>,
    #[serde(default)]
    pub last_visit: Option<String>,
    #[serde(default)]
    pub saved_series_games: i64,
    #[serde(default)]
    pub draft_step_index: i64,
    #[serde(default)]
    pub last_draft_save_th: Option<String>,
    #[serde(default)]
    pub practice_games: i64,
    #[serde(default)]
    pub practice_weekly_used: i64,
    #[serde(default)]
    pub game_plan_weekly_used: i64,
    #[serde(default)]
    pub predict_weekly_used: i64,
    #[serde(default)]
    pub rank_games: i64,
    #[serde(default)]
    pub last_practice_save_th: Option<String>,
    #[serde(default)]
    pub predict_calls: i64,
    #[serde(default)]
    pub draft_save_calls: i64,
    #[serde(default)]
    pub active_sessions: i64,
    #[serde(default)]
    #[schema(inline)]
    pub survey_choice: Option<SurveyChoice>,
    #[serde(default)]
    pub pass_tier: Option<String>,
    #[serde(default)]
    #[schema(inline)]
    pub pass_source: Option<PassSource>,
    #[serde(default)]
    pub pass_expires_at_th: Option<String>,
    #[serde(default)]
    pub pass_days_left: Option<i64>,
    #[serde(default)]
    pub pass_team_owner: Option<String>,
}

fn default_password() -> String {
    "password".into()
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AdminGuestClientSchema {
    pub client_id: String,
    #[serde(default)]
    pub active_days: i64,
    #[serde(default)]
    pub first_visit: Option<String>,
    #[serde(default)]
    pub last_visit: Option<String>,
    #[serde(default)]
    pub predict_calls: i64,
    #[serde(default)]
    pub device_type: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AdminUsersResponse {
    pub generated_at_th: String,
    pub total_users: i64,
    pub users: Vec<AdminUserActivitySchema>,
    pub top_guest_clients: Vec<AdminGuestClientSchema>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AdminFeedbackItemSchema {
    pub id: i64,
    pub message: String,
    #[serde(deserialize_with = "de_sqlite_bool")]
    pub is_guest: bool,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub page_context: Option<String>,
    pub created_at_th: String,
    #[serde(default)]
    pub user_id: Option<i64>,
    #[serde(default)]
    pub reply_count: i64,
    #[serde(default)]
    pub last_replied_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct AdminFeedbackResponse {
    pub generated_at_th: String,
    pub total: i64,
    pub today: i64,
    pub member_total: i64,
    pub guest_total: i64,
    pub items: Vec<AdminFeedbackItemSchema>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct HistoryEventGame {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub fields: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct HistoryEvent {
    pub id: i64,
    pub created_at: String,
    pub username: String,
    #[serde(default)]
    pub actor: Option<String>,
    #[schema(inline)]
    pub scope: HistoryScope,
    pub action: String,
    pub cause: String,
    pub game_count: i64,
    #[serde(default)]
    pub games_before: Option<i64>,
    #[serde(default)]
    pub games_after: Option<i64>,
    pub games: Vec<HistoryEventGame>,
    #[serde(default)]
    pub client_build: Option<String>,
    #[serde(default)]
    pub device: Option<String>,
}

/// Owner view of saved-game changes; `unknown_7d` counts losses no button explains.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct HistoryEventsResponse {
    pub items: Vec<HistoryEvent>,
    pub unknown_7d: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AdminStatsResponse {
    pub generated_at_th: String,
    pub users: IndexMap<String, Value>,
    pub survey: IndexMap<String, Value>,
    pub feedback: Option<IndexMap<String, Value>>,
    pub billing: Option<IndexMap<String, Value>>,
    pub cloudflare: Option<IndexMap<String, Value>>,
    pub retention: Option<IndexMap<String, Value>>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AdminAnalyticsResponse {
    pub generated_at_th: String,
    pub markov_retention: IndexMap<String, Value>,
    pub kaplan_meier_survival: Option<IndexMap<String, Value>>,
    pub btyd_alive: Option<IndexMap<String, Value>>,
    pub bayesian_wtp: IndexMap<String, Value>,
    pub member_vs_guest_retention: IndexMap<String, Value>,
    pub usage_distribution: IndexMap<String, Value>,
    pub load_forecast: IndexMap<String, Value>,
    pub ai_trust: IndexMap<String, Value>,
    pub latency: IndexMap<String, Value>,
    pub guest_vs_member_predicts: IndexMap<String, Value>,
    pub feature_usage: IndexMap<String, Value>,
    pub behavioral_signals: Option<Vec<IndexMap<String, Value>>>,
    pub experiment_guardrails: Option<IndexMap<String, Value>>,
    pub user_btyd_scores: Option<IndexMap<String, IndexMap<String, Value>>>,
}

/// Owner growth report: daily trend, member funnel, expired-promo win-back list and Ranked usage.
#[derive(Debug, Serialize, ToSchema)]
pub struct AdminGrowthResponse {
    pub generated_at_th: String,
    pub trend: Vec<IndexMap<String, Value>>,
    pub funnel: IndexMap<String, Value>,
    pub promo_expired: IndexMap<String, Value>,
    pub ranked: IndexMap<String, Value>,
    pub pages_7d: Option<IndexMap<String, Value>>,
}
