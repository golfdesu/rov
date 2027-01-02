//! Probability, retention and inference metrics for the owner analytics.

// Bounds are written as Python's max(lo, min(hi, x)), which never panics on NaN; clamp would.
#![allow(clippy::manual_clamp)]

use std::collections::HashMap;

use chrono::{NaiveDate, TimeZone};
use indexmap::IndexMap;
use rov_core::pyfloat::{py_round, py_sum};
use rusqlite::Connection;
use serde_json::{Map, Value, json};

use crate::analytics_stats::{
    DateSet, FORECAST_WINDOW_DAYS, beta_posterior, bg_nbd_p_alive, calibrate_btyd_params, compute_markov_retention,
    estimate_histogram_quantiles, gamma_poisson_forecast, gini_coefficient, iso, kaplan_meier_curve, normal_cdf,
    spearman_rho, two_prop_power_and_required_n, two_proportion_z_test, wilson_ci,
};
use crate::owner::{OwnerFilter, load_owner_filter};
use crate::util::{Obj, all_obj, get_i64, py_str};
use crate::{DbResult, UserDatabase, thailand_tz};

const USER_SQL: &str = "
        WITH visit_agg AS (
            SELECT user_id, COUNT(DISTINCT visit_date) AS active_days
            FROM daily_visits
            WHERE user_id IS NOT NULL
            GROUP BY user_id
        ),
        usage_agg AS (
            SELECT
                user_id,
                COALESCE(SUM(predict_count), 0) AS predict_calls,
                COALESCE(SUM(practice_complete_count), 0) AS practice_completed
            FROM user_usage_daily
            GROUP BY user_id
        )
        SELECT
            u.id,
            u.created_at,
            EXISTS(SELECT 1 FROM user_oauth_accounts oa WHERE oa.user_id = u.id) AS oauth_linked,
            COALESCE(va.active_days, 0) AS active_days,
            COALESCE(ua.predict_calls, 0) AS predict_calls,
            COALESCE(json_array_length(json_extract(ds.payload_json, '$.seriesGames')), 0) AS draft_games,
            COALESCE(json_array_length(json_extract(ph.payload_json, '$.entries')), 0)
                + COALESCE(ua.practice_completed, 0) AS practice_games,
            ps.choice AS survey_choice
        FROM users u
        LEFT JOIN visit_agg va ON va.user_id = u.id
        LEFT JOIN usage_agg ua ON ua.user_id = u.id
        LEFT JOIN user_draft_states ds ON ds.user_id = u.id
        LEFT JOIN user_practice_histories ph ON ph.user_id = u.id
        LEFT JOIN pricing_survey_responses ps ON ps.user_id = u.id
        WHERE u.id NOT IN (SELECT value FROM json_each(?))
        ";

/// One member's behaviour, for the willingness-to-pay signals.
struct Behaviour {
    active_days: i64,
    predict_calls: i64,
    draft_games: i64,
    practice_games: i64,
    tenure_days: i64,
    oauth_linked: i64,
    willing: Option<bool>,
}

type Spec = (&'static str, &'static str, fn(&Behaviour) -> i64, fn(&Behaviour) -> bool);

/// Spearman correlation and lift of each behaviour against stated willingness to pay.
fn behavioral_signals(records: &[Behaviour]) -> Value {
    let resp: Vec<&Behaviour> = records.iter().filter(|r| r.willing.is_some()).collect();
    if resp.is_empty() {
        return json!([]);
    }
    let ys: Vec<f64> = resp.iter().map(|r| if r.willing == Some(true) { 1.0 } else { 0.0 }).collect();
    let specs: [Spec; 6] = [
        ("active_days", "Active Days (>= 2d)", |r| r.active_days, |r| r.active_days >= 2),
        ("predict_calls", "AI Predict Calls (>= 5)", |r| r.predict_calls, |r| r.predict_calls >= 5),
        ("draft_games", "Saved Draft Games (>= 1)", |r| r.draft_games, |r| r.draft_games >= 1),
        ("practice_games", "Practice vs AI (>= 1)", |r| r.practice_games, |r| r.practice_games >= 1),
        ("oauth_linked", "OAuth Linked (Google/Discord)", |r| r.oauth_linked, |r| r.oauth_linked == 1),
        ("tenure_days", "Account Age (>= 1d)", |r| r.tenure_days, |r| r.tenure_days >= 1),
    ];
    let mut signals: Vec<Value> = specs
        .iter()
        .map(|(key, label, val, split)| {
            let xs: Vec<f64> = resp.iter().map(|r| val(r) as f64).collect();
            let sp = spearman_rho(&xs, &ys);
            let (hi, lo): (Vec<&&Behaviour>, Vec<&&Behaviour>) = resp.iter().partition(|r| split(r));
            let share = |g: &[&&Behaviour]| {
                if g.is_empty() {
                    0.0
                } else {
                    py_round(g.iter().filter(|r| r.willing == Some(true)).count() as f64 / g.len() as f64 * 100.0, 1)
                }
            };
            let (hi_pct, lo_pct) = (share(&hi), share(&lo));
            let lift =
                if !hi.is_empty() && !lo.is_empty() && lo_pct > 0.0 { py_round(hi_pct / lo_pct, 2) } else { 0.0 };
            json!({
                "key": key, "label": label, "rho": sp["rho"], "p_value": sp["p_value"],
                "high_n": hi.len(), "high_wtp_pct": hi_pct, "low_n": lo.len(), "low_wtp_pct": lo_pct, "lift": lift,
            })
        })
        .collect();
    // Stable sort by |rho| descending, as Python's sort(reverse=True) keeps ties in order.
    signals.sort_by(|a, b| {
        let f = |v: &Value| v["rho"].as_f64().unwrap_or(0.0).abs();
        f(b).total_cmp(&f(a))
    });
    Value::Array(signals)
}

fn seg(k: i64, n: i64) -> Value {
    let (emp, lo, hi) = wilson_ci(k, n);
    let (mean, sd) = beta_posterior(k, n, 1.0, 3.0);
    json!({"n": n, "willing": k, "empirical_pct": emp, "wilson_ci_95": [lo, hi],
           "bayes_posterior_pct": mean, "bayes_sd_pct": sd})
}

fn share_pct(a: i64, total: i64) -> f64 {
    if total > 0 { py_round(a as f64 / total as f64 * 100.0, 1) } else { 0.0 }
}

/// Every probabilistic, stochastic and statistical metric, excluding owner accounts/browsers via `owner`.
pub(crate) fn build_statistical_analytics(conn: &Connection, today_str: &str, owner: &OwnerFilter) -> DbResult<Obj> {
    let today = iso(today_str).unwrap_or_else(|| chrono::Local::now().date_naive());
    let o_uids = owner.user_ids_json.as_str();
    let o_cids = owner.client_ids_json.as_str();

    // 1. Per-client visits for retention, survival, P(alive) and member-vs-guest relative risk.
    let mut client_dates: IndexMap<String, DateSet> = IndexMap::new();
    let mut client_is_member: IndexMap<String, bool> = IndexMap::new();
    let mut user_visit_dates: HashMap<i64, DateSet> = HashMap::new();
    let mut daily_dau: IndexMap<String, i64> = IndexMap::new();
    for r in all_obj(
        conn,
        "SELECT client_id, visit_date, user_id, predict_count FROM daily_visits WHERE client_id IS NULL OR client_id NOT IN (SELECT value FROM json_each(?))",
        [o_cids],
    )? {
        let (cid, vd) = (py_str(&r["client_id"]), py_str(&r["visit_date"]));
        client_dates.entry(cid.clone()).or_default().insert(vd.clone());
        if let Some(uid) = r["user_id"].as_i64() {
            client_is_member.insert(cid, true);
            user_visit_dates.entry(uid).or_default().insert(vd.clone());
        } else {
            client_is_member.entry(cid).or_insert(false);
        }
        *daily_dau.entry(vd).or_default() += 1;
    }
    for r in all_obj(
        conn,
        "SELECT user_id, usage_date FROM user_usage_daily WHERE user_id NOT IN (SELECT value FROM json_each(?))",
        [o_uids],
    )? {
        user_visit_dates.entry(get_i64(&r, "user_id")).or_default().insert(py_str(&r["usage_date"]));
    }
    let markov = compute_markov_retention(&client_dates, today);

    let mem: Vec<&String> = client_is_member.iter().filter(|(_, m)| **m).map(|(c, _)| c).collect();
    let gst: Vec<&String> = client_is_member.iter().filter(|(_, m)| !**m).map(|(c, _)| c).collect();
    let returning = |cs: &[&String]| cs.iter().filter(|c| client_dates[**c].len() >= 2).count() as i64;
    let (k_mem, k_gst, n_mem, n_gst) = (returning(&mem), returning(&gst), mem.len() as i64, gst.len() as i64);
    let (mem_rate, mem_lo, mem_hi) = wilson_ci(k_mem, n_mem);
    let (gst_rate, gst_lo, gst_hi) = wilson_ci(k_gst, n_gst);
    let z_rr = two_proportion_z_test(k_mem, n_mem, k_gst, n_gst);
    let ratio = |k: i64, n: i64| k as f64 / n as f64;
    let (rr, rr_lo, rr_hi) = if k_mem > 0 && k_gst > 0 && n_mem > 0 && n_gst > 0 {
        let rr = ratio(k_mem, n_mem) / ratio(k_gst, n_gst);
        let se = ((1.0 / k_mem as f64 - 1.0 / n_mem as f64) + (1.0 / k_gst as f64 - 1.0 / n_gst as f64)).sqrt();
        (rr, (rr.ln() - 1.96 * se).exp(), (rr.ln() + 1.96 * se).exp())
    } else {
        let rr = if n_mem > 0 && k_gst > 0 && n_gst > 0 { ratio(k_mem, n_mem) / ratio(k_gst, n_gst) } else { 0.0 };
        (rr, rr, rr)
    };
    let member_vs_guest = json!({
        "member": {"n": n_mem, "returning": k_mem, "rate_pct": mem_rate, "ci_95": [mem_lo, mem_hi]},
        "guest": {"n": n_gst, "returning": k_gst, "rate_pct": gst_rate, "ci_95": [gst_lo, gst_hi]},
        "relative_risk": py_round(rr, 2), "rr_ci_95": [py_round(rr_lo, 2), py_round(rr_hi, 2)],
        "p_value": z_rr["p_value"], "significant_95": z_rr["significant_95"],
    });
    let km = json!({
        "overall": kaplan_meier_curve(client_dates.values(), today),
        "member": kaplan_meier_curve(mem.iter().map(|c| &client_dates[*c]), today),
        "guest": kaplan_meier_curve(gst.iter().map(|c| &client_dates[*c]), today),
    });

    let tr = &markov["transitions"];
    let f = |k: &str| tr[k].as_f64().unwrap_or(0.0);
    let p_ret_fallback = if tr["retained_sample"].as_i64().unwrap_or(0) >= 3 {
        f("retained_to_active_pct") / 100.0
    } else {
        f("new_to_active_pct") / 100.0
    };
    let btyd = calibrate_btyd_params(&client_dates, today, p_ret_fallback.max(0.05));
    let mut segs: IndexMap<&str, i64> = ["new_today", "active_core", "slipping", "dormant"].map(|k| (k, 0)).into();
    let (mut alive_sum, mut visits_7d) = (0.0_f64, 0.0_f64);
    let (mut mem_alive, mut gst_alive) = (Vec::new(), Vec::new());
    for (cid, days) in &client_dates {
        let (Some(fs), Some(ls)) = (days.first().and_then(|s| iso(s)), days.last().and_then(|s| iso(s))) else {
            continue;
        };
        let tenure = (today - fs).num_days().max(0);
        let t_x = (ls - fs).num_days().max(0);
        let x = days.len() as i64 - 1;
        let p_alive = bg_nbd_p_alive(x, t_x, tenure, &btyd);
        alive_sum += p_alive;
        let rate = (x as f64 + btyd.r_shape) / (tenure as f64 + btyd.alpha_scale);
        visits_7d += p_alive * rate * 7.0;
        if client_is_member.get(cid) == Some(&true) {
            mem_alive.push(p_alive);
        } else {
            gst_alive.push(p_alive);
        }
        let key = if tenure == 0 {
            "new_today"
        } else if p_alive >= 0.70 {
            "active_core"
        } else if p_alive >= 0.30 {
            "slipping"
        } else {
            "dormant"
        };
        segs[key] += 1;
    }
    let avg_pct =
        |v: &[f64]| if v.is_empty() { 0.0 } else { py_round(py_sum(v.iter().copied()) / v.len() as f64 * 100.0, 1) };
    let btyd_alive = json!({
        "total_clients": client_dates.len(), "expected_alive_clients": py_round(alive_sum, 1),
        "expected_7d_repeat_visits": py_round(visits_7d, 1),
        "member_avg_p_alive_pct": avg_pct(&mem_alive), "guest_avg_p_alive_pct": avg_pct(&gst_alive),
        "segments": segs, "params": btyd.rounded(),
    });

    // 2. Members: willingness to pay, behavioural signals and per-user P(alive).
    let user_rows = all_obj(conn, USER_SQL, [o_uids])?;
    let guest_survey = all_obj(
        conn,
        "
        SELECT
            COUNT(*) AS n,
            COALESCE(SUM(CASE WHEN choice = 'willing' THEN 1 ELSE 0 END), 0) AS k_will
        FROM pricing_survey_responses
        WHERE is_guest = 1 AND (client_id IS NULL OR client_id NOT IN (SELECT value FROM json_each(?)))
        ",
        [o_cids],
    )?
    .remove(0);
    let (mut eng_w, mut eng_n, mut cas_w, mut cas_n, mut mem_w, mut mem_n) = (0, 0, 0, 0, 0, 0);
    let (mut will_ret, mut will_tot, mut nowill_ret, mut nowill_tot) = (0, 0, 0, 0);
    let (mut sx, mut sy, mut games) = (Vec::new(), Vec::new(), Vec::new());
    let mut records: Vec<Behaviour> = Vec::new();
    let mut scores = Map::new();
    let tz = thailand_tz();
    for r in &user_rows {
        let uid = get_i64(r, "id");
        let active_days = get_i64(r, "active_days");
        let predict_calls = get_i64(r, "predict_calls");
        let draft_games = get_i64(r, "draft_games");
        let practice_games = get_i64(r, "practice_games");
        let total_games = draft_games + practice_games;
        let oauth_linked = i64::from(get_i64(r, "oauth_linked") > 0);
        let created: NaiveDate = tz.timestamp_opt(get_i64(r, "created_at"), 0).unwrap().date_naive();
        let tenure_days = (today - created).num_days().max(0);
        games.push(total_games as f64);
        let fallback = (tenure_days, 0, (active_days - 1).max(0));
        let (u_tenure, u_tx, u_x) = match user_visit_dates.get(&uid) {
            Some(d) if !d.is_empty() => match (d.first().and_then(|s| iso(s)), d.last().and_then(|s| iso(s))) {
                (Some(first), Some(last)) => {
                    (tenure_days.max((today - first).num_days()), (last - first).num_days().max(0), d.len() as i64 - 1)
                }
                _ => fallback,
            },
            _ => fallback,
        };
        let p_alive = bg_nbd_p_alive(u_x, u_tx, u_tenure, &btyd);
        let tier = if u_tenure == 0 && u_x == 0 {
            "New"
        } else if p_alive >= 0.70 {
            "Core"
        } else if p_alive >= 0.30 {
            "At-Risk"
        } else {
            "Dormant"
        };
        let raw = (20.0 * (active_days as f64).ln_1p()).min(40.0)
            + (14.0 * (total_games as f64).ln_1p()).min(30.0)
            + (7.0 * (predict_calls as f64).ln_1p()).min(25.0)
            + oauth_linked as f64 * 5.0;
        let behavior_score = (raw.round_ties_even() as i64).min(100);
        scores.insert(
            uid.to_string(),
            json!({"p_alive_pct": py_round(p_alive * 100.0, 1), "btyd_tier": tier, "behavior_score": behavior_score}),
        );
        let engaged = active_days >= 2 || total_games >= 1 || predict_calls >= 10;
        let choice = r["survey_choice"].as_str();
        let willing = matches!(choice, Some("willing" | "not_willing")).then(|| choice == Some("willing"));
        if let Some(will) = willing {
            mem_n += 1;
            if will {
                mem_w += 1;
                will_tot += 1;
                will_ret += i64::from(engaged);
            } else {
                nowill_tot += 1;
                nowill_ret += i64::from(engaged);
            }
            if engaged {
                eng_n += 1;
                eng_w += i64::from(will);
            } else {
                cas_n += 1;
                cas_w += i64::from(will);
            }
            sx.push(active_days as f64 * 3.0 + total_games as f64 * 2.0 + predict_calls.min(50) as f64 * 0.2);
            sy.push(if will { 1.0 } else { 0.0 });
        }
        records.push(Behaviour {
            active_days,
            predict_calls,
            draft_games,
            practice_games,
            tenure_days,
            oauth_linked,
            willing,
        });
    }
    let (gst_n, gst_w) = (get_i64(&guest_survey, "n"), get_i64(&guest_survey, "k_will"));
    let mut engaged_rate = json!({
        "willing_engaged_pct": share_pct(will_ret, will_tot),
        "not_willing_engaged_pct": share_pct(nowill_ret, nowill_tot),
    });
    if let (Some(m), Value::Object(z)) =
        (engaged_rate.as_object_mut(), two_proportion_z_test(will_ret, will_tot, nowill_ret, nowill_tot))
    {
        m.extend(z);
    }
    let bayesian_wtp = json!({
        "prior": "Beta(1, 3) (25% baseline)",
        "engaged": seg(eng_w, eng_n), "casual": seg(cas_w, cas_n), "all_members": seg(mem_w, mem_n),
        "guests": seg(gst_w, gst_n),
        "engaged_vs_casual_test": two_proportion_z_test(eng_w, eng_n, cas_w, cas_n),
        "willing_vs_not_willing_engaged_rate": engaged_rate,
        "spearman_engagement_vs_wtp": spearman_rho(&sx, &sy),
    });

    // 3. Usage dispersion, Gini and top-share concentration.
    let n_u = games.len();
    let (mut mean_g, mut var_g, mut dispersion, mut top10, mut top20, mut active_players) =
        (0.0, 0.0, 0.0, 0.0, 0.0, 0);
    if n_u > 0 {
        mean_g = py_sum(games.iter().copied()) / n_u as f64;
        if n_u > 1 {
            var_g = py_sum(games.iter().map(|v| (v - mean_g).powi(2))) / (n_u - 1) as f64;
        }
        dispersion = if mean_g > 0.0 { var_g / mean_g } else { 0.0 };
        let mut desc = games.clone();
        desc.sort_by(|a, b| b.total_cmp(a));
        let total = py_sum(desc.iter().copied());
        let top = |frac: f64| {
            let k = ((n_u as f64 * frac).ceil() as usize).max(1);
            if total > 0.0 { py_sum(desc.iter().take(k).copied()) / total * 100.0 } else { 0.0 }
        };
        (top10, top20) = (top(0.10), top(0.20));
        active_players = games.iter().filter(|v| **v > 0.0).count();
    }
    let usage_distribution = json!({
        "total_users": n_u, "users_with_saved_games": active_players,
        "mean_games_per_user": py_round(mean_g, 2), "variance_games": py_round(var_g, 2),
        "dispersion_index": py_round(dispersion, 2),
        "process_regime": if dispersion > 1.5 { "Overdispersed (Negative Binomial / Power-Law)" } else { "Poisson-like" },
        "gini_coefficient": gini_coefficient(&games),
        "top_10pct_share_pct": py_round(top10, 1), "top_20pct_share_pct": py_round(top20, 1),
    });

    // 4. Daily events: load forecast, AI trust, latency and feature usage.
    let mut totals: HashMap<String, i64> = HashMap::new();
    let mut daily_predict: IndexMap<String, i64> = IndexMap::new();
    for r in all_obj(conn, "SELECT event_date, metric_key, count FROM site_events_daily", [])? {
        let (mk, cnt) = (py_str(&r["metric_key"]), get_i64(&r, "count"));
        *totals.entry(mk.clone()).or_default() += cnt;
        if mk == "predict_member" || mk == "predict_guest" {
            *daily_predict.entry(py_str(&r["event_date"])).or_default() += cnt;
        }
    }
    let completed = |m: &IndexMap<String, i64>| {
        let mut sorted: Vec<(&String, &i64)> = m.iter().collect();
        sorted.sort_by(|a, b| a.0.cmp(b.0));
        let past: Vec<i64> = sorted.into_iter().filter(|(d, _)| d.as_str() < today_str).map(|(_, c)| *c).collect();
        if past.is_empty() { m.values().copied().collect() } else { past }
    };
    let last_window = |v: &[i64]| v[v.len().saturating_sub(FORECAST_WINDOW_DAYS)..].to_vec();
    let (dau_vals, pred_vals) = (completed(&daily_dau), completed(&daily_predict));
    let load_forecast = json!({
        "dau_next_day": gamma_poisson_forecast(&last_window(&dau_vals)),
        "predicts_next_day": if pred_vals.is_empty() { Value::Null } else { gamma_poisson_forecast(&last_window(&pred_vals)) },
    });
    let t = |k: &str| totals.get(k).copied().unwrap_or(0);
    let (t1, t2_5, t6_10, off) =
        (t("ai_adopt_top1"), t("ai_adopt_top2_5"), t("ai_adopt_top6_10"), t("ai_adopt_offmeta"));
    let n_picks = t1 + t2_5 + t6_10 + off;
    let (top5_cnt, p0) = (t1 + t2_5, 5.0 / 130.0);
    let top10_cnt = top5_cnt + t6_10;
    let (z_top5, p_top5) = if n_picks > 0 {
        let se = (p0 * (1.0 - p0) / n_picks as f64).sqrt();
        let z = if se > 0.0 { (top5_cnt as f64 / n_picks as f64 - p0) / se } else { 0.0 };
        (z, (2.0 * (1.0 - normal_cdf(z.abs()))).min(1.0).max(0.0))
    } else {
        (0.0, 1.0)
    };
    let (top5_rate, top5_lo, top5_hi) = wilson_ci(top5_cnt, n_picks);
    let (top5_bayes, _) = beta_posterior(top5_cnt, n_picks, 1.0, 1.0);
    let ai_trust = json!({
        "total_logged_picks": n_picks, "top1_count": t1, "top2_5_count": t2_5, "top6_10_count": t6_10,
        "offmeta_count": off, "top1_pct": share_pct(t1, n_picks), "top5_pct": top5_rate,
        "top5_wilson_ci_95": [top5_lo, top5_hi], "top5_bayes_posterior_pct": top5_bayes,
        "top10_pct": share_pct(top10_cnt, n_picks), "random_top5_baseline_pct": py_round(p0 * 100.0, 2),
        "binomial_z_vs_random": py_round(z_top5, 2), "p_value": py_round(p_top5, 4),
    });
    let (lat_count, lat_sum) = (t("predict_lat_count"), t("predict_lat_sum_ms"));
    let (p50, p95) = estimate_histogram_quantiles(&totals);
    let latency = json!({
        "total_requests": lat_count,
        "mean_ms": if lat_count > 0 { py_round(lat_sum as f64 / lat_count as f64, 1) } else { 0.0 },
        "p50_ms": p50, "p95_ms": p95,
        "buckets": {"lt_25ms": t("lat_lt_25ms"), "ms_25_100": t("lat_25_100ms"),
                    "ms_100_500": t("lat_100_500ms"), "gt_500ms": t("lat_gt_500ms")},
    });
    let (pred_mem, pred_gst) = (t("predict_member"), t("predict_guest"));
    let pred_tot = pred_mem + pred_gst;
    let guest_vs_member = json!({
        "member": pred_mem, "guest": pred_gst, "total": pred_tot,
        "member_share_pct": share_pct(pred_mem, pred_tot), "guest_share_pct": share_pct(pred_gst, pred_tot),
    });
    let keyed = |prefix: &str, keys: &[&str]| -> Map<String, Value> {
        keys.iter().map(|k| (k.to_string(), json!(t(&format!("{prefix}{k}"))))).collect()
    };
    let tools: Map<String, Value> = [
        ("timer_start", "feat_timer_start"),
        ("pick_lane", "feat_pick_lane"),
        ("replace_hero", "feat_replace_hero"),
        ("practice_hints_off", "feat_practice_hints_off"),
        ("scouting_pdf", "feat_scouting_pdf"),
        ("scouting_report", "feat_scouting_report"),
        ("opponent_prep", "feat_opponent_prep"),
        ("hero_pools", "feat_hero_pools"),
        ("global_ban", "feat_global_ban"),
        ("practice_history", "feat_practice_history"),
        ("practice_review", "feat_practice_review"),
        ("game_plan", "feat_game_plan"),
        ("replay_open", "feat_replay_open"),
        ("replay_review_ai", "feat_replay_review_ai"),
        ("room_created", "room_created"),
        ("room_game_completed", "room_game_completed"),
        ("room_ai_predict", "room_ai_predict"),
        ("predict_ranked", "predict_ranked"),
        ("tier_custom", "feat_tier_custom"),
        ("meta_explorer", "feat_meta_explorer"),
        ("tier_list_save", "feat_tier_list_save"),
        ("history_export", "feat_history_export"),
        ("history_import", "feat_history_import"),
        ("appearance_save", "feat_appearance_save"),
        ("game_plan_vote_up", "game_plan_vote_up"),
        ("game_plan_vote_down", "game_plan_vote_down"),
        ("draft_save_limit_blocked", "draft_save_limit_blocked"),
        ("plans_cta_shown", "plans_cta_shown"),
        ("plans_cta_clicked", "plans_cta_clicked"),
        ("rank_upgrade_toast_shown", "rank_upgrade_toast_shown"),
        ("rank_upgrade_cta_clicked", "rank_upgrade_cta_clicked"),
        ("rank_engaged", "rank_engaged"),
        ("rank_inspect_opened", "rank_inspect_opened"),
        ("rank_results_failed", "rank_results_failed"),
        ("feat_share_card", "feat_share_card"),
        ("feat_share_scrim_card", "feat_share_scrim_card"),
        ("ui_error_boundary", "ui_error_boundary"),
        ("client_runtime_error", "client_runtime_error"),
    ]
    .into_iter()
    .map(|(out_key, metric_key)| (out_key.to_string(), json!(t(metric_key))))
    .collect();
    let feature_usage = json!({
        "draft_started": t("draft_started"), "draft_completed_18": t("draft_completed_18"),
        "practice_started": t("practice_started"), "practice_completed_18": t("practice_completed_18"),
        "devices": {"mobile": t("device_mobile"), "desktop": t("device_desktop")},
        "tabs": {
            "practice": t("tab_practice"), "rank": t("tab_rank"), "room": t("tab_room"), "tier": t("tab_tier"),
            "analytics": t("tab_analytics"), "plans": t("tab_plans"), "profile": t("tab_profile"),
        },
        "funnel": {"auth_skip_guest": t("auth_skip_guest")},
        "leagues": keyed("league_", &rov_core::draft_room::ROOM_LEAGUES),
        "practice_modes": keyed("mode_", &["bo1", "bo3", "bo5", "bo7"]),
        "tools": tools,
    });
    let guardrails = json!({
        "member_vs_guest_retention": two_prop_power_and_required_n(k_mem, n_mem, k_gst, n_gst, 0.10),
        "wtp_engaged_vs_casual": two_prop_power_and_required_n(eng_w, eng_n, cas_w, cas_n, 0.10),
        "latency_sla": {
            "target_p95_ms": 500.0, "observed_p95_ms": p95,
            "status": if lat_count == 0 { "no_data" } else if p95 <= 500.0 { "pass" } else { "warn" },
        },
    });
    let out = json!({
        "markov_retention": markov, "kaplan_meier_survival": km, "btyd_alive": btyd_alive,
        "bayesian_wtp": bayesian_wtp, "member_vs_guest_retention": member_vs_guest,
        "usage_distribution": usage_distribution, "load_forecast": load_forecast, "ai_trust": ai_trust,
        "latency": latency, "guest_vs_member_predicts": guest_vs_member, "feature_usage": feature_usage,
        "behavioral_signals": behavioral_signals(&records), "experiment_guardrails": guardrails,
        "user_btyd_scores": scores,
    });
    Ok(out.as_object().cloned().unwrap_or_default())
}

impl UserDatabase {
    /// Probability, retention and inference analytics for the owner dashboard, without owner activity.
    pub fn get_admin_statistical_analytics(&self, admin_usernames: &[&str]) -> DbResult<Obj> {
        self.ensure_schema()?;
        let now_dt = thailand_tz().timestamp_opt(self.now(), 0).unwrap();
        let today = now_dt.format("%Y-%m-%d").to_string();
        let mut report = self.read(|conn| {
            let owner = load_owner_filter(conn, admin_usernames.iter().copied())?;
            build_statistical_analytics(conn, &today, &owner)
        })?;
        report.insert("generated_at_th".into(), now_dt.format("%Y-%m-%d %H:%M:%S").to_string().into());
        Ok(report)
    }
}
