//! Telemetry, pricing survey, feedback and owner dashboard routes, and Cloudflare traffic stats.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use rov_db::{ANNOUNCEMENT_LIMIT, AnnouncementInput, DbError, Obj, UsageDelta, bangkok_date};
use serde_json::{Value, json};

use crate::auth::{optional_user, paid_access};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson, no_content};
use crate::extract::{
    AdminUserExt, ValidatedJson, ValidationErrors, parse_json_body, parse_positive_i64, parse_query_bool,
    parse_query_i64, parse_query_map, pattern_matches,
};
use crate::routes::auth::verify_expected_user;
use crate::schemas::admin::{
    AdminFeedbackResponse, AdminInboxMessageSchema, AdminNotificationSchema, AdminNotificationsReadRequest,
    AdminUsersResponse, AnnouncementSchema, AnnouncementWrite, DailyVisitRequest, FeedbackSubmitRequest,
    HistoryEventsResponse, InboxMessageCreate, PageVisitRequest, PricingSurveyRequest, TelemetryEventRequest,
};
use crate::state::{AppState, blocking};

const USER_GAME_EVENTS_PER_REQUEST: i64 = 3;
const CF_STATS_TTL: Duration = Duration::from_secs(300);
const CF_FAIL_BACKOFF: Duration = Duration::from_secs(60);
const CF_HTTP_TIMEOUT: Duration = Duration::from_secs(6);

fn too_many(detail: &str) -> ApiError {
    ApiError::new(429, detail)
}

fn typed_obj<T: serde::de::DeserializeOwned + serde::Serialize>(obj: Obj) -> ApiResult<Value> {
    let parsed: T =
        serde_json::from_value(Value::Object(obj)).map_err(|_| ApiError::new(500, "Internal Server Error"))?;
    serde_json::to_value(&parsed).map_err(|_| ApiError::new(500, "Internal Server Error"))
}

pub async fn daily_visit(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<DailyVisitRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        if !st.limiters.telemetry.check_and_record(&format!("visit:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many telemetry requests"));
        }
        let Some(device) = req.device_type.as_deref() else {
            return Ok(PyJson::ok(json!({"recorded": false, "visit_date": bangkok_date(st.db.now())})));
        };
        let date = st.db.record_daily_visit(&req.client_id, user.map(|u| u.id), Some(device), None)?;
        Ok(PyJson::ok(json!({"recorded": true, "visit_date": date})))
    })
    .await
}

pub async fn telemetry_events(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<TelemetryEventRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        if !st.limiters.telemetry_event.check_and_record(&format!("evt:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many telemetry event requests"));
        }
        let events: Vec<(String, i64)> = req.events.into_iter().collect();
        if !events.is_empty() && !st.is_admin_activity(user.as_ref(), req.client_id.as_deref()) {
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

pub async fn page_visit(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<PageVisitRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let ip = ctx.client_ip(&st.config);
        if !st.limiters.page_visit.check_and_record(&format!("page:{ip}"))
            || !st.limiters.page_visit_daily.check_and_record(&format!("page-day:{ip}"))
        {
            return Err(too_many("Too many telemetry requests"));
        }
        let date = st.db.record_page_visit(&req.client_id, user.map(|u| u.id), &req.page)?;
        Ok(PyJson::ok(json!({"recorded": true, "visit_date": date})))
    })
    .await
}

pub async fn pricing_survey(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<PricingSurveyRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        if !st.limiters.survey.check_and_record(&format!("survey:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many survey submissions, please try again shortly"));
        }
        let changed =
            st.db.record_pricing_survey_changed(user.as_ref().map(|u| u.id), req.client_id.as_deref(), &req.choice)?;
        if changed {
            crate::admin_notify::notify_pricing_survey(st, user.as_ref(), req.client_id.as_deref(), &req.choice);
        }
        Ok(PyJson::ok(json!({"recorded": true, "choice": req.choice})))
    })
    .await
}

pub async fn feedback(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<FeedbackSubmitRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        if !st.limiters.feedback.check_and_record(&format!("feedback:{}", ctx.client_ip(&st.config))) {
            return Err(too_many("Too many feedback submissions, please try again shortly"));
        }
        let (id, created) = st.db.record_user_feedback(
            user.as_ref().map(|u| u.id),
            req.client_id.as_deref(),
            &req.message,
            req.page_context.as_deref(),
        )?;
        crate::admin_notify::notify_feedback(
            st,
            user.as_ref(),
            req.client_id.as_deref(),
            id,
            &req.message,
            req.page_context.as_deref(),
        );
        Ok(PyJson::ok(json!({"recorded": true, "id": id, "created_at_th": created})))
    })
    .await
}

pub async fn admin_stats(State(st): State<Arc<AppState>>, _admin: AdminUserExt) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let cfg = &st.config;
        let admins: Vec<&str> = cfg.admin_usernames.iter().map(String::as_str).collect();
        let tests: Vec<&str> = cfg.test_usernames.iter().map(String::as_str).collect();
        let stats = st.db.get_admin_stats(&admins, &tests)?;
        let get = |k: &str| stats.get(k).cloned().unwrap_or(Value::Null);
        let generated = match get("generated_at_th") {
            Value::String(s) => s,
            other => other.to_string(),
        };
        Ok(PyJson::ok(json!({
            "generated_at_th": generated,
            "users": get("users"),
            "survey": get("survey"),
            "feedback": get("feedback"),
            "billing": get("billing"),
            "cloudflare": cloudflare_stats(st),
            "retention": get("retention"),
        })))
    })
    .await
}

pub async fn admin_feedback(
    State(st): State<Arc<AppState>>,
    _admin: AdminUserExt,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let limit = parse_query_i64(&query, "limit", 300, 1, 500)?;
    blocking(&st, move |st| {
        let names = st.config.unreported_usernames();
        let report = st.db.get_admin_feedback(limit, &names)?;
        Ok(PyJson::ok(typed_obj::<AdminFeedbackResponse>(report)?))
    })
    .await
}

pub async fn admin_inbox_list(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let limit = parse_query_i64(&query, "limit", 30, 1, 100)?;
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let rows = st.db.get_admin_inbox_messages(limit)?;
        let items: Vec<Value> = rows.into_iter().map(typed_obj::<AdminInboxMessageSchema>).collect::<ApiResult<_>>()?;
        Ok(PyJson::ok(Value::Array(items)))
    })
    .await
}

pub async fn admin_inbox_send(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    ValidatedJson(req): ValidatedJson<InboxMessageCreate>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let created = st.db.create_inbox_message(
            Some(user.id),
            &req.category,
            &req.title,
            &req.body,
            req.target_user_id,
            req.target_username.as_deref(),
            req.reply_to_feedback_id,
        );
        match created {
            Ok(row) => Ok(PyJson(StatusCode::CREATED, typed_obj::<AdminInboxMessageSchema>(row)?)),
            Err(DbError::Value(msg)) => {
                let status = if msg == "inbox_recipient_not_found" { 404 } else { 422 };
                Err(ApiError::new(status, msg))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn admin_notifications_list(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let limit = parse_query_i64(&query, "limit", 50, 1, 100)?;
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let (rows, unread) = st.db.get_admin_notifications(user.id, limit)?;
        let notifications: Vec<Value> =
            rows.into_iter().map(typed_obj::<AdminNotificationSchema>).collect::<ApiResult<_>>()?;
        Ok(PyJson::ok(json!({ "notifications": notifications, "unread_count": unread })))
    })
    .await
}

pub async fn admin_notifications_read(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    ValidatedJson(req): ValidatedJson<AdminNotificationsReadRequest>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        st.db.mark_admin_notifications_read(user.id, req.notification_ids.as_deref())?;
        Ok(no_content())
    })
    .await
}

pub async fn admin_inbox_delete(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    UrlPath(message_id): UrlPath<String>,
) -> ApiResult<PyJson> {
    let id = parse_positive_i64(&message_id, "message_id")?;
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        if !st.db.delete_inbox_message(id)? {
            return Err(ApiError::new(404, "inbox_message_not_found"));
        }
        Ok(PyJson::ok(json!({"ok": true, "deleted_id": id})))
    })
    .await
}

fn announcement_input(req: &AnnouncementWrite) -> AnnouncementInput<'_> {
    AnnouncementInput {
        tone: &req.tone,
        audience: &req.audience,
        title: &req.title,
        body: &req.body,
        cta_label: req.cta_label.as_deref(),
        cta_url: req.cta_url.as_deref(),
        is_active: req.is_active,
        starts_at: req.starts_at,
        ends_at: req.ends_at,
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
        let items: Vec<Value> = rows.into_iter().map(typed_obj::<AnnouncementSchema>).collect::<ApiResult<_>>()?;
        Ok(PyJson::ok(json!({ "announcements": items })))
    })
    .await
}

pub async fn admin_announcements_list(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let limit = parse_query_i64(&query, "limit", 30, 1, 100)?;
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let rows = st.db.get_admin_announcements(limit)?;
        let items: Vec<Value> = rows.into_iter().map(typed_obj::<AnnouncementSchema>).collect::<ApiResult<_>>()?;
        Ok(PyJson::ok(Value::Array(items)))
    })
    .await
}

pub async fn admin_announcements_create(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    ValidatedJson(req): ValidatedJson<AnnouncementWrite>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let input = announcement_input(&req);
        match st.db.create_announcement(Some(user.id), &input) {
            Ok(row) => Ok(PyJson(StatusCode::CREATED, typed_obj::<AnnouncementSchema>(row)?)),
            Err(DbError::Value(msg)) => Err(ApiError::new(422, msg)),
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn admin_announcements_update(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AdminUserExt(user): AdminUserExt,
    UrlPath(announcement_id): UrlPath<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<PyJson> {
    let id_res = parse_positive_i64(&announcement_id, "announcement_id");
    let body_res = parse_json_body::<AnnouncementWrite>(&headers, &body);
    let (id, req) = match (id_res, body_res) {
        (Ok(id), Ok(req)) => (id, req),
        (Err(e1), Err(e2)) if e1.status.as_u16() == 422 && e2.status.as_u16() == 422 => {
            let mut combined = e1.detail.as_array().cloned().unwrap_or_default();
            if let Some(arr) = e2.detail.as_array() {
                combined.extend(arr.iter().cloned());
            }
            return Err(ApiError::new(422, Value::Array(combined)));
        }
        (Err(e), _) | (_, Err(e)) => return Err(e),
    };
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let input = announcement_input(&req);
        match st.db.update_announcement(id, &input) {
            Ok(Some(row)) => Ok(PyJson::ok(typed_obj::<AnnouncementSchema>(row)?)),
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
    AdminUserExt(user): AdminUserExt,
    UrlPath(announcement_id): UrlPath<String>,
) -> ApiResult<PyJson> {
    let id = parse_positive_i64(&announcement_id, "announcement_id")?;
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        if !st.db.delete_announcement(id)? {
            return Err(ApiError::new(404, "announcement_not_found"));
        }
        Ok(PyJson::ok(json!({"ok": true, "deleted_id": id})))
    })
    .await
}

pub async fn admin_users(
    State(st): State<Arc<AppState>>,
    _admin: AdminUserExt,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let mut errs = ValidationErrors::new();
    let check_date_fmt = |field: &str, errs: &mut ValidationErrors| -> Option<String> {
        let raw = query.get(field)?;
        let trimmed = raw.trim().to_string();
        if trimmed.len() != 10 || !pattern_matches(r"^\d{4}-\d{2}-\d{2}$", &trimmed) {
            errs.push("string_pattern_mismatch", &["query", field], "Date must be YYYY-MM-DD");
            return None;
        }
        Some(trimmed)
    };
    let from_str = check_date_fmt("from", &mut errs);
    let to_str = check_date_fmt("to", &mut errs);
    errs.finish()?;
    let parse_date = |s: &str| {
        chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| ApiError::new(422, "Invalid calendar date"))
    };
    let from_d = from_str.as_deref().map(parse_date).transpose()?;
    let to_d = to_str.as_deref().map(parse_date).transpose()?;
    if let (Some(f), Some(t)) = (from_d, to_d)
        && f > t
    {
        return Err(ApiError::new(422, "from must not be after to"));
    }
    blocking(&st, move |st| {
        let report = st.db.get_admin_users_report_window(from_str.as_deref(), to_str.as_deref())?;
        Ok(PyJson::ok(typed_obj::<AdminUsersResponse>(report)?))
    })
    .await
}

pub async fn admin_analytics(State(st): State<Arc<AppState>>, _admin: AdminUserExt) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let names = st.config.unreported_usernames();
        Ok(PyJson::ok(Value::Object(st.db.get_admin_statistical_analytics(&names)?)))
    })
    .await
}

pub async fn admin_history_events(
    State(st): State<Arc<AppState>>,
    _admin: AdminUserExt,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    let query = parse_query_map(q.as_deref());
    let username = query.get("username").cloned();
    if let Some(ref u) = username
        && u.chars().count() > 40
    {
        let mut errs = ValidationErrors::new();
        errs.push("string_too_long", &["query", "username"], "username must be at most 40 characters");
        return Err(errs.into_api_error());
    }
    let only_unknown = parse_query_bool(&query, "only_unknown", false)?;
    let limit = parse_query_i64(&query, "limit", 100, 1, 300)?;
    blocking(&st, move |st| {
        let (items, unknown) = st.db.get_history_events(username.as_deref(), only_unknown, limit)?;
        let items: Vec<Value> = items.into_iter().map(Value::Object).collect();
        let body = json!({"items": items, "unknown_7d": unknown});
        let parsed: HistoryEventsResponse =
            serde_json::from_value(body).map_err(|_| ApiError::new(500, "Internal Server Error"))?;
        Ok(PyJson::ok(serde_json::to_value(&parsed).map_err(|_| ApiError::new(500, "Internal Server Error"))?))
    })
    .await
}

pub async fn admin_growth(State(st): State<Arc<AppState>>, _admin: AdminUserExt) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let names = st.config.unreported_usernames();
        let report = st.db.get_admin_growth_report(&names, rov_db::ADMIN_GROWTH_WINDOW_DAYS)?;
        Ok(PyJson::ok(Value::Object(report)))
    })
    .await
}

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
        let http = st.http.clone();
        let shared = st.cf_stats_handle();
        tokio::runtime::Handle::current().spawn(async move {
            let result = fetch_cloudflare(&http, &token, &account, &zone, now).await;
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

fn claim_cf_refresh(cache: &mut crate::state::CfStats) -> (Option<Value>, bool) {
    let fresh = cache.at.is_some_and(|at| at.elapsed() < CF_STATS_TTL);
    let in_backoff = cache.failed_at.is_some_and(|at| at.elapsed() < CF_FAIL_BACKOFF);
    let refresh = (!fresh || cache.data.is_none()) && !cache.refreshing && !in_backoff;
    cache.refreshing |= refresh;
    (cache.data.clone(), refresh)
}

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

async fn fetch_cloudflare(http: &reqwest::Client, token: &str, account: &str, zone: &str, now: i64) -> Option<Value> {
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
    let resp = http
        .post("https://api.cloudflare.com/client/v4/graphql")
        .timeout(CF_HTTP_TIMEOUT)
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

        cache.at = Instant::now().checked_sub(CF_STATS_TTL + Duration::from_secs(10));
        assert_eq!(claim_cf_refresh(&mut cache), (Some(payload), true));
        assert!(cache.refreshing);
    }
}
