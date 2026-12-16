//! Statistical methods used by the owner analytics (port of `analytics_stats.py`): intervals, tests,
//! retention, survival and forecasts. Values are rounded exactly as the Python does.

// Bounds are written as Python's max(lo, min(hi, x)), which never panics on NaN; clamp would.
#![allow(clippy::manual_clamp)]

use std::collections::{BTreeSet, HashMap};

use chrono::NaiveDate;
use indexmap::IndexMap;
use rov_core::pyfloat::{py_round, py_sum};
use serde_json::{Value, json};

pub(crate) const Z95: f64 = 1.959963984540054;
/// Visits fell sharply after launch, so an average over all days forecasts far too many.
pub(crate) const FORECAST_WINDOW_DAYS: usize = 7;

/// Visit dates per client (a Python ``set[str]``; only min, max and size are read, so order is irrelevant).
pub(crate) type DateSet = BTreeSet<String>;

pub(crate) fn iso(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok().filter(|d| d.format("%Y-%m-%d").to_string() == s)
}

pub(crate) fn normal_cdf(z: f64) -> f64 {
    0.5 * (1.0 + libm::erf(z / 2.0_f64.sqrt()))
}

fn clamp01(x: f64) -> f64 {
    x.min(1.0).max(0.0)
}

/// Rate and Wilson score interval, all in percent rounded to 0.1.
pub(crate) fn wilson_ci(k: i64, n: i64) -> (f64, f64, f64) {
    if n <= 0 {
        return (0.0, 0.0, 0.0);
    }
    let (nf, z) = (n as f64, Z95);
    let p = k as f64 / nf;
    let z2 = z * z;
    let denom = 1.0 + z2 / nf;
    let center = (p + z2 / (2.0 * nf)) / denom;
    let half = (z * ((p * (1.0 - p) + z2 / (4.0 * nf)) / nf).sqrt()) / denom;
    let lo = (center - half).max(0.0) * 100.0;
    let hi = (center + half).min(1.0) * 100.0;
    (py_round(p * 100.0, 1), py_round(lo, 1), py_round(hi, 1))
}

/// Conjugate Beta-Binomial posterior mean and SD in percent.
pub(crate) fn beta_posterior(k: i64, n: i64, alpha0: f64, beta0: f64) -> (f64, f64) {
    let a = alpha0 + k.max(0) as f64;
    let b = beta0 + (n - k).max(0) as f64;
    let total = a + b;
    let sd = ((a * b) / (total * total * (total + 1.0))).sqrt();
    (py_round(a / total * 100.0, 1), py_round(sd * 100.0, 1))
}

/// Two-sided pooled Z-test of k1/n1 against k2/n2.
pub(crate) fn two_proportion_z_test(k1: i64, n1: i64, k2: i64, n2: i64) -> Value {
    if n1 <= 0 || n2 <= 0 {
        return json!({"diff_pct": 0.0, "z_stat": 0.0, "p_value": 1.0, "significant_95": false});
    }
    let (p1, p2) = (k1 as f64 / n1 as f64, k2 as f64 / n2 as f64);
    let p_pool = (k1 + k2) as f64 / (n1 + n2) as f64;
    let se = (p_pool * (1.0 - p_pool) * (1.0 / n1 as f64 + 1.0 / n2 as f64)).max(0.0).sqrt();
    if se <= 1e-12 {
        return json!({"diff_pct": py_round((p1 - p2) * 100.0, 1), "z_stat": 0.0, "p_value": 1.0, "significant_95": false});
    }
    let z = (p1 - p2) / se;
    let p_val = clamp01(2.0 * (1.0 - normal_cdf(z.abs())));
    json!({
        "diff_pct": py_round((p1 - p2) * 100.0, 1),
        "z_stat": py_round(z, 2),
        "p_value": py_round(p_val, 4),
        "significant_95": p_val < 0.05,
    })
}

/// Achieved power and the sample needed per arm for a 10-point effect.
pub(crate) fn two_prop_power_and_required_n(k1: i64, n1: i64, k2: i64, n2: i64, mde: f64) -> Value {
    let z_alpha = Z95;
    let z_beta_target = 0.8416212335729143;
    if n1 <= 0 || n2 <= 0 {
        return json!({
            "achieved_power_pct": 0.0, "required_n_per_arm_mde10": 384, "min_arm_n": n1.min(n2),
            "status": "underpowered_do_not_peek",
        });
    }
    let p1 = (k1 as f64 / n1 as f64).min(1.0 - 1e-4).max(1e-4);
    let p2 = (k2 as f64 / n2 as f64).min(1.0 - 1e-4).max(1e-4);
    let p_bar = 0.5 * (p1 + p2);
    let se_diff = (p1 * (1.0 - p1) / n1 as f64 + p2 * (1.0 - p2) / n2 as f64).sqrt();
    let delta_obs = (p1 - p2).abs();
    let z_power = if se_diff > 1e-12 { delta_obs / se_diff - z_alpha } else { -z_alpha };
    let power_pct = py_round(clamp01(normal_cdf(z_power)) * 100.0, 1);
    let se_mde = (2.0 * p_bar * (1.0 - p_bar)).sqrt();
    let se_alt = (p1 * (1.0 - p1) + p2 * (1.0 - p2)).sqrt();
    let n_req = ((z_alpha * se_mde + z_beta_target * se_alt) / mde.max(0.01)).powi(2).ceil() as i64;
    let z_test = two_proportion_z_test(k1, n1, k2, n2);
    let status = if z_test["significant_95"] == Value::Bool(true) {
        if power_pct >= 80.0 { "reliable_significant" } else { "significant_moderate_power" }
    } else if n1.min(n2) < n_req || power_pct < 80.0 {
        "underpowered_do_not_peek"
    } else {
        "no_material_effect"
    };
    json!({
        "achieved_power_pct": power_pct, "required_n_per_arm_mde10": n_req, "min_arm_n": n1.min(n2),
        "p_value": z_test["p_value"], "status": status,
    })
}

fn average_ranks(values: &[f64]) -> Vec<f64> {
    let n = values.len();
    let mut indexed: Vec<(usize, f64)> = values.iter().copied().enumerate().collect();
    indexed.sort_by(|a, b| a.1.total_cmp(&b.1));
    let mut ranks = vec![0.0; n];
    let mut i = 0;
    while i < n {
        let mut j = i;
        while j + 1 < n && indexed[j + 1].1 == indexed[i].1 {
            j += 1;
        }
        let avg = (i + j) as f64 / 2.0 + 1.0;
        for item in &indexed[i..=j] {
            ranks[item.0] = avg;
        }
        i = j + 1;
    }
    ranks
}

/// Spearman rank correlation with a Fisher-z p-value.
pub(crate) fn spearman_rho(xs: &[f64], ys: &[f64]) -> Value {
    let n = xs.len();
    if n < 3 || ys.len() != n {
        return json!({"n": n, "rho": 0.0, "p_value": 1.0});
    }
    let (rx, ry) = (average_ranks(xs), average_ranks(ys));
    let mx = py_sum(rx.iter().copied()) / n as f64;
    let my = py_sum(ry.iter().copied()) / n as f64;
    let num = py_sum(rx.iter().zip(&ry).map(|(a, b)| (a - mx) * (b - my)));
    let dx = py_sum(rx.iter().map(|a| (a - mx).powi(2))).sqrt();
    let dy = py_sum(ry.iter().map(|b| (b - my).powi(2))).sqrt();
    if dx <= 1e-12 || dy <= 1e-12 {
        return json!({"n": n, "rho": 0.0, "p_value": 1.0});
    }
    let rho = (num / (dx * dy)).min(1.0).max(-1.0);
    let p_val = if rho.abs() >= 1.0 - 1e-9 {
        0.0
    } else {
        let z = libm::atanh(rho) * ((n.max(4) - 3) as f64).sqrt();
        clamp01(2.0 * (1.0 - normal_cdf(z.abs())))
    };
    json!({"n": n, "rho": py_round(rho, 3), "p_value": py_round(p_val, 4)})
}

pub(crate) fn gini_coefficient(values: &[f64]) -> f64 {
    let n = values.len();
    if n <= 1 {
        return 0.0;
    }
    let mut vals: Vec<f64> = values.iter().map(|v| v.max(0.0)).collect();
    vals.sort_by(f64::total_cmp);
    let total = py_sum(vals.iter().copied());
    if total <= 0.0 {
        return 0.0;
    }
    let weighted = py_sum(vals.iter().enumerate().map(|(i, v)| (i + 1) as f64 * v));
    let nf = n as f64;
    py_round(clamp01((2.0 * weighted) / (nf * total) - (nf + 1.0) / nf), 3)
}

/// p50 and p95 in ms by linear interpolation over the latency buckets.
pub(crate) fn estimate_histogram_quantiles(totals: &HashMap<String, i64>) -> (f64, f64) {
    const BOUNDS: [(&str, f64, f64); 4] = [
        ("lat_lt_25ms", 0.0, 25.0),
        ("lat_25_100ms", 25.0, 100.0),
        ("lat_100_500ms", 100.0, 500.0),
        ("lat_gt_500ms", 500.0, 1500.0),
    ];
    let get = |k: &str| totals.get(k).copied().unwrap_or(0).max(0);
    let total: i64 = BOUNDS.iter().map(|(k, _, _)| get(k)).sum();
    if total <= 0 {
        return (0.0, 0.0);
    }
    let q = |frac: f64| {
        let target = frac * total as f64;
        let mut cum = 0.0;
        for (k, lo, hi) in BOUNDS {
            let cnt = get(k) as f64;
            if cum + cnt >= target && cnt > 0.0 {
                return py_round(lo + (target - cum) / cnt * (hi - lo), 1);
            }
            cum += cnt;
        }
        1500.0
    };
    (q(0.50), q(0.95))
}

fn pct(num: i64, den: i64) -> f64 {
    if den > 0 { num as f64 / den as f64 } else { 0.0 }
}

/// Discrete-time Markov chain of New, Active and Dormant days, its steady state and a 14-day expectation.
pub(crate) fn compute_markov_retention(client_dates: &IndexMap<String, DateSet>, today: NaiveDate) -> Value {
    let first_seen: IndexMap<&String, &String> =
        client_dates.iter().filter_map(|(c, d)| d.first().map(|f| (c, f))).collect();
    let min_dt = first_seen.values().min().and_then(|s| iso(s)).unwrap_or(today);
    let span_days = (today - min_dt).num_days().max(0);
    let (mut new_stay, mut new_leave, mut ret_stay, mut ret_leave) = (0i64, 0i64, 0i64, 0i64);
    let (mut dorm_res, mut dorm_stay) = (0i64, 0i64);
    let mut parsed: Vec<(i64, i64)> = Vec::new();
    for (cid, days) in client_dates {
        if days.is_empty() {
            continue;
        }
        let Some(fs) = iso(first_seen[cid]) else { continue };
        let age = (today - fs).num_days().max(0);
        let offsets: std::collections::HashSet<i64> =
            days.iter().filter_map(|d| iso(d)).map(|d| (d - fs).num_days()).collect();
        let Some(max_off) = offsets.iter().max().copied() else { continue };
        parsed.push((age, max_off));
        if age <= 0 {
            continue;
        }
        if offsets.contains(&1) {
            new_stay += 1;
        } else {
            new_leave += 1;
        }
        if age >= 2 {
            let mut n_ret_c = 0;
            for &o in &offsets {
                if 1 <= o && o < age {
                    n_ret_c += 1;
                    if offsets.contains(&(o + 1)) {
                        ret_stay += 1;
                    } else {
                        ret_leave += 1;
                    }
                }
            }
            let n_res_c = offsets.iter().filter(|&&o| 2 <= o && o <= age && !offsets.contains(&(o - 1))).count() as i64;
            dorm_res += n_res_c;
            dorm_stay += (age - 1) - n_ret_c - n_res_c;
        }
    }
    let (n_new, n_ret, n_dorm) = (new_stay + new_leave, ret_stay + ret_leave, dorm_res + dorm_stay);
    let (p_new, p_ret, p_dorm) = (pct(new_stay, n_new), pct(ret_stay, n_ret), pct(dorm_res, n_dorm));
    let eff = if n_ret >= 3 { p_ret } else { p_new };
    let denom_churn = (1.0 - eff.min(0.95)).max(0.05);
    let streak = py_round(1.0 + p_new / denom_churn, 2);
    let half_life = (0.0 < eff && eff < 1.0).then(|| py_round(0.5_f64.ln() / eff.ln(), 2));
    let churn = (1.0 - eff).max(0.0);
    let denom_ss = churn + p_dorm;
    let pi_active = if denom_ss > 1e-9 { p_dorm / denom_ss } else { 0.0 };
    let mut exp14 = 1.0;
    if n_new > 0 {
        let mut p_act = p_new;
        exp14 += p_act;
        for _ in 2..14 {
            p_act = p_act * eff + (1.0 - p_act) * p_dorm;
            exp14 += p_act;
        }
    }
    let row = |name: &str, n: i64, p: f64| {
        json!({
            "from_state": name, "sample": n, "to_new_pct": 0.0, "to_active_pct": py_round(p * 100.0, 1),
            "to_dormant_pct": if n > 0 { py_round((1.0 - p) * 100.0, 1) } else { 0.0 },
        })
    };
    let survival: Vec<Value> = (0..=span_days.min(7))
        .map(|k| {
            let eligible: Vec<&(i64, i64)> = parsed.iter().filter(|(age, _)| *age >= k).collect();
            let survived = eligible.iter().filter(|(_, m)| k == 0 || *m >= k).count() as i64;
            let n = eligible.len() as i64;
            json!({"day": k, "eligible": n, "survived": survived,
                   "pct": if n > 0 { py_round(survived as f64 / n as f64 * 100.0, 1) } else { 0.0 }})
        })
        .collect();
    json!({
        "transitions": {
            "new_to_active_pct": py_round(p_new * 100.0, 1), "new_sample": n_new,
            "retained_to_active_pct": py_round(p_ret * 100.0, 1), "retained_sample": n_ret,
            "dormant_to_resurrect_pct": py_round(p_dorm * 100.0, 1), "dormant_sample": n_dorm,
        },
        "matrix_3x3": [row("New (D0)", n_new, p_new), row("Active (D1+)", n_ret, p_ret), row("Dormant", n_dorm, p_dorm)],
        "steady_state_active_pct": py_round(pi_active * 100.0, 1),
        "steady_state_dormant_pct": py_round((1.0 - pi_active) * 100.0, 1),
        "expected_active_days_14d": py_round(exp14, 2),
        "expected_active_streak_days": streak,
        "retention_half_life_days": half_life,
        "survival_curve": survival,
    })
}

/// Kaplan-Meier return survival with a Greenwood 95% interval, up to day 14.
pub(crate) fn kaplan_meier_curve<'a>(dates: impl Iterator<Item = &'a DateSet>, today: NaiveDate) -> Value {
    let mut obs: Vec<(i64, bool)> = Vec::new();
    for days in dates {
        let (Some(first), Some(last)) = (days.first().and_then(|s| iso(s)), days.last().and_then(|s| iso(s))) else {
            continue;
        };
        let tenure = (today - first).num_days().max(0);
        let last_offset = (last - first).num_days().max(0);
        // Silent for at most one day is still under observation (censored).
        if (today - last).num_days().max(0) >= 2 {
            obs.push((last_offset + 1, true));
        } else {
            obs.push((tenure + 1, false));
        }
    }
    let Some(max_obs) = obs.iter().map(|(t, _)| *t).max() else { return json!([]) };
    let horizon = max_obs.max(0).min(14);
    let (mut s_t, mut greenwood) = (1.0_f64, 0.0_f64);
    let mut curve = Vec::new();
    for k in 0..=horizon {
        let at_risk = obs.iter().filter(|(t, _)| *t >= k).count() as i64;
        let events = obs.iter().filter(|(t, e)| *e && *t == k).count() as i64;
        if at_risk <= 0 {
            break;
        }
        if events > 0 {
            s_t *= 1.0 - (events as f64 / at_risk as f64);
            if at_risk > events {
                greenwood += events as f64 / (at_risk * (at_risk - events)) as f64;
            }
        }
        let se = if greenwood > 0.0 { s_t * greenwood.sqrt() } else { 0.0 };
        let lo = (s_t - Z95 * se).max(0.0) * 100.0;
        let hi = (s_t + Z95 * se).min(1.0) * 100.0;
        curve.push(json!({
            "day": k, "at_risk": at_risk, "events": events, "survival_pct": py_round(s_t * 100.0, 1),
            "ci_low": py_round(lo, 1), "ci_high": py_round(hi, 1),
        }));
    }
    Value::Array(curve)
}

/// BG/NBD-style parameters by method of moments.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Btyd {
    pub r_shape: f64,
    pub alpha_scale: f64,
    pub a_bg: f64,
    pub b_bg: f64,
}

impl Btyd {
    pub(crate) fn rounded(&self) -> Value {
        json!({"r_shape": py_round(self.r_shape, 3), "alpha_scale": py_round(self.alpha_scale, 3),
               "a_bg": py_round(self.a_bg, 3), "b_bg": py_round(self.b_bg, 3)})
    }
}

pub(crate) fn calibrate_btyd_params(
    client_dates: &IndexMap<String, DateSet>,
    today: NaiveDate,
    p_ret_fallback: f64,
) -> Btyd {
    let rates: Vec<f64> = client_dates
        .values()
        .filter_map(|days| {
            let tenure = (today - iso(days.first()?)?).num_days();
            (tenure >= 1).then(|| (days.len().max(1) - 1) as f64 / tenure as f64)
        })
        .collect();
    let mean = if rates.is_empty() { 0.15 } else { py_sum(rates.iter().copied()) / rates.len() as f64 };
    let var = if rates.len() > 1 {
        py_sum(rates.iter().map(|r| (r - mean).powi(2))) / (rates.len() - 1) as f64
    } else {
        0.05
    };
    let r_shape =
        if mean > 1e-4 && var > mean * 1e-2 { ((mean * mean) / var.max(1e-4)).min(1.5).max(0.35) } else { 0.65 };
    let alpha_scale = (r_shape / mean.max(0.08)).min(14.0).max(0.75);
    let churn = (1.0 - p_ret_fallback).min(0.92).max(0.15);
    Btyd { r_shape, alpha_scale, a_bg: 1.0, b_bg: ((1.0 - churn) / churn).max(0.25) }
}

/// P(alive | x repeat visits, last at t_x, tenure T).
pub(crate) fn bg_nbd_p_alive(x: i64, t_x: i64, tenure: i64, p: &Btyd) -> f64 {
    if tenure <= 0 {
        return 1.0;
    }
    if x <= 0 {
        let ratio_zero = (p.alpha_scale / (p.alpha_scale + tenure as f64)).powf(p.r_shape);
        let base = 1.0 / (1.0 + p.a_bg / p.b_bg);
        return (ratio_zero * base).min(0.99).max(0.01);
    }
    let ratio = (p.alpha_scale + tenure as f64) / (p.alpha_scale + t_x.max(0) as f64);
    let exponent = (p.r_shape + x as f64).min(25.0);
    let log_term = exponent * ratio.max(1.0).ln();
    if log_term > 30.0 {
        return 0.0;
    }
    let hazard = (p.a_bg / (p.b_bg + x as f64 - 1.0).max(0.1)) * log_term.exp();
    clamp01(1.0 / (1.0 + hazard))
}

/// Gamma-Poisson predictive rate and 95% interval for the next day.
pub(crate) fn gamma_poisson_forecast(daily_counts: &[i64]) -> Value {
    let (alpha0, beta0) = (2.0, 0.05);
    let n = daily_counts.len();
    let total: i64 = daily_counts.iter().map(|c| (*c).max(0)).sum();
    let post_a = alpha0 + total as f64;
    let post_b = beta0 + n.max(1) as f64;
    let lam = post_a / post_b;
    let sd = (lam + (lam * lam) / post_a.max(1.0)).sqrt();
    json!({
        "observed_days": n, "expected_next_day": py_round(lam, 1),
        "ci_low": ((lam - 1.96 * sd).floor() as i64).max(0), "ci_high": (lam + 1.96 * sd).ceil() as i64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The closed-form transition counts equal a day-by-day walk over every client's history.
    #[test]
    fn markov_retention_matches_a_day_by_day_count() {
        let clients: [(&str, &[&str]); 4] = [
            ("c_d0_only", &["2026-11-27"]),
            ("c_retained_streak", &["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-25"]),
            ("c_resurrect", &["2026-11-18", "2026-11-22", "2026-11-27"]),
            ("c_same_day", &["2026-11-24"]),
        ];
        let dates: IndexMap<String, DateSet> =
            clients.iter().map(|(c, d)| (c.to_string(), d.iter().map(|s| s.to_string()).collect())).collect();
        let today = NaiveDate::from_ymd_opt(2026, 11, 27).unwrap();
        let got = compute_markov_retention(&dates, today);

        let (mut new, mut retained, mut dormant) = (0, 0, 0);
        for days in dates.values() {
            let fs = iso(days.first().unwrap()).unwrap();
            for off in 0..(today - fs).num_days() {
                let active = |o: i64| days.contains(&(fs + chrono::Duration::days(o)).format("%Y-%m-%d").to_string());
                if off == 0 {
                    new += 1;
                } else if active(off) {
                    retained += 1;
                } else {
                    dormant += 1;
                }
            }
        }
        let t = &got["transitions"];
        assert_eq!(
            (t["new_sample"].as_i64(), t["retained_sample"].as_i64(), t["dormant_sample"].as_i64()),
            (Some(new), Some(retained), Some(dormant))
        );
        assert_eq!(got["survival_curve"][0]["eligible"], 4);
        assert_eq!(got["survival_curve"][3]["survived"], 2);
    }
}
