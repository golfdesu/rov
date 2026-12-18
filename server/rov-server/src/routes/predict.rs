//! Draft prediction, Ranked Helper, game plan and saved-game lane routes (`routes/predict.py`).

use std::collections::BTreeSet;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use rov_db::{AuthUser, valid_predict_client_id};
use serde_json::{Value, json};

use crate::auth::{has_paid_access, optional_user};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::model;
use crate::routes::auth::verify_expected_user;
use crate::schemas::common::canon_hero_key;
use crate::schemas::predict::{DRAFT_STATE_REQ, GAME_LANES_REQ, GAME_PLAN_REQ, RANKED_REQ};
use crate::state::{AppState, blocking};
use crate::validate::read_body;

/// Hides a free account keeps on the Ranked Helper.
pub const FREE_RANK_HIDE_ALLOWANCE: usize = 2;
/// Free accounts' comfort picks per lane.
pub const FREE_RANKED_POOL_LANE_LIMIT: usize = 5;

fn to_value<T: serde::Serialize>(v: &T) -> ApiResult<Value> {
    serde_json::to_value(v).map_err(|e| ApiError::new(500, e.to_string()))
}

fn from_value<T: serde::de::DeserializeOwned>(v: &Value) -> ApiResult<T> {
    serde_json::from_value(v.clone()).map_err(|e| ApiError::new(500, e.to_string()))
}

/// Pro, Duo and Business, the owner, or everyone while billing is off.
pub fn is_paid(st: &AppState, user: Option<&AuthUser>) -> ApiResult<bool> {
    if !st.config.billing_enabled() {
        return Ok(true);
    }
    let Some(user) = user else { return Ok(false) };
    if st.config.is_admin_username(&user.username) {
        return Ok(true);
    }
    let ctx = st.db.get_auth_user_context(user.id, None, true, false)?;
    Ok(has_paid_access(st, &user.username, ctx.pass_status.is_some()))
}

/// One finished draft for the weekly Game Plan quota: both sides' picks, order-free, so switching the side or
/// reopening the plan is not charged again.
fn game_plan_key(req: &rov_core::game_plan::types::GamePlanRequest) -> String {
    let side = |picks: &[String]| {
        let mut v: Vec<String> = picks.iter().map(|p| canon_hero_key(p)).collect();
        v.sort();
        v.join(",")
    };
    format!("{}|{}", side(&req.blue_picks), side(&req.red_picks))
}

pub async fn game_plan(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let payload = model::body(&GAME_PLAN_REQ, read_body(&ctx.headers, &body)?)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        if !st.limiters.game_plan.check_and_record(&ctx.client_ip(&st.config)) {
            return Err(ApiError::new(429, "Too many requests"));
        }
        let tables = st.plan_tables()?;
        let req: rov_core::game_plan::types::GamePlanRequest = from_value(&payload)?;
        let mut plan =
            rov_core::game_plan::plan::build_game_plan(&req, &st.predictor, &tables.facts, &tables.knowledge)
                .map_err(|_| ApiError::new(422, "Invalid hero or lane in the finalized draft"))?;
        let mut locked = None;
        let mut quota = None;
        if !is_paid(st, user.as_ref())? {
            match &user {
                None => locked = Some("sign_in"),
                Some(u) => {
                    let (used, limit, reset_at, allowed) = st.db.consume_game_plan_quota(u.id, &game_plan_key(&req))?;
                    quota = Some(json!({"used": used, "limit": limit, "reset_at": reset_at}));
                    if !allowed {
                        locked = Some("quota");
                    }
                }
            }
        }
        if locked.is_some() {
            // Free preview: tempo and archetypes; the macro calls, teamfight plan, combos, lanes and alerts are Pro.
            plan.teamfight_plan.clear();
            plan.combos.clear();
            plan.lanes.clear();
            plan.alerts.clear();
            plan.early_macro.clear();
            plan.mid_late_macro.clear();
        }
        let mut out = to_value(&plan)?;
        if let Some(locked) = locked {
            out["locked"] = json!(locked);
        }
        if let Some(quota) = quota {
            out["quota"] = quota;
        }
        Ok(PyJson::ok(out))
    })
    .await
}

pub async fn saved_game_lanes(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let payload = model::body(&GAME_LANES_REQ, read_body(&ctx.headers, &body)?)?;
        if !st.limiters.game_plan.check_and_record(&format!("lanes:{}", ctx.client_ip(&st.config))) {
            return Err(ApiError::new(429, "Too many requests"));
        }
        let mut lanes = Vec::new();
        for game in payload["games"].as_array().into_iter().flatten() {
            let picks = |k: &str| -> Vec<String> { from_value(&game[k]).unwrap_or_default() };
            let pick_lanes: indexmap::IndexMap<String, String> = from_value(&game["pick_lanes"])?;
            let mut merged = st.predictor.saved_game_lanes(&picks("blue_picks"), &pick_lanes);
            for (k, v) in st.predictor.saved_game_lanes(&picks("red_picks"), &pick_lanes) {
                merged.insert(k, v);
            }
            lanes.push(to_value(&merged)?);
        }
        Ok(PyJson::ok(json!({ "lanes": lanes })))
    })
    .await
}

/// A locked Ranked recommendation, as free accounts see the picks past their top 3.
fn locked(rec: &mut Value, idx: usize) {
    let fields = json!({
        "hero_name": format!("__PRO_LOCKED_{}__", idx + 1),
        "score": 0.0, "early_safety_pct": 0.0, "matchup_delta_pct": 0.0, "synergy_delta_pct": 0.0,
        "in_pool": false, "is_flex_pick": false, "reason_code": "safe_first", "reason_heroes": [],
        "strong_against": [], "lane_strong_against": [], "watch_out": [], "synergizes_with": [],
        "strong_against_on_board": false, "watch_out_on_board": false, "synergizes_with_on_board": false,
        "power_curve": null, "counter_items": [], "enemy_matchups": [], "team_power_curve": null,
        "has_pro_matchup_tips": false,
    });
    for (k, v) in fields.as_object().unwrap() {
        rec[k.as_str()] = v.clone();
    }
}

fn top_names(result: &Value) -> BTreeSet<String> {
    result["recommendations"]
        .as_array()
        .into_iter()
        .flatten()
        .take(3)
        .filter_map(|r| r["hero_name"].as_str().map(String::from))
        .collect()
}

pub async fn predict_ranked(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let mut payload = model::body(&RANKED_REQ, read_body(&ctx.headers, &body)?)?;
        if !st.limiters.predict.check_and_record(&format!("rank:{}", ctx.client_ip(&st.config))) {
            return Err(ApiError::new(429, "Too many prediction requests, please slow down"));
        }
        let paid = is_paid(st, user.as_ref())?;
        if !paid && let Some(pool) = payload["pool_heroes"].as_array_mut() {
            pool.truncate(FREE_RANKED_POOL_LANE_LIMIT);
        }
        let scorer = st.ranked_scorer()?;
        let run = |req: &Value| -> ApiResult<Value> {
            st.ranked_cache.get_or_compute(req, || {
                let parsed = from_value(req)?;
                let result = scorer.predict(&st.predictor, &parsed).map_err(|e| ApiError::new(422, e.to_string()))?;
                to_value(&result)
            })
        };
        let mut result = run(&payload)?;
        if paid {
            return Ok(PyJson::ok(result));
        }
        let excluded = payload["excluded_heroes"].as_array().map_or(0, Vec::len);
        let visible = if excluded > FREE_RANK_HIDE_ALLOWANCE {
            let mut allowed = payload.clone();
            if let Some(list) = allowed["excluded_heroes"].as_array_mut() {
                list.truncate(FREE_RANK_HIDE_ALLOWANCE);
            }
            top_names(&run(&allowed)?)
        } else {
            top_names(&result)
        };
        for (idx, rec) in result["recommendations"].as_array_mut().into_iter().flatten().enumerate() {
            if rec["hero_name"].as_str().is_some_and(|h| visible.contains(h)) {
                rec["power_curve"] = Value::Null;
                rec["counter_items"] = json!([]);
                rec["enemy_matchups"] = json!([]);
                rec["team_power_curve"] = Value::Null;
            } else {
                locked(rec, idx);
            }
        }
        Ok(PyJson::ok(result))
    })
    .await
}

fn key_set(v: &Value) -> BTreeSet<String> {
    v.as_array().into_iter().flatten().filter_map(Value::as_str).map(canon_hero_key).collect()
}

pub async fn predict(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    predict_draft(st, ctx, body, false).await
}

pub async fn predict_practice(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    predict_draft(st, ctx, body, true).await
}

async fn predict_draft(st: Arc<AppState>, ctx: Ctx, body: Bytes, practice: bool) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let mut req = model::body(&DRAFT_STATE_REQ, read_body(&ctx.headers, &body)?)?;
        let prod = st.config.is_production();
        if prod {
            if !st.limiters.predict.check_and_record(&format!("pred:{}", ctx.client_ip(&st.config))) {
                return Err(ApiError::new(429, "Too many prediction requests, please slow down"));
            }
            let universal = key_set(&req["global_bans"]);
            let (blue, red) = (key_set(&req["blue_global_bans"]), key_set(&req["red_global_bans"]));
            let ally_side = req["side"] == "blue";
            let masked = if (req["mode"] == "ban") == ally_side { &red } else { &blue };
            let effective: BTreeSet<&String> = universal.iter().chain(masked.iter()).collect();
            if universal.len() > 20 || blue.len() > 30 || red.len() > 30 || effective.len() > 40 {
                return Err(ApiError::new(400, "Global Ban count exceeds single-series limit"));
            }
            if req["top_k"].as_i64().unwrap_or(0) > 50 {
                req["top_k"] = json!(50);
            }
        }
        let started = std::time::Instant::now();
        let mut result = st.predict_cache.get_or_compute(&req, || {
            let parsed = from_value(&req)?;
            let answer = st.predictor.predict(&parsed).map_err(|e| {
                let detail =
                    if prod { "Invalid draft request or unknown hero name".to_string() } else { e.to_string() };
                ApiError::new(422, detail)
            })?;
            to_value(&answer)
        })?;
        let elapsed_ms = st.config.fixed_predict_elapsed_ms.unwrap_or(started.elapsed().as_millis() as i64);
        let active = ["ally_bans", "enemy_bans", "ally_picks", "enemy_picks"]
            .iter()
            .any(|k| req[*k].as_array().is_some_and(|a| !a.is_empty()));
        if active {
            let client_id = ctx.header("x-client-id").and_then(valid_predict_client_id);
            if !st.is_admin_activity(user.as_ref(), client_id) {
                let uid = user.as_ref().map(|u| u.id);
                let actor = match (uid, client_id) {
                    (Some(id), _) => format!("user:{id}"),
                    (None, Some(cid)) => format!("client:{cid}"),
                    (None, None) => format!("ip:{}", ctx.client_ip(&st.config)),
                };
                st.predict_usage.record_once(&actor, practice, &req, || {
                    st.db.record_predict_telemetry(uid, client_id, elapsed_ms, practice)
                })?;
            }
        }
        if prod {
            result["architecture"] = json!("RoV Draft AI");
        }
        Ok(PyJson::ok(result))
    })
    .await
}
