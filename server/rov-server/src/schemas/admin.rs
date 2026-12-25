//! Telemetry, survey, feedback and owner dashboard models.

use serde_json::{Map, Value, json};

use super::common::*;
use crate::model::*;

static CLIENT_ID: Ty = Ty::Str(StrC { min: Some(8), max: Some(64), pattern: Some("^[a-zA-Z0-9_-]+$"), strip: false });
static ANY_KEY: Ty = Ty::Str(str_c(None, None));
static STR: Ty = Ty::Str(str_c(None, None));
static INT: Ty = Ty::Int(int_c(false, None, None));
static ANY_DICT: Ty = Ty::Dict { key: &ANY_KEY, val: &ANY, max: None };
static DEVICE: Ty = Ty::StrLit(&["mobile", "desktop"]);
static SURVEY_CHOICE: Ty = Ty::StrLit(&["willing", "not_willing"]);
static PASS_SOURCE: Ty = Ty::StrLit(&["paid", "promo_free", "gift", "team_member", "manual"]);

pub static DAILY_VISIT_REQ: Model = Model {
    name: "DailyVisitRequest",
    fields: &[
        field(
            "client_id",
            Ty::Str(StrC { min: Some(8), max: Some(64), pattern: Some("^[a-zA-Z0-9_-]+$"), strip: false }),
        ),
        opt("device_type", Ty::Opt(&DEVICE), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PAGE_VISIT_REQ: Model = Model {
    name: "PageVisitRequest",
    fields: &[
        field(
            "client_id",
            Ty::Str(StrC { min: Some(8), max: Some(64), pattern: Some("^[a-zA-Z0-9_-]+$"), strip: false }),
        ),
        field(
            "page",
            Ty::StrLit(&[
                "draft",
                "practice",
                "rank",
                "tier",
                "meta",
                "counter",
                "room",
                "analytics",
                "plans",
                "profile",
            ]),
        ),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PRICING_SURVEY_REQ: Model = Model {
    name: "PricingSurveyRequest",
    fields: &[field("choice", Ty::StrLit(&["willing", "not_willing"])), opt("client_id", Ty::Opt(&CLIENT_ID), null)],
    extra: Extra::Ignore,
    after: None,
};

static FEEDBACK_MESSAGE: Ty = Ty::Str(str_c(Some(2), Some(1500)));
pub static FEEDBACK_REQ: Model = Model {
    name: "FeedbackSubmitRequest",
    fields: &[
        field(
            "message",
            Ty::After(&FEEDBACK_MESSAGE, |v| {
                let clean = rov_db::py_strip(v.as_str().unwrap_or_default()).to_string();
                let n = clean.chars().count();
                if n < 2 {
                    Err("Feedback message must be at least 2 characters".into())
                } else if n > 1500 {
                    Err("Feedback message must not exceed 1500 characters".into())
                } else {
                    Ok(Value::String(clean))
                }
            }),
        ),
        opt("client_id", Ty::Opt(&CLIENT_ID), null),
        opt("page_context", Ty::Opt(&PAGE_CONTEXT), null),
    ],
    extra: Extra::Ignore,
    after: None,
};
static PAGE_CONTEXT: Ty = Ty::Str(StrC { min: None, max: Some(32), pattern: Some("^[a-zA-Z0-9_-]+$"), strip: false });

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
static TELEMETRY_KEY: Ty = Ty::StrLit(TELEMETRY_KEYS);
static EVENTS: Ty = Ty::Dict { key: &TELEMETRY_KEY, val: &INT, max: Some(20) };

pub static TELEMETRY_EVENT_REQ: Model = Model {
    name: "TelemetryEventRequest",
    fields: &[
        opt(
            "events",
            Ty::After(&EVENTS, |v| {
                for (k, n) in v.as_object().into_iter().flatten() {
                    let n = n.as_i64().unwrap_or(0);
                    if !(1..=50).contains(&n) {
                        return Err(format!("Invalid event increment for {k}"));
                    }
                }
                Ok(v)
            }),
            empty_obj,
        ),
        opt("client_id", Ty::Opt(&CLIENT_ID), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

static INBOX_ID: Ty = Ty::Int(IntC { strict: true, gt: Some(0), ge: None, lt: None, le: Some(i64::MAX) });
static TARGET_USERNAME: Ty =
    Ty::Str(StrC { min: None, max: Some(33), pattern: Some(r"^@?[a-zA-Z0-9_.-]{3,32}$"), strip: false });
fn update() -> Value {
    json!("update")
}

fn single_recipient(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    let (by_id, by_name) = (!m["target_user_id"].is_null(), !m["target_username"].is_null());
    if by_id && by_name {
        return Err("Specify a single recipient".into());
    }
    if !(by_id || by_name) {
        return Err("A personal inbox message requires a recipient".into());
    }
    Ok(())
}

pub static INBOX_MESSAGE_CREATE: Model = Model {
    name: "InboxMessageCreate",
    fields: &[
        opt("target_user_id", Ty::Opt(&INBOX_ID), null),
        opt("target_username", Ty::Opt(&TARGET_USERNAME), null),
        opt("reply_to_feedback_id", Ty::Opt(&INBOX_ID), null),
        opt("category", Ty::StrLit(&["update", "direct", "billing", "promo"]), update),
        field("title", Ty::Str(StrC { min: Some(1), max: Some(160), pattern: None, strip: true })),
        field("body", Ty::Str(StrC { min: Some(1), max: Some(2000), pattern: None, strip: true })),
    ],
    extra: Extra::Ignore,
    after: Some(single_recipient),
};

pub static ADMIN_INBOX_MESSAGE: Model = Model {
    name: "AdminInboxMessageSchema",
    fields: &[
        field("id", Ty::Int(int_c(false, None, None))),
        field("target_user_id", Ty::Opt(&INT)),
        field("target_username", Ty::Opt(&STR)),
        field("reply_to_feedback_id", Ty::Opt(&INT)),
        field("category", Ty::StrLit(&["update", "direct", "billing", "promo"])),
        field("title", Ty::Str(str_c(None, None))),
        field("body", Ty::Str(str_c(None, None))),
        field("created_at", Ty::Str(str_c(None, None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

static ADMIN_NOTIF_ID_LIST: Ty =
    Ty::List { item: &Ty::Int(int_c(true, Some(1), Some(i64::MAX))), min: None, max: Some(100) };

pub static ADMIN_NOTIFICATION_SCHEMA: Model = Model {
    name: "AdminNotificationSchema",
    fields: &[
        field("id", Ty::Int(int_c(false, None, None))),
        field("kind", Ty::StrLit(&rov_db::ADMIN_NOTIFICATION_KINDS)),
        field("title", Ty::Str(str_c(None, None))),
        field("body", Ty::Str(str_c(None, None))),
        field("title_th", Ty::Str(str_c(None, None))),
        field("body_th", Ty::Str(str_c(None, None))),
        opt("actor_username", Ty::Opt(&STR), null),
        field("target_section", Ty::StrLit(&rov_db::ADMIN_NOTIFICATION_SECTIONS)),
        field("created_at", Ty::Str(str_c(None, None))),
        field("is_read", Ty::Bool),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static ADMIN_NOTIFICATIONS_RESPONSE: Model = Model {
    name: "AdminNotificationsResponse",
    fields: &[
        field("notifications", Ty::List { item: &Ty::Model(&ADMIN_NOTIFICATION_SCHEMA), min: None, max: None }),
        field("unread_count", Ty::Int(int_c(false, Some(0), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static ADMIN_NOTIFICATIONS_READ_REQ: Model = Model {
    name: "AdminNotificationsReadRequest",
    fields: &[opt("notification_ids", Ty::Opt(&ADMIN_NOTIF_ID_LIST), null)],
    extra: Extra::Ignore,
    after: None,
};

fn d_all() -> Value {
    json!("all")
}

fn d_true() -> Value {
    json!(true)
}

static CTA_LABEL: Ty = Ty::Str(StrC { min: None, max: Some(60), pattern: None, strip: true });
static CTA_URL: Ty = Ty::Str(StrC { min: None, max: Some(300), pattern: None, strip: true });
const MAX_SCHEDULE_EPOCH_S: i64 = rov_db::MAX_EPOCH_MS / 1000;
static SCHEDULE_EPOCH: Ty =
    Ty::Int(IntC { strict: true, gt: Some(0), ge: None, lt: None, le: Some(MAX_SCHEDULE_EPOCH_S) });

pub static ANNOUNCEMENT_WRITE: Model = Model {
    name: "AnnouncementWrite",
    fields: &[
        opt("tone", Ty::StrLit(&rov_db::ANNOUNCEMENT_TONES), update),
        opt("audience", Ty::StrLit(&rov_db::ANNOUNCEMENT_AUDIENCES), d_all),
        field("title", Ty::Str(StrC { min: Some(1), max: Some(160), pattern: None, strip: true })),
        field("body", Ty::Str(StrC { min: Some(1), max: Some(2000), pattern: None, strip: true })),
        opt("cta_label", Ty::Opt(&CTA_LABEL), null),
        opt("cta_url", Ty::Opt(&CTA_URL), null),
        opt("is_active", Ty::Bool, d_true),
        opt("starts_at", Ty::Opt(&SCHEDULE_EPOCH), null),
        opt("ends_at", Ty::Opt(&SCHEDULE_EPOCH), null),
    ],
    extra: Extra::Forbid,
    after: None,
};

pub static ANNOUNCEMENT_SCHEMA: Model = Model {
    name: "AnnouncementSchema",
    fields: &[
        field("id", Ty::Int(int_c(false, None, None))),
        field("tone", Ty::StrLit(&rov_db::ANNOUNCEMENT_TONES)),
        field("audience", Ty::StrLit(&rov_db::ANNOUNCEMENT_AUDIENCES)),
        field("title", Ty::Str(str_c(None, None))),
        field("body", Ty::Str(str_c(None, None))),
        opt("cta_label", Ty::Opt(&STR), null),
        opt("cta_url", Ty::Opt(&STR), null),
        field("is_active", Ty::Bool),
        opt("starts_at", Ty::Opt(&INT), null),
        opt("ends_at", Ty::Opt(&INT), null),
        field("created_at", Ty::Str(str_c(None, None))),
        field("updated_at", Ty::Str(str_c(None, None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static ANNOUNCEMENTS_RESPONSE: Model = Model {
    name: "AnnouncementsResponse",
    fields: &[field("announcements", Ty::List { item: &Ty::Model(&ANNOUNCEMENT_SCHEMA), min: None, max: None })],
    extra: Extra::Ignore,
    after: None,
};

fn password() -> Value {
    json!("password")
}

pub static ADMIN_USER_ACTIVITY: Model = Model {
    name: "AdminUserActivitySchema",
    fields: &[
        field("id", Ty::Int(int_c(false, None, None))),
        field("username", Ty::Str(str_c(None, None))),
        field("display_name", Ty::Str(str_c(None, None))),
        opt("email", Ty::Opt(&STR), null),
        opt("auth_provider", Ty::Str(str_c(None, None)), password),
        field("created_at_th", Ty::Str(str_c(None, None))),
        opt("active_days", Ty::Int(int_c(false, None, None)), zero),
        opt("first_visit", Ty::Opt(&STR), null),
        opt("last_visit", Ty::Opt(&STR), null),
        opt("saved_series_games", Ty::Int(int_c(false, None, None)), zero),
        opt("draft_step_index", Ty::Int(int_c(false, None, None)), zero),
        opt("last_draft_save_th", Ty::Opt(&STR), null),
        opt("practice_games", Ty::Int(int_c(false, None, None)), zero),
        opt("practice_weekly_used", Ty::Int(int_c(false, None, None)), zero),
        opt("game_plan_weekly_used", Ty::Int(int_c(false, None, None)), zero),
        opt("predict_weekly_used", Ty::Int(int_c(false, None, None)), zero),
        opt("rank_games", Ty::Int(int_c(false, None, None)), zero),
        opt("last_practice_save_th", Ty::Opt(&STR), null),
        opt("predict_calls", Ty::Int(int_c(false, None, None)), zero),
        opt("draft_save_calls", Ty::Int(int_c(false, None, None)), zero),
        opt("active_sessions", Ty::Int(int_c(false, None, None)), zero),
        opt("survey_choice", Ty::Opt(&SURVEY_CHOICE), null),
        opt("pass_tier", Ty::Opt(&STR), null),
        opt("pass_source", Ty::Opt(&PASS_SOURCE), null),
        opt("pass_expires_at_th", Ty::Opt(&STR), null),
        opt("pass_days_left", Ty::Opt(&INT), null),
        opt("pass_team_owner", Ty::Opt(&STR), null),
    ],
    extra: Extra::Ignore,
    after: None,
};
static ADMIN_USER_TY: Ty = Ty::Model(&ADMIN_USER_ACTIVITY);

pub static ADMIN_GUEST_CLIENT: Model = Model {
    name: "AdminGuestClientSchema",
    fields: &[
        field("client_id", Ty::Str(str_c(None, None))),
        opt("active_days", Ty::Int(int_c(false, None, None)), zero),
        opt("first_visit", Ty::Opt(&STR), null),
        opt("last_visit", Ty::Opt(&STR), null),
        opt("predict_calls", Ty::Int(int_c(false, None, None)), zero),
        opt("device_type", Ty::Opt(&STR), null),
    ],
    extra: Extra::Ignore,
    after: None,
};
static ADMIN_GUEST_TY: Ty = Ty::Model(&ADMIN_GUEST_CLIENT);

pub static ADMIN_USERS_RESP: Model = Model {
    name: "AdminUsersResponse",
    fields: &[
        field("generated_at_th", Ty::Str(str_c(None, None))),
        field("total_users", Ty::Int(int_c(false, None, None))),
        field("users", Ty::List { item: &ADMIN_USER_TY, min: None, max: None }),
        field("top_guest_clients", Ty::List { item: &ADMIN_GUEST_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static FEEDBACK_ITEM: Model = Model {
    name: "AdminFeedbackItemSchema",
    fields: &[
        field("id", Ty::Int(int_c(false, None, None))),
        field("message", Ty::Str(str_c(None, None))),
        field("is_guest", Ty::Bool),
        opt("username", Ty::Opt(&STR), null),
        opt("display_name", Ty::Opt(&STR), null),
        opt("email", Ty::Opt(&STR), null),
        opt("client_id", Ty::Opt(&STR), null),
        opt("page_context", Ty::Opt(&STR), null),
        field("created_at_th", Ty::Str(str_c(None, None))),
        opt("user_id", Ty::Opt(&INT), null),
        opt("reply_count", Ty::Int(int_c(false, None, None)), zero),
        opt("last_replied_at", Ty::Opt(&STR), null),
    ],
    extra: Extra::Ignore,
    after: None,
};
static FEEDBACK_ITEM_TY: Ty = Ty::Model(&FEEDBACK_ITEM);

pub static ADMIN_FEEDBACK_RESP: Model = Model {
    name: "AdminFeedbackResponse",
    fields: &[
        field("generated_at_th", Ty::Str(str_c(None, None))),
        field("total", Ty::Int(int_c(false, None, None))),
        field("today", Ty::Int(int_c(false, None, None))),
        field("member_total", Ty::Int(int_c(false, None, None))),
        field("guest_total", Ty::Int(int_c(false, None, None))),
        field("items", Ty::List { item: &FEEDBACK_ITEM_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static HISTORY_EVENT_GAME: Model = Model {
    name: "HistoryEventGame",
    fields: &[
        field("id", Ty::Str(str_c(None, None))),
        field("label", Ty::Str(str_c(None, None))),
        opt("fields", Ty::List { item: &STR, min: None, max: None }, empty_list),
    ],
    extra: Extra::Ignore,
    after: None,
};
static HISTORY_EVENT_GAME_TY: Ty = Ty::Model(&HISTORY_EVENT_GAME);

pub static HISTORY_EVENT: Model = Model {
    name: "HistoryEvent",
    fields: &[
        field("id", Ty::Int(int_c(false, None, None))),
        field("created_at", Ty::Str(str_c(None, None))),
        field("username", Ty::Str(str_c(None, None))),
        opt("actor", Ty::Opt(&STR), null),
        field("scope", Ty::StrLit(&["personal", "team"])),
        field("action", Ty::Str(str_c(None, None))),
        field("cause", Ty::Str(str_c(None, None))),
        field("game_count", Ty::Int(int_c(false, None, None))),
        opt("games_before", Ty::Opt(&INT), null),
        opt("games_after", Ty::Opt(&INT), null),
        field("games", Ty::List { item: &HISTORY_EVENT_GAME_TY, min: None, max: None }),
        opt("client_build", Ty::Opt(&STR), null),
        opt("device", Ty::Opt(&STR), null),
    ],
    extra: Extra::Ignore,
    after: None,
};
static HISTORY_EVENT_TY: Ty = Ty::Model(&HISTORY_EVENT);

pub static HISTORY_EVENTS_RESP: Model = Model {
    name: "HistoryEventsResponse",
    fields: &[
        field("items", Ty::List { item: &HISTORY_EVENT_TY, min: None, max: None }),
        field("unknown_7d", Ty::Int(int_c(false, None, None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static ADMIN_STATS_RESP: Model = Model {
    name: "AdminStatsResponse",
    fields: &[
        field("generated_at_th", Ty::Str(str_c(None, None))),
        field("users", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("survey", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        opt("feedback", Ty::Opt(&ANY_DICT), null),
        opt("billing", Ty::Opt(&ANY_DICT), null),
        opt("cloudflare", Ty::Opt(&ANY_DICT), null),
        opt("retention", Ty::Opt(&ANY_DICT), null),
    ],
    extra: Extra::Allow,
    after: None,
};

pub static ADMIN_ANALYTICS_RESP: Model = Model {
    name: "AdminAnalyticsResponse",
    fields: &[
        field("generated_at_th", Ty::Str(str_c(None, None))),
        field("markov_retention", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        opt("kaplan_meier_survival", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }, empty_obj),
        opt("btyd_alive", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }, empty_obj),
        field("bayesian_wtp", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("member_vs_guest_retention", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("usage_distribution", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("load_forecast", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("ai_trust", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("latency", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("guest_vs_member_predicts", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("feature_usage", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        opt("behavioral_signals", Ty::List { item: &ANY_DICT, min: None, max: None }, empty_list),
        opt("experiment_guardrails", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }, empty_obj),
        opt("user_btyd_scores", Ty::Dict { key: &ANY_KEY, val: &ANY_DICT, max: None }, empty_obj),
    ],
    extra: Extra::Allow,
    after: None,
};

pub static ADMIN_GROWTH_RESP: Model = Model {
    name: "AdminGrowthResponse",
    fields: &[
        field("generated_at_th", Ty::Str(str_c(None, None))),
        field("trend", Ty::List { item: &ANY_DICT, min: None, max: None }),
        field("funnel", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("promo_expired", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        field("ranked", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }),
        opt("pages_7d", Ty::Dict { key: &ANY_KEY, val: &ANY, max: None }, empty_obj),
    ],
    extra: Extra::Ignore,
    after: None,
};
