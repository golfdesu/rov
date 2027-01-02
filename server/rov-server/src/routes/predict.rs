//! Draft prediction, Ranked Helper, game plan, saved-game lane, and replay review routes.

use std::collections::BTreeSet;
use std::sync::Arc;

use axum::extract::State;
use rov_db::{
    FREE_RANK_HIDE_ALLOWANCE, FREE_RANKED_POOL_LANE_LIMIT, PredictQuota, predict_daily_window, valid_predict_client_id,
};
use serde_json::{Value, json};

use crate::auth::{optional_user, paid_access};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::extract::ValidatedJson;
use crate::predict_usage::{GUEST_IP_LIMIT, ip_key, no_client_key};
use crate::routes::auth::verify_expected_user;
use crate::schemas::common::canon_hero_key;
use crate::schemas::predict::{
    DraftStateRequest, GameLanesRequest, GamePlanRequest, RankedPredictRequest, ReplayReviewRequest,
};
use crate::state::{AppState, blocking};

fn to_value<T: serde::Serialize>(v: &T) -> ApiResult<Value> {
    serde_json::to_value(v).map_err(|e| ApiError::new(500, e.to_string()))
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

pub async fn game_plan(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<GamePlanRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        verify_expected_user(user.as_ref(), &ctx)?;
        if !st.limiters.game_plan.check_and_record(&ctx.client_ip(&st.config)) {
            return Err(ApiError::new(429, "Too many requests"));
        }
        let tables = st.plan_tables()?;
        let core_req: rov_core::game_plan::types::GamePlanRequest = req.into();
        let mut plan = rov_core::game_plan::plan::build_game_plan(
            &core_req,
            &st.predictor,
            &tables.facts,
            &tables.knowledge,
            Some(tables.matchups.as_ref()),
        )
        .map_err(|_| ApiError::new(422, "Invalid hero or lane in the finalized draft"))?;
        let mut locked = None;
        let mut quota = None;
        if rov_db::quotas_active(st.db.now()) && !paid_access(st, user.as_ref())? {
            match &user {
                None => locked = Some("sign_in"),
                Some(u) => {
                    let (used, limit, reset_at, allowed) =
                        st.db.consume_game_plan_quota(u.id, &game_plan_key(&core_req))?;
                    quota = Some(json!({"used": used, "limit": limit, "reset_at": reset_at}));
                    if !allowed {
                        locked = Some("quota");
                    }
                }
            }
        }
        if locked.is_some() {
            plan.teamfight_plan.clear();
            plan.combos.clear();
            plan.lanes.clear();
            plan.alerts.clear();
            plan.item_tips.clear();
            plan.early_macro.clear();
            plan.mid_late_macro.clear();
        }
        let client_id = ctx.header("x-client-id").and_then(valid_predict_client_id);
        if locked.is_none() && !st.is_admin_activity(user.as_ref(), client_id) {
            let _ = st.db.record_site_events(&[("feat_game_plan".into(), 1)]);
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

pub async fn saved_game_lanes(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<GameLanesRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        if !st.limiters.game_plan.check_and_record(&format!("lanes:{}", ctx.client_ip(&st.config))) {
            return Err(ApiError::new(429, "Too many requests"));
        }
        let mut lanes = Vec::with_capacity(req.games.len());
        for game in &req.games {
            let mut merged = st.predictor.saved_game_lanes(&game.blue_picks, &game.pick_lanes);
            for (k, v) in st.predictor.saved_game_lanes(&game.red_picks, &game.pick_lanes) {
                merged.insert(k, v);
            }
            lanes.push(to_value(&merged)?);
        }
        Ok(PyJson::ok(json!({ "lanes": lanes })))
    })
    .await
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub async fn replay_review(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<ReplayReviewRequest>,
) -> ApiResult<PyJson> {
    if !st.limiters.replay_review.check_and_record(&ctx.client_ip(&st.config)) {
        return Err(ApiError::new(429, "Too many requests"));
    }
    let ReplayReviewRequest {
        blue_bans: full_bb,
        red_bans: full_rb,
        blue_picks: full_bp,
        red_picks: full_rp,
        global_bans,
        blue_global_bans,
        red_global_bans,
        league,
    } = req;
    let client_id = ctx.header("x-client-id").and_then(valid_predict_client_id).map(str::to_owned);

    // Authenticate, enforce paid access, and validate every supplied hero name BEFORE acquiring an inference permit.
    let (user, full_bb, full_rb, full_bp, full_rp, global_bans, blue_global_bans, red_global_bans) =
        blocking(&st, move |st| {
            let user = optional_user(st, &ctx)?;
            verify_expected_user(user.as_ref(), &ctx)?;
            if rov_db::quotas_active(st.db.now()) && !paid_access(st, user.as_ref())? {
                return Err(ApiError::new(403, if user.is_none() { "sign_in" } else { "pro_required" }));
            }
            let invalid_hero = |e: _| {
                ApiError::new(
                    422,
                    if st.config.is_production() {
                        "Invalid draft request or unknown hero name".to_string()
                    } else {
                        format!("{e}")
                    },
                )
            };
            for names in [&full_bp, &full_rp, &full_bb, &full_rb, &global_bans, &blue_global_bans, &red_global_bans] {
                st.predictor.resolve_heroes(names).map_err(&invalid_hero)?;
            }
            Ok((user, full_bb, full_rb, full_bp, full_rp, global_bans, blue_global_bans, red_global_bans))
        })
        .await?;

    let permit =
        match tokio::time::timeout(std::time::Duration::from_secs(2), st.replay_review_permits.clone().acquire_owned())
            .await
        {
            Ok(Ok(p)) => p,
            _ => return Err(ApiError::new(503, "Replay review service busy, please try again shortly")),
        };

    blocking(&st, move |st| {
        let _permit = permit;

        let (mut cur_bp, mut cur_rp, mut cur_bb, mut cur_rb) =
            (Vec::<String>::new(), Vec::<String>::new(), Vec::<String>::new(), Vec::<String>::new());
        let mut cursor = [0usize; 4]; // [bp, rp, bb, rb]
        struct RawStep {
            step: usize,
            side: &'static str,
            action: &'static str,
            phase: u8,
            actual_hero: Option<String>,
            blue_before: f64,
            recs: Vec<rov_core::predictor::types::HeroRecommendation>,
        }
        let mut raw_steps = Vec::with_capacity(18);
        let mut canonical_so_far = true;
        let mut carried_blue_wr = 50.0;
        for ds in rov_core::draft_steps::DRAFT_STEPS {
            let is_blue = ds.side == 0;
            let side = if is_blue { "blue" } else { "red" };
            let action = if ds.action == 1 { "pick" } else { "ban" };
            let slot = ds.list_slot();
            let idx = cursor[slot];
            cursor[slot] += 1;
            let source = match slot {
                0 => &full_bp,
                1 => &full_rp,
                2 => &full_bb,
                _ => &full_rb,
            };
            let actual = source.get(idx).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            let step_req = rov_core::predictor::types::DraftStateRequest {
                mode: action.into(),
                side: side.into(),
                phase: ds.phase,
                ally_picks: if is_blue { cur_bp.clone() } else { cur_rp.clone() },
                enemy_picks: if is_blue { cur_rp.clone() } else { cur_bp.clone() },
                ally_bans: if is_blue { cur_bb.clone() } else { cur_rb.clone() },
                enemy_bans: if is_blue { cur_rb.clone() } else { cur_bb.clone() },
                global_bans: global_bans.clone(),
                blue_global_bans: blue_global_bans.clone(),
                red_global_bans: red_global_bans.clone(),
                top_k: 3,
                league: league.clone(),
                skip_forecasts: true,
                ..Default::default()
            };
            let (answer, actual_blue_after) =
                st.predictor.predict_replay_step(&step_req, actual.as_deref(), canonical_so_far).map_err(|e| {
                    ApiError::new(
                        422,
                        if st.config.is_production() {
                            "Invalid draft request or unknown hero name".to_string()
                        } else {
                            e.to_string()
                        },
                    )
                })?;
            let blue_before = if canonical_so_far { carried_blue_wr } else { answer.board_win_rate_pct };
            if let Some(ref hero) = actual {
                match slot {
                    0 => cur_bp.push(hero.clone()),
                    1 => cur_rp.push(hero.clone()),
                    2 => cur_bb.push(hero.clone()),
                    _ => cur_rb.push(hero.clone()),
                }
                if canonical_so_far {
                    match actual_blue_after {
                        Some(wr) => carried_blue_wr = wr,
                        None => canonical_so_far = false,
                    }
                }
            } else {
                canonical_so_far = false;
            }
            raw_steps.push(RawStep {
                step: ds.idx,
                side,
                action,
                phase: ds.phase,
                actual_hero: actual,
                blue_before,
                recs: answer.recommendations,
            });
        }

        let final_blue_wr = if canonical_so_far {
            carried_blue_wr
        } else {
            let final_req = rov_core::predictor::types::DraftStateRequest {
                mode: "ban".into(),
                side: "blue".into(),
                phase: 2,
                ally_picks: cur_bp,
                enemy_picks: cur_rp,
                ally_bans: cur_bb,
                enemy_bans: cur_rb,
                global_bans,
                blue_global_bans,
                red_global_bans,
                top_k: 1,
                league,
                skip_forecasts: true,
                ..Default::default()
            };
            st.predictor
                .predict(&final_req)
                .map_err(|e| {
                    ApiError::new(
                        422,
                        if st.config.is_production() {
                            "Invalid draft request or unknown hero name".to_string()
                        } else {
                            e.to_string()
                        },
                    )
                })?
                .board_win_rate_pct
        };

        let mut steps_json = Vec::with_capacity(raw_steps.len());
        let mut turning_points: Vec<(f64, Value)> = Vec::new();
        for i in 0..raw_steps.len() {
            let cur = &raw_steps[i];
            let blue_after = if i + 1 < raw_steps.len() { raw_steps[i + 1].blue_before } else { final_blue_wr };
            let (actor_before, actor_after) = if cur.side == "blue" {
                (cur.blue_before, blue_after)
            } else {
                (100.0 - cur.blue_before, 100.0 - blue_after)
            };
            let actor_delta = actor_after - actor_before;
            let best_alt = cur.actual_hero.as_deref().and_then(|actual| {
                let actual_key = canon_hero_key(actual);
                cur.recs
                    .iter()
                    .filter(|r| canon_hero_key(&r.hero_name) != actual_key)
                    .max_by(|a, b| a.predicted_win_rate_pct.total_cmp(&b.predicted_win_rate_pct))
            });
            let missed_edge = best_alt.map(|r| (r.predicted_win_rate_pct - actor_after).max(0.0)).unwrap_or(0.0);
            let rec_json = |r: &rov_core::predictor::types::HeroRecommendation| {
                json!({
                    "hero_name": r.hero_name,
                    "probability_pct": round1(r.probability_pct),
                    "predicted_win_rate_pct": round1(r.predicted_win_rate_pct),
                    "primary_lane": r.primary_lane,
                    "synergy_edge_pct": round1(r.synergy_edge_pct),
                    "counter_edge_pct": round1(r.counter_edge_pct),
                    "trigger_reason": r.trigger_reason,
                    "triggered_by": r.triggered_by,
                })
            };
            let recs_json: Vec<Value> = cur.recs.iter().map(rec_json).collect();
            let best_alt_json = best_alt.map(rec_json);
            if let Some(actual) = &cur.actual_hero
                && (actor_delta <= -1.5 || missed_edge >= 2.0)
            {
                let impact = missed_edge.max((-actor_delta).max(0.0));
                turning_points.push((
                    impact,
                    json!({
                        "step": cur.step,
                        "side": cur.side,
                        "action": cur.action,
                        "actual_hero": actual,
                        "best_alternative": best_alt_json.as_ref().and_then(|v| v["hero_name"].as_str()),
                        "actor_delta_pct": round1(actor_delta),
                        "missed_edge_pct": round1(missed_edge),
                    }),
                ));
            }
            steps_json.push(json!({
                "step": cur.step,
                "side": cur.side,
                "action": cur.action,
                "phase": cur.phase,
                "actual_hero": cur.actual_hero,
                "blue_win_rate_before": round1(cur.blue_before),
                "blue_win_rate_after": round1(blue_after),
                "actor_delta_pct": round1(actor_delta),
                "missed_edge_pct": round1(missed_edge),
                "best_alternative": best_alt_json,
                "recommendations": recs_json,
            }));
        }
        turning_points.sort_by(|a, b| b.0.total_cmp(&a.0));
        let top_turning: Vec<Value> = turning_points.into_iter().take(3).map(|(_, v)| v).collect();

        if !st.is_admin_activity(user.as_ref(), client_id.as_deref()) {
            let _ = st.db.record_site_events(&[("feat_replay_review_ai".into(), 1)]);
        }

        Ok(PyJson::ok(json!({
            "steps": steps_json,
            "final_blue_win_rate_pct": round1(final_blue_wr),
            "turning_points": top_turning,
        })))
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

pub async fn predict_ranked(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(mut req): ValidatedJson<RankedPredictRequest>,
) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        if !st.limiters.predict.check_and_record(&format!("rank:{}", ctx.client_ip(&st.config))) {
            return Err(ApiError::new(429, "Too many prediction requests, please slow down"));
        }
        let paid = paid_access(st, user.as_ref())?;
        if !paid {
            req.pool_heroes.truncate(FREE_RANKED_POOL_LANE_LIMIT);
        }
        let scorer = st.ranked_scorer()?;
        let run = |r: &RankedPredictRequest| -> ApiResult<Value> {
            let key = to_value(r)?;
            st.ranked_cache.get_or_compute(&key, || {
                let core_req: rov_core::ranked::types::RankedPredictRequest = r.into();
                let result = scorer.predict(&st.predictor, &core_req).map_err(|e| ApiError::new(422, e.to_string()))?;
                to_value(&result)
            })
        };
        let mut result = run(&req)?;
        let client_id = ctx.header("x-client-id").and_then(valid_predict_client_id);
        if !st.is_admin_activity(user.as_ref(), client_id) {
            let _ = st.db.record_site_events(&[("predict_ranked".into(), 1)]);
        }
        if paid {
            return Ok(PyJson::ok(result));
        }
        let visible = if req.excluded_heroes.len() > FREE_RANK_HIDE_ALLOWANCE {
            let mut allowed = req.clone();
            allowed.excluded_heroes.truncate(FREE_RANK_HIDE_ALLOWANCE);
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

fn key_set(items: &[String]) -> BTreeSet<String> {
    items.iter().map(|s| canon_hero_key(s)).collect()
}

pub async fn predict(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<DraftStateRequest>,
) -> ApiResult<PyJson> {
    predict_draft(st, ctx, req, false).await
}

pub async fn predict_practice(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    ValidatedJson(req): ValidatedJson<DraftStateRequest>,
) -> ApiResult<PyJson> {
    predict_draft(st, ctx, req, true).await
}

/// One draft prediction with no quota or usage bookkeeping, for callers that checked access themselves (the Live
/// Room's private AI, which the room owner's plan covers).
pub(crate) fn predict_unmetered(
    st: &AppState,
    parsed: rov_core::predictor::types::DraftStateRequest,
) -> ApiResult<Value> {
    let cache_key = to_value(&parsed)?;
    st.predict_cache.get_or_compute(&cache_key, || {
        let mut answer = st.predictor.predict(&parsed).map_err(|e| ApiError::new(422, e.to_string()))?;
        if rov_core::matchup_reasons::needs_draft_explanations(&answer) {
            let matchups = st.matchups();
            rov_core::matchup_reasons::attach_draft_explanations(&mut answer, &matchups);
        }
        to_value(&answer)
    })
}

async fn predict_draft(st: Arc<AppState>, ctx: Ctx, mut req: DraftStateRequest, practice: bool) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let user = optional_user(st, &ctx)?;
        let prod = st.config.is_production();
        if prod {
            if !st.limiters.predict.check_and_record(&format!("pred:{}", ctx.client_ip(&st.config))) {
                return Err(ApiError::new(429, "Too many prediction requests, please slow down"));
            }
            let universal = key_set(&req.global_bans);
            let (blue, red) = (key_set(&req.blue_global_bans), key_set(&req.red_global_bans));
            let ally_side = req.side == "blue";
            let masked = if (req.mode == "ban") == ally_side { &red } else { &blue };
            let effective: BTreeSet<&String> = universal.iter().chain(masked.iter()).collect();
            if universal.len() > crate::schemas::common::MAX_UNIVERSAL_GLOBAL_BANS
                || blue.len() > crate::schemas::common::MAX_TEAM_GLOBAL_BANS
                || red.len() > crate::schemas::common::MAX_TEAM_GLOBAL_BANS
                || effective.len() > crate::schemas::common::MAX_EFFECTIVE_GLOBAL_BANS
            {
                return Err(ApiError::new(400, "Global Ban count exceeds single-series limit"));
            }
            if req.top_k > 50 {
                req.top_k = 50;
            }
        }
        let started = std::time::Instant::now();
        let active = !req.ally_bans.is_empty()
            || !req.enemy_bans.is_empty()
            || !req.ally_picks.is_empty()
            || !req.enemy_picks.is_empty();
        let parsed: rov_core::predictor::types::DraftStateRequest = req.into();
        let cache_key = to_value(&parsed)?;
        let compute = || {
            st.predict_cache.get_or_compute(&cache_key, || {
                let mut answer = st.predictor.predict(&parsed).map_err(|e| {
                    let detail =
                        if prod { "Invalid draft request or unknown hero name".to_string() } else { e.to_string() };
                    ApiError::new(422, detail)
                })?;
                if rov_core::matchup_reasons::needs_draft_explanations(&answer) {
                    let matchups = st.matchups();
                    rov_core::matchup_reasons::attach_draft_explanations(&mut answer, &matchups);
                }
                to_value(&answer)
            })
        };
        let client_id = ctx.header("x-client-id").and_then(valid_predict_client_id);
        let uid = user.as_ref().map(|u| u.id);
        let ip = ip_key(&ctx.client_ip(&st.config));
        let fallback_client = (uid.is_none() && client_id.is_none()).then(|| no_client_key(&ip));
        let quota_client = client_id.or(fallback_client.as_deref());
        let actor = match (uid, quota_client) {
            (Some(id), _) => format!("user:{id}"),
            (None, Some(cid)) => format!("client:{cid}"),
            (None, None) => unreachable!(),
        };
        let limited = rov_db::quotas_active(st.db.now()) && !paid_access(st, user.as_ref())?;
        let guest_ip = (limited && uid.is_none()).then_some(ip.as_str());
        let report_stats = active && !st.is_admin_activity(user.as_ref(), client_id);
        let record = active && (limited || report_stats);
        let ip_quota = || -> Option<PredictQuota> {
            let ip = guest_ip?;
            let (_, reset_at) = predict_daily_window(st.db.now());
            let used = st.predict_usage.ip_used(ip, reset_at);
            (used >= GUEST_IP_LIMIT).then_some(PredictQuota { used, limit: GUEST_IP_LIMIT, reset_at, scope: "day" })
        };
        let current_quota = || -> ApiResult<Option<PredictQuota>> {
            if !limited {
                return Ok(None);
            }
            if let Some(q) = ip_quota() {
                return Ok(Some(q));
            }
            Ok(Some(st.db.predict_quota(uid, quota_client, practice)?))
        };
        let mut result = st.predict_usage.with_board(
            (&actor, guest_ip),
            practice,
            &cache_key,
            |counted| {
                if record
                    && !counted
                    && let Some(q) = current_quota()?
                    && q.used >= q.limit
                {
                    validate_predict_names(st, &parsed, prod)?;
                    return Err(predict_quota_error(&q));
                }
                Ok(())
            },
            compute,
            |counted, mut answer| {
                let charge = record && !counted;
                let quota = if charge {
                    if let Some(q) = ip_quota() {
                        return Err(predict_quota_error(&q));
                    }
                    let elapsed_ms = st.config.fixed_predict_elapsed_ms.unwrap_or(started.elapsed().as_millis() as i64);
                    let mut quota = None;
                    if let Some((q, allowed)) = st.db.record_predict_telemetry_checked(
                        uid,
                        quota_client,
                        elapsed_ms,
                        practice,
                        limited,
                        report_stats,
                    )? {
                        if !allowed {
                            return Err(predict_quota_error(&q));
                        }
                        quota = Some(q);
                    }
                    if let Some(ip) = guest_ip {
                        let (_, reset_at) = predict_daily_window(st.db.now());
                        let used = st.predict_usage.count_ip(ip, reset_at);
                        if used >= GUEST_IP_LIMIT {
                            quota = Some(PredictQuota { used, limit: GUEST_IP_LIMIT, reset_at, scope: "day" });
                        }
                    }
                    quota
                } else {
                    current_quota()?
                };
                if let Some(q) = quota {
                    answer["quota"] = to_value(&q)?;
                }
                Ok((answer, charge))
            },
        )?;
        if prod {
            result["architecture"] = json!("RoV Draft AI");
        }
        Ok(PyJson::ok(result))
    })
    .await
}

fn predict_quota_error(quota: &PredictQuota) -> ApiError {
    let mut detail = json!({"used": quota.used, "limit": quota.limit,
        "scope": quota.scope, "reset_at": quota.reset_at});
    if quota.scope == "day" {
        detail["sign_in"] = json!(true);
    }
    ApiError::new(403, "predict_quota_exhausted").with_extra(detail)
}

fn validate_predict_names(
    st: &AppState,
    req: &rov_core::predictor::types::DraftStateRequest,
    prod: bool,
) -> ApiResult<()> {
    let predictor = &st.predictor;
    let invalid =
        |e: String| ApiError::new(422, if prod { "Invalid draft request or unknown hero name".into() } else { e });
    let ally = predictor.resolve_heroes(&req.ally_picks).map_err(|e| invalid(e.to_string()))?;
    let enemy = predictor.resolve_heroes(&req.enemy_picks).map_err(|e| invalid(e.to_string()))?;
    for names in [
        &req.ally_bans,
        &req.enemy_bans,
        &req.global_bans,
        &req.blue_global_bans,
        &req.red_global_bans,
        &req.series_winning_heroes,
    ] {
        predictor.resolve_heroes(names).map_err(|e| invalid(e.to_string()))?;
    }
    predictor.resolve_pick_lanes(&req.ally_pick_lanes, &ally).map_err(|e| invalid(e.to_string()))?;
    predictor.resolve_pick_lanes(&req.enemy_pick_lanes, &enemy).map_err(|e| invalid(e.to_string()))?;
    for names in req.ally_pool_lanes.values().chain(req.enemy_pool_lanes.values()) {
        predictor.resolve_heroes(names).map_err(|e| invalid(e.to_string()))?;
    }
    if req.pool_mode.as_deref() != Some("off") {
        let pool = if req.mode == "pick" { &req.ally_pool } else { &req.enemy_pool };
        predictor.resolve_heroes(pool).map_err(|e| invalid(e.to_string()))?;
    }
    Ok(())
}
