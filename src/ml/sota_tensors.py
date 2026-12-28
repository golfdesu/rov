"""Tensor dataset construction and pick-ordering utilities for SOTA RoV draft training.

Split from src/ml/sota_data.py to keep modules modular and under the 800-line guideline.
Re-exported by src.ml.sota_data and src.ml.train_sota_model for backward compatibility.
"""

from __future__ import annotations

import csv
import itertools
import json
import math
import re
from datetime import datetime

import numpy as np
import torch
from torch.utils.data import TensorDataset

from src.ml.sota_common import (
    DATA_DIR,
    DRAFT_STEPS,
    LEAGUE_SAMPLE_WEIGHTS,
    MAX_HISTORY_LEN,
    encode_league_id,
    game_ordinal,
    load_hero_release_ordinals,
    load_hero_rework_ordinals,
)

SIMULTANEOUS_PARTNER_STEP = {5: 6, 7: 8, 15: 16}
SIMULTANEOUS_PAIR_STARTS = (5, 7, 15)
_PICK_SUBSETS_5C3 = tuple(itertools.combinations(range(5), 3))
_TIME_RE = re.compile(r"(\d{1,2}):(\d{2})")
_NUM_RE = re.compile(r"-?\d+(?:\.\d+)?")
_INVERSE_STAT_KEYWORDS = ("cooldown", "cd", "cost", "mana", "energy", "interval", "delay", "charge time", "recharge")
_POSITIVE_STAT_KEYWORDS = (
    "damage",
    "shield",
    "heal",
    "hp",
    "armor",
    "magic def",
    "speed",
    "range",
    "slow",
    "stun",
    "duration",
    "pierce",
    "lifesteal",
    "crit",
    "atk",
    "attack",
    "reduction",
    "bonus",
    "ratio",
    "scaling",
)


def _extract_hhmm(raw: str) -> tuple[int, int]:
    m = _TIME_RE.search(raw)
    if not m:
        return 0, 0
    hh, mm = int(m.group(1)), int(m.group(2))
    return (hh, mm) if (0 <= hh <= 23 and 0 <= mm <= 59) else (0, 0)


def _parse_game_sort_key(g: dict) -> tuple[int, int, int, int, int, str, int]:
    """Chronological sort key (year, month, day, hour, minute, series_id, game_number)."""
    y_raw = str(g.get("year", "2025"))
    y = int(y_raw) if y_raw.isdigit() else 2025
    sid = str(g.get("series_id", ""))
    gnum = int(g.get("game_number", 0))
    date_str = str(g.get("date", "") or g.get("timestamp", "")).strip()
    time_str = str(g.get("time", "") or g.get("timestamp", "")).strip()
    hh, mm = _extract_hhmm(time_str) if time_str else (0, 0)
    if date_str:
        if hh == 0 and mm == 0 and ("-" in date_str or "T" in date_str or ":" in date_str):
            if "T" in date_str:
                hh, mm = _extract_hhmm(date_str.split("T", 1)[1])
            elif " - " in date_str:
                hh, mm = _extract_hhmm(date_str.split(" - ", 1)[1])
        try:
            dt = datetime.strptime(date_str[:10], "%Y-%m-%d")
            return (dt.year, dt.month, dt.day, hh, mm, sid, gnum)
        except ValueError:
            pass
        cleaned = date_str.split("-")[0].strip()
        for fmt in ("%B %d, %Y", "%b %d, %Y"):
            try:
                dt = datetime.strptime(cleaned, fmt)
                return (dt.year, dt.month, dt.day, hh, mm, sid, gnum)
            except ValueError:
                pass
    return (y, 1, 1, hh, mm, sid, gnum)


def _compute_match_recency_weight(
    g: dict,
    ref_ordinal: int,
    half_life_days: float = 90.0,
    min_floor: float = 0.15,
) -> float:
    """Continuous exponential time-decay weight (half-life in days) * league balance weight."""
    lg_mult = LEAGUE_SAMPLE_WEIGHTS[encode_league_id(g.get("league", ""))]
    if half_life_days <= 0:
        yr = int(g.get("year", 2025)) if str(g.get("year", "2025")).isdigit() else 2025
        return (1.0 if yr >= 2026 else (0.5 if yr == 2025 else 0.2)) * lg_mult
    y, m, d = _parse_game_sort_key(g)[:3]
    try:
        g_ord = datetime(y, m, d).toordinal()
    except ValueError:
        g_ord = ref_ordinal
    age_days = max(0, ref_ordinal - g_ord)
    return float(max(float(min_floor), math.exp(-math.log(2.0) * age_days / float(half_life_days))) * lg_mult)


def _mean_base_numbers(raw: str) -> float | None:
    head = str(raw or "").split("(", 1)[0]
    nums = [float(x) for x in _NUM_RE.findall(head)]
    return (sum(nums) / len(nums)) if nums else None


def _classify_patch_direction(change: dict) -> str:
    """Classify a patch-history record as 'buff', 'nerf', or 'mixed' from numeric stat deltas."""
    field = str(change.get("field") or "").strip().lower()
    if not field or "&" in field:
        return "mixed"
    before_v = _mean_base_numbers(str(change.get("before") or ""))
    after_v = _mean_base_numbers(str(change.get("after") or ""))
    if before_v is None or after_v is None or abs(after_v - before_v) < 1e-6:
        return "mixed"
    is_inverse = any(k in field for k in _INVERSE_STAT_KEYWORDS)
    is_positive = any(k in field for k in _POSITIVE_STAT_KEYWORDS)
    if is_inverse and not is_positive:
        return "buff" if after_v < before_v else "nerf"
    if is_positive or not is_inverse:
        return "buff" if after_v > before_v else "nerf"
    return "mixed"


def _load_rich_hero_stat_features(
    hero_names: list[str],
    heroes_df,
    ref_ord: int | None = None,
    use_signed_patch_features: bool = False,
) -> np.ndarray:
    """Extract 12 (or 16 with signed patch channels) normalized hero stat & patch features."""
    n = len(hero_names)
    out = np.zeros((n, 16 if use_signed_patch_features else 12), dtype=np.float32)
    ls_path = DATA_DIR / "hero_level_stats.json"
    level_stats_map = json.loads(ls_path.read_text(encoding="utf-8")).get("heroes", {}) if ls_path.exists() else {}
    sk_path = DATA_DIR / "hero_skills_full.json"
    skills_map = json.loads(sk_path.read_text(encoding="utf-8")).get("heroes", {}) if sk_path.exists() else {}
    ph_path = DATA_DIR / "hero_patch_history.json"
    patch_changes = json.loads(ph_path.read_text(encoding="utf-8")).get("changes", []) if ph_path.exists() else []

    patch_entries: list[tuple[str, int, str]] = []
    max_patch_ord = 0
    for c in patch_changes:
        try:
            ord_v = datetime.strptime(str(c.get("date", "")).strip(), "%Y-%m-%d").toordinal()
        except ValueError:
            ord_v = 0
        if ref_ord is not None and ord_v > ref_ord:
            continue
        max_patch_ord = max(max_patch_ord, ord_v)
        patch_entries.append(
            (str(c.get("hero", "")), ord_v, _classify_patch_direction(c) if use_signed_patch_features else "mixed")
        )

    eff_patch_ref = ref_ord if ref_ord is not None else max_patch_ord
    patch_90: dict[str, int] = {}
    patch_180: dict[str, int] = {}
    buff_90: dict[str, int] = {}
    nerf_90: dict[str, int] = {}
    mixed_90: dict[str, int] = {}
    latest_patch_by_hero: dict[str, int] = {}
    if eff_patch_ref > 0:
        for h_n, ord_v, direction in patch_entries:
            if ord_v <= 0 or ord_v > eff_patch_ref:
                continue
            age = eff_patch_ref - ord_v
            if ord_v > latest_patch_by_hero.get(h_n, 0):
                latest_patch_by_hero[h_n] = ord_v
            if age <= 90:
                patch_90[h_n] = patch_90.get(h_n, 0) + 1
                if direction == "buff":
                    buff_90[h_n] = buff_90.get(h_n, 0) + 1
                elif direction == "nerf":
                    nerf_90[h_n] = nerf_90.get(h_n, 0) + 1
                else:
                    mixed_90[h_n] = mixed_90.get(h_n, 0) + 1
            if age <= 180:
                patch_180[h_n] = patch_180.get(h_n, 0) + 1

    range_by_name = dict(zip(heroes_df["name"], heroes_df.get("attack_range", ["Melee"] * n), strict=False))
    for i, name in enumerate(hero_names):
        lv_entry = level_stats_map.get(name, {}).get("levels", {})
        lv1, lv15 = lv_entry.get("1", {}), lv_entry.get("15", {})
        cds, ad_sum, ap_sum = [], 0.0, 0.0
        for sk in skills_map.get(name, []):
            cd_list = sk.get("cooldown") or []
            if cd_list and float(cd_list[0]) > 0:
                cds.append(float(cd_list[0]))
            sc = sk.get("scaling") or {}
            ad_sum += float(sc.get("ad_pct", 0.0) or 0.0) + float(sc.get("bonus_ad_pct", 0.0) or 0.0)
            ap_sum += float(sc.get("ap_pct", 0.0) or 0.0) + float(sc.get("bonus_ap_pct", 0.0) or 0.0)
        row = [
            float(lv1.get("hp", 3200.0)) / 4000.0,
            float(lv15.get("hp", 7500.0)) / 9000.0,
            float(lv1.get("attack_damage", 160.0)) / 200.0,
            float(lv15.get("attack_damage", 350.0)) / 450.0,
            float(lv1.get("armor", 120.0)) / 180.0,
            (float(lv1.get("movement_speed", 360.0)) - 340.0) / 60.0,
            1.0 if str(range_by_name.get(name, "")).strip().lower() == "ranged" else 0.0,
            (float(sum(cds) / len(cds)) if cds else 8.0) / 15.0,
            min(ad_sum / 300.0, 2.5),
            min(ap_sum / 300.0, 2.5),
            min(patch_90.get(name, 0) / 3.0, 2.0),
            min(patch_180.get(name, 0) / 5.0, 2.0),
        ]
        if use_signed_patch_features:
            last_ord = latest_patch_by_hero.get(name, 0)
            rec = math.exp(-max(0, eff_patch_ref - last_ord) / 60.0) if (eff_patch_ref > 0 and last_ord > 0) else 0.0
            row.extend(
                [
                    min(buff_90.get(name, 0) / 3.0, 2.0),
                    min(nerf_90.get(name, 0) / 3.0, 2.0),
                    min(mixed_90.get(name, 0) / 3.0, 2.0),
                    float(rec),
                ]
            )
        out[i] = row
    return out


def _load_mechanical_duel_matrix(hero_names: list[str], *, strict: bool = True) -> np.ndarray:
    """Load match-independent combat duel_composite matrix, standardized and antisymmetrized."""
    n = len(hero_names)
    mat = np.zeros((n, n), dtype=np.float32)
    csv_path = DATA_DIR / "mechanical_matchups_130x130.csv"
    if not csv_path.exists():
        if strict:
            raise FileNotFoundError(f"Mechanical duel artifact missing: {csv_path}")
        return mat
    hero_to_id = {name: i for i, name in enumerate(hero_names)}
    with open(csv_path, "r", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            h_i = hero_to_id.get(str(row.get("hero", "")).strip())
            h_j = hero_to_id.get(str(row.get("opponent", "")).strip())
            if h_i is None or h_j is None or h_i == h_j:
                continue
            try:
                val = float(row.get("duel_composite", ""))
            except (TypeError, ValueError):
                continue
            if math.isfinite(val):
                mat[h_i, h_j] = val
    mat = 0.5 * (mat - mat.T)
    std = float(np.std(mat[~np.eye(n, dtype=bool)]))
    if std > 1e-6:
        mat = mat / std
    np.fill_diagonal(mat, 0.0)
    return mat.astype(np.float32)


def order_team_picks_by_draft_logic(team_picks_ids, enemy_phase2_ban_ids, lane_probs, priority_scores):
    """Heuristic Phase-1/2 ordering using enemy Phase-2 bans (legacy baseline; AGENTS.md rule 10)."""
    enemy_p2_lanes = set()
    for b_id in enemy_phase2_ban_ids:
        enemy_p2_lanes.add(int(np.argmax(lane_probs[b_id])))

    scored = []
    for _slot_idx, h_id in enumerate(team_picks_ids):
        hero_lane = int(np.argmax(lane_probs[h_id]))
        targeted_in_p2 = 1 if hero_lane in enemy_p2_lanes else 0
        score = priority_scores[h_id] - (50.0 if targeted_in_p2 else 0.0)
        scored.append((score, h_id))

    scored.sort(key=lambda x: x[0], reverse=True)
    return [h_id for _, h_id in scored]


def fit_phase1_pick_propensities(
    train_games: list[dict],
    hero_to_id: dict[str, int],
    recency_weights: list[float] | None = None,
    rework_ord_by_id: dict[int, int] | None = None,
    prior_strength: float = 15.0,
    prior_prob: float = 0.60,
) -> np.ndarray:
    """Estimate Bayesian P(Phase 1 | hero, side, picked) strictly from is_true_order training games."""
    num_heroes = len(hero_to_id)
    p1_counts = np.zeros((2, num_heroes), dtype=np.float64)
    tot_counts = np.zeros((2, num_heroes), dtype=np.float64)
    rework_map = rework_ord_by_id or {}

    for idx, g in enumerate(train_games):
        if not bool(g.get("is_true_order", False)):
            continue
        w = float(recency_weights[idx]) if recency_weights is not None else 1.0
        g_ord = game_ordinal(g)
        pre_rework = {hid for hid, rew_ord in rework_map.items() if g_ord < rew_ord}
        for side, key in ((0, "blue_picks"), (1, "red_picks")):
            picks = [hero_to_id[h] for h in g.get(key, []) if h in hero_to_id]
            for slot_i, hid in enumerate(picks[:5]):
                if hid in pre_rework:
                    continue
                tot_counts[side, hid] += w
                if slot_i < 3:
                    p1_counts[side, hid] += w

    prop = (p1_counts + prior_strength * prior_prob) / (tot_counts + prior_strength)
    return prop.astype(np.float32)


def order_team_picks_by_propensity(
    team_picks_ids: list[int],
    side: int,
    p1_propensity: np.ndarray,
    lane_probs: np.ndarray,
) -> list[int]:
    """Order a 5-hero team into (P1..P3, P4..P5) without using enemy Phase-2 ban labels.

    Evaluates all C(5, 3) = 10 three-hero Phase-1 subsets by side-specific Phase-1 log-odds
    plus a distinct-lane feasibility bonus so duplicate primary lanes are avoided when feasible.
    """
    if len(team_picks_ids) != 5:
        return list(team_picks_ids)
    side_idx = 1 if side == 1 else 0
    probs = np.clip(p1_propensity[side_idx, team_picks_ids], 1e-3, 1.0 - 1e-3)
    log_odds = np.log(probs / (1.0 - probs))
    primary_lanes = [int(np.argmax(lane_probs[h])) for h in team_picks_ids]

    best_score = -1e18
    best_subset = _PICK_SUBSETS_5C3[0]
    for sub in _PICK_SUBSETS_5C3:
        sub_lanes = {primary_lanes[i] for i in sub}
        dup_penalty = 1.5 * (3 - len(sub_lanes))
        score = float(log_odds[list(sub)].sum()) - dup_penalty
        if score > best_score:
            best_score = score
            best_subset = sub

    sub_set = set(best_subset)
    p1_ids = sorted(
        (team_picks_ids[i] for i in best_subset), key=lambda h: float(p1_propensity[side_idx, h]), reverse=True
    )
    p2_ids = sorted(
        (team_picks_ids[i] for i in range(5) if i not in sub_set),
        key=lambda h: float(p1_propensity[side_idx, h]),
        reverse=True,
    )
    return p1_ids + p2_ids


def _pick_weight_multiplier(
    acting_win: float,
    acting_elo_logit: float,
    mode: str,
    elo_residual_beta: float,
) -> float:
    """Compute policy sample-weight multiplier for a picked hero."""
    if mode == "plain":
        return 1.0
    if mode == "elo_residual":
        clamped_logit = max(-20.0, min(20.0, float(acting_elo_logit)))
        exp_win = 1.0 / (1.0 + math.exp(-clamped_logit))
        return float(np.clip(1.0 + elo_residual_beta * (acting_win - exp_win), 0.70, 1.30))
    return 1.25 if acting_win >= 0.5 else 0.75


def build_tensor_dataset(
    games,
    hero_to_id,
    lane_probs,
    priority_scores,
    augment_factor=1,
    team_elo_lookup: dict[tuple[str, int], tuple[float, float]] | None = None,
    recency_half_life: float = 90.0,
    recency_floor: float = 0.15,
    *,
    target_independent_gb: bool = True,
    heuristic_ban_p2_weight: float = 1.0,
    order_mode: str = "legacy",
    p1_pick_propensity: np.ndarray | None = None,
    pick_weight_mode: str = "win_fixed",
    elo_residual_beta: float = 0.5,
    enable_sim_swap_alt: bool = False,
    rework_ord_by_id: dict[int, int] | None = None,
):
    """Pre-build contiguous PyTorch TensorDataset in memory.

    When ``target_independent_gb=True`` (default), ``mask_arr``, ``agb_arr`` and ``egb_arr``
    are constructed strictly from the prefix state before reading ``target_hero`` so live
    board/GB encoding matches ``src/shared/draft_mcts.py:encode_batch`` and Rust ``encoding.rs``
    (training also masks historical unreleased/pre-rework heroes). Any observed target hero
    already masked on entry is quarantined (``pol_weight=0``, ``win_weight=0``); illegal
    in-game duplicate targets also halt downstream supervision for that malformed suffix.

    When ``augment_factor >= 2``, only swaps simultaneous double-pick turns within the SAME
    phase (Blue P2<->P3, Blue P4<->P5, Red P1<->P2) without crossing Phase 1 / Phase 2.
    """
    num_heroes = len(hero_to_id)
    valid_games = []
    for g in games:
        bp = [hero_to_id[h] for h in g["blue_picks"] if h in hero_to_id]
        rp = [hero_to_id[h] for h in g["red_picks"] if h in hero_to_id]
        bb = [hero_to_id.get(h, -1) for h in (list(g.get("blue_bans", [])) + ["", "", "", ""])[:4]]
        rb = [hero_to_id.get(h, -1) for h in (list(g.get("red_bans", [])) + ["", "", "", ""])[:4]]
        if (
            len(bp) == 5
            and len(rp) == 5
            and len(bb) == 4
            and len(rb) == 4
            and (sum(1 for x in bb if x == -1) + sum(1 for x in rb if x == -1) <= 1)
            and g.get("blue_win") in (0, 1)
        ):
            valid_games.append((g, bp, rp, bb, rb))

    if order_mode == "propensity" and p1_pick_propensity is None:
        p1_pick_propensity = np.full((2, num_heroes), 0.60, dtype=np.float32)

    eff_aug = max(1, min(int(augment_factor), 2))
    total_steps = len(valid_games) * 18 * eff_aug
    ap_arr = np.zeros((total_steps, num_heroes), dtype=np.float32)
    ep_arr = np.zeros((total_steps, num_heroes), dtype=np.float32)
    ab_arr = np.zeros((total_steps, num_heroes), dtype=np.float32)
    eb_arr = np.zeros((total_steps, num_heroes), dtype=np.float32)
    mask_arr = np.zeros((total_steps, num_heroes), dtype=np.bool_)

    th_arr = np.zeros((total_steps, MAX_HISTORY_LEN), dtype=np.int64)
    tt_arr = np.zeros((total_steps, MAX_HISTORY_LEN), dtype=np.int64)
    ts_arr = np.zeros((total_steps, MAX_HISTORY_LEN), dtype=np.int64)
    tpad_arr = np.ones((total_steps, MAX_HISTORY_LEN), dtype=np.bool_)

    mctx_arr = np.zeros((total_steps, 11), dtype=np.float32)
    act_arr = np.zeros(total_steps, dtype=np.int64)
    ph_arr = np.zeros(total_steps, dtype=np.int64)
    target_arr = np.zeros(total_steps, dtype=np.int64)
    win_arr = np.zeros(total_steps, dtype=np.float32)
    pol_weight_arr = np.zeros(total_steps, dtype=np.float32)
    win_weight_arr = np.zeros(total_steps, dtype=np.float32)
    elo_logit_arr = np.zeros(total_steps, dtype=np.float32)
    step_idx_arr = np.zeros(total_steps, dtype=np.int64)
    agb_arr = np.zeros((total_steps, num_heroes), dtype=np.float32)
    egb_arr = np.zeros((total_steps, num_heroes), dtype=np.float32)
    partner_target_arr = np.full(total_steps, -1, dtype=np.int64)
    true_order_game_mask = np.zeros(len(valid_games) * eff_aug, dtype=np.bool_)
    game_series_ids: list[str] = []

    elo_to_logit = math.log(10.0) / 400.0
    release_ord_by_id = {
        hero_to_id[name]: rel_ord for name, rel_ord in load_hero_release_ordinals().items() if name in hero_to_id
    }
    if rework_ord_by_id is None:
        rework_ord_by_id = {
            hero_to_id[name]: rew_ord for name, rew_ord in load_hero_rework_ordinals().items() if name in hero_to_id
        }
    else:
        rework_ord_by_id = {int(k): int(v) for k, v in rework_ord_by_id.items()}
    ref_ord = (
        max(datetime(*_parse_game_sort_key(g)[:3]).toordinal() for g, *_ in valid_games)
        if valid_games
        else datetime(2026, 1, 1).toordinal()
    )

    row_idx = 0
    block_idx = 0
    for g, b_picks_raw, r_picks_raw, b_bans, r_bans in valid_games:
        b_gban = [hero_to_id[h] for h in g.get("blue_global_bans", []) if h in hero_to_id]
        r_gban = [hero_to_id[h] for h in g.get("red_global_bans", []) if h in hero_to_id]
        year_val = int(g.get("year", 2026)) if str(g.get("year", "2026")).isdigit() else 2026
        lg_id = encode_league_id(g.get("league", ""))
        lg_vec = [1.0 if i == lg_id else 0.0 for i in range(4)]
        recency_w = _compute_match_recency_weight(g, ref_ord, half_life_days=recency_half_life, min_floor=recency_floor)
        g_ord = game_ordinal(g)
        unreleased = [hid for hid, rel_ord in release_ord_by_id.items() if rel_ord > g_ord]
        pre_rework = {hid for hid, rew_ord in rework_ord_by_id.items() if rew_ord > g_ord}
        blue_win = int(g["blue_win"])
        is_true_order = bool(g.get("is_true_order", False))
        sid = str(g.get("series_id", "") or "").strip()

        b_elo, r_elo = (
            team_elo_lookup.get((sid, int(g.get("game_number", 0))), (1500.0, 1500.0))
            if team_elo_lookup
            else (1500.0, 1500.0)
        )
        blue_elo_logit = float((b_elo - r_elo) * elo_to_logit)

        if is_true_order:
            bp_canonical = list(b_picks_raw)
            rp_canonical = list(r_picks_raw)
        elif order_mode == "propensity":
            assert p1_pick_propensity is not None
            bp_canonical = order_team_picks_by_propensity(b_picks_raw, 0, p1_pick_propensity, lane_probs)
            rp_canonical = order_team_picks_by_propensity(r_picks_raw, 1, p1_pick_propensity, lane_probs)
        else:
            r_p2_bans = [x for x in r_bans[2:4] if x != -1]
            b_p2_bans = [x for x in b_bans[2:4] if x != -1]
            bp_canonical = order_team_picks_by_draft_logic(b_picks_raw, r_p2_bans, lane_probs, priority_scores)
            rp_canonical = order_team_picks_by_draft_logic(r_picks_raw, b_p2_bans, lane_probs, priority_scores)

        orderings = [(bp_canonical, rp_canonical)]
        if eff_aug >= 2:
            bp_swap = [bp_canonical[0], bp_canonical[2], bp_canonical[1], bp_canonical[4], bp_canonical[3]]
            rp_swap = [rp_canonical[1], rp_canonical[0], rp_canonical[2], rp_canonical[3], rp_canonical[4]]
            orderings.append((bp_swap, rp_swap))

        for bp_seq, rp_seq in orderings:
            true_order_game_mask[block_idx] = is_true_order
            game_series_ids.append(sid)
            block_idx += 1
            step_targets = [
                b_bans[0],
                r_bans[0],
                b_bans[1],
                r_bans[1],
                bp_seq[0],
                rp_seq[0],
                rp_seq[1],
                bp_seq[1],
                bp_seq[2],
                rp_seq[2],
                r_bans[2],
                b_bans[2],
                r_bans[3],
                b_bans[3],
                rp_seq[3],
                bp_seq[3],
                bp_seq[4],
                rp_seq[4],
            ]

            cur_b_bans: list[int] = []
            cur_r_bans: list[int] = []
            cur_b_picks: list[int] = []
            cur_r_picks: list[int] = []
            history_events: list[tuple[int, int, int, int]] = []
            suffix_corrupted = False

            for step_idx, phase, action_type, side in DRAFT_STEPS:
                target_hero = step_targets[step_idx]
                if side == 0:
                    ally_picks, enemy_picks = cur_b_picks, cur_r_picks
                    ally_bans, enemy_bans = cur_b_bans, cur_r_bans
                    ally_gbans, enemy_gbans = b_gban, r_gban
                    acting_win = float(blue_win == 1)
                    acting_elo_logit = blue_elo_logit
                else:
                    ally_picks, enemy_picks = cur_r_picks, cur_b_picks
                    ally_bans, enemy_bans = cur_r_bans, cur_b_bans
                    ally_gbans, enemy_gbans = r_gban, b_gban
                    acting_win = float(blue_win == 0)
                    acting_elo_logit = -blue_elo_logit

                on_board: set[int] = set()
                for h in ally_picks:
                    ap_arr[row_idx, h] = 1.0
                    mask_arr[row_idx, h] = True
                    on_board.add(h)
                for h in enemy_picks:
                    ep_arr[row_idx, h] = 1.0
                    mask_arr[row_idx, h] = True
                    on_board.add(h)
                for h in ally_bans:
                    if h != -1:
                        ab_arr[row_idx, h] = 1.0
                        mask_arr[row_idx, h] = True
                        on_board.add(h)
                for h in enemy_bans:
                    if h != -1:
                        eb_arr[row_idx, h] = 1.0
                        mask_arr[row_idx, h] = True
                        on_board.add(h)

                for h in unreleased:
                    mask_arr[row_idx, h] = True
                for h in pre_rework:
                    mask_arr[row_idx, h] = True

                if action_type == 1:
                    for h in ally_gbans:
                        mask_arr[row_idx, h] = True
                else:
                    for h in enemy_gbans:
                        mask_arr[row_idx, h] = True

                if target_independent_gb:
                    # Match src/shared/draft_mcts.py:encode_batch and server/rov-core/src/encoding.rs exactly.
                    for h in ally_gbans:
                        if h not in on_board:
                            agb_arr[row_idx, h] = 1.0
                    for h in enemy_gbans:
                        if h not in on_board:
                            egb_arr[row_idx, h] = 1.0
                else:
                    for h in ally_gbans:
                        if not mask_arr[row_idx, h] or action_type == 1:
                            agb_arr[row_idx, h] = 1.0
                    for h in enemy_gbans:
                        if not mask_arr[row_idx, h] or action_type == 0:
                            egb_arr[row_idx, h] = 1.0

                is_missing_step = target_hero == -1
                is_pre_rework_target = not is_missing_step and target_hero in pre_rework
                is_dup_on_board = not is_missing_step and target_hero in on_board
                safe_target = 0 if is_missing_step else target_hero
                is_quarantined_target = False
                if target_independent_gb:
                    if not is_missing_step and bool(mask_arr[row_idx, target_hero]):
                        is_quarantined_target = True
                    if is_dup_on_board:
                        suffix_corrupted = True
                elif not is_missing_step:
                    # Legacy mode ONLY for Tier-0 A00 diagnostic reproducing historical leaked rescore.
                    mask_arr[row_idx, target_hero] = False
                    agb_arr[row_idx, target_hero] = 0.0
                    egb_arr[row_idx, target_hero] = 0.0

                if is_true_order and step_idx in SIMULTANEOUS_PARTNER_STEP:
                    partner_h = step_targets[SIMULTANEOUS_PARTNER_STEP[step_idx]]
                    partner_legal = (
                        partner_h >= 0
                        and partner_h != target_hero
                        and partner_h not in pre_rework
                        and (not target_independent_gb or not bool(mask_arr[row_idx, partner_h]))
                    )
                    if partner_legal:
                        partner_target_arr[row_idx] = partner_h

                for i, (h_ev, act_ev, side_ev, s_ev) in enumerate(history_events):
                    same_side = side_ev == side
                    ttype = (1 if same_side else 2) if act_ev == 1 else (3 if same_side else 4)
                    th_arr[row_idx, i] = h_ev
                    tt_arr[row_idx, i] = ttype
                    ts_arr[row_idx, i] = s_ev
                    tpad_arr[row_idx, i] = False

                mctx_arr[row_idx] = [
                    step_idx / 17.0,
                    float(phase == 2),
                    float(action_type == 1),
                    float(side == 1),
                    float(year_val >= 2026),
                    len(ally_picks) / 5.0,
                    len(enemy_picks) / 5.0,
                    *lg_vec,
                ]
                act_arr[row_idx] = action_type
                ph_arr[row_idx] = phase
                target_arr[row_idx] = safe_target
                win_arr[row_idx] = acting_win
                elo_logit_arr[row_idx] = acting_elo_logit
                step_idx_arr[row_idx] = step_idx

                win_weight_arr[row_idx] = (
                    0.0 if (is_missing_step or is_quarantined_target or suffix_corrupted) else recency_w
                )

                if is_missing_step or is_pre_rework_target or is_quarantined_target or suffix_corrupted:
                    pol_weight_arr[row_idx] = 0.0
                elif action_type == 0:
                    if phase == 2 and not is_true_order:
                        pol_weight_arr[row_idx] = recency_w * float(heuristic_ban_p2_weight)
                    else:
                        pol_weight_arr[row_idx] = recency_w
                elif is_true_order:
                    win_mult = _pick_weight_multiplier(
                        acting_win, acting_elo_logit, pick_weight_mode, elo_residual_beta
                    )
                    pol_weight_arr[row_idx] = recency_w * win_mult
                else:
                    pol_weight_arr[row_idx] = 0.0

                if not is_missing_step and not is_dup_on_board:
                    history_events.append((target_hero, action_type, side, step_idx))
                    if action_type == 0:
                        if side == 0:
                            cur_b_bans.append(target_hero)
                        else:
                            cur_r_bans.append(target_hero)
                    else:
                        if side == 0:
                            cur_b_picks.append(target_hero)
                        else:
                            cur_r_picks.append(target_hero)
                row_idx += 1

    ds = TensorDataset(
        torch.from_numpy(ap_arr),
        torch.from_numpy(ep_arr),
        torch.from_numpy(ab_arr),
        torch.from_numpy(eb_arr),
        torch.from_numpy(mask_arr),
        torch.from_numpy(th_arr),
        torch.from_numpy(tt_arr),
        torch.from_numpy(ts_arr),
        torch.from_numpy(tpad_arr),
        torch.from_numpy(mctx_arr),
        torch.from_numpy(act_arr),
        torch.from_numpy(ph_arr),
        torch.from_numpy(target_arr),
        torch.from_numpy(win_arr),
        torch.from_numpy(pol_weight_arr),
        torch.from_numpy(win_weight_arr),
        torch.from_numpy(elo_logit_arr),
        torch.from_numpy(step_idx_arr),
        torch.from_numpy(agb_arr),
        torch.from_numpy(egb_arr),
        torch.from_numpy(partner_target_arr),
    )
    ds.true_order_game_mask = torch.from_numpy(true_order_game_mask)
    ds.game_series_ids = game_series_ids
    ds.enable_sim_swap_alt = bool(enable_sim_swap_alt)
    return ds
