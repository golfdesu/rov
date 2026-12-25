//! Telemetry, pricing survey, feedback and owner dashboard routes, and the Cloudflare
//! traffic numbers of `/admin/stats`.

use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, RawQuery, State};
use rov_db::{ANNOUNCEMENT_LIMIT, AnnouncementInput, DbError, UsageDelta, bangkok_date};
use serde_json::{Map, Value, json};

use crate::auth::{admin_user, optional_user, paid_access};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson, no_content};
use crate::model::{self, Extra, IntC, Model, StrC, Ty, opt};
use crate::routes::auth::verify_expected_user;
use crate::schemas::admin::*;
use crate::schemas::common::int_c;
use crate::state::{AppState, blocking};
use crate::validate::read_body;

/// Draft vs AI completions or Ranked games one telemetry flush may add to a user's counters.
const USER_GAME_EVENTS_PER_REQUEST: i64 = 3;
const CF_STATS_TTL: Duration = Duration::from_secs(300);
const CF_FAIL_BACKOFF: Duration = Duration::from_secs(60);

static CF_HTTP: LazyLock<reqwest::Client> =
    LazyLock::new(|| reqwest::Client::builder().timeout(Duration::from_secs(6)).build().expect("reqwest client"));

fn too_many(detail: &str) -> ApiError {
    ApiError::new(429, detail)
}

pub async fn daily_visit(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let p = model::body(&DAILY_VISIT_REQ, read_body(&ctx.headers, &body)?)?;
        if !st.limiters.telemetry.check_and_record(&format!("visit:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many telemetry requests"));
        }
        let Some(device) = p["device_type"].as_str() else {
            return Ok(PyJson::ok(json!({"recorded": false, "visit_date": bangkok_date(st.db.now())})));
        };
        let client = p["client_id"].as_str().unwrap_or_default();
        let date = st.db.record_daily_visit(client, user.map(|u| u.id), Some(device), None)?;
        Ok(PyJson::ok(json!({"recorded": true, "visit_date": date})))
    })
    .await
}

pub async fn telemetry_events(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let p = model::body(&TELEMETRY_EVENT_REQ, read_body(&ctx.headers, &body)?)?;
        if !st.limiters.telemetry_event.check_and_record(&format!("evt:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many telemetry event requests"));
        }
        let events: Vec<(String, i64)> =
            p["events"].as_object().into_iter().flatten().map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0))).collect();
        if !events.is_empty() && !st.is_admin_activity(user.as_ref(), p["client_id"].as_str()) {
            st.db.record_site_events(&events)?;
            if let Some(user) = &user {
                let count = |k: &str| events.iter().find(|(n, _)| n == k).map_or(0, |(_, v)| *v);
                let delta = UsageDelta {
                    practice_complete: count("practice_completed_18").min(USER_GAME_EVENTS_PER_REQUEST),
                    rank_game: count("rank_game_started").min(USER_GAME_EVENTS_PER_REQUEST),
                    ..UsageDelta::default()
                };
                st.db.record_user_usage(user.id, delta)?;
            }
        }
        Ok(PyJson::ok(json!({"recorded": true})))
    })
    .await
}

pub async fn page_visit(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let p = model::body(&PAGE_VISIT_REQ, read_body(&ctx.headers, &body)?)?;
        let ip = ctx.client_ip(&st.config);
        if !st.limiters.page_visit.check_and_record(&format!("page:{ip}"))
            || !st.limiters.page_visit_daily.check_and_record(&format!("page-day:{ip}"))
        {
            return Err(too_many("Too many telemetry requests"));
        }
        let (client, page) = (p["client_id"].as_str().unwrap_or_default(), p["page"].as_str().unwrap_or_default());
        let date = st.db.record_page_visit(client, user.map(|u| u.id), page)?;
        Ok(PyJson::ok(json!({"recorded": true, "visit_date": date})))
    })
    .await
}

pub async fn pricing_survey(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let p = model::body(&PRICING_SURVEY_REQ, read_body(&ctx.headers, &body)?)?;
        if !st.limiters.survey.check_and_record(&format!("survey:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many survey submissions, please try again shortly"));
        }
        let choice = p["choice"].as_str().unwrap_or_default();
        let changed =
            st.db.record_pricing_survey_changed(user.as_ref().map(|u| u.id), p["client_id"].as_str(), choice)?;
        if changed {
            crate::admin_notify::notify_pricing_survey(st, user.as_ref(), p["client_id"].as_str(), choice);
        }
        Ok(PyJson::ok(json!({"recorded": true, "choice": choice})))
    })
    .await
}

pub async fn feedback(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let p = model::body(&FEEDBACK_REQ, read_body(&ctx.headers, &body)?)?;
        if !st.limiters.feedback.check_and_record(&format!("feedback:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many feedback submissions, please try again shortly"));
        }
        let message = p["message"].as_str().unwrap_or_default();
        let page_context = p["page_context"].as_str();
        let client_id = p["client_id"].as_str();
        let (id, created) =
            st.db.record_user_feedback(user.as_ref().map(|u| u.id), client_id, message, page_context)?;
        crate::admin_notify::notify_feedback(st, user.as_ref(), client_id, id, message, page_context);
        Ok(PyJson::ok(json!({"recorded": true, "id": id, "created_at_th": created})))
    })
    .await
}

pub async fn admin_stats(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        admin_user(st, &ctx)?;
        let cfg = &st.config;
        let admins: Vec<&str> = cfg.admin_usernames.iter().map(String::as_str).collect();
        let tests: Vec<&str> = cfg.test_usernames.iter().map(String::as_str).collect();
        let stats = st.db.get_admin_stats(&admins, &tests)?;
        let get = |k: &str| stats.get(k).cloned().unwrap_or(Value::Null);
        let generated = match get("generated_at_th") {
            Value::String(s) => s,
            other => other.to_string(),
        };
        let body = json!({
            "generated_at_th": generated, "users": get("users"), "survey": get("survey"),
            "feedback": get("feedback"), "billing": get("billing"), "cloudflare": cloudflare_stats(st),
            "retention": get("retention"),
        });
        model::respond(&ADMIN_STATS_RESP, &body)
    })
    .await
}

fn three_hundred() -> Value {
    json!(300)
}
fn thirty() -> Value {
    json!(30)
}
fn fifty() -> Value {
    json!(50)
}
fn hundred() -> Value {
    json!(100)
}

static FEEDBACK_QUERY: Model = Model {
    name: "query",
    fields: &[opt("limit", Ty::Int(int_c(false, Some(1), Some(500))), three_hundred)],
    extra: Extra::Ignore,
    after: None,
};

pub async fn admin_feedback(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        admin_user(st, &ctx)?;
        let p = model::query(&FEEDBACK_QUERY, q.as_deref())?;
        let names = st.config.unreported_usernames();
        let report = st.db.get_admin_feedback(p["limit"].as_i64().unwrap_or(300), &names)?;
        model::respond(&ADMIN_FEEDBACK_RESP, &Value::Object(report))
    })
    .await
}

static INBOX_LIST_QUERY: Model = Model {
    name: "query",
    fields: &[opt("limit", Ty::Int(int_c(false, Some(1), Some(100))), thirty)],
    extra: Extra::Ignore,
    after: None,
};

pub async fn admin_inbox_list(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let p = model::query(&INBOX_LIST_QUERY, q.as_deref())?;
        verify_expected_user(Some(&user), &ctx)?;
        let rows = st.db.get_admin_inbox_messages(p["limit"].as_i64().unwrap_or(30))?;
        let items: Option<Vec<Value>> =
            rows.into_iter().map(|r| model::dump(&ADMIN_INBOX_MESSAGE, &Value::Object(r))).collect();
        items.map(|i| PyJson::ok(Value::Array(i))).ok_or_else(|| ApiError::new(500, "Internal Server Error"))
    })
    .await
}

pub async fn admin_inbox_send(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let p = model::body(&INBOX_MESSAGE_CREATE, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        let s = |k: &str| p[k].as_str().unwrap_or_default();
        let created = st.db.create_inbox_message(
            Some(user.id),
            s("category"),
            s("title"),
            s("body"),
            p["target_user_id"].as_i64(),
            p["target_username"].as_str(),
            p["reply_to_feedback_id"].as_i64(),
        );
        match created {
            Ok(row) => {
                let out = model::dump(&ADMIN_INBOX_MESSAGE, &Value::Object(row))
                    .ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
                Ok(PyJson(axum::http::StatusCode::CREATED, out))
            }
            Err(DbError::Value(msg)) => {
                let status = if msg == "inbox_recipient_not_found" { 404 } else { 422 };
                Err(ApiError::new(status, msg))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}

static MESSAGE_ID_PATH: Model = Model {
    name: "path",
    fields: &[crate::model::field(
        "message_id",
        Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: Some(i64::MAX) }),
    )],
    extra: Extra::Ignore,
    after: None,
};

static NOTIFICATIONS_LIST_QUERY: Model = Model {
    name: "query",
    fields: &[opt("limit", Ty::Int(int_c(false, Some(1), Some(100))), fifty)],
    extra: Extra::Ignore,
    after: None,
};

pub async fn admin_notifications_list(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let p = model::query(&NOTIFICATIONS_LIST_QUERY, q.as_deref())?;
        verify_expected_user(Some(&user), &ctx)?;
        let (rows, unread) = st.db.get_admin_notifications(user.id, p["limit"].as_i64().unwrap_or(50))?;
        let notifications: Option<Vec<Value>> =
            rows.into_iter().map(|r| model::dump(&ADMIN_NOTIFICATION_SCHEMA, &Value::Object(r))).collect();
        let notifications = notifications.ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
        let body = json!({ "notifications": notifications, "unread_count": unread });
        model::respond(&ADMIN_NOTIFICATIONS_RESPONSE, &body)
    })
    .await
}

pub async fn admin_notifications_read(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    body: Bytes,
) -> ApiResult<axum::response::Response> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let p = model::body(&ADMIN_NOTIFICATIONS_READ_REQ, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        let ids: Option<Vec<i64>> =
            p["notification_ids"].as_array().map(|arr| arr.iter().filter_map(Value::as_i64).collect());
        st.db.mark_admin_notifications_read(user.id, ids.as_deref())?;
        Ok(no_content())
    })
    .await
}

pub async fn admin_inbox_delete(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(message_id): UrlPath<String>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let mut raw = Map::new();
        raw.insert("message_id".into(), Value::String(message_id));
        let p = model::params(&MESSAGE_ID_PATH, &raw, "path")?;
        verify_expected_user(Some(&user), &ctx)?;
        let id = p["message_id"].as_i64().unwrap_or(0);
        if !st.db.delete_inbox_message(id)? {
            return Err(ApiError::new(404, "inbox_message_not_found"));
        }
        Ok(PyJson::ok(json!({"ok": true, "deleted_id": id})))
    })
    .await
}

static ANNOUNCEMENT_ID_PATH: Model = Model {
    name: "path",
    fields: &[crate::model::field(
        "announcement_id",
        Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: Some(i64::MAX) }),
    )],
    extra: Extra::Ignore,
    after: None,
};

fn parse_announcement_input(p: &Value) -> AnnouncementInput<'_> {
    let s = |k: &str| p[k].as_str().unwrap_or_default();
    AnnouncementInput {
        tone: s("tone"),
        audience: s("audience"),
        title: s("title"),
        body: s("body"),
        cta_label: p["cta_label"].as_str(),
        cta_url: p["cta_url"].as_str(),
        is_active: p["is_active"].as_bool().unwrap_or(true),
        starts_at: p["starts_at"].as_i64(),
        ends_at: p["ends_at"].as_i64(),
    }
}

pub async fn public_announcements(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        let audience = match user.as_ref() {
            None => "guest",
            Some(u) if paid_access(st, Some(u))? => "paid",
            Some(_) => "free",
        };
        let rows = st.db.get_active_announcements(audience, ANNOUNCEMENT_LIMIT)?;
        let items: Option<Vec<Value>> =
            rows.into_iter().map(|r| model::dump(&ANNOUNCEMENT_SCHEMA, &Value::Object(r))).collect();
        let items = items.ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
        Ok(PyJson::ok(json!({ "announcements": items })))
    })
    .await
}

pub async fn admin_announcements_list(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let p = model::query(&INBOX_LIST_QUERY, q.as_deref())?;
        verify_expected_user(Some(&user), &ctx)?;
        let rows = st.db.get_admin_announcements(p["limit"].as_i64().unwrap_or(30))?;
        let items: Option<Vec<Value>> =
            rows.into_iter().map(|r| model::dump(&ANNOUNCEMENT_SCHEMA, &Value::Object(r))).collect();
        items.map(|i| PyJson::ok(Value::Array(i))).ok_or_else(|| ApiError::new(500, "Internal Server Error"))
    })
    .await
}

pub async fn admin_announcements_create(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let p = model::body(&ANNOUNCEMENT_WRITE, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        let input = parse_announcement_input(&p);
        match st.db.create_announcement(Some(user.id), &input) {
            Ok(row) => {
                let out = model::dump(&ANNOUNCEMENT_SCHEMA, &Value::Object(row))
                    .ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
                Ok(PyJson(axum::http::StatusCode::CREATED, out))
            }
            Err(DbError::Value(msg)) => Err(ApiError::new(422, msg)),
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn admin_announcements_update(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(announcement_id): UrlPath<String>,
    body: Bytes,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let mut raw = Map::new();
        raw.insert("announcement_id".into(), Value::String(announcement_id));
        let (path, p) =
            model::path_and_body(&ANNOUNCEMENT_ID_PATH, &raw, &ANNOUNCEMENT_WRITE, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        let id = path["announcement_id"].as_i64().unwrap_or(0);
        let input = parse_announcement_input(&p);
        match st.db.update_announcement(id, &input) {
            Ok(Some(row)) => {
                let out = model::dump(&ANNOUNCEMENT_SCHEMA, &Value::Object(row))
                    .ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
                Ok(PyJson::ok(out))
            }
            Ok(None) => Err(ApiError::new(404, "announcement_not_found")),
            Err(DbError::Value(msg)) => Err(ApiError::new(422, msg)),
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn admin_announcements_delete(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(announcement_id): UrlPath<String>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = admin_user(st, &ctx)?;
        let mut raw = Map::new();
        raw.insert("announcement_id".into(), Value::String(announcement_id));
        let p = model::params(&ANNOUNCEMENT_ID_PATH, &raw, "path")?;
        verify_expected_user(Some(&user), &ctx)?;
        let id = p["announcement_id"].as_i64().unwrap_or(0);
        if !st.db.delete_announcement(id)? {
            return Err(ApiError::new(404, "announcement_not_found"));
        }
        Ok(PyJson::ok(json!({"ok": true, "deleted_id": id})))
    })
    .await
}

static OPT_BKK_DATE: Ty =
    Ty::Str(StrC { min: Some(10), max: Some(10), pattern: Some(r"^\d{4}-\d{2}-\d{2}$"), strip: true });

static USERS_QUERY: Model = Model {
    name: "query",
    fields: &[
        opt("from", Ty::Opt(&OPT_BKK_DATE), crate::model::null),
        opt("to", Ty::Opt(&OPT_BKK_DATE), crate::model::null),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub async fn admin_users(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        admin_user(st, &ctx)?;
        let p = model::query(&USERS_QUERY, q.as_deref())?;
        let from_str = p["from"].as_str();
        let to_str = p["to"].as_str();
        let parse_date = |s: &str| {
            chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| ApiError::new(422, "Invalid calendar date"))
        };
        let from_d = from_str.map(parse_date).transpose()?;
        let to_d = to_str.map(parse_date).transpose()?;
        if let (Some(f), Some(t)) = (from_d, to_d)
            && f > t
        {
            return Err(ApiError::new(422, "from must not be after to"));
        }
        let report = st.db.get_admin_users_report_window(from_str, to_str)?;
        model::respond(&ADMIN_USERS_RESP, &Value::Object(report))
    })
    .await
}

pub async fn admin_analytics(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        admin_user(st, &ctx)?;
        let names = st.config.unreported_usernames();
        model::respond(&ADMIN_ANALYTICS_RESP, &Value::Object(st.db.get_admin_statistical_analytics(&names)?))
    })
    .await
}

static OPT_USERNAME: Ty = Ty::Str(StrC { min: None, max: Some(40), pattern: None, strip: false });

static HISTORY_QUERY: Model = Model {
    name: "query",
    fields: &[
        opt("username", Ty::Opt(&OPT_USERNAME), crate::model::null),
        opt("only_unknown", Ty::Bool, crate::model::f_false),
        opt("limit", Ty::Int(int_c(false, Some(1), Some(300))), hundred),
    ],
    extra: Extra::Ignore,
    after: None,
};

pub async fn admin_history_events(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        admin_user(st, &ctx)?;
        let p = model::query(&HISTORY_QUERY, q.as_deref())?;
        let only_unknown = p["only_unknown"].as_bool().unwrap_or(false);
        let limit = p["limit"].as_i64().unwrap_or(100);
        let (items, unknown) = st.db.get_history_events(p["username"].as_str(), only_unknown, limit)?;
        let items: Vec<Value> = items.into_iter().map(Value::Object).collect();
        model::respond(&HISTORY_EVENTS_RESP, &json!({"items": items, "unknown_7d": unknown}))
    })
    .await
}

pub async fn admin_growth(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        admin_user(st, &ctx)?;
        let names = st.config.unreported_usernames();
        let report = st.db.get_admin_growth_report(&names, rov_db::ADMIN_GROWTH_WINDOW_DAYS)?;
        model::respond(&ADMIN_GROWTH_RESP, &Value::Object(report))
    })
    .await
}

/// Cloudflare numbers cached for five minutes: a stale or missing entry is refreshed in the background and
/// the request gets what is cached (None the first time).
fn cloudflare_stats(st: &AppState) -> Value {
    let cfg = &st.config;
    if cfg.cf_api_token.is_empty() || cfg.cf_account_id.is_empty() || cfg.cf_zone_id.is_empty() {
        return Value::Null;
    }
    let mut cache = st.cf_stats.lock().unwrap_or_else(|p| p.into_inner());
    let (data, refresh) = claim_cf_refresh(&mut cache);
    if refresh {
        let (token, account, zone, now) =
            (cfg.cf_api_token.clone(), cfg.cf_account_id.clone(), cfg.cf_zone_id.clone(), st.db.now());
        let shared = st.cf_stats_handle();
        tokio::runtime::Handle::current().spawn(async move {
            let result = fetch_cloudflare(&token, &account, &zone, now).await;
            let mut cache = shared.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(r) = result {
                cache.data = Some(r);
                cache.at = Some(Instant::now());
                cache.failed_at = None;
            } else {
                cache.failed_at = Some(Instant::now());
            }
            cache.refreshing = false;
        });
    }
    data.unwrap_or(Value::Null)
}

/// What is cached now, and whether this request starts the background refresh (stale or empty, none running).
fn claim_cf_refresh(cache: &mut crate::state::CfStats) -> (Option<Value>, bool) {
    let fresh = cache.at.is_some_and(|at| at.elapsed() < CF_STATS_TTL);
    let in_backoff = cache.failed_at.is_some_and(|at| at.elapsed() < CF_FAIL_BACKOFF);
    let refresh = (!fresh || cache.data.is_none()) && !cache.refreshing && !in_backoff;
    cache.refreshing |= refresh;
    (cache.data.clone(), refresh)
}

/// `_normalize_referer_host`: subdomains grouped into channel labels.
fn normalize_referer_host(host: &str) -> String {
    let clean = host.trim().to_lowercase();
    let ends = |suffixes: &[&str]| suffixes.iter().any(|s| clean.ends_with(s));
    let is = |names: &[&str]| names.contains(&clean.as_str());
    if clean.is_empty() {
        "Direct / แอปแชต".into()
    } else if is(&["facebook.com", "fb.com"]) || ends(&[".facebook.com", ".fb.com"]) {
        "Facebook".into()
    } else if clean == "accounts.google.com" {
        "Google OAuth".into()
    } else if is(&["com.google.android.googlequicksearchbox", "google.com", "google.co.th"])
        || ends(&[".google.com", ".google.co.th"])
    {
        "Google Search".into()
    } else if clean == "instagram.com" || ends(&[".instagram.com"]) {
        "Instagram".into()
    } else if is(&["discord.com", "discordapp.com"]) || ends(&[".discord.com"]) {
        "Discord".into()
    } else if is(&["bing.com", "www.bing.com"]) || ends(&[".bing.com"]) {
        "Bing".into()
    } else if is(&["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]) {
        "YouTube".into()
    } else if is(&["t.co", "x.com", "twitter.com", "www.x.com", "mobile.twitter.com"]) {
        "X (Twitter)".into()
    } else if clean == "tiktok.com" || ends(&[".tiktok.com"]) {
        "TikTok".into()
    } else if clean == "line.me" || ends(&[".line.me"]) {
        "LINE".into()
    } else {
        clean.strip_prefix("www.").unwrap_or(&clean).to_string()
    }
}

fn num(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

/// `_aggregate_referers`: visits by channel, top 10 (ties keep first-seen order).
fn aggregate_referers(rows: Option<&Value>) -> Value {
    let mut totals: indexmap::IndexMap<String, i64> = indexmap::IndexMap::new();
    for row in rows.and_then(Value::as_array).into_iter().flatten() {
        let (Some(dims), Some(sums)) = (row.get("dimensions"), row.get("sum")) else { continue };
        let visits = num(sums.get("visits"));
        if visits <= 0 {
            continue;
        }
        let host = dims.get("refererHost").and_then(Value::as_str).unwrap_or_default();
        *totals.entry(normalize_referer_host(host)).or_insert(0) += visits;
    }
    let mut ranked: Vec<(String, i64)> = totals.into_iter().collect();
    ranked.sort_by_key(|r| std::cmp::Reverse(r.1));
    Value::Array(ranked.into_iter().take(10).map(|(s, n)| json!({"source": s, "visits": n})).collect())
}

async fn fetch_cloudflare(token: &str, account: &str, zone: &str, now: i64) -> Option<Value> {
    let utc = chrono::DateTime::from_timestamp(now, 0)?;
    let th = rov_db::thailand_tz();
    let local = utc.with_timezone(&th);
    let today_start = local.date_naive().and_hms_opt(0, 0, 0)?.and_local_timezone(th).single()?.to_utc();
    let fmt = "%Y-%m-%dT%H:%M:%SZ";
    let (today_s, start_7d, end_dt) = (
        today_start.format(fmt).to_string(),
        (utc - chrono::Duration::days(7)).format(fmt).to_string(),
        utc.format(fmt).to_string(),
    );
    let end_date = utc.format("%Y-%m-%d").to_string();
    let query = format!(
        r#"
    {{
      viewer {{
        zones(filter: {{zoneTag: "{zone}"}}) {{
          all_time: httpRequests1dGroups(limit: 1, filter: {{date_geq: "2026-11-18", date_leq: "{end_date}"}}) {{
            sum {{ requests pageViews }}
            uniq {{ uniques }}
          }}
          today_th: httpRequests1hGroups(limit: 1, filter: {{datetime_geq: "{today_s}", datetime_leq: "{end_dt}"}}) {{
            sum {{ requests pageViews }}
            uniq {{ uniques }}
          }}
        }}
        accounts(filter: {{accountTag: "{account}"}}) {{
          rum_today_th: rumPageloadEventsAdaptiveGroups(limit: 1, filter: {{datetime_geq: "{today_s}", datetime_leq: "{end_dt}"}}) {{
            count
            sum {{ visits }}
          }}
          rum_all: rumPageloadEventsAdaptiveGroups(limit: 1, filter: {{datetime_geq: "2026-11-18T00:00:00Z", datetime_leq: "{end_dt}"}}) {{
            count
            sum {{ visits }}
          }}
          rum_ref_today: rumPageloadEventsAdaptiveGroups(limit: 25, filter: {{datetime_geq: "{today_s}", datetime_leq: "{end_dt}"}}, orderBy: [sum_visits_DESC]) {{
            dimensions {{ refererHost }}
            sum {{ visits }}
          }}
          rum_ref_7d: rumPageloadEventsAdaptiveGroups(limit: 25, filter: {{datetime_geq: "{start_7d}", datetime_leq: "{end_dt}"}}, orderBy: [sum_visits_DESC]) {{
            dimensions {{ refererHost }}
            sum {{ visits }}
          }}
        }}
      }}
    }}
    "#
    );
    let resp = CF_HTTP
        .post("https://api.cloudflare.com/client/v4/graphql")
        .bearer_auth(token)
        .json(&json!({"query": query}))
        .send()
        .await
        .ok()?;
    if resp.status() != 200 {
        return None;
    }
    let data: Value = resp.json().await.ok()?;
    let first = |v: Option<&Value>| v.and_then(Value::as_array).and_then(|a| a.first()).cloned().unwrap_or(json!({}));
    let viewer = data.get("data").and_then(|d| d.get("viewer")).cloned().unwrap_or(json!({}));
    let zones = first(viewer.get("zones"));
    let accounts = first(viewer.get("accounts"));
    let (all, today) = (first(zones.get("all_time")), first(zones.get("today_th")));
    let (rum_t, rum_a) = (first(accounts.get("rum_today_th")), first(accounts.get("rum_all")));
    let at = |v: &Value, a: &str, b: &str| num(v.get(a).and_then(|x| x.get(b)));
    Some(json!({
        "today_uniques": at(&today, "uniq", "uniques"),
        "today_page_views": at(&today, "sum", "pageViews"),
        "today_requests": at(&today, "sum", "requests"),
        "today_rum_visits": at(&rum_t, "sum", "visits"),
        "today_rum_pageloads": num(rum_t.get("count")),
        "total_uniques": at(&all, "uniq", "uniques"),
        "total_page_views": at(&all, "sum", "pageViews"),
        "total_requests": at(&all, "sum", "requests"),
        "total_rum_visits": at(&rum_a, "sum", "visits"),
        "total_rum_pageloads": num(rum_a.get("count")),
        "referers_today": aggregate_referers(accounts.get("rum_ref_today")),
        "referers_7d": aggregate_referers(accounts.get("rum_ref_7d")),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn referers_group_like_python() {
        let rows = json!([
            {"dimensions": {"refererHost": "m.facebook.com"}, "sum": {"visits": 3}},
            {"dimensions": {"refererHost": "www.example.org"}, "sum": {"visits": 5}},
            {"dimensions": {"refererHost": "l.facebook.com"}, "sum": {"visits": 4}},
            {"dimensions": {"refererHost": ""}, "sum": {"visits": 0}},
        ]);
        assert_eq!(
            aggregate_referers(Some(&rows)),
            json!([{"source": "Facebook", "visits": 7}, {"source": "example.org", "visits": 5}])
        );
    }

    /// Stale-while-revalidate: a cold or stale cache answers at once with what it has and starts one refresh.
    #[test]
    fn cloudflare_cache_answers_at_once_and_refreshes_once() {
        let mut cache = crate::state::CfStats::default();
        assert_eq!(claim_cf_refresh(&mut cache), (None, true));
        assert_eq!(claim_cf_refresh(&mut cache), (None, false), "one refresh at a time");

        let payload = json!({"today_uniques": 12, "total_uniques": 500});
        cache = crate::state::CfStats {
            at: Some(Instant::now()),
            failed_at: None,
            data: Some(payload.clone()),
            refreshing: false,
        };
        assert_eq!(claim_cf_refresh(&mut cache), (Some(payload.clone()), false));

        cache.at = Instant::now().checked_sub(CF_STATS_TTL + std::time::Duration::from_secs(10));
        assert_eq!(claim_cf_refresh(&mut cache), (Some(payload), true));
        assert!(cache.refreshing);
    }
}
