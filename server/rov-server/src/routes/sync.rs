//! Cross-device sync routes: draft session, trash, practice history, ranked pool and tier
//! lists. (Combat builds are with the combat routes.)

use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::{RawQuery, State};
use rov_db::{AuthUser, DbError, DraftSaveOptions, Obj, SaveOrigin, UsageDelta};
use serde_json::{Map, Value, json};

use crate::auth::{optional_user, paid_access, required_user};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::model::{self, Model};
use crate::routes::auth::verify_expected_user;
use crate::schemas::history::{DELETED_GAME, DRAFT_SESSION, DRAFT_SESSION_SAVE, PRACTICE_SYNC, RESTORE_GAMES};
use crate::schemas::sync::{RANKED_POOL, TIER_LISTS, TIER_LISTS_SAVE};
use crate::state::{AppState, blocking};
use crate::validate::{Fields, read_body};

/// Guards the development guest session file.
static SESSION_FILE: Mutex<()> = Mutex::new(());

fn default_of(m: &Model) -> Value {
    model::dump(m, &json!({})).unwrap()
}

/// `Model.model_validate(raw)` for a stored row, or the empty model when it no longer validates.
fn stored_or_default(m: &Model, raw: Option<Obj>) -> Value {
    match raw {
        Some(row) if !row.is_empty() => model::dump(m, &Value::Object(row)).unwrap_or_else(|| default_of(m)),
        _ => default_of(m),
    }
}

/// `Model.model_validate(stored)` for a value the database just wrote; invalid means a server error.
fn validated(m: &Model, v: &Obj) -> ApiResult<Value> {
    model::dump(m, &Value::Object(v.clone())).ok_or_else(|| ApiError::new(500, "Internal Server Error"))
}

fn obj(v: &Value) -> Obj {
    v.as_object().cloned().unwrap_or_default()
}

pub fn save_origin(ctx: &Ctx) -> SaveOrigin {
    SaveOrigin::from_headers(ctx.header("x-client-build"), ctx.header("user-agent"))
}

pub async fn get_draft_session(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        if let Some(u) = &user {
            return Ok(PyJson::ok(stored_or_default(&DRAFT_SESSION, st.db.get_user_draft_state(u.id)?)));
        }
        if st.config.is_production() {
            return Ok(PyJson::ok(default_of(&DRAFT_SESSION)));
        }
        let _guard = SESSION_FILE.lock().unwrap();
        let raw = std::fs::read_to_string(&st.config.draft_session_path).ok();
        let state = raw
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| model::dump(&DRAFT_SESSION, &v))
            .unwrap_or_else(|| default_of(&DRAFT_SESSION));
        Ok(PyJson::ok(state))
    })
    .await
}

pub async fn save_draft_session(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let payload = model::body(&DRAFT_SESSION_SAVE, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        let mut origin = save_origin(&ctx);
        origin.removed = payload["removedGames"]
            .as_object()
            .map(|m| m.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect())
            .unwrap_or_default();
        let mut session = obj(&payload);
        let base_updated_at = session.remove("baseUpdatedAt").and_then(|v| v.as_i64());
        let sent: Vec<i64> = session
            .remove("sentVersions")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(Value::as_i64)
            .collect();
        session.remove("removedGames");
        let sent_count = session["seriesGames"].as_array().map_or(0, Vec::len) as i64;
        let billing = st.config.billing_enabled();
        if !billing && sent_count > rov_db::UNBILLED_HISTORY_LIMIT {
            return Err(ApiError::new(422, "Too many saved games"));
        }
        let Some(user) = user else {
            return guest_save(st, session);
        };
        let opts = DraftSaveOptions {
            limit_draft_history: billing,
            base_updated_at,
            own_versions: &sent,
            origin: Some(&origin),
        };
        let updated_at = session["updatedAt"].as_i64().unwrap_or(0);
        match st.db.save_user_draft_state(user.id, &session, updated_at, &opts) {
            Ok(stored) => {
                st.db.record_user_usage(user.id, UsageDelta { draft_save: 1, ..UsageDelta::default() })?;
                Ok(PyJson::ok(validated(&DRAFT_SESSION, &stored)?))
            }
            Err(DbError::DraftStateConflict(current)) => {
                let current =
                    model::dump(&DRAFT_SESSION, &current).ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
                let stored_count = current["seriesGames"].as_array().map_or(0, Vec::len) as i64;
                st.db.record_rejected_save(user.id, "newer_version", Some(stored_count), sent_count, Some(&origin))?;
                Err(ApiError::new(409, json!({"code": "stale_draft_session", "current": current})))
            }
            Err(DbError::Value(msg)) => {
                if msg == "history_full" {
                    st.db.record_rejected_save(user.id, "history_full", None, sent_count, Some(&origin))?;
                }
                Err(ApiError::new(422, msg))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}

/// A guest's session: echoed in production, kept in the development session file otherwise.
fn guest_save(st: &AppState, session: Obj) -> ApiResult<PyJson> {
    let value = Value::Object(session);
    if st.config.is_production() {
        return Ok(PyJson::ok(value));
    }
    let path = &st.config.draft_session_path;
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _guard = SESSION_FILE.lock().unwrap();
    let body = serde_json::to_string_pretty(&value).unwrap_or_default();
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    if std::fs::write(&tmp, &body).is_ok() && std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::write(path, &body);
    }
    let _ = std::fs::remove_file(&tmp);
    Ok(PyJson::ok(value))
}

fn scope_query(q: Option<&str>) -> ApiResult<String> {
    let mut f = Fields::query(q);
    let scope = match f.map.get("scope").cloned() {
        None => Some("personal".to_string()),
        Some(v) => {
            let mut e = model::Errors(Vec::new(), true);
            let lit = model::Ty::StrLit(&["personal", "team"]);
            let out = model::validate(&lit, &v, &vec!["query".into(), "scope".into()], &mut e);
            f.errors.extend(e.0);
            out.and_then(|v| v.as_str().map(String::from))
        }
    };
    f.finish()?;
    Ok(scope.unwrap())
}

pub async fn list_trash(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        let scope = scope_query(q.as_deref())?;
        verify_expected_user(Some(&user), &ctx)?;
        match st.db.list_trash(user.id, &scope, st.config.billing_enabled()) {
            Ok(rows) => {
                let rows: Vec<Value> = rows.iter().map(|r| validated(&DELETED_GAME, r)).collect::<ApiResult<_>>()?;
                Ok(PyJson::ok(Value::Array(rows)))
            }
            Err(DbError::Permission(msg)) => Err(ApiError::new(403, msg)),
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn restore_trash(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        let req = model::body(&RESTORE_GAMES, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        if !st.limiters.team.check_and_record(&format!("trash:{}", user.id)) {
            return Err(ApiError::new(429, "Too many requests"));
        }
        let scope = req["scope"].as_str().unwrap_or("personal").to_string();
        let ids: Vec<i64> =
            req["ids"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
        let restored = match st.db.restore_from_trash(
            user.id,
            &scope,
            &ids,
            st.config.billing_enabled(),
            Some(&save_origin(&ctx)),
        ) {
            Ok(r) => r,
            Err(DbError::Permission(msg)) => return Err(ApiError::new(403, msg)),
            Err(DbError::Value(msg)) => return Err(ApiError::new(409, msg)),
            Err(e) => return Err(e.into()),
        };
        let session = if scope == "personal" && !restored.is_empty() {
            let raw = st.db.get_user_draft_state(user.id)?.unwrap_or_default();
            validated(&DRAFT_SESSION, &raw)?
        } else {
            Value::Null
        };
        let unique: std::collections::HashSet<i64> = ids.iter().copied().collect();
        let skipped = unique.len() as i64 - restored.len() as i64;
        Ok(PyJson::ok(json!({"restored": restored, "skipped": skipped, "session": session})))
    })
    .await
}

pub async fn clear_draft_session(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        if let Some(u) = &user {
            let tombstone = st.db.clear_user_draft_state(u.id, Some(&save_origin(&ctx)))?;
            let mut v = default_of(&DRAFT_SESSION);
            v["updatedAt"] = json!(tombstone);
            return Ok(PyJson::ok(v));
        }
        if !st.config.is_production() {
            let _guard = SESSION_FILE.lock().unwrap();
            let _ = std::fs::remove_file(&st.config.draft_session_path);
        }
        Ok(PyJson::ok(default_of(&DRAFT_SESSION)))
    })
    .await
}

pub async fn get_practice_history(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        Ok(PyJson::ok(stored_or_default(&PRACTICE_SYNC, st.db.get_user_practice_history(user.id)?)))
    })
    .await
}

pub async fn save_practice_history(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        let payload = model::body(&PRACTICE_SYNC, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        let updated_at = payload["updatedAt"].as_i64().unwrap_or(0);
        let stored = st.db.save_user_practice_history(user.id, &obj(&payload), updated_at)?;
        Ok(PyJson::ok(validated(&PRACTICE_SYNC, &stored)?))
    })
    .await
}

pub async fn clear_practice_history(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        let tomb = st.db.clear_user_practice_history(user.id)?;
        let mut v = default_of(&PRACTICE_SYNC);
        v["updatedAt"] = json!(tomb);
        v["clearedAt"] = json!(tomb);
        Ok(PyJson::ok(v))
    })
    .await
}

pub async fn get_ranked_pool(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        match st.db.get_user_ranked_pool(user.id)? {
            Some(raw) if !raw.is_empty() => Ok(PyJson::ok(validated(&RANKED_POOL, &raw)?)),
            _ => Ok(PyJson::ok(default_of(&RANKED_POOL))),
        }
    })
    .await
}

pub async fn save_ranked_pool(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        let p = model::body(&RANKED_POOL, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        let lanes = obj(&p["lanes"]);
        let (position, mode) = (p["position"].as_str().unwrap_or(""), p["mode"].as_str().unwrap_or(""));
        match st.db.save_user_ranked_pool(user.id, position, mode, &lanes, p["base_updated_at"].as_i64()) {
            Ok(stored) => Ok(PyJson::ok(validated(&RANKED_POOL, &stored)?)),
            Err(DbError::RankedPoolConflict(current)) => {
                let current = model::dump(&RANKED_POOL, &current.unwrap_or_else(|| json!({})))
                    .ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
                Err(ApiError::new(409, json!({"code": "stale_ranked_pool", "current": current})))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}

/// Cross-device Tier List sync needs a pass when billing is on.
fn require_tier_list_pass(st: &AppState, user: &AuthUser) -> ApiResult<()> {
    if paid_access(st, Some(user))? {
        return Ok(());
    }
    Err(ApiError::new(
        403,
        json!({
            "code": "tier_list_sync_requires_pass",
            "message": "Cross-device Tier List sync requires an active Pro, Duo, or Business pass.",
        }),
    ))
}

pub async fn get_tier_lists(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        require_tier_list_pass(st, &user)?;
        Ok(PyJson::ok(stored_or_default(&TIER_LISTS, st.db.get_user_tier_lists(user.id)?)))
    })
    .await
}

pub async fn save_tier_lists(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = required_user(st, &ctx)?;
        let payload = model::body(&TIER_LISTS_SAVE, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(Some(&user), &ctx)?;
        require_tier_list_pass(st, &user)?;
        let mut state: Map<String, Value> = obj(&payload);
        let base = state.remove("baseUpdatedAt").and_then(|v| v.as_i64());
        let updated_at = state["updatedAt"].as_i64().unwrap_or(0);
        match st.db.save_user_tier_lists(user.id, &state, updated_at, base) {
            Ok(stored) => {
                if !st.is_admin_activity(Some(&user), None) {
                    let _ = st.db.record_site_events(&[("feat_tier_list_save".into(), 1)]);
                }
                Ok(PyJson::ok(validated(&TIER_LISTS, &stored)?))
            }
            Err(DbError::DraftStateConflict(current)) => {
                let current = model::dump(&TIER_LISTS, &current).unwrap_or_else(|| default_of(&TIER_LISTS));
                Err(ApiError::new(409, json!({"code": "stale_tier_lists", "current": current})))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}
