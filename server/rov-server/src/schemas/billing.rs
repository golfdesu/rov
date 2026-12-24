//! Billing, team and hero pool models.

use serde_json::{Map, Value};

use super::common::*;
use super::history::{HISTORY_NAME, RECORDED_GAME, TOURNAMENT_REF};
use crate::model::*;

/// Re-export the canonical PromptPay price table from `rov-db`.
pub use rov_db::{BILLING_PACKAGES, PRICE_SATANG, billing_package};

pub fn price(tier: &str, days: i64) -> Option<i64> {
    rov_db::price_satang(tier, days)
}

static SQLITE_ID: Ty = Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: Some(SQLITE_MAX_INT) });
static RECORDED_TY: Ty = Ty::Model(&RECORDED_GAME);
static RECORDED_LIST: Ty = list(&RECORDED_TY, 50);
static TOURNAMENT_TY: Ty = Ty::Model(&TOURNAMENT_REF);
static ANY_STR: Ty = Ty::Str(str_c(None, None));
static TEAMS_TY: Ty = Ty::Model(&HISTORY_SERIES_TEAMS);

/// Accept the temporary legacy input tier before validating against the canonical API schema.
pub fn tier_body(model: &Model, mut raw: Option<Value>) -> Result<Value, crate::error::ApiError> {
    if let Some(tier) = raw.as_mut().and_then(|value| value.get_mut("tier"))
        && let Some(name) = tier.as_str()
    {
        *tier = Value::String(rov_db::normalize_tier(name).to_owned());
    }
    crate::model::body(model, raw)
}

fn default_promptpay() -> Value {
    Value::String("promptpay".into())
}

fn package_supported(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    let tier = m["tier"].as_str().unwrap_or_default();
    let days = m["days"].as_i64().unwrap_or(0);
    let payment_method = m["payment_method"].as_str().unwrap_or("promptpay");
    match billing_package(tier, days, payment_method) {
        Some(_) => Ok(()),
        None => Err("Unsupported tier, duration and payment method combination".into()),
    }
}

pub static CHECKOUT_REQ: Model = Model {
    name: "CheckoutRequest",
    fields: &[
        field("tier", Ty::StrLit(&["pro", "duo", "business"])),
        field("days", Ty::IntLit(&[7, 30, 90])),
        field("expected_username", Ty::Str(str_c(Some(3), Some(32)))),
        opt("payment_method", Ty::Ref(&PAYMENT_METHOD), default_promptpay),
    ],
    extra: Extra::Ignore,
    after: Some(package_supported),
};

/// `PromoClaimRequest` and `CancelCheckoutRequest`.
pub static EXPECTED_USER_REQ: Model = Model {
    name: "PromoClaimRequest",
    fields: &[field("expected_username", Ty::Str(str_c(Some(3), Some(32))))],
    extra: Extra::Ignore,
    after: None,
};

pub static GIFT_CLAIM_REQ: Model = Model {
    name: "GiftClaimRequest",
    fields: &[field("gift_id", Ty::Ref(&SQLITE_ID))],
    extra: Extra::Ignore,
    after: None,
};

static GIFT_BLOCKED_REASON: Ty =
    Ty::StrLit(&["group_member", "duo_transition", "higher_tier_active", "paid_pass_active"]);

pub static PASS_GIFT: Model = Model {
    name: "PassGift",
    fields: &[
        field("id", Ty::Ref(&SQLITE_ID)),
        field("tier", Ty::Ref(&TIER)),
        field("days", Ty::Int(IntC { strict: false, gt: None, ge: Some(1), lt: None, le: Some(90) })),
        field("claim_by", Ty::Ref(&INT)),
        opt("blocked_reason", Ty::Opt(&GIFT_BLOCKED_REASON), null),
        opt("blocked_until", Ty::Opt(&INT), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static TEAM_INVITE_REQ: Model = Model {
    name: "TeamInviteRequest",
    fields: &[field(
        "username",
        Ty::Str(StrC { min: Some(3), max: Some(32), pattern: Some("^[a-zA-Z0-9_.-]+$"), strip: false }),
    )],
    extra: Extra::Ignore,
    after: None,
};

fn game_id_matches(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    if !m["game"].is_null() && m["game"]["id"] != m["source_id"] {
        return Err("The game ID must match the source ID".into());
    }
    Ok(())
}

pub static TEAM_GAME_REQ: Model = Model {
    name: "TeamGameRequest",
    fields: &[
        field("owner_id", Ty::Ref(&SQLITE_ID)),
        field("tier", Ty::StrLit(&["duo", "business"])),
        field("source_id", Ty::Str(str_c(Some(1), Some(128)))),
        opt("game", Ty::Opt(&RECORDED_TY), null),
    ],
    extra: Extra::Ignore,
    after: Some(game_id_matches),
};

static SOURCE_IDS_RAW: Ty = Ty::List { item: &ANY_STR, min: Some(1), max: Some(50) };

fn unique_source_ids(v: Value) -> Result<Value, String> {
    let mut cleaned: Vec<Value> = Vec::new();
    for raw in v.as_array().into_iter().flatten() {
        let n = raw.as_str().map_or(0, |s| s.chars().count());
        if !(1..=128).contains(&n) {
            return Err("Each source ID must be between 1 and 128 characters".into());
        }
        if !cleaned.contains(raw) {
            cleaned.push(raw.clone());
        }
    }
    Ok(Value::Array(cleaned))
}

pub static TEAM_SERIES_COPY_REQ: Model = Model {
    name: "TeamSeriesCopyRequest",
    fields: &[
        field("owner_id", Ty::Ref(&SQLITE_ID)),
        field("tier", Ty::StrLit(&["duo", "business"])),
        field("source_ids", Ty::After(&SOURCE_IDS_RAW, unique_source_ids)),
        opt("games", Ty::Opt(&RECORDED_LIST), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static TOURNAMENT_ASSIGNMENT: Model = Model {
    name: "TeamTournamentAssignment",
    fields: &[field("tournament", Ty::Opt(&TOURNAMENT_TY))],
    extra: Extra::Ignore,
    after: None,
};

pub static TOURNAMENT_BATCH_ASSIGNMENT: Model = Model {
    name: "TeamTournamentBatchAssignment",
    fields: &[
        field("tournament", Ty::Opt(&TOURNAMENT_TY)),
        field("game_ids", Ty::List { item: &SQLITE_ID, min: Some(1), max: Some(rov_db::TEAM_HISTORY_LIMIT as usize) }),
    ],
    extra: Extra::Ignore,
    after: None,
};

fn require_group_name(m: &mut Map<String, Value>, _input: &Map<String, Value>) -> Result<(), String> {
    if m["target"] != "game" && m["name"].is_null() {
        return Err("A tournament or series name is required".into());
    }
    Ok(())
}

pub static TEAM_HISTORY_RENAME: Model = Model {
    name: "TeamHistoryRename",
    fields: &[field("target", Ty::StrLit(&["tournament", "series", "game"])), field("name", Ty::Opt(&HISTORY_NAME))],
    extra: Extra::Ignore,
    after: Some(require_group_name),
};

pub static HISTORY_SERIES_TEAMS: Model = Model {
    name: "HistorySeriesTeams",
    fields: &[field("teamAName", Ty::Ref(&HISTORY_NAME)), field("teamBName", Ty::Ref(&HISTORY_NAME))],
    extra: Extra::Ignore,
    after: None,
};

fn validate_changes(m: &mut Map<String, Value>, input: &Map<String, Value>) -> Result<(), String> {
    let set: Vec<&String> = m.keys().filter(|k| input.contains_key(*k)).collect();
    if set.is_empty() {
        return Err("Provide at least one change".into());
    }
    if set.iter().any(|k| !matches!(k.as_str(), "gameName" | "tournament") && m[k.as_str()].is_null()) {
        return Err("Series and team names cannot be empty".into());
    }
    Ok(())
}

pub static HISTORY_SERIES_EDIT: Model = Model {
    name: "HistorySeriesEdit",
    fields: &[
        opt("seriesTitle", Ty::Opt(&HISTORY_NAME), null),
        opt("gameName", Ty::Opt(&HISTORY_NAME), null),
        opt("teams", Ty::Opt(&TEAMS_TY), null),
        opt("tournament", Ty::Opt(&TOURNAMENT_TY), null),
    ],
    extra: Extra::Ignore,
    after: Some(validate_changes),
};

static POOL_LANE: Ty = list(&HERO_STR, 60);
static POOL_ID: Ty = Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: Some(SQLITE_MAX_INT) });
static POOL_BASE: Ty = Ty::Int(int_c(false, Some(0), Some(MAX_EPOCH_MS)));

fn personal() -> Value {
    Value::from("personal")
}

pub static HERO_POOL_UPSERT_REQ: Model = Model {
    name: "HeroPoolUpsertRequest",
    fields: &[
        opt("scope", Ty::StrLit(&["personal", "team"]), personal),
        field("team_name", Ty::Str(str_c(Some(1), Some(32)))),
        opt("lanes", Ty::Dict { key: &LANE_KEY, val: &POOL_LANE, max: None }, empty_obj),
        opt("create_only", Ty::Bool, f_false),
        opt("pool_id", Ty::Opt(&POOL_ID), null),
        opt("base_updated_at", Ty::Opt(&POOL_BASE), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

static TIER: Ty = Ty::StrLit(&["pro", "duo", "business"]);
static CURRENCY: Ty = Ty::StrLit(&["thb", "usd"]);
static PAYMENT_METHOD: Ty = Ty::StrLit(&["promptpay", "card"]);
static INT: Ty = Ty::Int(int_c(false, None, None));
static PASS_SOURCE: Ty = Ty::StrLit(&["paid", "promo_free", "gift", "team_member", "manual"]);
static STR: Ty = Ty::Str(str_c(None, None));

fn yes() -> Value {
    Value::Bool(true)
}

fn default_thb() -> Value {
    Value::String("thb".into())
}

pub static BILLING_PACKAGE: Model = Model {
    name: "BillingPackage",
    fields: &[
        field("tier", Ty::Ref(&TIER)),
        field("days", Ty::IntLit(&[7, 30, 90])),
        field("amount", Ty::Ref(&INT)),
        opt("currency", Ty::Ref(&CURRENCY), default_thb),
        opt("payment_method", Ty::Ref(&PAYMENT_METHOD), default_promptpay),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static BILLING_ORDER: Model = Model {
    name: "BillingOrder",
    fields: &[
        field("tier", Ty::Ref(&TIER)),
        field("days", Ty::IntLit(&[7, 30, 90])),
        field("amount", Ty::Ref(&INT)),
        opt("currency", Ty::Ref(&CURRENCY), default_thb),
        opt("payment_method", Ty::Ref(&PAYMENT_METHOD), default_promptpay),
        field("id", Ty::Ref(&STR)),
        field("status", Ty::StrLit(&["pending", "paid", "closed"])),
        field("paid_at", Ty::Opt(&INT)),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static BILLING_PASS: Model = Model {
    name: "BillingPass",
    fields: &[
        field("tier", Ty::Ref(&TIER)),
        field("expires_at", Ty::Ref(&INT)),
        opt("is_owner", Ty::Bool, yes),
        opt("source", Ty::Opt(&PASS_SOURCE), null),
    ],
    extra: Extra::Ignore,
    after: None,
};

static TEAM_ACCOUNT_TY: Ty = Ty::Model(&TEAM_ACCOUNT);
static TEAM_ACCOUNTS: Ty = Ty::List { item: &TEAM_ACCOUNT_TY, min: None, max: None };
pub static TEAM_ACCOUNT: Model = Model {
    name: "TeamAccount",
    fields: &[field("id", Ty::Ref(&INT)), field("username", Ty::Ref(&STR))],
    extra: Extra::Ignore,
    after: None,
};

static INVITATION_TY: Ty = Ty::Model(&TEAM_INVITATION);
pub static TEAM_INVITATION: Model = Model {
    name: "TeamInvitation",
    fields: &[
        field("owner_id", Ty::Ref(&INT)),
        field("owner_username", Ty::Ref(&STR)),
        field("tier", Ty::StrLit(&["duo", "business"])),
    ],
    extra: Extra::Ignore,
    after: None,
};

static DETAILS_TY: Ty = Ty::Model(&TEAM_DETAILS);
pub static TEAM_DETAILS: Model = Model {
    name: "TeamDetails",
    fields: &[
        field("owner_id", Ty::Ref(&INT)),
        field("owner_username", Ty::Ref(&STR)),
        field("tier", Ty::StrLit(&["duo", "business"])),
        field("expires_at", Ty::Ref(&INT)),
        field("is_owner", Ty::Bool),
        field("capacity", Ty::Ref(&INT)),
        field("members", Ty::Ref(&TEAM_ACCOUNTS)),
        field("sent", Ty::Ref(&TEAM_ACCOUNTS)),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub static TEAM_OVERVIEW: Model = Model {
    name: "TeamOverview",
    fields: &[
        field("team", Ty::Opt(&DETAILS_TY)),
        field("received", Ty::List { item: &INVITATION_TY, min: None, max: None }),
    ],
    extra: Extra::Ignore,
    after: None,
};

static ARCHIVED_TY: Ty = Ty::Model(&super::history::ARCHIVED_GAME);
pub static TEAM_GAME: Model = Model {
    name: "TeamGame",
    fields: &[field("id", Ty::Ref(&INT)), field("author", Ty::Opt(&STR)), field("game", Ty::Ref(&ARCHIVED_TY))],
    extra: Extra::Ignore,
    after: None,
};

static STR_LIST: Ty = Ty::List { item: &STR, min: None, max: None };
static POOL_LANES_OUT: Ty = Ty::Dict { key: &LANE_KEY, val: &STR_LIST, max: None };
static POOL_ITEM_TY: Ty = Ty::Model(&HERO_POOL_ITEM);
static POOL_ITEMS: Ty = Ty::List { item: &POOL_ITEM_TY, min: None, max: None };
pub static HERO_POOL_ITEM: Model = Model {
    name: "HeroPoolItem",
    fields: &[
        field("id", Ty::Ref(&INT)),
        field("scope", Ty::StrLit(&["personal", "team"])),
        field("team_name", Ty::Ref(&STR)),
        field("lanes", Ty::Ref(&POOL_LANES_OUT)),
        field("updated_at", Ty::Ref(&INT)),
    ],
    extra: Extra::Ignore,
    after: None,
};

static GROUP_TIER: Ty = Ty::StrLit(&["duo", "business"]);
pub static HERO_POOL_OVERVIEW: Model = Model {
    name: "HeroPoolOverview",
    fields: &[
        field("personal", Ty::Ref(&POOL_ITEMS)),
        field("team", Ty::Ref(&POOL_ITEMS)),
        field("personal_limit", Ty::Ref(&INT)),
        field("team_limit", Ty::Ref(&INT)),
        field("is_paid", Ty::Bool),
        field("team_tier", Ty::Opt(&GROUP_TIER)),
    ],
    extra: Extra::Ignore,
    after: None,
};
