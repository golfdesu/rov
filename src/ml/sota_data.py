"""SOTA training data: graph adjacency, team Elo, recency weights, hero features, and dataset loading.

Pick ordering and tensor dataset building live in src/ml/sota_tensors.py and are re-exported here.
Re-exported by src.ml.train_sota_model; import from there in scripts and jobs.
"""

from __future__ import annotations

import json
import math
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from src.ml.sota_common import (
    DATA_DIR,
    LEAGUE_NAMES,
    encode_league_id,
    game_ordinal,
    load_hero_release_ordinals,
    load_hero_rework_ordinals,
)
from src.ml.sota_refit import _apply_win_logit_scale, _get_win_logit_scale, _pick_prior_mult, _seed_all
from src.ml.sota_tensors import (
    SIMULTANEOUS_PARTNER_STEP,
    _compute_match_recency_weight,
    _load_mechanical_duel_matrix,
    _load_rich_hero_stat_features,
    _parse_game_sort_key,
    build_tensor_dataset,
    fit_phase1_pick_propensities,
    order_team_picks_by_draft_logic,
    order_team_picks_by_propensity,
)

__all__ = [
    "SIMULTANEOUS_PARTNER_STEP",
    "_apply_win_logit_scale",
    "_compute_match_recency_weight",
    "_get_win_logit_scale",
    "_parse_game_sort_key",
    "_seed_all",
    "build_tensor_dataset",
    "compute_rolling_team_elo",
    "fit_phase1_pick_propensities",
    "load_sota_data_and_graphs",
    "order_team_picks_by_draft_logic",
    "order_team_picks_by_propensity",
    "row_normalize_adj",
]


def row_normalize_adj(mat: np.ndarray) -> np.ndarray:
    pos = np.maximum(mat, 0.0)
    row_sum = pos.sum(axis=1, keepdims=True)
    return (pos / np.maximum(row_sum, 1e-6)).astype(np.float32)


def compute_rolling_team_elo(
    matches_path: Path | None = None,
    k_factor: float = 24.0,
    initial_elo: float = 1500.0,
    min_date: str | None = "2025-08-01",
) -> dict[tuple[str, int], tuple[float, float]]:
    """Compute leak-free chronological pre-game (blue_elo, red_elo) across the match archive.

    Excludes games strictly before ``min_date`` (default ``2025-08-01`` per AGENTS.md rule 11).
    """
    src_path = Path(matches_path) if matches_path is not None else (DATA_DIR / "matches_draft_full.json")
    if not src_path.exists():
        return {}
    with open(src_path, "r", encoding="utf-8") as f:
        archive = json.load(f)

    min_ord = datetime.strptime(min_date, "%Y-%m-%d").toordinal() if min_date else None
    ordered = sorted(archive, key=_parse_game_sort_key)
    ratings: dict[str, float] = {}
    pre_game_elos: dict[tuple[str, int], tuple[float, float]] = {}

    for g in ordered:
        if min_ord is not None:
            y, m, d = _parse_game_sort_key(g)[:3]
            try:
                if datetime(y, m, d).toordinal() < min_ord:
                    continue
            except ValueError:
                continue
        bt = str(g.get("blue_team", "")).strip()
        rt = str(g.get("red_team", "")).strip()
        be = ratings.get(bt, initial_elo)
        re_ = ratings.get(rt, initial_elo)
        key = (str(g.get("series_id", "")), int(g.get("game_number", 0)))
        pre_game_elos[key] = (be, re_)

        bw = g.get("blue_win")
        if bw in (0, 1) and bt and rt:
            exp_b = 1.0 / (1.0 + 10.0 ** ((re_ - be) / 400.0))
            ratings[bt] = be + k_factor * (float(bw) - exp_b)
            ratings[rt] = re_ + k_factor * (float(1 - bw) - (1.0 - exp_b))

    return pre_game_elos


# Floor for a new hero's feature denominator, as a share of total train weight (tiny debut samples).
NEW_HERO_MIN_ELIGIBLE_SHARE = 0.08


def load_sota_data_and_graphs(
    dataset_path: Path | str | None = None,
    recency_half_life: float = 90.0,
    train_ratio: float = 0.85,
    cutoff_ratio: float = 1.0,
    train_from: str | None = None,
    recency_floor: float = 0.15,
    *,
    verified_only_ban_response: bool = False,
    use_inlane_counter_pooling: bool = False,
    use_signed_patch_features: bool = False,
    use_mechanical_duel_prior: bool = False,
    pick_prior_weight_mode: str = "win_fixed",
    elo_residual_beta: float = 0.5,
    team_elo_lookup: dict[tuple[str, int], tuple[float, float]] | None = None,
):
    """Load 130 heroes, split train/val on series boundaries, and build leak-free GNN features & graphs.

    ``cutoff_ratio < 1.0`` always scopes the chronological series prefix BEFORE checking
    ``train_ratio >= 1.0``, so Stage-2 historical refits never leak future games.
    """
    heroes_df = pd.read_csv(DATA_DIR / "heroes_130_summary.csv").sort_values("name").reset_index(drop=True)
    hero_names = heroes_df["name"].tolist()
    hero_to_id = {name: i for i, name in enumerate(hero_names)}
    num_heroes = len(hero_names)

    dataset_path = Path(dataset_path) if dataset_path is not None else (DATA_DIR / "matches_training.json")
    if not dataset_path.exists():
        raise FileNotFoundError(
            f"Curated training dataset not found at {dataset_path}. "
            "2024 fallback is strictly forbidden by AGENTS.md rule 11."
        )

    with open(dataset_path, "r", encoding="utf-8") as f:
        games = json.load(f)
    print(f"Loaded {len(games)} draft games from {dataset_path.name}", flush=True)
    games = sorted(games, key=_parse_game_sort_key)

    series_groups: list[list[dict]] = []
    series_index: dict[str, int] = {}
    for idx, g in enumerate(games):
        sid = str(g.get("series_id", "") or "").strip() or f"__game_{idx}"
        if sid not in series_index:
            series_index[sid] = len(series_groups)
            series_groups.append([])
        series_groups[series_index[sid]].append(g)

    if not (0.0 < cutoff_ratio <= 1.0):
        raise ValueError(f"cutoff_ratio must be in (0.0, 1.0], got {cutoff_ratio}")

    # Scope series prefix FIRST so cutoff_ratio + train_ratio=1.0 never leaks future games!
    if cutoff_ratio < 1.0:
        target_scope = max(2, int(len(games) * cutoff_ratio))
        scoped_groups: list[list[dict]] = []
        scoped_count = 0
        for grp in series_groups:
            scoped_groups.append(grp)
            scoped_count += len(grp)
            if scoped_count >= target_scope and len(scoped_groups) >= 2:
                break
    else:
        scoped_groups = series_groups
        scoped_count = len(games)

    if train_ratio >= 1.0:
        train_games: list[dict] = [g for grp in scoped_groups for g in grp]
        val_games: list[dict] = []
    elif cutoff_ratio < 1.0:
        val_target = max(1, int(len(games) * (1.0 - train_ratio)))
        target_train = max(1, scoped_count - val_target)
        train_games, val_games = [], []
        for grp in scoped_groups:
            (train_games if len(train_games) < target_train else val_games).extend(grp)
    else:
        target_train = int(len(games) * train_ratio)
        train_games, val_games = [], []
        for grp in scoped_groups:
            (train_games if len(train_games) < target_train else val_games).extend(grp)

    if train_from:
        min_ord = datetime.strptime(train_from, "%Y-%m-%d").toordinal()
        train_games = [g for g in train_games if game_ordinal(g) >= min_ord]
        if not train_games:
            raise ValueError(f"No train games remain on or after train_from={train_from}")

    if pick_prior_weight_mode == "elo_residual" and team_elo_lookup is None:
        team_elo_lookup = compute_rolling_team_elo()

    train_keys = {(str(g.get("series_id", "")), int(g.get("game_number", 0))) for g in train_games}
    train_lane_lookup: dict[tuple[str, int], tuple[list[str], list[str]]] = {}
    full_archive_path = DATA_DIR / "matches_draft_full.json"
    if full_archive_path.exists():
        with open(full_archive_path, "r", encoding="utf-8") as f:
            for fg in json.load(f):
                key = (str(fg.get("series_id", "")), int(fg.get("game_number", 0)))
                if key in train_keys:
                    train_lane_lookup[key] = (list(fg.get("blue_picks", [])), list(fg.get("red_picks", [])))

    syn_g = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    syn_w = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    cnt_g = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    cnt_w = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    cnt_lane_g = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    cnt_lane_w = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_response_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    co_ban_same = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    co_p2ban_same = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_co_p1 = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    protect_co = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    protect_opp = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_p1_elig = np.zeros(num_heroes, dtype=np.float32)
    ban_p2_elig = np.zeros(num_heroes, dtype=np.float32)
    ban_p2_to_elig = np.zeros(num_heroes, dtype=np.float32)
    ban_p1_elig_counts = np.zeros(num_heroes, dtype=np.float32)
    ban_p2_elig_counts = np.zeros(num_heroes, dtype=np.float32)
    ban_p2_to_elig_counts = np.zeros(num_heroes, dtype=np.float32)
    total_effective_w = 0.0

    pick_counts = np.zeros(num_heroes, dtype=np.float32)
    ban_p1_counts = np.zeros(num_heroes, dtype=np.float32)
    ban_p2_counts = np.zeros(num_heroes, dtype=np.float32)
    raw_ban_p1_counts = np.zeros(num_heroes, dtype=np.float32)
    train_lane_counts = np.zeros((num_heroes, 5), dtype=np.float32)

    pick_2026 = np.zeros(num_heroes, dtype=np.float32)
    ban_p1_2026 = np.zeros(num_heroes, dtype=np.float32)
    ban_p2_2026 = np.zeros(num_heroes, dtype=np.float32)
    raw_pick_counts = np.zeros(num_heroes, dtype=np.float32)
    hero_wins_train = np.zeros(num_heroes, dtype=np.float32)

    num_leagues = len(LEAGUE_NAMES)
    lg_pick_counts = np.zeros((num_leagues, num_heroes), dtype=np.float32)
    lg_ban_p1_counts = np.zeros((num_leagues, num_heroes), dtype=np.float32)
    lg_ban_p2_counts = np.zeros((num_leagues, num_heroes), dtype=np.float32)

    ref_train_ord = (
        max(datetime(*_parse_game_sort_key(g)[:3]).toordinal() for g in train_games)
        if train_games
        else datetime(2026, 1, 1).toordinal()
    )
    release_ord_by_id = {
        hero_to_id[name]: rel_ord for name, rel_ord in load_hero_release_ordinals().items() if name in hero_to_id
    }
    rework_ord_by_id = {
        hero_to_id[name]: rew_ord
        for name, rew_ord in load_hero_rework_ordinals().items()
        if name in hero_to_id and rew_ord <= ref_train_ord
    }
    effective_ord_by_id = {**release_ord_by_id, **rework_ord_by_id}
    eligible_w = np.zeros(num_heroes, dtype=np.float64)
    clean_train_games: list[dict] = []
    clean_recency_weights: list[float] = []
    elo_to_logit = math.log(10.0) / 400.0
    all_hero_ids = np.arange(num_heroes)

    for g in train_games:
        bw = g.get("blue_win")
        if bw not in (0, 1):
            continue
        bp = [hero_to_id[h] for h in g["blue_picks"] if h in hero_to_id]
        rp = [hero_to_id[h] for h in g["red_picks"] if h in hero_to_id]
        # Preserve chronological 4-slot ban positions before slicing Phase 1 vs Phase 2!
        bb_slots = [hero_to_id.get(h, -1) for h in (list(g.get("blue_bans", [])) + ["", "", "", ""])[:4]]
        rb_slots = [hero_to_id.get(h, -1) for h in (list(g.get("red_bans", [])) + ["", "", "", ""])[:4]]
        nonempty_board = [*bp, *rp, *(h for h in bb_slots if h >= 0), *(h for h in rb_slots if h >= 0)]
        if len(nonempty_board) != len(set(nonempty_board)):
            continue

        w = _compute_match_recency_weight(g, ref_train_ord, half_life_days=recency_half_life, min_floor=recency_floor)
        clean_train_games.append(g)
        clean_recency_weights.append(w)
        lg_id = encode_league_id(g.get("league", ""))
        w_patch = _compute_match_recency_weight(g, ref_train_ord, half_life_days=35.0, min_floor=0.03)
        total_effective_w += w
        g_ord = game_ordinal(g)
        pre_rework: set[int] = set()
        unreleased: set[int] = set()
        if effective_ord_by_id:
            for hid, eff_ord in effective_ord_by_id.items():
                if g_ord >= eff_ord:
                    eligible_w[hid] += w
            unreleased = {hid for hid, rel_ord in release_ord_by_id.items() if rel_ord > g_ord}
            pre_rework = {hid for hid, rew_ord in rework_ord_by_id.items() if g_ord < rew_ord}
        unavail_date = unreleased | pre_rework

        g_key = (str(g.get("series_id", "")), int(g.get("game_number", 0)))
        b_elo, r_elo = team_elo_lookup.get(g_key, (1500.0, 1500.0)) if team_elo_lookup else (1500.0, 1500.0)
        b_logit = (b_elo - r_elo) * elo_to_logit
        blue_win_mult = _pick_prior_mult(float(bw == 1), b_logit, pick_prior_weight_mode, elo_residual_beta)
        red_win_mult = _pick_prior_mult(float(bw == 0), -b_logit, pick_prior_weight_mode, elo_residual_beta)

        bb_p1 = [h for h in bb_slots[:2] if h >= 0 and h not in pre_rework]
        bb_p2 = [h for h in bb_slots[2:] if h >= 0 and h not in pre_rework]
        rb_p1 = [h for h in rb_slots[:2] if h >= 0 and h not in pre_rework]
        rb_p2 = [h for h in rb_slots[2:] if h >= 0 and h not in pre_rework]
        bb_all = bb_p1 + bb_p2
        rb_all = rb_p1 + rb_p2
        b_gban = {hero_to_id[h] for h in g.get("blue_global_bans", []) if h in hero_to_id}
        r_gban = {hero_to_id[h] for h in g.get("red_global_bans", []) if h in hero_to_id}

        # Eligible ban exposure counts (for exposure-adjusted ban priors & protective bans)
        b_p1_blocked = unavail_date | r_gban
        r_p1_blocked = unavail_date | b_gban
        elig_mask_bp1 = np.ones(num_heroes, dtype=bool)
        elig_mask_rp1 = np.ones(num_heroes, dtype=bool)
        if b_p1_blocked:
            elig_mask_bp1[list(b_p1_blocked)] = False
        if r_p1_blocked:
            elig_mask_rp1[list(r_p1_blocked)] = False
        ban_p1_elig += w * (elig_mask_bp1.astype(np.float32) + elig_mask_rp1.astype(np.float32))

        is_to = bool(g.get("is_true_order", False))
        p1_board = set(bb_p1) | set(rb_p1) | (set(bp[:3]) | set(rp[:3]) if is_to else set())
        elig_mask_bp2 = elig_mask_bp1.copy()
        elig_mask_rp2 = elig_mask_rp1.copy()
        if p1_board:
            idx_p1 = list(p1_board)
            elig_mask_bp2[idx_p1] = False
            elig_mask_rp2[idx_p1] = False
        p2_elig_step = w * (elig_mask_bp2.astype(np.float32) + elig_mask_rp2.astype(np.float32))
        ban_p2_elig += p2_elig_step
        if is_to:
            ban_p2_to_elig += p2_elig_step

        lane_bp_ids: list[int] = []
        lane_rp_ids: list[int] = []
        if g_key in train_lane_lookup:
            lane_bp_names, lane_rp_names = train_lane_lookup[g_key]
            for lane_idx, h_name in enumerate(lane_bp_names[:5]):
                hid = hero_to_id.get(h_name, -1)
                lane_bp_ids.append(hid)
                if hid >= 0 and hid not in pre_rework:
                    train_lane_counts[hid, lane_idx] += w
            for lane_idx, h_name in enumerate(lane_rp_names[:5]):
                hid = hero_to_id.get(h_name, -1)
                lane_rp_ids.append(hid)
                if hid >= 0 and hid not in pre_rework:
                    train_lane_counts[hid, lane_idx] += w
        elif not is_to:
            lane_bp_ids = list(bp[:5])
            lane_rp_ids = list(rp[:5])
            for lane_idx, h_id in enumerate(bp[:5]):
                if h_id not in pre_rework:
                    train_lane_counts[h_id, lane_idx] += w
            for lane_idx, h_id in enumerate(rp[:5]):
                if h_id not in pre_rework:
                    train_lane_counts[h_id, lane_idx] += w

        if len(lane_bp_ids) == 5 and len(lane_rp_ids) == 5:
            for lane_idx in range(5):
                bi, ri = lane_bp_ids[lane_idx], lane_rp_ids[lane_idx]
                if bi >= 0 and ri >= 0 and bi != ri and bi not in pre_rework and ri not in pre_rework:
                    cnt_lane_g[bi, ri] += w
                    cnt_lane_g[ri, bi] += w
                    if bw == 1:
                        cnt_lane_w[bi, ri] += w
                    elif bw == 0:
                        cnt_lane_w[ri, bi] += w

        for hp in bp:
            if hp in pre_rework:
                continue
            for hb in bb_all:
                co_ban_same[hp, hb] += w
            for hb in bb_p2:
                co_p2ban_same[hp, hb] += w
        for hp in rp:
            if hp in pre_rework:
                continue
            for hb in rb_all:
                co_ban_same[hp, hb] += w
            for hb in rb_p2:
                co_p2ban_same[hp, hb] += w

        for h in bp:
            if h in pre_rework:
                continue
            raw_pick_counts[h] += w
            pick_counts[h] += w * blue_win_mult
            lg_pick_counts[lg_id, h] += w_patch * blue_win_mult
            if bw == 1:
                hero_wins_train[h] += w
            pick_2026[h] += w_patch * blue_win_mult
        for h in rp:
            if h in pre_rework:
                continue
            raw_pick_counts[h] += w
            pick_counts[h] += w * red_win_mult
            lg_pick_counts[lg_id, h] += w_patch * red_win_mult
            if bw == 0:
                hero_wins_train[h] += w
            pick_2026[h] += w_patch * red_win_mult

        p1_bans = bb_p1 + rb_p1
        for b_i in p1_bans:
            for b_j in p1_bans:
                if b_i != b_j:
                    ban_co_p1[b_i, b_j] += w

        for h in bb_p1:
            raw_ban_p1_counts[h] += 1.0
            ban_p1_counts[h] += w
            lg_ban_p1_counts[lg_id, h] += w_patch
            ban_p1_2026[h] += w_patch
            if elig_mask_bp1[h]:
                ban_p1_elig_counts[h] += w
        for h in rb_p1:
            raw_ban_p1_counts[h] += 1.0
            ban_p1_counts[h] += w
            lg_ban_p1_counts[lg_id, h] += w_patch
            ban_p1_2026[h] += w_patch
            if elig_mask_rp1[h]:
                ban_p1_elig_counts[h] += w
        for h in bb_p2:
            ban_p2_counts[h] += w
            lg_ban_p2_counts[lg_id, h] += w_patch
            ban_p2_2026[h] += w_patch
            if elig_mask_bp2[h]:
                ban_p2_elig_counts[h] += w
                if is_to:
                    ban_p2_to_elig_counts[h] += w
        for h in rb_p2:
            ban_p2_counts[h] += w
            lg_ban_p2_counts[lg_id, h] += w_patch
            ban_p2_2026[h] += w_patch
            if elig_mask_rp2[h]:
                ban_p2_elig_counts[h] += w
                if is_to:
                    ban_p2_to_elig_counts[h] += w

        # Protective bans: strictly from is_true_order games with candidate-eligible denominators
        if is_to:
            bp2_elig_f = elig_mask_bp2.astype(np.float32)
            rp2_elig_f = elig_mask_rp2.astype(np.float32)
            for ally_h in bp[:3]:
                if ally_h not in pre_rework:
                    protect_opp[:, ally_h] += w * bp2_elig_f
                    for bh in bb_p2:
                        if elig_mask_bp2[bh]:
                            protect_co[bh, ally_h] += w
            for ally_h in rp[:3]:
                if ally_h not in pre_rework:
                    protect_opp[:, ally_h] += w * rp2_elig_f
                    for bh in rb_p2:
                        if elig_mask_rp2[bh]:
                            protect_co[bh, ally_h] += w

        if is_to or not verified_only_ban_response:
            bp_p1 = bp[:3] if is_to else bp
            rp_p1 = rp[:3] if is_to else rp
            w_br = w if is_to else 0.5 * w
            for eb_h in rb_p2:
                for bp_h in bp_p1:
                    if bp_h not in pre_rework:
                        ban_response_mat[eb_h, bp_h] += w_br
            for bb_h in bb_p2:
                for rp_h in rp_p1:
                    if rp_h not in pre_rework:
                        ban_response_mat[bb_h, rp_h] += w_br

        for i in bp:
            if i in pre_rework:
                continue
            for j in bp:
                if i != j and j not in pre_rework:
                    syn_g[i, j] += w
                    if bw == 1:
                        syn_w[i, j] += w
        for i in rp:
            if i in pre_rework:
                continue
            for j in rp:
                if i != j and j not in pre_rework:
                    syn_g[i, j] += w
                    if bw == 0:
                        syn_w[i, j] += w
        for i in bp:
            if i in pre_rework:
                continue
            for j in rp:
                if j in pre_rework:
                    continue
                cnt_g[i, j] += w
                cnt_g[j, i] += w
                if bw == 1:
                    cnt_w[i, j] += w
                elif bw == 0:
                    cnt_w[j, i] += w

    # Hero features, lane probs, priority scores strictly from train_games
    roles = ["Fighter", "Mage", "Carry", "Tank", "Assassin", "Support"]
    role_map = {"Warrior": "Fighter", "Marksman": "Carry"}
    role_to_lane = {
        "Fighter": [0.7, 0.2, 0.0, 0.0, 0.1],
        "Warrior": [0.7, 0.2, 0.0, 0.0, 0.1],
        "Assassin": [0.15, 0.8, 0.05, 0.0, 0.0],
        "Mage": [0.05, 0.0, 0.85, 0.0, 0.1],
        "Carry": [0.0, 0.1, 0.0, 0.9, 0.0],
        "Marksman": [0.0, 0.1, 0.0, 0.9, 0.0],
        "Tank": [0.2, 0.0, 0.0, 0.0, 0.8],
        "Support": [0.0, 0.0, 0.1, 0.0, 0.9],
    }
    feature_list, lane_probs_list, skill_flags_list = [], [], []
    priority_scores = np.zeros(num_heroes, dtype=np.float32)
    denom_w = max(1.0, total_effective_w)
    ban_all_counts = ban_p1_counts + ban_p2_counts

    for i in range(num_heroes):
        h_row = heroes_df.iloc[i]
        r_vec = [0.0] * len(roles)
        p_role = role_map.get(h_row["primary_role"], h_row["primary_role"])
        if p_role in roles:
            r_vec[roles.index(p_role)] = 1.0
        if pd.notna(h_row["secondary_role"]):
            s_role = role_map.get(h_row["secondary_role"], h_row["secondary_role"])
            if s_role in roles:
                r_vec[roles.index(s_role)] = 0.5

        lane_counts = train_lane_counts[i]
        total_p = lane_counts.sum()
        l_prob = (
            (lane_counts / total_p) if total_p > 0 else np.array(role_to_lane.get(p_role, [0.2] * 5), dtype=np.float32)
        )
        lane_probs_list.append(l_prob)

        skill_flags_list.append(
            [
                float(h_row["has_true_damage"]),
                float(h_row["has_physical_damage"]),
                float(h_row["has_magic_damage"]),
                float(h_row["has_hard_cc"]),
                float(h_row["has_soft_cc"]),
                float(h_row["has_suppress"]),
                float(h_row["has_mobility"]),
                float(h_row["has_immunity"]),
                float(h_row["has_heal_sustain"]),
                float(h_row["has_shield"]),
            ]
        )

        wp = float(raw_pick_counts[i])
        wb = float(ban_all_counts[i])
        hero_denom_w = (
            max(float(eligible_w[i]), NEW_HERO_MIN_ELIGIBLE_SHARE * denom_w, 1.0)
            if i in effective_ord_by_id
            else denom_w
        )
        pick_rate_pct = (wp / hero_denom_w) * 100.0
        ban_rate_pct = (wb / hero_denom_w) * 100.0
        presence_pct = ((wp + wb) / hero_denom_w) * 100.0
        smoothed_wr_pct = ((float(hero_wins_train[i]) + 3.0) / (wp + 6.0)) * 100.0
        meta_stats = [pick_rate_pct / 50.0, ban_rate_pct / 50.0, presence_pct / 100.0, (smoothed_wr_pct - 50.0) / 20.0]
        priority_scores[i] = presence_pct + 0.5 * float(raw_ban_p1_counts[i]) / 42.08
        feature_list.append(np.concatenate([r_vec, l_prob, skill_flags_list[-1], meta_stats]).astype(np.float32))

    base_features = np.stack(feature_list, axis=0)
    rich_stat_features = _load_rich_hero_stat_features(
        hero_names, heroes_df, ref_ord=ref_train_ord, use_signed_patch_features=use_signed_patch_features
    )
    hero_features = np.concatenate([base_features, rich_stat_features], axis=1).astype(np.float32)
    lane_probs = np.stack(lane_probs_list, axis=0)
    skill_matrix = np.array(skill_flags_list, dtype=np.float32)

    co_pick_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    synergy_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    counter_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    counter_pick_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_target_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_unlock_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_chain_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    protect_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    cnt_g_eff = cnt_g.copy()
    hero_support = np.clip(raw_pick_counts / (raw_pick_counts + 15.0), 0.15, 1.0).astype(np.float32)

    hero_base_win_prob = np.clip((hero_wins_train + 5.0) / (raw_pick_counts + 10.0), 0.05, 0.95).astype(np.float32)
    hero_base_logit = np.log(hero_base_win_prob / (1.0 - hero_base_win_prob)).astype(np.float32)
    hero_base_win_adv = (hero_base_win_prob - 0.5).astype(np.float32)

    lane_norms = np.linalg.norm(lane_probs, axis=1, keepdims=True) + 1e-6
    lane_unit = lane_probs / lane_norms
    total_team_w = max(1.0, 2.0 * total_effective_w)
    mech_duel_mat = _load_mechanical_duel_matrix(hero_names) if use_mechanical_duel_prior else None

    # Base Phase-2 eligible ban rate strictly from verified-order eligible population (matching protect_co)
    p2_rate_base = (ban_p2_to_elig_counts + 0.5) / (np.maximum(ban_p2_to_elig, 1.0) + 15.0)
    prior_k_lane = 12.0
    prior_k_mech = 10.0

    def _censor_imputation(c_idx: int, t_idx: int, exp_wr_ct: float) -> tuple[float, float]:
        obs_b = float(co_ban_same[t_idx, c_idx] + 1.5 * co_p2ban_same[t_idx, c_idx])
        exp_b = float(raw_pick_counts[t_idx]) * (
            float(ban_all_counts[c_idx] + 1.5 * ban_p2_counts[c_idx]) / total_team_w
        )
        excess_b = max(0.0, obs_b - exp_b)
        b_lift = (obs_b + 5.0) / (exp_b + 5.0)
        b_z = (obs_b - exp_b) / math.sqrt(exp_b + 2.0)
        c_row, t_row = heroes_df.iloc[c_idx], heroes_df.iloc[t_idx]
        c_name = hero_names[c_idx]
        lane_cos = float(np.dot(lane_unit[c_idx], lane_unit[t_idx]))
        kit_bonus = 0.0
        if (bool(c_row["has_suppress"]) or c_name in ("Mina", "Roxie", "Baldum")) and (
            bool(t_row["has_mobility"])
            or bool(t_row["has_immunity"])
            or t_row["primary_role"] in ("Fighter", "Warrior", "Assassin")
        ):
            kit_bonus += 0.45
        if (
            bool(c_row["has_true_damage"])
            and (
                bool(t_row["has_shield"])
                or bool(t_row["has_heal_sustain"])
                or t_row["primary_role"] in ("Tank", "Fighter", "Warrior")
            )
            and (lane_cos >= 0.25 or c_name == "Mina")
        ):
            kit_bonus += 0.35
        if c_row["primary_role"] == "Assassin" and t_row["primary_role"] in ("Carry", "Marksman", "Mage"):
            kit_bonus += 0.35
        align_w = 0.0 if (lane_cos < 0.30 and kit_bonus < 0.35) else min(1.15, 0.35 + 0.85 * lane_cos + kit_bonus)
        if b_lift > 1.15 and excess_b > 1.5 and align_w > 0.0:
            g_cen = min(18.0, 0.45 * excess_b * align_w)
            p_thr = min(0.82, exp_wr_ct + 0.14 + 0.04 * min(b_z, 4.0))
            return g_cen, g_cen * p_thr
        return 0.0, 0.0

    for i in range(num_heroes):
        for j in range(num_heroes):
            if i == j:
                continue
            co_pick_mat[i, j] = math.log1p(syn_g[i, j]) / math.log1p(max(1.0, raw_pick_counts[j]))
            counter_pick_mat[i, j] = math.log1p(cnt_g[i, j]) / math.log1p(max(1.0, raw_pick_counts[j]))
            ban_target_mat[i, j] = math.log1p(ban_response_mat[i, j]) / math.log1p(max(1.0, raw_pick_counts[j]))

            exp_syn_ij = 1.0 / (1.0 + math.exp(-float(hero_base_logit[i] + hero_base_logit[j])))
            exp_cnt_ij = 1.0 / (1.0 + math.exp(-float(hero_base_logit[i] - hero_base_logit[j])))
            synergy_mat[i, j] = ((syn_w[i, j] + 12.0 * exp_syn_ij) / (syn_g[i, j] + 12.0)) - exp_syn_ij

            g_cen_fwd, w_cen_fwd = _censor_imputation(i, j, exp_cnt_ij)
            g_cen_rev, w_cen_rev = _censor_imputation(j, i, 1.0 - exp_cnt_ij)
            g_cen_ij = g_cen_fwd + g_cen_rev
            w_cen_ij = w_cen_fwd + (g_cen_rev - w_cen_rev)
            cnt_g_eff[i, j] = cnt_g[i, j] + g_cen_ij
            c_gen = ((cnt_w[i, j] + w_cen_ij + 12.0 * exp_cnt_ij) / (cnt_g[i, j] + g_cen_ij + 12.0)) - exp_cnt_ij
            if use_inlane_counter_pooling and cnt_lane_g[i, j] > 0.0:
                c_lane = ((cnt_lane_w[i, j] + 8.0 * exp_cnt_ij) / (cnt_lane_g[i, j] + 8.0)) - exp_cnt_ij
                alpha_l = float(cnt_lane_g[i, j] / (cnt_lane_g[i, j] + prior_k_lane))
                c_val = alpha_l * c_lane + (1.0 - alpha_l) * c_gen
            else:
                c_val = c_gen
            if mech_duel_mat is not None:
                w_mech = float(prior_k_mech / (cnt_g[i, j] + prior_k_mech))
                c_val += 0.08 * math.tanh(float(mech_duel_mat[i, j])) * w_mech
            counter_mat[i, j] = c_val

            exp_cb = float(raw_pick_counts[i]) * (float(ban_all_counts[j]) / total_team_w)
            lift_cb = (float(co_ban_same[i, j]) + 3.0) / (exp_cb + 3.0)
            ban_unlock_mat[i, j] = max(0.0, math.log(lift_cb)) * (math.log1p(float(co_ban_same[i, j])) / 4.0)
            exp_bb = float(ban_p1_counts[i]) * (float(ban_p1_counts[j]) / max(1.0, 4.0 * total_effective_w))
            lift_bb = (float(ban_co_p1[i, j]) + 3.0) / (exp_bb + 3.0)
            ban_chain_mat[i, j] = max(0.0, math.log(lift_bb)) * (math.log1p(float(ban_co_p1[i, j])) / 4.0)

            # Exposure-adjusted protective ban lift: P(ban i in P2 | ally j in P1, i eligible) / P(ban i in P2 | i eligible)
            opp_ij = float(protect_opp[i, j])
            if opp_ij > 0.0 and protect_co[i, j] > 0.0:
                base_r = max(float(p2_rate_base[i]), 1e-4)
                p_cond = (float(protect_co[i, j]) + 6.0 * base_r) / (opp_ij + 6.0)
                lift_p = max(0.0, math.log(max(p_cond / base_r, 1e-6)))
                protect_mat[i, j] = lift_p * (math.log1p(float(protect_co[i, j])) / 4.0)

    del all_hero_ids
    adj_copick = row_normalize_adj(co_pick_mat)
    adj_synergy = row_normalize_adj(np.maximum(synergy_mat, 0.0) * np.log1p(syn_g))
    adj_counter = row_normalize_adj(np.maximum(counter_mat, 0.0) * np.log1p(cnt_g_eff))
    adj_countered_by = row_normalize_adj(np.maximum(-counter_mat, 0.0) * np.log1p(cnt_g_eff))

    global_pick_prob = (pick_2026 + 0.5) / (pick_2026.sum() + 0.5 * num_heroes)
    global_ban1_prob = (ban_p1_2026 + 0.5) / (ban_p1_2026.sum() + 0.5 * num_heroes)
    global_ban2_prob = (ban_p2_2026 + 0.5) / (ban_p2_2026.sum() + 0.5 * num_heroes)

    pick_log_prior = np.log((pick_counts + 1.0) / (pick_counts.sum() + num_heroes)).astype(np.float32)
    ban_p1_log_prior = np.log((ban_p1_counts + 1.0) / (ban_p1_counts.sum() + num_heroes)).astype(np.float32)
    ban_p2_log_prior = np.log((ban_p2_counts + 1.0) / (ban_p2_counts.sum() + num_heroes)).astype(np.float32)
    pick_2026_log_prior = np.log(global_pick_prob).astype(np.float32)
    ban_p1_2026_log_prior = np.log(global_ban1_prob).astype(np.float32)
    ban_p2_2026_log_prior = np.log(global_ban2_prob).astype(np.float32)

    # Exposure-adjusted Phase-1 and Phase-2 ban log priors (eligible numerators match eligible denominators)
    b1_rate = (ban_p1_elig_counts + 0.5) / (np.maximum(ban_p1_elig, 1.0) + 15.0)
    has_to_p2 = float(ban_p2_to_elig.sum()) > 0.0
    b2_rate = p2_rate_base if has_to_p2 else ((ban_p2_elig_counts + 0.5) / (np.maximum(ban_p2_elig, 1.0) + 15.0))
    ban_p1_exposure_log_prior = np.log(b1_rate / max(float(b1_rate.sum()), 1e-12)).astype(np.float32)
    ban_p2_exposure_log_prior = np.log(b2_rate / max(float(b2_rate.sum()), 1e-12)).astype(np.float32)

    # Shrunk fast-vs-slow temporal momentum residuals
    pick_mom_sup = (pick_2026 / (pick_2026 + 10.0)).astype(np.float32)
    ban1_mom_sup = (ban_p1_2026 / (ban_p1_2026 + 6.0)).astype(np.float32)
    ban2_mom_sup = (ban_p2_2026 / (ban_p2_2026 + 6.0)).astype(np.float32)
    pick_momentum = (pick_mom_sup * np.clip(pick_2026_log_prior - pick_log_prior, -1.5, 1.5)).astype(np.float32)
    ban_p1_momentum = (ban1_mom_sup * np.clip(ban_p1_2026_log_prior - ban_p1_log_prior, -1.5, 1.5)).astype(np.float32)
    ban_p2_momentum = (ban2_mom_sup * np.clip(ban_p2_2026_log_prior - ban_p2_log_prior, -1.5, 1.5)).astype(np.float32)

    p1_pick_propensity = fit_phase1_pick_propensities(
        clean_train_games,
        hero_to_id,
        recency_weights=clean_recency_weights,
        rework_ord_by_id=rework_ord_by_id,
    )

    prior_strength = 25.0
    league_pick_log_priors = np.zeros((num_leagues, num_heroes), dtype=np.float32)
    league_ban_p1_log_priors = np.zeros((num_leagues, num_heroes), dtype=np.float32)
    league_ban_p2_log_priors = np.zeros((num_leagues, num_heroes), dtype=np.float32)
    for lg_i in range(num_leagues):
        p_cnt = lg_pick_counts[lg_i] + prior_strength * global_pick_prob
        b1_cnt = lg_ban_p1_counts[lg_i] + prior_strength * global_ban1_prob
        b2_cnt = lg_ban_p2_counts[lg_i] + prior_strength * global_ban2_prob
        league_pick_log_priors[lg_i] = np.log(p_cnt / p_cnt.sum())
        league_ban_p1_log_priors[lg_i] = np.log(b1_cnt / b1_cnt.sum())
        league_ban_p2_log_priors[lg_i] = np.log(b2_cnt / b2_cnt.sum())

    priors = {
        "pick_log_prior": pick_log_prior,
        "ban_p1_log_prior": ban_p1_log_prior,
        "ban_p2_log_prior": ban_p2_log_prior,
        "pick_2026_log_prior": pick_2026_log_prior,
        "ban_p1_2026_log_prior": ban_p1_2026_log_prior,
        "ban_p2_2026_log_prior": ban_p2_2026_log_prior,
        "ban_p1_exposure_log_prior": ban_p1_exposure_log_prior,
        "ban_p2_exposure_log_prior": ban_p2_exposure_log_prior,
        "pick_momentum": pick_momentum,
        "ban_p1_momentum": ban_p1_momentum,
        "ban_p2_momentum": ban_p2_momentum,
        "p1_pick_propensity": p1_pick_propensity,
        "rework_ord_by_id": dict(rework_ord_by_id),
        "league_pick_log_priors": league_pick_log_priors,
        "league_ban_p1_log_priors": league_ban_p1_log_priors,
        "league_ban_p2_log_priors": league_ban_p2_log_priors,
        "hero_base_win_adv": hero_base_win_adv,
        "hero_support": hero_support,
    }
    graphs = {
        "adj_copick": adj_copick,
        "adj_synergy": adj_synergy,
        "adj_counter": adj_counter,
        "adj_countered_by": adj_countered_by,
        "co_pick_mat": co_pick_mat,
        "counter_pick_mat": counter_pick_mat,
        "ban_target_mat": ban_target_mat,
        "ban_unlock_mat": ban_unlock_mat,
        "ban_chain_mat": ban_chain_mat,
        "protect_mat": protect_mat,
        "synergy_mat": synergy_mat,
        "counter_mat": counter_mat,
        "skill_matrix": skill_matrix,
    }
    return (
        hero_names,
        hero_to_id,
        hero_features,
        lane_probs,
        priority_scores,
        graphs,
        priors,
        train_games,
        val_games,
    )
