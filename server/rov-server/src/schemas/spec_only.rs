//! Models that exist only for the OpenAPI spec: responses the routes build directly, and request bodies the
//! older routes check field by field (`validate::Fields`). Keep them in step with what those routes send and
//! accept; `tests/openapi.rs` compares the whole spec with the recorded FastAPI one.

use serde_json::{Value, json};

use super::billing::*;
use super::common::*;
use super::history::*;
use crate::model::*;

fn d_password() -> Value {
    json!("password")
}

fn d_violet() -> Value {
    json!(rov_db::DEFAULT_THEME)
}

pub static AUTH_LOGIN_REQUEST: Model = Model {
    name: "AuthLoginRequest",
    fields: &[
        field("username", Ty::Str(str_c(Some(3), Some(32)))),
        field("password", Ty::Str(str_c(Some(1), Some(128)))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static AUTH_PROFILE_REQUEST: Model = Model {
    name: "AuthProfileRequest",
    fields: &[
        field("user_id", Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: None })),
        field("display_name", Ty::Str(str_c(Some(1), Some(40)))),
    ],
    extra: Extra::Forbid,
    after: None,
};

pub static AUTH_USERNAME_REQUEST: Model = Model {
    name: "AuthUsernameRequest",
    fields: &[
        field("user_id", Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: None })),
        field(
            "username",
            Ty::Str(StrC { min: Some(3), max: Some(32), pattern: Some("^[a-zA-Z0-9_.-]+$"), strip: true }),
        ),
    ],
    extra: Extra::Forbid,
    after: None,
};

pub static AUTH_APPEARANCE_REQUEST: Model = Model {
    name: "AuthAppearanceRequest",
    fields: &[
        field("user_id", Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: None })),
        opt("theme", Ty::Opt(&Ty::StrLit(&rov_db::VALID_THEMES)), null),
        opt(
            "name_frame_color",
            Ty::Opt(&Ty::Str(StrC { min: Some(7), max: Some(7), pattern: Some("^#[0-9a-fA-F]{6}$"), strip: true })),
            null,
        ),
    ],
    extra: Extra::Forbid,
    after: None,
};

pub static AUTH_REGISTER_REQUEST: Model = Model {
    name: "AuthRegisterRequest",
    fields: &[
        field(
            "username",
            Ty::Str(StrC { min: Some(3), max: Some(32), pattern: Some("^[a-zA-Z0-9_.-]+$"), strip: false }),
        ),
        field("password", Ty::Str(str_c(Some(6), Some(128)))),
        opt("display_name", Ty::Opt(&Ty::Str(str_c(None, Some(40)))), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static USAGE_COUNTS: Model = Model {
    name: "UsageCounts",
    fields: &[
        field("predict", Ty::Int(int_c(false, Some(0), None))),
        field("draft_saves", Ty::Int(int_c(false, Some(0), None))),
        field("practice", Ty::Int(int_c(false, Some(0), None))),
        field("ranked_games", Ty::Int(int_c(false, Some(0), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static USAGE_WEEK: Model = Model {
    name: "UsageWeek",
    fields: &[
        field("week_start", Ty::Str(str_c(Some(10), Some(10)))),
        field("predict", Ty::Int(int_c(false, Some(0), None))),
        field("draft_saves", Ty::Int(int_c(false, Some(0), None))),
        field("practice", Ty::Int(int_c(false, Some(0), None))),
        field("ranked_games", Ty::Int(int_c(false, Some(0), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};
static USAGE_WEEK_TY: Ty = Ty::Model(&USAGE_WEEK);

pub static USER_USAGE_RESPONSE: Model = Model {
    name: "UserUsageResponse",
    fields: &[
        field("totals", Ty::Model(&USAGE_COUNTS)),
        field("weeks", Ty::List { item: &USAGE_WEEK_TY, min: None, max: None }),
        field("game_plan_week_used", Ty::Int(int_c(false, Some(0), None))),
        field("reset_at", Ty::Int(int_c(false, Some(0), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PLAN_GROUP_SEATS: Model = Model {
    name: "PlanGroupSeats",
    fields: &[
        field("duo", Ty::Int(int_c(false, Some(1), None))),
        field("business", Ty::Int(int_c(false, Some(1), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PLAN_LIMITS: Model = Model {
    name: "PlanLimits",
    fields: &[
        field("free_weekly_predict", Ty::Int(int_c(false, Some(0), None))),
        field("guest_daily_predict", Ty::Int(int_c(false, Some(0), None))),
        field("free_weekly_practice", Ty::Int(int_c(false, Some(0), None))),
        field("guest_weekly_practice", Ty::Int(int_c(false, Some(0), None))),
        field("free_weekly_game_plan", Ty::Int(int_c(false, Some(0), None))),
        field("guest_history", Ty::Int(int_c(false, Some(0), None))),
        field("free_history", Ty::Int(int_c(false, Some(0), None))),
        field("paid_history", Ty::Int(int_c(false, Some(0), None))),
        field("free_hero_pools", Ty::Int(int_c(false, Some(0), None))),
        field("paid_hero_pools", Ty::Int(int_c(false, Some(0), None))),
        field("team_history", Ty::Int(int_c(false, Some(0), None))),
        field("team_hero_pools", Ty::Int(int_c(false, Some(0), None))),
        field("group_seats", Ty::Model(&PLAN_GROUP_SEATS)),
        field("free_rooms", Ty::Int(int_c(false, Some(0), None))),
        field("paid_rooms", Ty::Int(int_c(false, Some(0), None))),
        field("free_room_hours", Ty::Int(int_c(false, Some(0), None))),
        field("paid_room_hours", Ty::Int(int_c(false, Some(0), None))),
        field("free_room_best_of", Ty::Int(int_c(false, Some(1), None))),
        field("room_best_of", Ty::Int(int_c(false, Some(1), None))),
        field("free_ranked_pool_per_lane", Ty::Int(int_c(false, Some(0), None))),
        field("ranked_pool_per_lane", Ty::Int(int_c(false, Some(0), None))),
        field("free_rank_hide", Ty::Int(int_c(false, Some(0), None))),
        field("trash_retention_days", Ty::Int(int_c(false, Some(1), None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PLAN_CATALOG: Model = Model {
    name: "PlanCatalog",
    fields: &[
        field("packages", Ty::List { item: &Ty::Model(&BILLING_PACKAGE), min: None, max: None }),
        field("limits", Ty::Model(&PLAN_LIMITS)),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static AUTH_STATUS_RESPONSE: Model = Model {
    name: "AuthStatusResponse",
    fields: &[
        field("authenticated", Ty::Bool),
        opt("user", Ty::Opt(&Ty::Model(&AUTH_USER_SCHEMA)), null),
        opt("google_login_enabled", Ty::Bool, f_false),
        opt("discord_login_enabled", Ty::Bool, f_false),
        opt("pricing_survey_answered", Ty::Bool, f_false),
        opt("pricing_survey_choice", Ty::Opt(&Ty::StrLit(&["willing", "not_willing"])), null),
        opt("is_admin", Ty::Bool, f_false),
        opt("stripe_sandbox_enabled", Ty::Bool, f_false),
        opt("stripe_livemode", Ty::Bool, f_false),
        opt(
            "free_promo_until",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt("plan_catalog", Ty::Opt(&Ty::Model(&PLAN_CATALOG)), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static AUTH_USER_SCHEMA: Model = Model {
    name: "AuthUserSchema",
    fields: &[
        field("id", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("username", Ty::Str(str_c(None, None))),
        field("display_name", Ty::Str(str_c(None, None))),
        opt("email", Ty::Opt(&Ty::Str(str_c(None, None))), null),
        opt("auth_provider", Ty::StrLit(&["password", "google", "discord"]), d_password),
        opt("display_name_is_custom", Ty::Bool, f_false),
        field("display_label", Ty::Str(str_c(None, None))),
        field(
            "display_name_changes_remaining",
            Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None }),
        ),
        opt(
            "display_name_next_change_at",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "username_next_change_at",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt("theme", Ty::StrLit(&rov_db::VALID_THEMES), d_violet),
        opt("name_frame_color", Ty::Opt(&Ty::Str(str_c(Some(7), Some(7)))), null),
        opt("stripe_sandbox_enabled", Ty::Bool, f_false),
        opt("stripe_livemode", Ty::Bool, f_false),
        opt(
            "draft_history_limit",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "practice_history_limit",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "practice_weekly_used",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "practice_weekly_limit",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "practice_weekly_reset_at",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "predict_weekly_used",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "predict_weekly_limit",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt(
            "predict_weekly_reset_at",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt("is_paid", Ty::Bool, f_false),
        opt("pass_tier", Ty::Opt(&Ty::StrLit(&["pro", "duo", "business"])), null),
        opt("pass_source", Ty::Opt(&Ty::StrLit(&["paid", "promo_free", "gift", "team_member", "manual"])), null),
        opt("pass_expires_at", Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static BILLING_SUMMARY: Model = Model {
    name: "BillingSummary",
    fields: &[
        field("packages", Ty::List { item: &Ty::Model(&BILLING_PACKAGE), min: None, max: None }),
        field("active_pass", Ty::Opt(&Ty::Model(&BILLING_PASS))),
        field("orders", Ty::List { item: &Ty::Model(&BILLING_ORDER), min: None, max: None }),
        opt("promo_claimable", Ty::Bool, f_false),
        opt(
            "promo_expires_at",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt("is_owner_account", Ty::Bool, f_false),
        field("gift", Ty::Opt(&Ty::Model(&PASS_GIFT))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static CANCEL_CHECKOUT_REQUEST: Model = Model {
    name: "CancelCheckoutRequest",
    fields: &[field("expected_username", Ty::Str(str_c(Some(3), Some(32))))],
    extra: Extra::Ignore,
    after: None,
};

pub static CHECKOUT_RESPONSE: Model = Model {
    name: "CheckoutResponse",
    fields: &[field("url", Ty::Opt(&Ty::Str(str_c(None, None))))],
    extra: Extra::Ignore,
    after: None,
};

pub static DAILY_VISIT_RESPONSE: Model = Model {
    name: "DailyVisitResponse",
    fields: &[field("recorded", Ty::Bool), field("visit_date", Ty::Str(str_c(None, None)))],
    extra: Extra::Ignore,
    after: None,
};

pub static PREDICT_QUOTA: Model = Model {
    name: "PredictQuota",
    fields: &[
        field("used", Ty::Int(int_c(false, None, None))),
        field("limit", Ty::Int(int_c(false, None, None))),
        field("reset_at", Ty::Int(int_c(false, None, None))),
        field("scope", Ty::StrLit(&["week", "day"])),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static DRAFT_PREDICTION_RESPONSE: Model = Model {
    name: "DraftPredictionResponse",
    fields: &[
        opt("quota", Ty::Model(&PREDICT_QUOTA), null),
        field("architecture", Ty::Str(str_c(None, None))),
        field("mode", Ty::StrLit(&["pick", "ban"])),
        field("side", Ty::StrLit(&["blue", "red"])),
        field("phase", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("missing_ally_lanes", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }),
        field("recommendations", Ty::List { item: &Ty::Model(&HERO_RECOMMENDATION), min: None, max: None }),
        field("board_win_rate_pct", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })).doc(
            "Blue's win chance for the board as it stands: 50 on an empty board, then the value of the last action",
        ),
        opt(
            "blue_pick_lanes",
            Ty::Dict {
                key: &Ty::Str(str_c(None, None)),
                val: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS),
                max: None,
            },
            null,
        )
        .doc("Lane of each Blue pick: the one its recommendation named, or the manual override"),
        opt(
            "red_pick_lanes",
            Ty::Dict {
                key: &Ty::Str(str_c(None, None)),
                val: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS),
                max: None,
            },
            null,
        )
        .doc("Lane of each Red pick: the one its recommendation named, or the manual override"),
        opt(
            "blue_pick_flex_lanes",
            Ty::Dict {
                key: &Ty::Str(str_c(None, None)),
                val: &Ty::List { item: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS), min: None, max: None },
                max: None,
            },
            null,
        )
        .doc("Up to 2 feasible lanes for each unlocked Blue flex pick while the board is open"),
        opt(
            "red_pick_flex_lanes",
            Ty::Dict {
                key: &Ty::Str(str_c(None, None)),
                val: &Ty::List { item: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS), min: None, max: None },
                max: None,
            },
            null,
        )
        .doc("Up to 2 feasible lanes for each unlocked Red flex pick while the board is open"),
        opt("blue_next_picks", Ty::List { item: &Ty::Model(&HERO_RECOMMENDATION), min: None, max: None }, null)
            .doc("Predicted next up to 2 picks for Blue side (ghost slot forecast)"),
        opt("red_next_picks", Ty::List { item: &Ty::Model(&HERO_RECOMMENDATION), min: None, max: None }, null)
            .doc("Predicted next up to 2 picks for Red side (ghost slot forecast)"),
        opt("blue_next_bans", Ty::List { item: &Ty::Model(&HERO_RECOMMENDATION), min: None, max: None }, null)
            .doc("Predicted next up to 2 bans for Blue side based on picked heroes"),
        opt("red_next_bans", Ty::List { item: &Ty::Model(&HERO_RECOMMENDATION), min: None, max: None }, null)
            .doc("Predicted next up to 2 bans for Red side based on picked heroes"),
        opt("ban_unlocked_heroes", Ty::List { item: &Ty::Model(&HERO_RECOMMENDATION), min: None, max: None }, null)
            .doc("Heroes unlocked / made significantly stronger by current bans on the board"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static FEEDBACK_SUBMIT_RESPONSE: Model = Model {
    name: "FeedbackSubmitResponse",
    fields: &[
        field("recorded", Ty::Bool),
        field("id", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("created_at_th", Ty::Str(str_c(None, None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_LANES_RESPONSE: Model = Model {
    name: "GameLanesResponse",
    fields: &[field(
        "lanes",
        Ty::List {
            item: &Ty::Dict {
                key: &Ty::Str(str_c(None, None)),
                val: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS),
                max: None,
            },
            min: None,
            max: None,
        },
    )
    .doc("Lane per pick for each game, in request order")],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_ALERT: Model = Model {
    name: "GamePlanAlert",
    fields: &[
        field("kind", Ty::StrLit(&["anti_heal", "cleanse", "suppress", "physical_defense", "magic_defense"])),
        opt("heroes", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }, null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_COMBO: Model = Model {
    name: "GamePlanCombo",
    fields: &[
        field("heroes", Ty::Tuple(&[&Ty::Str(str_c(None, None)), &Ty::Str(str_c(None, None))])),
        field("kind", Ty::StrLit(&["chain_control", "follow_up", "protect_carry", "coordinate"])),
        opt("note", Ty::Opt(&Ty::Str(str_c(None, None))), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

static REASON_CODE_TY: Ty = Ty::StrLit(rov_core::matchup_reasons::REASON_CODE_STRINGS);

pub static MATCHUP_EXPLANATION: Model = Model {
    name: "MatchupExplanation",
    fields: &[
        field("opponent", Ty::Str(str_c(None, None))),
        field("reasons", Ty::List { item: &REASON_CODE_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_LANE: Model = Model {
    name: "GamePlanLane",
    fields: &[
        field("lane", Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS)),
        field("ally", Ty::Opt(&Ty::Str(str_c(None, None)))),
        field("enemy", Ty::Opt(&Ty::Str(str_c(None, None)))),
        field("edge", Ty::StrLit(&["strong", "weak", "even", "unassigned"])),
        opt("reasons", Ty::List { item: &REASON_CODE_TY, min: None, max: None }, empty_list)
            .doc("Evidence-backed matchup reason codes for this lane"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_LATE_MACRO_CALL: Model = Model {
    name: "GamePlanLateMacroCall",
    fields: &[
        field("kind", Ty::StrLit(&["split_push", "objective_setup", "global_pressure"])),
        field("status", Ty::StrLit(&["advantage", "caution", "even"])),
        field("headline", Ty::Str(str_c(None, None))),
        field("detail", Ty::Str(str_c(None, None))),
        opt("heroes", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }, null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_MACRO_CALL: Model = Model {
    name: "GamePlanMacroCall",
    fields: &[
        field("kind", Ty::StrLit(&["mid_prio", "river_control", "jungle_invade", "first_objective"])),
        field("status", Ty::StrLit(&["advantage", "caution", "even"])),
        field("headline", Ty::Str(str_c(None, None))),
        field("detail", Ty::Str(str_c(None, None))),
        field("heroes", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_QUOTA: Model = Model {
    name: "GamePlanQuota",
    fields: &[
        field("used", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("limit", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("reset_at", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_TEMPO: Model = Model {
    name: "GamePlanTempo",
    fields: &[
        field("phase", Ty::StrLit(&["early", "mid", "late"])),
        field("advantage", Ty::StrLit(&["ally", "enemy", "even"])),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_ITEM_TIP: Model = Model {
    name: "GamePlanItemTip",
    fields: &[
        field("hero", Ty::Str(str_c(None, None))),
        field("opponent", Ty::Str(str_c(None, None))),
        field("item", Ty::Str(str_c(None, None))),
        field("reason", Ty::Str(str_c(None, None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static GAME_PLAN_VIEW_RESPONSE: Model = Model {
    name: "GamePlanViewResponse",
    fields: &[
        field("perspective", Ty::StrLit(&["blue", "red"])),
        field("tempo", Ty::List { item: &Ty::Model(&GAME_PLAN_TEMPO), min: None, max: None }),
        field("timing_advice", Ty::Str(str_c(None, None))),
        field(
            "ally_archetype",
            Ty::StrLit(&["wombo_combo", "dive_mobility", "poke_siege", "hyper_sustain", "balanced"]),
        ),
        field(
            "enemy_archetype",
            Ty::StrLit(&["wombo_combo", "dive_mobility", "poke_siege", "hyper_sustain", "balanced"]),
        ),
        field("teamfight_plan", Ty::Str(str_c(None, None))),
        field("combos", Ty::List { item: &Ty::Model(&GAME_PLAN_COMBO), min: None, max: None }),
        field("lanes", Ty::List { item: &Ty::Model(&GAME_PLAN_LANE), min: None, max: None }),
        field("alerts", Ty::List { item: &Ty::Model(&GAME_PLAN_ALERT), min: None, max: None }),
        opt("item_tips", Ty::List { item: &Ty::Model(&GAME_PLAN_ITEM_TIP), min: None, max: None }, null)
            .doc("Counter-item recommendations backed by 1v1 combat flips on this board"),
        opt("early_macro", Ty::List { item: &Ty::Model(&GAME_PLAN_MACRO_CALL), min: None, max: None }, null),
        opt("mid_late_macro", Ty::List { item: &Ty::Model(&GAME_PLAN_LATE_MACRO_CALL), min: None, max: None }, null),
        opt("locked", Ty::Opt(&Ty::StrLit(&["sign_in", "quota"])), null)
            .doc("Set when only the free preview is returned: sign in, or the weekly Free quota is used up"),
        opt("quota", Ty::Opt(&Ty::Model(&GAME_PLAN_QUOTA)), null).doc("Free accounts' weekly Game Plan quota"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static HEALTH_RESPONSE: Model = Model {
    name: "HealthResponse",
    fields: &[
        field("status", Ty::Str(str_c(None, None))),
        field("model_loaded", Ty::Bool),
        opt("architecture", Ty::Opt(&Ty::Str(str_c(None, None))), null),
        opt("num_heroes", Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })), null),
        opt("val_loss", Ty::Opt(&Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })), null),
        opt(
            "dataset_metadata",
            Ty::Opt(&Ty::Dict { key: &Ty::Str(str_c(None, None)), val: &Ty::Any, max: None }),
            null,
        ),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static HERO_COUNTERS_RESPONSE: Model = Model {
    name: "HeroCountersResponse",
    fields: &[
        field("hero", Ty::Str(str_c(None, None))),
        field("tier", Ty::StrLit(&rov_core::seo::TIERS)),
        field("lanes", Ty::List { item: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS), min: None, max: None }),
        field(
            "lane_tiers",
            Ty::Dict {
                key: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS),
                val: &Ty::StrLit(&rov_core::seo::TIERS),
                max: None,
            },
        )
        .doc("Main lane first"),
        field(
            "win_pct",
            Ty::Opt(&Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
        )
        .doc("Null when the hero has too few games"),
        field("pick_pct", Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
        field("ban_pct", Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
        field("picks", Ty::Int(IntC { strict: false, gt: None, ge: Some(0), lt: None, le: None })),
        field("games", Ty::Int(IntC { strict: false, gt: None, ge: Some(0), lt: None, le: None }))
            .doc("Pro games behind every count"),
        field("first_year", Ty::Str(str_c(None, None))),
        field("last_year", Ty::Str(str_c(None, None))),
        field("last_game", Ty::Opt(&Ty::Str(str_c(None, None)))).doc("ISO date of the newest game"),
        field("counters", Ty::List { item: &Ty::Model(&HERO_PAIRING_SCHEMA), min: None, max: None })
            .doc("Heroes that beat this one; wins are theirs"),
        field("strong_against", Ty::List { item: &Ty::Model(&HERO_PAIRING_SCHEMA), min: None, max: None })
            .doc("Heroes this one beats; wins are this hero's"),
        field("allies", Ty::List { item: &Ty::Model(&HERO_PAIRING_SCHEMA), min: None, max: None })
            .doc("Best partners; wins are the pair's"),
        field("duels", Ty::List { item: &Ty::Model(&HERO_DUEL_SCHEMA), min: None, max: None }),
        field("items_against", Ty::List { item: &Ty::Model(&HERO_ITEM_TIP_SCHEMA), min: None, max: None })
            .doc("Items that let the listed heroes beat this one"),
        field("items_for", Ty::List { item: &Ty::Model(&HERO_ITEM_TIP_SCHEMA), min: None, max: None })
            .doc("Items this hero buys to beat the listed heroes"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static HERO_DUEL_SCHEMA: Model = Model {
    name: "HeroDuelSchema",
    fields: &[
        field("opponent", Ty::Str(str_c(None, None))),
        field("verdicts", Ty::List { item: &Ty::StrLit(&["ahead", "even", "behind"]), min: Some(3), max: Some(3) })
            .doc("Simulated 1v1 of this hero at Lv.4, Lv.10 and Lv.15"),
        opt("reasons", Ty::List { item: &REASON_CODE_TY, min: None, max: None }, empty_list)
            .doc("Evidence-backed reason codes explaining the simulated 1v1 outcome"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static HERO_ITEM_TIP_SCHEMA: Model = Model {
    name: "HeroItemTipSchema",
    fields: &[
        field("item", Ty::Str(str_c(None, None))),
        field("reason", Ty::Str(str_c(None, None))),
        field("heroes", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static HERO_PAIRING_SCHEMA: Model = Model {
    name: "HeroPairingSchema",
    fields: &[
        field("hero", Ty::Str(str_c(None, None))),
        field("wins", Ty::Int(IntC { strict: false, gt: None, ge: Some(0), lt: None, le: None }))
            .doc("Whose wins these are is named on each list of HeroCountersResponse"),
        field("games", Ty::Int(IntC { strict: false, gt: None, ge: Some(0), lt: None, le: None })),
        opt(
            "ban_lift",
            Ty::Opt(&Ty::Float(FloatC { finite: false, gt: None, ge: Some(1.0), lt: None, le: None })),
            null,
        )
        .doc("Protective ban multiplier when pro teams ban this counter out before enough games are played"),
        opt("reasons", Ty::List { item: &REASON_CODE_TY, min: None, max: None }, empty_list)
            .doc("Evidence-backed reason codes explaining why the listed counter or matchup works"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static HERO_RECOMMENDATION: Model = Model {
    name: "HeroRecommendation",
    fields: &[
        field("rank", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("hero_name", Ty::Str(str_c(None, None))),
        field("probability_pct", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })),
        field("predicted_win_rate_pct", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })),
        field("primary_lane", Ty::Str(str_c(None, None))),
        opt("flex_lanes", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }, null)
            .doc("Primary lane and supported flex lane keys from pro play"),
        field("primary_role", Ty::Str(str_c(None, None))),
        field("synergy_edge_pct", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })),
        field("counter_edge_pct", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })),
        field("capabilities", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }),
        opt("triggered_by", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }, null)
            .doc("Bans or picks that statistically triggered/unlocked this recommendation"),
        opt("trigger_reason", Ty::Opt(&Ty::StrLit(&["counter", "combo", "ban_unlock", "protect"])), null)
            .doc("Reason category for triggered_by: counter | combo | ban_unlock | protect"),
        opt(
            "matchup_explanations",
            Ty::List { item: &Ty::Model(&MATCHUP_EXPLANATION), min: None, max: None },
            empty_list,
        )
        .doc("Per-opponent matchup reason codes when trigger_reason is counter"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static INBOX_MESSAGE_SCHEMA: Model = Model {
    name: "InboxMessageSchema",
    fields: &[
        field("id", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("category", Ty::StrLit(&["update", "direct", "billing", "promo"])),
        field("title", Ty::Str(str_c(None, None))),
        field("body", Ty::Str(str_c(None, None))),
        opt("title_th", Ty::Opt(&Ty::Str(str_c(None, None))), null),
        opt("body_th", Ty::Opt(&Ty::Str(str_c(None, None))), null),
        field("created_at", Ty::Str(str_c(None, None))),
        opt(
            "reply_to_feedback_id",
            Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
            null,
        ),
        opt("quoted_feedback", Ty::Opt(&Ty::Str(str_c(None, None))), null),
        opt("is_read", Ty::Bool, f_false),
        opt("is_broadcast", Ty::Bool, f_false),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static INBOX_READ_REQUEST: Model = Model {
    name: "InboxReadRequest",
    fields: &[opt(
        "message_ids",
        Ty::Opt(&Ty::List {
            item: &Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: Some(SQLITE_MAX_INT) }),
            min: None,
            max: Some(30),
        }),
        null,
    )],
    extra: Extra::Ignore,
    after: None,
};

pub static INBOX_RESPONSE: Model = Model {
    name: "InboxResponse",
    fields: &[
        field("messages", Ty::List { item: &Ty::Model(&INBOX_MESSAGE_SCHEMA), min: None, max: None }),
        field("unread_count", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PRACTICE_QUOTA_CONSUME_RESPONSE: Model = Model {
    name: "PracticeQuotaConsumeResponse",
    fields: &[
        field("used", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        opt("limit", Ty::Opt(&Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })), null),
        field("reset_at", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static PRICING_SURVEY_RESPONSE: Model = Model {
    name: "PricingSurveyResponse",
    fields: &[field("recorded", Ty::Bool), field("choice", Ty::StrLit(&["willing", "not_willing"]))],
    extra: Extra::Ignore,
    after: None,
};

pub static RANKED_COUNTER_ITEM: Model = Model {
    name: "RankedCounterItem",
    fields: &[
        field("item_name", Ty::Str(str_c(None, None))),
        field("against_hero", Ty::Str(str_c(None, None))),
        field("reason", Ty::Str(str_c(None, None))),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static RANKED_ENEMY_MATCHUP: Model = Model {
    name: "RankedEnemyMatchup",
    fields: &[
        field("opponent", Ty::Str(str_c(None, None))),
        field("lv4", Ty::StrLit(&["advantage", "even", "disadvantage"])),
        field("lv10", Ty::StrLit(&["advantage", "even", "disadvantage"])),
        field("lv15", Ty::StrLit(&["advantage", "even", "disadvantage"])),
        opt("same_lane", Ty::Bool, f_false),
        opt("counter_item", Ty::Opt(&Ty::Model(&RANKED_COUNTER_ITEM)), null),
        opt("reasons", Ty::List { item: &REASON_CODE_TY, min: None, max: None }, empty_list)
            .doc("Evidence-backed reason codes explaining the 1v1 matchup against this opponent"),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static RANKED_POWER_CURVE: Model = Model {
    name: "RankedPowerCurve",
    fields: &[
        field("lv4", Ty::StrLit(&["advantage", "even", "disadvantage"])),
        field("lv10", Ty::StrLit(&["advantage", "even", "disadvantage"])),
        field("lv15", Ty::StrLit(&["advantage", "even", "disadvantage"])),
        opt("focus_opponent", Ty::Opt(&Ty::Str(str_c(None, None))), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static RANKED_PREDICT_RESPONSE: Model = Model {
    name: "RankedPredictResponse",
    fields: &[
        field("position", Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS)),
        field("enemy_count", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("ally_count", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field(
            "open_enemy_lanes",
            Ty::List { item: &Ty::StrLit(&rov_core::predictor::tables::LANE_KEYS), min: None, max: None },
        ),
        field("needs_magic_damage", Ty::Bool),
        opt("needs_physical_damage", Ty::Bool, f_false),
        field("needs_frontline", Ty::Bool),
        field("recommendations", Ty::List { item: &Ty::Model(&RANKED_RECOMMENDATION), min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static RANKED_RECOMMENDATION: Model = Model {
    name: "RankedRecommendation",
    fields: &[
        field("rank", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("hero_name", Ty::Str(str_c(None, None))),
        field("score", Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
        field(
            "early_safety_pct",
            Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) }),
        ),
        field("matchup_delta_pct", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })),
        field("synergy_delta_pct", Ty::Float(FloatC { finite: false, gt: None, ge: None, lt: None, le: None })),
        field("in_pool", Ty::Bool),
        field("is_flex_pick", Ty::Bool),
        field(
            "reason_code",
            Ty::StrLit(&[
                "safe_first",
                "comfort_pool",
                "counter_enemy",
                "survives_lane",
                "anti_phys_burst",
                "anti_cc",
                "combo_ally",
                "comp_magic",
                "comp_physical",
                "comp_frontline",
                "anti_threat",
                "fits_position",
            ]),
        ),
        opt("reason_heroes", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: Some(2) }, null),
        opt("strong_against", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: Some(3) }, null),
        opt("lane_strong_against", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: Some(3) }, null),
        opt("watch_out", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: Some(3) }, null),
        opt("synergizes_with", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: Some(3) }, null),
        opt("strong_against_on_board", Ty::Bool, f_false),
        opt("watch_out_on_board", Ty::Bool, f_false),
        opt("synergizes_with_on_board", Ty::Bool, f_false),
        opt("power_curve", Ty::Opt(&Ty::Model(&RANKED_POWER_CURVE)), null),
        opt("counter_items", Ty::List { item: &Ty::Model(&RANKED_COUNTER_ITEM), min: None, max: Some(2) }, null),
        opt("enemy_matchups", Ty::List { item: &Ty::Model(&RANKED_ENEMY_MATCHUP), min: None, max: Some(5) }, null),
        opt("team_power_curve", Ty::Opt(&Ty::Model(&RANKED_POWER_CURVE)), null),
        opt("has_pro_matchup_tips", Ty::Bool, f_false),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static RESTORE_GAMES_RESPONSE: Model = Model {
    name: "RestoreGamesResponse",
    fields: &[
        field("restored", Ty::List { item: &Ty::Str(str_c(None, None)), min: None, max: None }),
        field("skipped", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        opt("session", Ty::Opt(&Ty::Model(&DRAFT_SESSION)), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static TEAM_SERIES_COPY_RESPONSE: Model = Model {
    name: "TeamSeriesCopyResponse",
    fields: &[
        field("copied", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
        field("skipped", Ty::Int(IntC { strict: false, gt: None, ge: None, lt: None, le: None })),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static TELEMETRY_EVENT_RESPONSE: Model =
    Model { name: "TelemetryEventResponse", fields: &[field("recorded", Ty::Bool)], extra: Extra::Ignore, after: None };

pub static TIER_HERO_STAT_SCHEMA: Model = Model {
    name: "TierHeroStatSchema",
    fields: &[
        opt(
            "win_pct",
            Ty::Opt(&Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
            null,
        )
        .doc("Pro win rate (%) when picks >= MIN_GAMES"),
        field("pick_pct", Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
        field("ban_pct", Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
        field("presence_pct", Ty::Float(FloatC { finite: false, gt: None, ge: Some(0.0), lt: None, le: Some(100.0) })),
        field("picks", Ty::Int(IntC { strict: false, gt: None, ge: Some(0), lt: None, le: None })),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static TIER_STATS_RESPONSE: Model = Model {
    name: "TierStatsResponse",
    fields: &[
        field("games", Ty::Int(IntC { strict: false, gt: None, ge: Some(0), lt: None, le: None })),
        field("first_year", Ty::Str(str_c(None, None))),
        field("last_year", Ty::Str(str_c(None, None))),
        opt("last_game", Ty::Opt(&Ty::Str(str_c(None, None))), null),
        field(
            "heroes",
            Ty::Dict { key: &Ty::Str(str_c(None, None)), val: &Ty::Model(&TIER_HERO_STAT_SCHEMA), max: None },
        ),
    ],
    extra: Extra::Ignore,
    after: None,
};
