"""Statistical methods used by the owner analytics: intervals, tests, retention, survival and forecasts."""

from __future__ import annotations

import math
from datetime import date
from typing import Any


def _normal_cdf(z: float) -> float:
    return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))


def _wilson_ci(k: int, n: int, z: float = 1.959963984540054) -> tuple[float, float, float]:
    """Return (rate_pct, ci_low_pct, ci_high_pct) using Wilson score interval (Wilson 1927)."""
    if n <= 0:
        return (0.0, 0.0, 0.0)
    p = k / n
    z2 = z * z
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + z2 / (4.0 * n)) / n)) / denom
    lo = max(0.0, center - half) * 100.0
    hi = min(1.0, center + half) * 100.0
    return (round(p * 100.0, 1), round(lo, 1), round(hi, 1))


def _beta_posterior(k: int, n: int, alpha0: float = 1.0, beta0: float = 3.0) -> tuple[float, float]:
    """Conjugate Beta-Binomial posterior mean and SD (in percentage points)."""
    a = alpha0 + max(0, k)
    b = beta0 + max(0, n - k)
    total = a + b
    mean = a / total
    sd = math.sqrt((a * b) / (total * total * (total + 1.0)))
    return (round(mean * 100.0, 1), round(sd * 100.0, 1))


def _two_proportion_z_test(k1: int, n1: int, k2: int, n2: int) -> dict[str, Any]:
    """Two-sided pooled Z-test comparing proportion k1/n1 vs k2/n2."""
    if n1 <= 0 or n2 <= 0:
        return {"diff_pct": 0.0, "z_stat": 0.0, "p_value": 1.0, "significant_95": False}
    p1 = k1 / n1
    p2 = k2 / n2
    p_pool = (k1 + k2) / (n1 + n2)
    se = math.sqrt(max(0.0, p_pool * (1.0 - p_pool) * (1.0 / n1 + 1.0 / n2)))
    if se <= 1e-12:
        return {"diff_pct": round((p1 - p2) * 100.0, 1), "z_stat": 0.0, "p_value": 1.0, "significant_95": False}
    z = (p1 - p2) / se
    p_val = max(0.0, min(1.0, 2.0 * (1.0 - _normal_cdf(abs(z)))))
    return {
        "diff_pct": round((p1 - p2) * 100.0, 1),
        "z_stat": round(z, 2),
        "p_value": round(p_val, 4),
        "significant_95": p_val < 0.05,
    }


def _two_prop_power_and_required_n(
    k1: int,
    n1: int,
    k2: int,
    n2: int,
    mde: float = 0.10,
) -> dict[str, Any]:
    """Compute achieved statistical power and required N/arm (Kohavi et al. 2009/2020)."""
    z_alpha = 1.959963984540054
    z_beta_target = 0.8416212335729143
    if n1 <= 0 or n2 <= 0:
        return {
            "achieved_power_pct": 0.0,
            "required_n_per_arm_mde10": 384,
            "min_arm_n": min(n1, n2),
            "status": "underpowered_do_not_peek",
        }
    p1 = max(1e-4, min(1.0 - 1e-4, k1 / n1))
    p2 = max(1e-4, min(1.0 - 1e-4, k2 / n2))
    p_bar = 0.5 * (p1 + p2)
    se_diff = math.sqrt(p1 * (1.0 - p1) / n1 + p2 * (1.0 - p2) / n2)
    delta_obs = abs(p1 - p2)
    z_power = (delta_obs / se_diff - z_alpha) if se_diff > 1e-12 else -z_alpha
    power_pct = round(max(0.0, min(1.0, _normal_cdf(z_power))) * 100.0, 1)

    se_mde = math.sqrt(2.0 * p_bar * (1.0 - p_bar))
    se_alt = math.sqrt(p1 * (1.0 - p1) + p2 * (1.0 - p2))
    n_req = math.ceil(((z_alpha * se_mde + z_beta_target * se_alt) / max(0.01, mde)) ** 2)

    z_test = _two_proportion_z_test(k1, n1, k2, n2)
    if z_test["significant_95"]:
        status = "reliable_significant" if power_pct >= 80.0 else "significant_moderate_power"
    elif min(n1, n2) < n_req or power_pct < 80.0:
        status = "underpowered_do_not_peek"
    else:
        status = "no_material_effect"

    return {
        "achieved_power_pct": power_pct,
        "required_n_per_arm_mde10": int(n_req),
        "min_arm_n": int(min(n1, n2)),
        "p_value": z_test["p_value"],
        "status": status,
    }


def _average_ranks(values: list[float]) -> list[float]:
    n = len(values)
    indexed = sorted(enumerate(values), key=lambda x: x[1])
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and indexed[j + 1][1] == indexed[i][1]:
            j += 1
        avg_rank = (i + j) / 2.0 + 1.0
        for t in range(i, j + 1):
            ranks[indexed[t][0]] = avg_rank
        i = j + 1
    return ranks


def _spearman_rho(xs: list[float], ys: list[float]) -> dict[str, Any]:
    n = len(xs)
    if n < 3 or len(ys) != n:
        return {"n": n, "rho": 0.0, "p_value": 1.0}
    rx = _average_ranks(xs)
    ry = _average_ranks(ys)
    mx = sum(rx) / n
    my = sum(ry) / n
    num = sum((a - mx) * (b - my) for a, b in zip(rx, ry, strict=True))
    dx = math.sqrt(sum((a - mx) ** 2 for a in rx))
    dy = math.sqrt(sum((b - my) ** 2 for b in ry))
    if dx <= 1e-12 or dy <= 1e-12:
        return {"n": n, "rho": 0.0, "p_value": 1.0}
    rho = max(-1.0, min(1.0, num / (dx * dy)))
    if abs(rho) >= 1.0 - 1e-9:
        p_val = 0.0
    else:
        z = math.atanh(rho) * math.sqrt(max(1, n - 3))
        p_val = max(0.0, min(1.0, 2.0 * (1.0 - _normal_cdf(abs(z)))))
    return {"n": n, "rho": round(rho, 3), "p_value": round(p_val, 4)}


def _gini_coefficient(values: list[float]) -> float:
    n = len(values)
    if n <= 1:
        return 0.0
    vals = sorted(max(0.0, v) for v in values)
    total = sum(vals)
    if total <= 0.0:
        return 0.0
    weighted = sum((idx + 1) * v for idx, v in enumerate(vals))
    return round(max(0.0, min(1.0, (2.0 * weighted) / (n * total) - (n + 1.0) / n)), 3)


def _estimate_histogram_quantiles(buckets: dict[str, int]) -> tuple[float, float]:
    """Estimate p50 and p95 (ms) via piecewise-linear interpolation over latency buckets."""
    bounds = [
        ("lat_lt_25ms", 0.0, 25.0),
        ("lat_25_100ms", 25.0, 100.0),
        ("lat_100_500ms", 100.0, 500.0),
        ("lat_gt_500ms", 500.0, 1500.0),
    ]
    total = sum(max(0, buckets.get(k, 0)) for k, _, _ in bounds)
    if total <= 0:
        return (0.0, 0.0)

    def _q(target_frac: float) -> float:
        target = target_frac * total
        cum = 0.0
        for k, lo, hi in bounds:
            cnt = float(max(0, buckets.get(k, 0)))
            if cum + cnt >= target and cnt > 0:
                frac = (target - cum) / cnt
                return round(lo + frac * (hi - lo), 1)
            cum += cnt
        return 1500.0

    return (_q(0.50), _q(0.95))


def _compute_markov_retention(client_dates: dict[str, set[str]], today_str: str) -> dict[str, Any]:
    """Compute Discrete-Time Markov Chain transitions, steady state & finite-horizon expectation (Pfeifer & Carraway 2000)."""
    try:
        today_dt = date.fromisoformat(today_str)
    except ValueError:
        today_dt = date.today()

    first_seen = {cid: min(days) for cid, days in client_dates.items() if days}
    min_date_str = min(first_seen.values()) if first_seen else today_str
    try:
        min_dt = date.fromisoformat(min_date_str)
    except ValueError:
        min_dt = today_dt

    span_days = max(0, (today_dt - min_dt).days)
    new_stay = new_leave = 0
    ret_stay = ret_leave = 0
    dormant_resurrect = dormant_stay = 0
    client_parsed: list[tuple[int, int]] = []

    for cid, days in client_dates.items():
        if not days:
            continue
        fs_str = first_seen[cid]
        try:
            fs_dt = date.fromisoformat(fs_str)
        except ValueError:
            continue
        age_total = max(0, (today_dt - fs_dt).days)
        offsets: set[int] = set()
        for day_str in days:
            try:
                offsets.add((date.fromisoformat(day_str) - fs_dt).days)
            except ValueError:
                continue
        if not offsets:
            continue
        client_parsed.append((age_total, max(offsets)))
        if age_total <= 0:
            continue
        if 1 in offsets:
            new_stay += 1
        else:
            new_leave += 1
        if age_total >= 2:
            n_ret_c = 0
            for o in offsets:
                if 1 <= o < age_total:
                    n_ret_c += 1
                    if (o + 1) in offsets:
                        ret_stay += 1
                    else:
                        ret_leave += 1
            n_res_c = sum(1 for o in offsets if 2 <= o <= age_total and (o - 1) not in offsets)
            dormant_resurrect += n_res_c
            dormant_stay += (age_total - 1) - n_ret_c - n_res_c

    n_new = new_stay + new_leave
    n_ret = ret_stay + ret_leave
    n_dorm = dormant_resurrect + dormant_stay

    p_new_ret = new_stay / n_new if n_new > 0 else 0.0
    p_ret_ret = ret_stay / n_ret if n_ret > 0 else 0.0
    p_dorm_ret = dormant_resurrect / n_dorm if n_dorm > 0 else 0.0

    # Absorbing active-streak duration: E[L] = 1 + p_new_ret / (1 - p_ret_ret)
    effective_p_ret = p_ret_ret if n_ret >= 3 else p_new_ret
    denom_churn = max(0.05, 1.0 - min(0.95, effective_p_ret))
    expected_streak_days = round(1.0 + p_new_ret / denom_churn, 2)
    half_life_days = round(math.log(0.5) / math.log(effective_p_ret), 2) if 0.0 < effective_p_ret < 1.0 else None

    # Steady-state equilibrium of ergodic {Active, Dormant} subchain
    churn_prob = max(0.0, 1.0 - effective_p_ret)
    denom_ss = churn_prob + p_dorm_ret
    pi_active = (p_dorm_ret / denom_ss) if denom_ss > 1e-9 else 0.0

    # 14-day finite-horizon expected active days starting from New on day 0: v_{t+1} = v_t @ P
    # States: [Active, Dormant]; day 0 is Active = 1.0 (acquired), step 1 uses p_new_ret
    exp_active_14d = 1.0
    if n_new > 0:
        p_act = p_new_ret
        exp_active_14d += p_act
        for _ in range(2, 14):
            p_act = p_act * effective_p_ret + (1.0 - p_act) * p_dorm_ret
            exp_active_14d += p_act

    matrix_3x3 = [
        {
            "from_state": "New (D0)",
            "sample": n_new,
            "to_new_pct": 0.0,
            "to_active_pct": round(p_new_ret * 100.0, 1),
            "to_dormant_pct": round((1.0 - p_new_ret) * 100.0, 1) if n_new > 0 else 0.0,
        },
        {
            "from_state": "Active (D1+)",
            "sample": n_ret,
            "to_new_pct": 0.0,
            "to_active_pct": round(p_ret_ret * 100.0, 1),
            "to_dormant_pct": round((1.0 - p_ret_ret) * 100.0, 1) if n_ret > 0 else 0.0,
        },
        {
            "from_state": "Dormant",
            "sample": n_dorm,
            "to_new_pct": 0.0,
            "to_active_pct": round(p_dorm_ret * 100.0, 1),
            "to_dormant_pct": round((1.0 - p_dorm_ret) * 100.0, 1) if n_dorm > 0 else 0.0,
        },
    ]

    # Cohort retention curve S(k): % of eligible clients observed revisiting >= day k
    max_k = min(7, span_days)
    survival_curve = []
    for k in range(max_k + 1):
        eligible = 0
        survived = 0
        for age_total, max_offset in client_parsed:
            if age_total < k:
                continue
            eligible += 1
            if k == 0 or max_offset >= k:
                survived += 1
        pct = round((survived / eligible) * 100.0, 1) if eligible > 0 else 0.0
        survival_curve.append({"day": k, "eligible": eligible, "survived": survived, "pct": pct})

    return {
        "transitions": {
            "new_to_active_pct": round(p_new_ret * 100.0, 1),
            "new_sample": n_new,
            "retained_to_active_pct": round(p_ret_ret * 100.0, 1),
            "retained_sample": n_ret,
            "dormant_to_resurrect_pct": round(p_dorm_ret * 100.0, 1),
            "dormant_sample": n_dorm,
        },
        "matrix_3x3": matrix_3x3,
        "steady_state_active_pct": round(pi_active * 100.0, 1),
        "steady_state_dormant_pct": round((1.0 - pi_active) * 100.0, 1),
        "expected_active_days_14d": round(exp_active_14d, 2),
        "expected_active_streak_days": expected_streak_days,
        "retention_half_life_days": half_life_days,
        "survival_curve": survival_curve,
    }


def _kaplan_meier_curve(dates_list: list[set[str]], today_dt: date, max_day: int = 14) -> list[dict[str, Any]]:
    """Nonparametric Kaplan-Meier retention survival S(t) with Greenwood 95% CI (Kaplan & Meier 1958)."""
    observations: list[tuple[int, bool]] = []
    for days in dates_list:
        if not days:
            continue
        try:
            first_dt = date.fromisoformat(min(days))
            last_dt = date.fromisoformat(max(days))
        except ValueError:
            continue
        tenure = max(0, (today_dt - first_dt).days)
        last_offset = max(0, (last_dt - first_dt).days)
        trailing_silence = max(0, (today_dt - last_dt).days)
        # Non-contractual right-censoring rule: silent <= 1 day is still under active observation (censored)
        if trailing_silence >= 2:
            observations.append((last_offset + 1, True))
        else:
            observations.append((tenure + 1, False))

    if not observations:
        return []

    max_obs_day = max(t for t, _ in observations)
    horizon = min(max_day, max(0, max_obs_day))
    curve: list[dict[str, Any]] = []
    s_t = 1.0
    greenwood_sum = 0.0

    for k in range(horizon + 1):
        at_risk = sum(1 for t, _ in observations if t >= k)
        events = sum(1 for t, is_evt in observations if is_evt and t == k)
        if at_risk <= 0:
            break
        if events > 0:
            s_t *= 1.0 - (events / at_risk)
            if at_risk > events:
                greenwood_sum += events / (at_risk * (at_risk - events))
        se = s_t * math.sqrt(greenwood_sum) if greenwood_sum > 0.0 else 0.0
        lo = max(0.0, s_t - 1.959963984540054 * se) * 100.0
        hi = min(1.0, s_t + 1.959963984540054 * se) * 100.0
        curve.append(
            {
                "day": k,
                "at_risk": at_risk,
                "events": events,
                "survival_pct": round(s_t * 100.0, 1),
                "ci_low": round(lo, 1),
                "ci_high": round(hi, 1),
            }
        )
    return curve


def _calibrate_btyd_params(
    client_dates: dict[str, set[str]], today_dt: date, p_ret_fallback: float
) -> dict[str, float]:
    """Calibrate BG/NBD-inspired empirical parameters via Method-of-Moments (Fader, Hardie & Lee 2005)."""
    rates: list[float] = []
    for days in client_dates.values():
        if not days:
            continue
        try:
            fs_dt = date.fromisoformat(min(days))
        except ValueError:
            continue
        tenure = (today_dt - fs_dt).days
        if tenure >= 1:
            x = max(0, len(days) - 1)
            rates.append(x / tenure)

    mean_rate = (sum(rates) / len(rates)) if rates else 0.15
    var_rate = (sum((r - mean_rate) ** 2 for r in rates) / max(1, len(rates) - 1)) if len(rates) > 1 else 0.05
    if mean_rate > 1e-4 and var_rate > mean_rate * 1e-2:
        r_shape = max(0.35, min(1.5, (mean_rate * mean_rate) / max(1e-4, var_rate)))
    else:
        r_shape = 0.65
    alpha_scale = max(0.75, min(14.0, r_shape / max(0.08, mean_rate)))

    churn_prob = max(0.15, min(0.92, 1.0 - p_ret_fallback))
    a_bg = 1.0
    b_bg = max(0.25, (1.0 - churn_prob) / churn_prob)
    return {"r_shape": r_shape, "alpha_scale": alpha_scale, "a_bg": a_bg, "b_bg": b_bg}


def _bg_nbd_p_alive(x: int, t_x: int, tenure: int, params: dict[str, float]) -> float:
    """Compute P(Alive | x, t_x, T) using BG/NBD posterior hazard formulation (Fader et al. 2005)."""
    if tenure <= 0:
        return 1.0
    r_shape = params["r_shape"]
    alpha_scale = params["alpha_scale"]
    a_bg = params["a_bg"]
    b_bg = params["b_bg"]

    if x <= 0:
        ratio_zero = (alpha_scale / (alpha_scale + tenure)) ** r_shape
        base_alive = 1.0 / (1.0 + a_bg / b_bg)
        return max(0.01, min(0.99, ratio_zero * base_alive))

    ratio = (alpha_scale + tenure) / (alpha_scale + max(0, t_x))
    exponent = min(25.0, r_shape + x)
    # Guard math.pow overflow for extreme ratios
    log_term = exponent * math.log(max(1.0, ratio))
    if log_term > 30.0:
        return 0.0
    hazard_factor = (a_bg / max(0.1, b_bg + x - 1.0)) * math.exp(log_term)
    return max(0.0, min(1.0, 1.0 / (1.0 + hazard_factor)))


# Visits fell sharply after launch, so an average over all days forecasts far too many.
FORECAST_WINDOW_DAYS = 7


def _gamma_poisson_forecast(daily_counts: list[int], alpha0: float = 2.0, beta0: float = 0.05) -> dict[str, Any]:
    """Conjugate Gamma-Poisson predictive rate and 95% predictive interval."""
    n = len(daily_counts)
    total = sum(max(0, c) for c in daily_counts)
    post_a = alpha0 + total
    post_b = beta0 + max(1, n)
    lam = post_a / post_b
    pred_var = lam + (lam * lam) / max(1.0, post_a)
    pred_sd = math.sqrt(pred_var)
    lo = max(0, math.floor(lam - 1.96 * pred_sd))
    hi = math.ceil(lam + 1.96 * pred_sd)
    return {
        "observed_days": n,
        "expected_next_day": round(lam, 1),
        "ci_low": lo,
        "ci_high": hi,
    }
