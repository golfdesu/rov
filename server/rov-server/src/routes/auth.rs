//! Account routes: status, profile, password register/login, logout and the inbox.
//! The Google and Discord sign-in flows live in `routes/oauth.rs`.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{RawQuery, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use rov_db::{AuthUser, DbError, INBOX_LIMIT};
use serde_json::{Value, json};

use crate::auth::{optional_user, paid_access, required_user, session_cookie, session_set_cookie, user_schema};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson, no_content};
use crate::schema::pick;
use crate::state::{AppState, blocking};
use crate::validate::{Fields, Int, Str, read_body};

/// Plan prices and limits derived directly from the server constants.
pub fn plan_catalog() -> Value {
    let packages: Vec<Value> = rov_db::BILLING_PACKAGES
        .iter()
        .map(|pkg| {
            json!({
                "tier": pkg.tier,
                "days": pkg.days,
                "amount": pkg.amount,
                "currency": pkg.currency,
                "payment_method": pkg.payment_method,
            })
        })
        .collect();
    let seats: serde_json::Map<String, Value> =
        rov_db::GROUP_CAPACITY.iter().map(|&(tier, cap)| (tier.to_string(), json!(cap))).collect();
    json!({
        "packages": packages,
        "limits": {
            "free_weekly_predict": rov_db::FREE_WEEKLY_PREDICT_LIMIT,
            "guest_daily_predict": rov_db::GUEST_DAILY_PREDICT_LIMIT,
            "free_weekly_practice": rov_db::FREE_WEEKLY_PRACTICE_LIMIT,
            "guest_weekly_practice": rov_db::GUEST_WEEKLY_PRACTICE_LIMIT,
            "free_weekly_game_plan": rov_db::FREE_WEEKLY_GAME_PLAN_LIMIT,
            "guest_history": rov_db::GUEST_HISTORY_LIMIT,
            "free_history": rov_db::FREE_HISTORY_LIMIT,
            "paid_history": rov_db::PAID_HISTORY_LIMIT,
            "free_hero_pools": rov_db::FREE_HERO_POOL_LIMIT,
            "paid_hero_pools": rov_db::PAID_HERO_POOL_LIMIT,
            "team_history": rov_db::TEAM_HISTORY_LIMIT,
            "team_hero_pools": rov_db::TEAM_HERO_POOL_LIMIT,
            "group_seats": seats,
            "free_rooms": crate::rooms::FREE_MAX_ROOMS,
            "paid_rooms": crate::rooms::PAID_MAX_ROOMS,
            "free_room_hours": crate::rooms::FREE_ROOM_TTL_SECS / 3600,
            "paid_room_hours": crate::rooms::PAID_ROOM_TTL_SECS / 3600,
            "free_room_best_of": rov_core::draft_room::FREE_MAX_BEST_OF,
            "room_best_of": rov_core::draft_room::MAX_BEST_OF,
            "free_ranked_pool_per_lane": rov_db::FREE_RANKED_POOL_LANE_LIMIT,
            "ranked_pool_per_lane": rov_db::RANKED_POOL_LANE_LIMIT,
            "free_rank_hide": rov_db::FREE_RANK_HIDE_ALLOWANCE,
            "trash_retention_days": rov_db::DELETED_GAME_RETENTION_DAYS,
        },
    })
}

/// `_auth_status_response`: who is signed in, the sign-in options and the billing flags.
pub fn status_response(st: &AppState, user: Option<&AuthUser>) -> ApiResult<Value> {
    let cfg = &st.config;
    let promo_until = if cfg.free_promo_active(st.db.now()) { cfg.free_promo_until_ts() } else { None };
    let catalog = plan_catalog();
    let Some(user) = user else {
        return Ok(json!({
            "authenticated": false, "user": null,
            "google_login_enabled": cfg.google_oauth_enabled(), "discord_login_enabled": cfg.discord_oauth_enabled(),
            "pricing_survey_answered": false, "pricing_survey_choice": null, "is_admin": false,
            "stripe_sandbox_enabled": cfg.billing_enabled(), "stripe_livemode": cfg.stripe_livemode(),
            "free_promo_until": promo_until,
            "plan_catalog": catalog,
        }));
    };
    let ctx = st.db.get_auth_user_context(user.id, promo_until, cfg.billing_enabled(), true)?;
    let show_promo = promo_until.filter(|_| ctx.promo_claimable);
    Ok(json!({
        "authenticated": true,
        "user": user_schema(st, user, Some(&ctx))?,
        "google_login_enabled": cfg.google_oauth_enabled(), "discord_login_enabled": cfg.discord_oauth_enabled(),
        "pricing_survey_answered": ctx.survey_choice.is_some(),
        "pricing_survey_choice": ctx.survey_choice,
        "is_admin": cfg.is_admin_username(&user.username),
        "stripe_sandbox_enabled": cfg.billing_enabled(), "stripe_livemode": cfg.stripe_livemode(),
        "free_promo_until": show_promo,
        "plan_catalog": catalog,
    }))
}

fn with_cookie(status: StatusCode, body: Value, cookie: HeaderValue) -> Response {
    let mut r = PyJson(status, body).into_response();
    r.headers_mut().append(header::SET_COOKIE, cookie);
    r
}

pub async fn me(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        Ok(PyJson::ok(status_response(st, user.as_ref())?))
    })
    .await
}

/// The signed-in account's own usage for its profile page; never another account's.
pub async fn my_usage(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        Ok(PyJson::ok(json!(st.db.user_usage(user.id)?)))
    })
    .await
}

pub async fn update_profile(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let mut f = Fields::body(read_body(&ctx.headers, &body)?)?;
        let user_id = f.int("user_id", Int { gt: Some(0), ..Int::default() });
        let name = f.string("display_name", Str { min: Some(1), max: Some(40), strip: true, ..Str::default() });
        f.forbid_extra(&["user_id", "display_name"]);
        f.finish()?;
        let (user_id, name) = (user_id.unwrap(), name.unwrap());
        let Some(user) = user else { return Err(ApiError::new(401, "Session expired or logged out")) };
        if user.id != user_id {
            return Err(ApiError::new(409, "Active account changed in another session"));
        }
        let updated = match st.db.update_display_name(&user, &name) {
            Err(DbError::DisplayNameCooldown { available_at, retry_after }) => {
                return Err(ApiError::new(429, json!({"code": "display_name_cooldown", "available_at": available_at}))
                    .with_header("retry-after", &retry_after.to_string()));
            }
            other => other?,
        };
        let Some(updated) = updated else { return Err(ApiError::new(401, "Account no longer exists")) };
        Ok(PyJson::ok(status_response(st, Some(&updated))?))
    })
    .await
}

pub async fn update_username(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let mut f = Fields::body(read_body(&ctx.headers, &body)?)?;
        let user_id = f.int("user_id", Int { gt: Some(0), ..Int::default() });
        let username =
            f.string("username", Str { min: Some(3), max: Some(32), strip: true, pattern: Some("^[a-zA-Z0-9_.-]+$") });
        f.forbid_extra(&["user_id", "username"]);
        f.finish()?;
        let (user_id, username) = (user_id.unwrap(), username.unwrap());
        let Some(user) = user else { return Err(ApiError::new(401, "Session expired or logged out")) };
        if user.id != user_id {
            return Err(ApiError::new(409, "Active account changed in another session"));
        }
        if st.config.is_admin_username(&user.username) {
            return Err(ApiError::new(403, "Admin account username cannot be changed"));
        }
        let norm = username.to_lowercase();
        if st.config.is_admin_username(&norm) {
            return Err(ApiError::new(409, "Username is already taken"));
        }
        let updated = match st.db.update_username(&user, &norm) {
            Err(DbError::UsernameCooldown { available_at, retry_after }) => {
                return Err(ApiError::new(429, json!({"code": "username_cooldown", "available_at": available_at}))
                    .with_header("retry-after", &retry_after.to_string()));
            }
            Err(DbError::Value(msg)) => {
                let status = if msg.to_lowercase().contains("already taken") { 409 } else { 400 };
                return Err(ApiError::new(status, msg));
            }
            other => other?,
        };
        let Some(updated) = updated else { return Err(ApiError::new(401, "Account no longer exists")) };
        Ok(PyJson::ok(status_response(st, Some(&updated))?))
    })
    .await
}

pub async fn update_appearance(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let mut f = Fields::body(read_body(&ctx.headers, &body)?)?;
        let user_id = f.int("user_id", Int { gt: Some(0), ..Int::default() });
        let theme =
            f.opt_string("theme", Str { min: Some(1), max: Some(32), strip: true, ..Str::default() }).ok().flatten();
        let frame = match f.map.get("name_frame_color").cloned() {
            None => None,
            Some(Value::Null) => Some(None),
            Some(_) => f
                .opt_string(
                    "name_frame_color",
                    Str { min: Some(7), max: Some(7), strip: true, pattern: Some("^#[0-9a-fA-F]{6}$") },
                )
                .ok()
                .flatten()
                .map(Some),
        };
        f.forbid_extra(&["user_id", "theme", "name_frame_color"]);
        f.finish()?;
        let user_id = user_id.unwrap();
        if let Some(ref t) = theme
            && !rov_db::VALID_THEMES.contains(&t.as_str())
        {
            let allowed = rov_db::VALID_THEMES.iter().map(|s| format!("'{s}'")).collect::<Vec<_>>();
            let msg = match allowed.split_last() {
                Some((last, rest)) if !rest.is_empty() => format!("Input should be {} or {last}", rest.join(", ")),
                Some((only, _)) => format!("Input should be {only}"),
                None => "Invalid theme".to_string(),
            };
            return Err(crate::validate::unprocessable(vec![json!({
                "type": "literal_error",
                "loc": ["body", "theme"],
                "msg": msg,
                "input": t,
            })]));
        }
        let Some(user) = user else { return Err(ApiError::new(401, "Session expired or logged out")) };
        if user.id != user_id {
            return Err(ApiError::new(409, "Active account changed in another session"));
        }
        if !paid_access(st, Some(&user))? {
            return Err(ApiError::new(403, "Appearance customization requires a Pro plan or above"));
        }
        let updated = st.db.update_appearance(&user, theme.as_deref(), frame.as_ref().map(|o| o.as_deref())).map_err(
            |e| match e {
                DbError::Value(msg) => ApiError::new(422, msg),
                other => other.into(),
            },
        )?;
        let Some(updated) = updated else { return Err(ApiError::new(401, "Account no longer exists")) };
        if !st.is_admin_activity(Some(&user), None) {
            let _ = st.db.record_site_events(&[("feat_appearance_save".into(), 1)]);
        }
        Ok(PyJson::ok(status_response(st, Some(&updated))?))
    })
    .await
}

/// Wait up to 2 s for one of the four password-hash slots.
async fn scrypt_permit(st: &AppState) -> ApiResult<tokio::sync::SemaphorePermit<'_>> {
    match tokio::time::timeout(Duration::from_secs(2), st.scrypt_permits.acquire()).await {
        Ok(Ok(p)) => Ok(p),
        _ => Err(ApiError::new(503, "Authentication service busy, please try again shortly")),
    }
}

pub async fn register(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<Response> {
    let mut f = Fields::body(read_body(&ctx.headers, &body)?)?;
    let username =
        f.string("username", Str { min: Some(3), max: Some(32), pattern: Some("^[a-zA-Z0-9_.-]+$"), ..Str::default() });
    let password = f.string("password", Str { min: Some(6), max: Some(128), ..Str::default() });
    let display_name = f.opt_string("display_name", Str { max: Some(40), ..Str::default() });
    f.finish()?;
    let (username, password, display_name) = (username.unwrap(), password.unwrap(), display_name.unwrap());
    let cfg = &st.config;
    let ip = ctx.client_ip(cfg);
    if !st.limiters.auth.check_and_record(&format!("reg:{ip}")) {
        return Err(ApiError::new(429, "Too many attempts, please try again in a minute"));
    }
    if cfg.is_production() && !st.limiters.global_reg.check_allowed("global:reg") {
        return Err(ApiError::new(503, "Registration is temporarily unavailable, please try again later"));
    }
    let permit = scrypt_permit(&st).await?;
    let result = blocking(&st, move |st| st.db.register_user(&username, &password, display_name.as_deref())).await;
    drop(permit);
    let user = match result {
        Ok(u) => u,
        Err(DbError::Value(msg)) => {
            let status = if msg.to_lowercase().contains("already taken") { 409 } else { 400 };
            return Err(ApiError::new(status, msg));
        }
        Err(DbError::Runtime(msg)) => {
            let detail = if cfg.is_production() { "Registration is temporarily unavailable".to_string() } else { msg };
            return Err(ApiError::new(503, detail));
        }
        Err(e) => return Err(e.into()),
    };
    if cfg.is_production() {
        st.limiters.global_reg.check_and_record("global:reg");
    }
    let secure = ctx.is_https(cfg);
    blocking(&st, move |st| {
        crate::admin_notify::notify_signup(st, &user, "password");
        let token = st.db.create_session(user.id, None)?;
        Ok(with_cookie(
            StatusCode::CREATED,
            status_response(st, Some(&user))?,
            session_set_cookie(Some(&token), secure),
        ))
    })
    .await
}

pub async fn login(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<Response> {
    let mut f = Fields::body(read_body(&ctx.headers, &body)?)?;
    let username = f.string("username", Str { min: Some(3), max: Some(32), ..Str::default() });
    let password = f.string("password", Str { min: Some(1), max: Some(128), ..Str::default() });
    f.finish()?;
    let (username, password) = (username.unwrap(), password.unwrap());
    let cfg = &st.config;
    let ip = ctx.client_ip(cfg);
    let norm_user = username.trim().to_lowercase();
    if !st.limiters.auth.check_and_record(&format!("login:{ip}")) {
        return Err(ApiError::new(429, "Too many login attempts, please try again in a minute"));
    }
    let pair_key = format!("pair:{ip}:{norm_user}");
    let account_key = format!("acct:{norm_user}");
    if cfg.is_production()
        && (!st.limiters.login_user.check_allowed(&pair_key) || !st.limiters.account_login.check_allowed(&account_key))
    {
        return Err(ApiError::new(429, "Too many failed login attempts, please wait a few minutes"));
    }
    let permit = scrypt_permit(&st).await?;
    let user = blocking(&st, move |st| st.db.authenticate_user(&username, &password)).await;
    drop(permit);
    let Some(user) = user? else {
        if cfg.is_production() {
            st.limiters.login_user.check_and_record(&pair_key);
            st.limiters.account_login.check_and_record(&account_key);
        }
        return Err(ApiError::new(401, "Invalid username or password"));
    };
    let secure = ctx.is_https(cfg);
    blocking(&st, move |st| {
        let token = st.db.create_session(user.id, None)?;
        Ok(with_cookie(StatusCode::OK, status_response(st, Some(&user))?, session_set_cookie(Some(&token), secure)))
    })
    .await
}

pub async fn logout(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<Response> {
    blocking(&st, move |st| {
        if let Some(token) = session_cookie(&ctx.headers).filter(|t| !t.is_empty()) {
            st.db.delete_session(Some(token))?;
        }
        let secure = ctx.is_https(&st.config);
        Ok(with_cookie(StatusCode::OK, status_response(st, None)?, session_set_cookie(None, secure)))
    })
    .await
}

/// Reject stale or cross-tab requests when the client expects a specific signed-in username.
pub fn verify_expected_user(user: Option<&AuthUser>, ctx: &Ctx) -> ApiResult<()> {
    verify_expected(user, ctx.header("x-expected-user"))
}

/// `_verify_expected_user(user, expected)` for an expected username from the body or a header.
pub fn verify_expected(user: Option<&AuthUser>, expected: Option<&str>) -> ApiResult<()> {
    let expected = expected.unwrap_or("").trim().to_lowercase();
    if expected.is_empty() {
        return Ok(());
    }
    match user {
        None => Err(ApiError::new(401, "Session expired or logged out")),
        Some(u) if u.username.to_lowercase() != expected => {
            Err(ApiError::new(409, "Active account changed in another session"))
        }
        Some(_) => Ok(()),
    }
}

const INBOX_MESSAGE_FIELDS: [(&str, Option<Value>); 11] = [
    ("id", None),
    ("category", None),
    ("title", None),
    ("body", None),
    ("title_th", Some(Value::Null)),
    ("body_th", Some(Value::Null)),
    ("created_at", None),
    ("reply_to_feedback_id", Some(Value::Null)),
    ("quoted_feedback", Some(Value::Null)),
    ("is_read", Some(Value::Bool(false))),
    ("is_broadcast", Some(Value::Bool(false))),
];

pub async fn inbox(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let mut f = Fields::query(q.as_deref());
        let guest = f.query_bool("guest", false);
        f.finish()?;
        verify_expected_user(user.as_ref(), &ctx)?;
        let user_id = user.as_ref().filter(|_| guest == Some(false)).map(|u| u.id);
        let (messages, unread) = st.db.get_inbox_messages(user_id, INBOX_LIMIT)?;
        let messages: Vec<Value> = messages.iter().map(|m| pick(m, &INBOX_MESSAGE_FIELDS)).collect();
        Ok(PyJson::ok(json!({ "messages": messages, "unread_count": unread })))
    })
    .await
}

pub async fn inbox_read(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        let mut f = Fields::body(read_body(&ctx.headers, &body)?)?;
        let ids = f.opt_int_list(
            "message_ids",
            Int { strict: true, gt: Some(0), le: Some(i64::MAX), ..Int::default() },
            Some(30),
        );
        f.finish()?;
        verify_expected_user(Some(&user), &ctx)?;
        st.db.mark_inbox_read(user.id, ids.unwrap_or(None).as_deref())?;
        Ok(no_content())
    })
    .await
}
