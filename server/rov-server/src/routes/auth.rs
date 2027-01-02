//! Account routes: status, profile, password register/login, logout and the inbox.
//! The Google and Discord sign-in flows live in `routes/oauth.rs`.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{RawQuery, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use rov_db::{AuthUser, DbError, INBOX_LIMIT, Obj};
use serde_json::{Map, Value, json};

use crate::auth::{optional_user, paid_access, session_set_cookie, user_schema};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson, no_content};
use crate::extract::{AuthUserExt, ValidatedJson, parse_query_bool, parse_query_map};
use crate::schemas::auth::{
    AuthAppearanceRequest, AuthLoginRequest, AuthProfileRequest, AuthRegisterRequest, AuthUsernameRequest,
    InboxReadRequest,
};
use crate::state::{AppState, blocking};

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
    let seats: Map<String, Value> =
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
pub async fn my_usage(State(st): State<Arc<AppState>>, AuthUserExt(user): AuthUserExt) -> ApiResult<PyJson> {
    blocking(&st, move |st| Ok(PyJson::ok(json!(st.db.user_usage(user.id)?)))).await
}

pub async fn update_profile(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<AuthProfileRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let Some(user) = optional_user(st, &ctx)? else {
            return Err(ApiError::new(401, "Session expired or logged out"));
        };
        if user.id != req.user_id {
            return Err(ApiError::new(409, "Active account changed in another session"));
        }
        let updated = match st.db.update_display_name(&user, &req.display_name) {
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

pub async fn update_username(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<AuthUsernameRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let Some(user) = optional_user(st, &ctx)? else {
            return Err(ApiError::new(401, "Session expired or logged out"));
        };
        if user.id != req.user_id {
            return Err(ApiError::new(409, "Active account changed in another session"));
        }
        if st.config.is_admin_username(&user.username) {
            return Err(ApiError::new(403, "Admin account username cannot be changed"));
        }
        let norm = req.username.to_lowercase();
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

pub async fn update_appearance(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<AuthAppearanceRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let Some(user) = optional_user(st, &ctx)? else {
            return Err(ApiError::new(401, "Session expired or logged out"));
        };
        if user.id != req.user_id {
            return Err(ApiError::new(409, "Active account changed in another session"));
        }
        if !paid_access(st, Some(&user))? {
            return Err(ApiError::new(403, "Appearance customization requires a Pro plan or above"));
        }
        let theme = req.theme.as_option().flatten().map(String::as_str);
        let frame = req.name_frame_color.as_option().map(|opt| opt.map(String::as_str));
        let updated = st.db.update_appearance(&user, theme, frame).map_err(|e| match e {
            DbError::Value(msg) => ApiError::new(422, msg),
            other => other.into(),
        })?;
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

pub async fn register(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<AuthRegisterRequest>,
) -> ApiResult<Response> {
    let cfg = &st.config;
    let ip = ctx.client_ip(cfg);
    if !st.limiters.auth.check_and_record(&format!("reg:{ip}")) {
        return Err(ApiError::new(429, "Too many attempts, please try again in a minute"));
    }
    if cfg.is_production() && !st.limiters.global_reg.check_allowed("global:reg") {
        return Err(ApiError::new(503, "Registration is temporarily unavailable, please try again later"));
    }
    let permit = scrypt_permit(&st).await?;
    let result =
        blocking(&st, move |st| st.db.register_user(&req.username, &req.password, req.display_name.as_deref())).await;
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

pub async fn login(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<AuthLoginRequest>,
) -> ApiResult<Response> {
    let cfg = &st.config;
    let ip = ctx.client_ip(cfg);
    let norm_user = req.username.trim().to_lowercase();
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
    let user = blocking(&st, move |st| st.db.authenticate_user(&req.username, &req.password)).await;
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
        if let Some(token) = ctx.session_token.as_deref().filter(|t| !t.is_empty()) {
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

fn inbox_message_json(m: &Obj) -> Value {
    let get = |k: &str, default: Value| m.get(k).cloned().unwrap_or(default);
    json!({
        "id": get("id", Value::Null),
        "category": get("category", Value::Null),
        "title": get("title", Value::Null),
        "body": get("body", Value::Null),
        "title_th": get("title_th", Value::Null),
        "body_th": get("body_th", Value::Null),
        "created_at": get("created_at", Value::Null),
        "reply_to_feedback_id": get("reply_to_feedback_id", Value::Null),
        "quoted_feedback": get("quoted_feedback", Value::Null),
        "is_read": get("is_read", Value::Bool(false)),
        "is_broadcast": get("is_broadcast", Value::Bool(false)),
    })
}

pub async fn inbox(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let guest = parse_query_bool(&query, "guest", false)?;
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        let user_id = user.as_ref().filter(|_| !guest).map(|u| u.id);
        let (messages, unread) = st.db.get_inbox_messages(user_id, INBOX_LIMIT)?;
        let messages: Vec<Value> = messages.iter().map(inbox_message_json).collect();
        Ok(PyJson::ok(json!({ "messages": messages, "unread_count": unread })))
    })
    .await
}

pub async fn inbox_read(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<InboxReadRequest>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        st.db.mark_inbox_read(user.id, req.message_ids.as_deref())?;
        Ok(no_content())
    })
    .await
}
