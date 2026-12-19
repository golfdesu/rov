//! Duo/Business team and hero pool routes (`routes/billing.py`).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, State};
use axum::response::Response;
use rov_db::{AuthUser, DbError, Obj};
use serde_json::{Map, Value, json};

use crate::auth::required_user;
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson, no_content};
use crate::model::{self, Extra, IntC, Model, Ty, field};
use crate::routes::auth::verify_expected_user;
use crate::routes::billing::{internal, request_origin, require_billing};
use crate::routes::sync::save_origin;
use crate::schemas::billing::*;
use crate::schemas::common::SQLITE_MAX_INT;
use crate::schemas::history::HISTORY_GAME_NOTES_EDIT;
use crate::state::{AppState, blocking};
use crate::validate::read_body;

const SQLITE_ID: Ty = Ty::Int(IntC { strict: false, gt: Some(0), ge: None, lt: None, le: Some(SQLITE_MAX_INT) });
static GAME_ID_PATH: Model =
    Model { name: "path", fields: &[field("game_id", SQLITE_ID)], extra: Extra::Ignore, after: None };
static POOL_ID_PATH: Model =
    Model { name: "path", fields: &[field("pool_id", SQLITE_ID)], extra: Extra::Ignore, after: None };
static TEAM_ACTION_PATH: Model = Model {
    name: "path",
    fields: &[
        field("action", Ty::StrLit(&["accept", "decline", "revoke", "remove", "leave"])),
        field("account_id", SQLITE_ID),
    ],
    extra: Extra::Ignore,
    after: None,
};

fn respond(m: &Model, v: Value) -> ApiResult<PyJson> {
    model::dump(m, &v).map(PyJson::ok).ok_or_else(internal)
}

fn path(name: &str, raw: String) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert(name.into(), Value::String(raw));
    m
}

/// `_require_team_user`: a signed-in user; writes also need an allowed origin and pass the team limiter.
fn team_user(st: &AppState, ctx: &Ctx, write: bool) -> ApiResult<AuthUser> {
    let user = required_user(st, ctx)?;
    verify_expected_user(Some(&user), ctx)?;
    if write {
        request_origin(st, ctx)?;
        if !st.limiters.team.check_and_record(&format!("team:{}", user.id)) {
            return Err(ApiError::new(429, "Too many team requests"));
        }
    }
    Ok(user)
}

/// The exceptions a team route turns into responses: always `PermissionError`; `LookupError` and `ValueError`
/// (with pydantic's `ValidationError` before it) only where the route catches them.
fn team_err(e: DbError, lookup: bool, value: bool) -> ApiError {
    match e {
        DbError::Permission(m) => ApiError::new(403, m),
        DbError::Lookup(m) if lookup => ApiError::new(404, m),
        DbError::Validation(_) if value => ApiError::new(422, "invalid_team_game"),
        DbError::Value(m) if value => ApiError::new(409, m),
        other => other.into(),
    }
}

fn int(v: &Value) -> i64 {
    v.as_i64().unwrap_or(0)
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

pub async fn team_overview(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let user = team_user(st, &ctx, false)?;
        respond(&TEAM_OVERVIEW, Value::Object(st.db.team_overview(user.id)?))
    })
    .await
}

pub async fn team_invite(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let p = model::body(&TEAM_INVITE_REQ, raw)?;
        st.db.invite_team_member(user.id, text(&p["username"])).map_err(|e| team_err(e, false, true))?;
        Ok(no_content())
    })
    .await
}

pub async fn save_team_history(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let p = tier_body(&TEAM_GAME_REQ, raw)?;
        st.db
            .save_team_game(
                user.id,
                int(&p["owner_id"]),
                text(&p["tier"]),
                text(&p["source_id"]),
                p["game"].as_object(),
            )
            .map_err(|e| team_err(e, true, true))?;
        Ok(no_content())
    })
    .await
}

pub async fn save_team_history_batch(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let p = tier_body(&TEAM_SERIES_COPY_REQ, raw)?;
        let ids: Vec<String> =
            p["source_ids"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
        let games = p["games"].as_array().filter(|g| !g.is_empty()).map(Vec::as_slice);
        let (copied, skipped) = st
            .db
            .save_team_games(user.id, int(&p["owner_id"]), text(&p["tier"]), &ids, games)
            .map_err(|e| team_err(e, true, true))?;
        Ok(PyJson::ok(json!({"copied": copied, "skipped": skipped})))
    })
    .await
}

pub async fn team_history(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let user = team_user(st, &ctx, false)?;
        let rows = st.db.team_history(user.id).map_err(|e| team_err(e, false, false))?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(model::dump(&TEAM_GAME, &Value::Object(row)).ok_or_else(internal)?);
        }
        Ok(PyJson::ok(Value::Array(out)))
    })
    .await
}

fn assign_tournament(st: &AppState, user: &AuthUser, ids: &[i64], tournament: &Value) -> ApiResult<Response> {
    st.db.assign_team_series_tournaments(user.id, ids, tournament).map_err(|e| team_err(e, true, false))?;
    Ok(no_content())
}

pub async fn assign_team_history_tournament(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    body: Bytes,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let p = model::body(&TOURNAMENT_BATCH_ASSIGNMENT, raw)?;
        let ids: Vec<i64> = p["game_ids"].as_array().into_iter().flatten().filter_map(Value::as_i64).collect();
        assign_tournament(st, &user, &ids, &p["tournament"])
    })
    .await
}

pub async fn assign_team_series_tournament(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(game_id): UrlPath<String>,
    body: Bytes,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let (path, p) = model::path_and_body(&GAME_ID_PATH, &path("game_id", game_id), &TOURNAMENT_ASSIGNMENT, raw)?;
        assign_tournament(st, &user, &[int(&path["game_id"])], &p["tournament"])
    })
    .await
}

pub async fn delete_team_history(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(game_id): UrlPath<String>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let origin = save_origin(&ctx);
        let p = model::params(&GAME_ID_PATH, &path("game_id", game_id), "path")?;
        st.db.delete_team_game(user.id, int(&p["game_id"]), Some(&origin)).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

/// `DELETE /billing/team/history/tournament` reaches the `{game_id}` route in FastAPI.
pub async fn delete_team_history_static(st: State<Arc<AppState>>, ctx: Ctx) -> ApiResult<Response> {
    delete_team_history(st, ctx, UrlPath("tournament".into())).await
}

pub async fn rename_team_history_item(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(game_id): UrlPath<String>,
    body: Bytes,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let (path, p) = model::path_and_body(&GAME_ID_PATH, &path("game_id", game_id), &TEAM_HISTORY_RENAME, raw)?;
        st.db
            .rename_team_history_item(user.id, int(&path["game_id"]), text(&p["target"]), p["name"].as_str())
            .map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

pub async fn edit_team_history_series(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(game_id): UrlPath<String>,
    body: Bytes,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let input = raw.as_ref().and_then(Value::as_object).cloned().unwrap_or_default();
        let (path, p) = model::path_and_body(&GAME_ID_PATH, &path("game_id", game_id), &HISTORY_SERIES_EDIT, raw)?;
        // model_dump(exclude_unset=True): only the fields the request sent.
        let edit: Obj = p
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(k, _)| input.contains_key(*k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        st.db.edit_team_history_series(user.id, int(&path["game_id"]), &edit).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

pub async fn edit_team_history_notes(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(game_id): UrlPath<String>,
    body: Bytes,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let input = raw.as_ref().and_then(Value::as_object).cloned().unwrap_or_default();
        let (path, p) = model::path_and_body(&GAME_ID_PATH, &path("game_id", game_id), &HISTORY_GAME_NOTES_EDIT, raw)?;
        let edit: Obj = p
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(k, _)| input.contains_key(*k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        st.db.edit_team_history_notes(user.id, int(&path["game_id"]), &edit).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

pub async fn update_team(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath((action, account_id)): UrlPath<(String, String)>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let mut raw = path("action", action);
        raw.insert("account_id".into(), Value::String(account_id));
        let p = model::params(&TEAM_ACTION_PATH, &raw, "path")?;
        let id = int(&p["account_id"]);
        let result = match text(&p["action"]) {
            a @ ("accept" | "decline") => st.db.respond_to_team_invite(user.id, id, a == "accept"),
            "leave" => st.db.leave_team(user.id, id),
            a => st.db.manage_team_member(user.id, id, a == "revoke"),
        };
        result.map_err(|e| team_err(e, true, true))?;
        Ok(no_content())
    })
    .await
}

/// `POST /billing/team/history/{x}` reaches `/billing/team/{action}/{account_id}` in FastAPI, which rejects the
/// `history` action.
pub async fn update_team_history_path(
    st: State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(account_id): UrlPath<String>,
) -> ApiResult<Response> {
    update_team(st, ctx, UrlPath(("history".into(), account_id))).await
}

pub async fn update_team_history_static(st: State<Arc<AppState>>, ctx: Ctx) -> ApiResult<Response> {
    update_team(st, ctx, UrlPath(("history".into(), "tournament".into()))).await
}

pub async fn list_hero_pools(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let user = team_user(st, &ctx, false)?;
        respond(&HERO_POOL_OVERVIEW, Value::Object(st.db.list_hero_pools(user.id)?))
    })
    .await
}

pub async fn upsert_hero_pool(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let p = model::body(&HERO_POOL_UPSERT_REQ, raw)?;
        let lanes = p["lanes"].as_object().cloned().unwrap_or_default();
        let pool = st
            .db
            .upsert_hero_pool(
                user.id,
                text(&p["scope"]),
                text(&p["team_name"]),
                &lanes,
                p["create_only"] == true,
                p["pool_id"].as_i64(),
                p["base_updated_at"].as_i64(),
            )
            .map_err(|e| team_err(e, true, true))?;
        respond(&HERO_POOL_ITEM, Value::Object(pool))
    })
    .await
}

pub async fn delete_hero_pool(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(pool_id): UrlPath<String>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let user = team_user(st, &ctx, true)?;
        let p = model::params(&POOL_ID_PATH, &path("pool_id", pool_id), "path")?;
        st.db.delete_hero_pool(user.id, int(&p["pool_id"])).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}
