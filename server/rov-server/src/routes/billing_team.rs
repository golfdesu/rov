//! Duo/Business team and hero pool routes (guarded by `/billing/*` sub-router middleware).

use std::sync::Arc;

use axum::extract::{Path as UrlPath, State};
use axum::response::Response;
use rov_db::{AuthUser, DbError, Obj};
use serde_json::{Value, json};

use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson, no_content};
use crate::extract::{AuthUserExt, ValidatedJson, ValidationErrors, parse_positive_i64};
use crate::routes::auth::verify_expected_user;
use crate::routes::billing::{internal, request_origin};
use crate::routes::sync::save_origin;
use crate::schemas::billing::{
    HeroPoolItem, HeroPoolOverview, HeroPoolUpsertRequest, HistorySeriesEdit, TeamGame, TeamGameRequest,
    TeamHistoryRename, TeamInviteRequest, TeamOverview, TeamSeriesCopyRequest, TeamTournamentAssignment,
    TeamTournamentBatchAssignment,
};
use crate::schemas::history::HistoryGameNotesEdit;
use crate::state::{AppState, blocking};

const TEAM_ACTIONS: [&str; 5] = ["accept", "decline", "revoke", "remove", "leave"];

fn check_team_write(st: &AppState, ctx: &Ctx, user: &AuthUser) -> ApiResult<()> {
    verify_expected_user(Some(user), ctx)?;
    request_origin(st, ctx)?;
    if !st.limiters.team.check_and_record(&format!("team:{}", user.id)) {
        return Err(ApiError::new(429, "Too many team requests"));
    }
    Ok(())
}

fn team_err(e: DbError, lookup: bool, value: bool) -> ApiError {
    match e {
        DbError::Permission(m) => ApiError::new(403, m),
        DbError::Lookup(m) if lookup => ApiError::new(404, m),
        DbError::Validation(_) if value => ApiError::new(422, "invalid_team_game"),
        DbError::Value(m) if value => ApiError::new(409, m),
        other => other.into(),
    }
}

fn typed_obj<T: serde::de::DeserializeOwned + serde::Serialize>(obj: Obj) -> ApiResult<Value> {
    let parsed: T = serde_json::from_value(Value::Object(obj)).map_err(|_| internal())?;
    serde_json::to_value(&parsed).map_err(|_| internal())
}

pub async fn team_overview(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        Ok(PyJson::ok(typed_obj::<TeamOverview>(st.db.team_overview(user.id)?)?))
    })
    .await
}

pub async fn team_invite(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<TeamInviteRequest>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        st.db.invite_team_member(user.id, &req.username).map_err(|e| team_err(e, false, true))?;
        Ok(no_content())
    })
    .await
}

pub async fn save_team_history(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<TeamGameRequest>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let game_obj = req
            .game
            .map(|g| serde_json::to_value(&g).ok().and_then(|v| v.as_object().cloned()).ok_or_else(internal))
            .transpose()?;
        st.db
            .save_team_game(user.id, req.owner_id, &req.tier, &req.source_id, game_obj.as_ref())
            .map_err(|e| team_err(e, true, true))?;
        Ok(no_content())
    })
    .await
}

pub async fn save_team_history_batch(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<TeamSeriesCopyRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let games_vec: Option<Vec<Value>> = req
            .games
            .filter(|g| !g.is_empty())
            .map(|list| list.iter().map(|g| serde_json::to_value(g).map_err(|_| internal())).collect())
            .transpose()?;
        let (copied, skipped) = st
            .db
            .save_team_games(user.id, req.owner_id, &req.tier, &req.source_ids, games_vec.as_deref())
            .map_err(|e| team_err(e, true, true))?;
        Ok(PyJson::ok(json!({"copied": copied, "skipped": skipped})))
    })
    .await
}

pub async fn team_history(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        let rows = st.db.team_history(user.id).map_err(|e| team_err(e, false, false))?;
        let out: Vec<Value> = rows.into_iter().map(typed_obj::<TeamGame>).collect::<ApiResult<_>>()?;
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
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<TeamTournamentBatchAssignment>,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let tournament = serde_json::to_value(&req.tournament).map_err(|_| internal())?;
        assign_tournament(st, &user, &req.game_ids, &tournament)
    })
    .await
}

pub async fn assign_team_series_tournament(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    UrlPath(game_id): UrlPath<String>,
    ValidatedJson(req): ValidatedJson<TeamTournamentAssignment>,
) -> ApiResult<Response> {
    let game_id = parse_positive_i64(&game_id, "game_id")?;
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let tournament = serde_json::to_value(&req.tournament).map_err(|_| internal())?;
        assign_tournament(st, &user, &[game_id], &tournament)
    })
    .await
}

pub async fn delete_team_history(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    UrlPath(game_id): UrlPath<String>,
) -> ApiResult<Response> {
    let game_id = parse_positive_i64(&game_id, "game_id")?;
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let origin = save_origin(&ctx);
        st.db.delete_team_game(user.id, game_id, Some(&origin)).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

pub async fn rename_team_history_item(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    UrlPath(game_id): UrlPath<String>,
    ValidatedJson(req): ValidatedJson<TeamHistoryRename>,
) -> ApiResult<Response> {
    let game_id = parse_positive_i64(&game_id, "game_id")?;
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        st.db
            .rename_team_history_item(user.id, game_id, &req.target, req.name.as_deref())
            .map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

pub async fn edit_team_history_series(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    UrlPath(game_id): UrlPath<String>,
    ValidatedJson(req): ValidatedJson<HistorySeriesEdit>,
) -> ApiResult<Response> {
    let game_id = parse_positive_i64(&game_id, "game_id")?;
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let mut edit = Obj::new();
        if let Some(v) = req.seriesTitle.as_option() {
            edit.insert("seriesTitle".into(), serde_json::to_value(v).map_err(|_| internal())?);
        }
        if let Some(v) = req.gameName.as_option() {
            edit.insert("gameName".into(), serde_json::to_value(v).map_err(|_| internal())?);
        }
        if let Some(v) = req.teams.as_option() {
            edit.insert("teams".into(), serde_json::to_value(v).map_err(|_| internal())?);
        }
        if let Some(v) = req.tournament.as_option() {
            edit.insert("tournament".into(), serde_json::to_value(v).map_err(|_| internal())?);
        }
        st.db.edit_team_history_series(user.id, game_id, &edit).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

pub async fn edit_team_history_notes(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    UrlPath(game_id): UrlPath<String>,
    ValidatedJson(req): ValidatedJson<HistoryGameNotesEdit>,
) -> ApiResult<Response> {
    let game_id = parse_positive_i64(&game_id, "game_id")?;
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let mut edit = Obj::new();
        if let Some(v) = req.notes.as_option() {
            edit.insert("notes".into(), serde_json::to_value(v).map_err(|_| internal())?);
        }
        if let Some(v) = req.tags.as_option() {
            edit.insert("tags".into(), serde_json::to_value(v).map_err(|_| internal())?);
        }
        st.db.edit_team_history_notes(user.id, game_id, &edit).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}

pub async fn update_team(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    UrlPath((action, account_id)): UrlPath<(String, String)>,
) -> ApiResult<Response> {
    if !TEAM_ACTIONS.contains(&action.as_str()) {
        let mut errs = ValidationErrors::new();
        errs.push("literal_error", &["path", "action"], "Invalid team action");
        return Err(errs.into_api_error());
    }
    let id = parse_positive_i64(&account_id, "account_id")?;
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let result = match action.as_str() {
            a @ ("accept" | "decline") => st.db.respond_to_team_invite(user.id, id, a == "accept"),
            "leave" => st.db.leave_team(user.id, id),
            a => st.db.manage_team_member(user.id, id, a == "revoke"),
        };
        result.map_err(|e| team_err(e, true, true))?;
        Ok(no_content())
    })
    .await
}

pub async fn list_hero_pools(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        verify_expected_user(Some(&user), &ctx)?;
        Ok(PyJson::ok(typed_obj::<HeroPoolOverview>(st.db.list_hero_pools(user.id)?)?))
    })
    .await
}

pub async fn upsert_hero_pool(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    ValidatedJson(req): ValidatedJson<HeroPoolUpsertRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        let lanes: Obj = req.lanes.into_iter().map(|(k, v)| (k, json!(v))).collect();
        let pool = st
            .db
            .upsert_hero_pool(
                user.id,
                &req.scope,
                &req.team_name,
                &lanes,
                req.create_only,
                req.pool_id,
                req.base_updated_at,
            )
            .map_err(|e| team_err(e, true, true))?;
        Ok(PyJson::ok(typed_obj::<HeroPoolItem>(pool)?))
    })
    .await
}

pub async fn delete_hero_pool(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    AuthUserExt(user): AuthUserExt,
    UrlPath(pool_id): UrlPath<String>,
) -> ApiResult<Response> {
    let pool_id = parse_positive_i64(&pool_id, "pool_id")?;
    blocking(&st, move |st| {
        check_team_write(st, &ctx, &user)?;
        st.db.delete_hero_pool(user.id, pool_id).map_err(|e| team_err(e, true, false))?;
        Ok(no_content())
    })
    .await
}
