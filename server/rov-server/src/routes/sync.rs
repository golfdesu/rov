//! Cross-device sync routes: draft session, trash, practice history, ranked pool and tier lists.

use std::sync::{Arc, Mutex};

use axum::extract::{RawQuery, State};
use rov_db::{AuthUser, DbError, DraftSaveOptions, Obj, SaveOrigin, UsageDelta};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::auth::{optional_user, paid_access};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::extract::{AuthUserExt, Validate, ValidatedJson, ValidationErrors, parse_query_map};
use crate::routes::auth::verify_expected_user;
use crate::schemas::common::HISTORY_SCOPES;
use crate::schemas::history::{
    DeletedGame, DraftSessionSaveRequest, DraftSessionStateSchema, PracticeHistorySyncSchema, RestoreGamesRequest,
};
use crate::schemas::sync::{RankedPoolSyncSchema, TierListsSaveRequest, TierListsSyncSchema};
use crate::state::{AppState, blocking};

/// Guards the development guest session file.
static SESSION_FILE: Mutex<()> = Mutex::new(());

fn default_of<T: Default + Serialize>() -> Value {
    serde_json::to_value(T::default()).expect("default schema serializes")
}

/// Validate a stored JSON row through `T`, falling back to `T::default()` when empty or incompatible.
fn stored_or_default<T: DeserializeOwned + Validate + Default + Serialize>(raw: Option<Obj>) -> Value {
    let Some(row) = raw.filter(|r| !r.is_empty()) else {
        return default_of::<T>();
    };
    serde_json::from_value::<T>(Value::Object(row))
        .ok()
        .and_then(|mut s| s.validate().ok().and_then(|()| serde_json::to_value(&s).ok()))
        .unwrap_or_else(default_of::<T>)
}

/// Validate a freshly stored DB object through `T`; failure indicates an internal error.
fn validated<T: DeserializeOwned + Validate + Serialize>(v: &Obj) -> ApiResult<Value> {
    let mut parsed: T =
        serde_json::from_value(Value::Object(v.clone())).map_err(|_| ApiError::new(500, "Internal Server Error"))?;
    parsed.validate().map_err(|_| ApiError::new(500, "Internal Server Error"))?;
    serde_json::to_value(&parsed).map_err(|_| ApiError::new(500, "Internal Server Error"))
}

fn to_obj<T: Serialize>(v: &T) -> ApiResult<Obj> {
    serde_json::to_value(v)
        .ok()
        .and_then(|val| val.as_object().cloned())
        .ok_or_else(|| ApiError::new(500, "Internal Server Error"))
}

pub fn save_origin(ctx: &Ctx) -> SaveOrigin {
    SaveOrigin::from_headers(ctx.header("x-client-build"), ctx.header("user-agent"))
}

pub async fn get_draft_session(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        if let Some(u) = &user {
            return Ok(PyJson::ok(stored_or_default::<DraftSessionStateSchema>(st.db.get_user_draft_state(u.id)?)));
        }
        if st.config.is_production() {
            return Ok(PyJson::ok(default_of::<DraftSessionStateSchema>()));
        }
        let _guard = SESSION_FILE.lock().unwrap();
        let raw = std::fs::read_to_string(&st.config.draft_session_path).ok();
        let state = raw
            .and_then(|t| serde_json::from_str::<DraftSessionStateSchema>(&t).ok())
            .and_then(|mut s| s.validate().ok().and_then(|()| serde_json::to_value(&s).ok()))
            .unwrap_or_else(default_of::<DraftSessionStateSchema>);
        Ok(PyJson::ok(state))
    })
    .await
}

pub async fn save_draft_session(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<DraftSessionSaveRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        let mut origin = save_origin(&ctx);
        origin.removed = req.removedGames.into_iter().collect();
        let sent_count = req.session.seriesGames.len() as i64;
        let updated_at = req.session.updatedAt;
        let session = to_obj(&req.session)?;
        let billing = st.config.billing_enabled();
        if !billing && sent_count > rov_db::UNBILLED_HISTORY_LIMIT {
            return Err(ApiError::new(422, "Too many saved games"));
        }
        let Some(user) = user else {
            return guest_save(st, session);
        };
        let opts = DraftSaveOptions {
            limit_draft_history: billing,
            base_updated_at: req.baseUpdatedAt,
            own_versions: &req.sentVersions,
            origin: Some(&origin),
        };
        match st.db.save_user_draft_state(user.id, &session, updated_at, &opts) {
            Ok(stored) => {
                st.db.record_user_usage(user.id, UsageDelta { draft_save: 1, ..UsageDelta::default() })?;
                Ok(PyJson::ok(validated::<DraftSessionStateSchema>(&stored)?))
            }
            Err(DbError::DraftStateConflict(current)) => {
                let current_obj = current.as_object().ok_or_else(|| ApiError::new(500, "Internal Server Error"))?;
                let current_val = validated::<DraftSessionStateSchema>(current_obj)?;
                let stored_count = current_val["seriesGames"].as_array().map_or(0, Vec::len) as i64;
                st.db.record_rejected_save(user.id, "newer_version", Some(stored_count), sent_count, Some(&origin))?;
                Err(ApiError::new(409, json!({"code": "stale_draft_session", "current": current_val})))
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

fn scope_query(raw: Option<&str>) -> ApiResult<String> {
    let q = parse_query_map(raw);
    let scope = q.get("scope").cloned().unwrap_or_else(|| "personal".into());
    if !HISTORY_SCOPES.contains(&scope.as_str()) {
        let mut errs = ValidationErrors::new();
        errs.push("literal_error", &["query", "scope"], "scope must be 'personal' or 'team'");
        return Err(errs.into_api_error());
    }
    Ok(scope)
}

pub async fn list_trash(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    RawQuery(q): RawQuery,
) -> ApiResult<PyJson> {
    let scope = scope_query(q.as_deref())?;
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        match st.db.list_trash(user.id, &scope, st.config.billing_enabled()) {
            Ok(rows) => {
                let rows: Vec<Value> = rows
                    .into_iter()
                    .map(|r| {
                        let parsed: DeletedGame = serde_json::from_value(Value::Object(r))
                            .map_err(|_| ApiError::new(500, "Internal Server Error"))?;
                        serde_json::to_value(&parsed).map_err(|_| ApiError::new(500, "Internal Server Error"))
                    })
                    .collect::<ApiResult<_>>()?;
                Ok(PyJson::ok(Value::Array(rows)))
            }
            Err(DbError::Permission(msg)) => Err(ApiError::new(403, msg)),
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn restore_trash(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<RestoreGamesRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        if !st.limiters.team.check_and_record(&format!("trash:{}", user.id)) {
            return Err(ApiError::new(429, "Too many requests"));
        }
        let restored = match st.db.restore_from_trash(
            user.id,
            &req.scope,
            &req.ids,
            st.config.billing_enabled(),
            Some(&save_origin(&ctx)),
        ) {
            Ok(r) => r,
            Err(DbError::Permission(msg)) => return Err(ApiError::new(403, msg)),
            Err(DbError::Value(msg)) => return Err(ApiError::new(409, msg)),
            Err(e) => return Err(e.into()),
        };
        let session = if req.scope == "personal" && !restored.is_empty() {
            let raw = st.db.get_user_draft_state(user.id)?.unwrap_or_default();
            validated::<DraftSessionStateSchema>(&raw)?
        } else {
            Value::Null
        };
        let unique: std::collections::HashSet<i64> = req.ids.iter().copied().collect();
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
            let mut v = default_of::<DraftSessionStateSchema>();
            v["updatedAt"] = json!(tombstone);
            return Ok(PyJson::ok(v));
        }
        if !st.config.is_production() {
            let _guard = SESSION_FILE.lock().unwrap();
            let _ = std::fs::remove_file(&st.config.draft_session_path);
        }
        Ok(PyJson::ok(default_of::<DraftSessionStateSchema>()))
    })
    .await
}

pub async fn get_practice_history(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        Ok(PyJson::ok(stored_or_default::<PracticeHistorySyncSchema>(st.db.get_user_practice_history(user.id)?)))
    })
    .await
}

pub async fn save_practice_history(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(payload): ValidatedJson<PracticeHistorySyncSchema>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let updated_at = payload.updatedAt;
        let stored = st.db.save_user_practice_history(user.id, &to_obj(&payload)?, updated_at)?;
        Ok(PyJson::ok(validated::<PracticeHistorySyncSchema>(&stored)?))
    })
    .await
}

pub async fn clear_practice_history(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let tomb = st.db.clear_user_practice_history(user.id)?;
        let mut v = default_of::<PracticeHistorySyncSchema>();
        v["updatedAt"] = json!(tomb);
        v["clearedAt"] = json!(tomb);
        Ok(PyJson::ok(v))
    })
    .await
}

pub async fn get_ranked_pool(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        match st.db.get_user_ranked_pool(user.id)? {
            Some(raw) if !raw.is_empty() => Ok(PyJson::ok(validated::<RankedPoolSyncSchema>(&raw)?)),
            _ => Ok(PyJson::ok(default_of::<RankedPoolSyncSchema>())),
        }
    })
    .await
}

pub async fn save_ranked_pool(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<RankedPoolSyncSchema>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let lanes: Obj = req.lanes.into_iter().map(|(k, v)| (k, json!(v))).collect();
        match st.db.save_user_ranked_pool(user.id, &req.position, &req.mode, &lanes, req.base_updated_at) {
            Ok(stored) => Ok(PyJson::ok(validated::<RankedPoolSyncSchema>(&stored)?)),
            Err(DbError::RankedPoolConflict(current)) => {
                let current_val = match current.and_then(|v| v.as_object().cloned()) {
                    Some(obj) => validated::<RankedPoolSyncSchema>(&obj)?,
                    None => default_of::<RankedPoolSyncSchema>(),
                };
                Err(ApiError::new(409, json!({"code": "stale_ranked_pool", "current": current_val})))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}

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

pub async fn get_tier_lists(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        require_tier_list_pass(st, &user)?;
        Ok(PyJson::ok(stored_or_default::<TierListsSyncSchema>(st.db.get_user_tier_lists(user.id)?)))
    })
    .await
}

pub async fn save_tier_lists(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<TierListsSaveRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        require_tier_list_pass(st, &user)?;
        let (sync_state, base) = req.into_sync_and_base();
        let updated_at = sync_state.updatedAt;
        let state_obj = to_obj(&sync_state)?;
        match st.db.save_user_tier_lists(user.id, &state_obj, updated_at, base) {
            Ok(stored) => {
                if !st.is_admin_activity(Some(&user), None) {
                    let _ = st.db.record_site_events(&[("feat_tier_list_save".into(), 1)]);
                }
                Ok(PyJson::ok(validated::<TierListsSyncSchema>(&stored)?))
            }
            Err(DbError::DraftStateConflict(current)) => {
                let current_val = stored_or_default::<TierListsSyncSchema>(current.as_object().cloned());
                Err(ApiError::new(409, json!({"code": "stale_tier_lists", "current": current_val})))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}
