"""SOTA training data: graph adjacency, team Elo, recency weights, hero features, dataset loading,
draft-logic pick ordering and tensor dataset building.

Re-exported by src.ml.train_sota_model; import from there in scripts and jobs.
"""

import json
import math
import random
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
import torch
from torch.utils.data import TensorDataset

from src.ml.sota_common import (
    DATA_DIR,
    DRAFT_STEPS,
    LEAGUE_NAMES,
    LEAGUE_SAMPLE_WEIGHTS,
    MAX_HISTORY_LEN,
    encode_league_id,
    game_ordinal,
    load_hero_release_ordinals,
    load_hero_rework_ordinals,
)


def row_normalize_adj(mat: np.ndarray) -> np.ndarray:
    pos = np.maximum(mat, 0.0)
    row_sum = pos.sum(axis=1, keepdims=True)
    return (pos / np.maximum(row_sum, 1e-6)).astype(np.float32)


def _parse_game_sort_key(g: dict) -> tuple[int, int, int, str, int]:
    """Chronological sort key (year, month, day, series_id, game_number)."""
    y = int(g.get("year", 2025)) if str(g.get("year", "2025")).isdigit() else 2025
    date_str = str(g.get("date", "")).strip()
    if date_str:
        try:
            dt = datetime.strptime(date_str[:10], "%Y-%m-%d")
            return (dt.year, dt.month, dt.day, str(g.get("series_id", "")), int(g.get("game_number", 0)))
        except ValueError:
            pass
        cleaned = date_str.split("-")[0].strip()
        for fmt in ("%B %d, %Y", "%b %d, %Y"):
            try:
                dt = datetime.strptime(cleaned, fmt)
                return (dt.year, dt.month, dt.day, str(g.get("series_id", "")), int(g.get("game_number", 0)))
            except Exception:  # noqa: BLE001
                pass
    return (y, 1, 1, str(g.get("series_id", "")), int(g.get("game_number", 0)))


def compute_rolling_team_elo(
    matches_path: Path | None = None,
    k_factor: float = 24.0,
    initial_elo: float = 1500.0,
) -> dict[tuple[str, int], tuple[float, float]]:
    """Compute leak-free chronological pre-game (blue_elo, red_elo) across the match archive."""
    src_path = Path(matches_path) if matches_path is not None else (DATA_DIR / "matches_draft_full.json")
    if not src_path.exists():
        return {}
    with open(src_path, "r", encoding="utf-8") as f:
        archive = json.load(f)

    ordered = sorted(archive, key=_parse_game_sort_key)
    ratings: dict[str, float] = {}
    pre_game_elos: dict[tuple[str, int], tuple[float, float]] = {}

    for g in ordered:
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


def _compute_match_recency_weight(
    g: dict,
    ref_ordinal: int,
    half_life_days: float = 90.0,
    min_floor: float = 0.15,
) -> float:
    """Continuous exponential time-decay weight (half-life in days) * league balance weight."""
    lg_id = encode_league_id(g.get("league", ""))
    lg_mult = LEAGUE_SAMPLE_WEIGHTS[lg_id]
    if half_life_days <= 0:
        yr = int(g.get("year", 2025)) if str(g.get("year", "2025")).isdigit() else 2025
        base = 1.0 if yr >= 2026 else (0.5 if yr == 2025 else 0.2)
        return base * lg_mult
    y, m, d = _parse_game_sort_key(g)[:3]
    try:
        g_ord = datetime(y, m, d).toordinal()
    except ValueError:
        g_ord = ref_ordinal
    age_days = max(0, ref_ordinal - g_ord)
    decay = math.exp(-math.log(2.0) * age_days / float(half_life_days))
    return float(max(float(min_floor), decay) * lg_mult)


def _load_rich_hero_stat_features(
    hero_names: list[str],
    heroes_df: pd.DataFrame,
    ref_ord: int | None = None,
) -> np.ndarray:
    """Extract 12 normalized mechanical stat, skill-scaling, and patch-activity features per hero."""
    n = len(hero_names)
    out = np.zeros((n, 12), dtype=np.float32)

    level_stats_map: dict = {}
    ls_path = DATA_DIR / "hero_level_stats.json"
    if ls_path.exists():
        with open(ls_path, "r", encoding="utf-8") as f:
            level_stats_map = json.load(f).get("heroes", {})

    skills_map: dict = {}
    sk_path = DATA_DIR / "hero_skills_full.json"
    if sk_path.exists():
        with open(sk_path, "r", encoding="utf-8") as f:
            skills_map = json.load(f).get("heroes", {})

    patch_changes: list[dict] = []
    ph_path = DATA_DIR / "hero_patch_history.json"
    if ph_path.exists():
        with open(ph_path, "r", encoding="utf-8") as f:
            patch_changes = json.load(f).get("changes", [])

    # Reference date for patch recency (train horizon when provided, otherwise latest patch date)
    patch_dates: list[tuple[str, int]] = []
    max_patch_ord = 0
    for c in patch_changes:
        ds = str(c.get("date", "")).strip()
        try:
            ord_v = datetime.strptime(ds, "%Y-%m-%d").toordinal()
        except ValueError:
            ord_v = 0
        if ref_ord is not None and ord_v > ref_ord:
            continue
        if ord_v > max_patch_ord:
            max_patch_ord = ord_v
        patch_dates.append((str(c.get("hero", "")), ord_v))

    eff_patch_ref = ref_ord if ref_ord is not None else max_patch_ord
    patch_90: dict[str, int] = {}
    patch_180: dict[str, int] = {}
    if eff_patch_ref > 0:
        for h_n, ord_v in patch_dates:
            if ord_v <= 0 or ord_v > eff_patch_ref:
                continue
            age = eff_patch_ref - ord_v
            if age <= 90:
                patch_90[h_n] = patch_90.get(h_n, 0) + 1
            if age <= 180:
                patch_180[h_n] = patch_180.get(h_n, 0) + 1

    range_by_name = dict(zip(heroes_df["name"], heroes_df.get("attack_range", ["Melee"] * n), strict=False))

    for i, name in enumerate(hero_names):
        lv_entry = level_stats_map.get(name, {}).get("levels", {})
        lv1 = lv_entry.get("1", {})
        lv15 = lv_entry.get("15", {})
        hp1 = float(lv1.get("hp", 3200.0))
        hp15 = float(lv15.get("hp", 7500.0))
        atk1 = float(lv1.get("attack_damage", 160.0))
        atk15 = float(lv15.get("attack_damage", 350.0))
        arm1 = float(lv1.get("armor", 120.0))
        ms = float(lv1.get("movement_speed", 360.0))
        is_ranged = 1.0 if str(range_by_name.get(name, "")).strip().lower() == "ranged" else 0.0

        cds = []
        ad_sum = 0.0
        ap_sum = 0.0
        for sk in skills_map.get(name, []):
            cd_list = sk.get("cooldown") or []
            if cd_list and float(cd_list[0]) > 0:
                cds.append(float(cd_list[0]))
            sc = sk.get("scaling") or {}
            ad_sum += float(sc.get("ad_pct", 0.0) or 0.0) + float(sc.get("bonus_ad_pct", 0.0) or 0.0)
            ap_sum += float(sc.get("ap_pct", 0.0) or 0.0) + float(sc.get("bonus_ap_pct", 0.0) or 0.0)
        avg_cd = float(sum(cds) / len(cds)) if cds else 8.0

        out[i] = [
            hp1 / 4000.0,
            hp15 / 9000.0,
            atk1 / 200.0,
            atk15 / 450.0,
            arm1 / 180.0,
            (ms - 340.0) / 60.0,
            is_ranged,
            avg_cd / 15.0,
            min(ad_sum / 300.0, 2.5),
            min(ap_sum / 300.0, 2.5),
            min(patch_90.get(name, 0) / 3.0, 2.0),
            min(patch_180.get(name, 0) / 5.0, 2.0),
        ]

    return out


def _seed_all(seed: int) -> None:
    """Reset Python, NumPy, and PyTorch RNGs for deterministic ablation & refit runs."""
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def _apply_win_logit_scale(model, scale: float) -> None:
    """Set post-training Value Head temperature scale buffer on cross or anti-symmetric value heads."""
    with torch.no_grad():
        if getattr(model, "use_cross_value_head", False) and hasattr(model, "cross_value_head"):
            model.cross_value_head.win_logit_scale.fill_(float(scale))
        elif getattr(model, "use_anti_sym_value", False) and hasattr(model, "win_logit_scale"):
            model.win_logit_scale.fill_(float(scale))


def _get_win_logit_scale(model) -> float:
    """Read current Value Head temperature scale buffer (defaults to 1.0)."""
    if getattr(model, "use_cross_value_head", False) and hasattr(model, "cross_value_head"):
        return float(model.cross_value_head.win_logit_scale.item())
    if getattr(model, "use_anti_sym_value", False) and hasattr(model, "win_logit_scale"):
        return float(model.win_logit_scale.item())
    return 1.0


def load_sota_data_and_graphs(
    dataset_path: Path | str | None = None,
    recency_half_life: float = 90.0,
    train_ratio: float = 0.85,
    cutoff_ratio: float = 1.0,
    train_from: str | None = None,
    recency_floor: float = 0.15,
):
    """Load 130 heroes, split train/val on series boundaries, and build leak-free GNN features & graphs.

    When ``train_ratio >= 1.0`` (used for Stage-2 full-data production refit after chronological
    validation), all curated games are placed in ``train_games`` and ``val_games`` is empty so
    the GNN graphs, 37-dim hero features, lane_probs, and priors reflect the latest tournament meta.
    """
    heroes_df = pd.read_csv(DATA_DIR / "heroes_130_summary.csv").sort_values("name").reset_index(drop=True)

    hero_names = heroes_df["name"].tolist()
    hero_to_id = {name: i for i, name in enumerate(hero_names)}
    num_heroes = len(hero_names)

    if dataset_path is None:
        dataset_path = DATA_DIR / "matches_training.json"
    else:
        dataset_path = Path(dataset_path)

    if not dataset_path.exists():
        raise FileNotFoundError(
            f"Curated training dataset not found at {dataset_path}. "
            "2024 fallback is strictly forbidden by AGENTS.md rule 11."
        )

    with open(dataset_path, "r", encoding="utf-8") as f:
        games = json.load(f)

    print(f"Loaded {len(games)} draft games from {dataset_path.name}", flush=True)

    games = sorted(games, key=_parse_game_sort_key)

    # Group chronologically by series_id so no BO3/BO5/BO7 series ever splits across train and validation.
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

    if train_ratio >= 1.0:
        train_games: list[dict] = list(games)
        val_games: list[dict] = []
    elif cutoff_ratio < 1.0:
        target_scope = max(2, int(len(games) * cutoff_ratio))
        scoped_groups: list[list[dict]] = []
        scoped_count = 0
        for grp in series_groups:
            scoped_groups.append(grp)
            scoped_count += len(grp)
            if scoped_count >= target_scope and len(scoped_groups) >= 2:
                break
        val_target = max(1, int(len(games) * (1.0 - train_ratio)))
        target_train = max(1, scoped_count - val_target)
        train_games = []
        val_games = []
        for grp in scoped_groups:
            if len(train_games) < target_train:
                train_games.extend(grp)
            else:
                val_games.extend(grp)
    else:
        target_train = int(len(games) * train_ratio)
        train_games = []
        val_games = []
        for grp in series_groups:
            if len(train_games) < target_train:
                train_games.extend(grp)
            else:
                val_games.extend(grp)

    if train_from:
        min_ord = datetime.strptime(train_from, "%Y-%m-%d").toordinal()
        train_games = [g for g in train_games if game_ordinal(g) >= min_ord]
        if not train_games:
            raise ValueError(f"No train games remain on or after train_from={train_from}")

    # Look up Liquipedia lane-ordered picks strictly for keys in train_games (never val or 2024 games).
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
    ban_response_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    co_ban_same = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    co_p2ban_same = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_co_p1 = np.zeros((num_heroes, num_heroes), dtype=np.float32)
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
    # New and reworked heroes are rated only against games played on or after their effective date.
    release_ord_by_id = {
        hero_to_id[name]: rel_ord for name, rel_ord in load_hero_release_ordinals().items() if name in hero_to_id
    }
    rework_ord_by_id = {
        hero_to_id[name]: rew_ord for name, rew_ord in load_hero_rework_ordinals().items() if name in hero_to_id
    }
    rework_ord_by_id = {
        hero_to_id[name]: rew_ord
        for name, rew_ord in load_hero_rework_ordinals().items()
        if name in hero_to_id and rew_ord <= ref_train_ord
    }
    effective_ord_by_id = {**release_ord_by_id, **rework_ord_by_id}
    eligible_w = np.zeros(num_heroes, dtype=np.float64)
    for g in train_games:
        bw = g.get("blue_win")
        if bw not in (0, 1):
            continue
        lg_id = encode_league_id(g.get("league", ""))
        w = _compute_match_recency_weight(g, ref_train_ord, half_life_days=recency_half_life, min_floor=recency_floor)
        w_patch = _compute_match_recency_weight(g, ref_train_ord, half_life_days=35.0, min_floor=0.03)
        total_effective_w += w
        pre_rework: set[int] = set()
        if effective_ord_by_id:
            g_ord = game_ordinal(g)
            for hid, eff_ord in effective_ord_by_id.items():
                if g_ord >= eff_ord:
                    eligible_w[hid] += w
            if rework_ord_by_id:
                pre_rework = {hid for hid, rew_ord in rework_ord_by_id.items() if g_ord < rew_ord}
        w_2026 = w_patch
        blue_win_mult = 1.25 if bw == 1 else 0.75
        red_win_mult = 1.25 if bw == 0 else 0.75
        bp = [hero_to_id[h] for h in g["blue_picks"] if h in hero_to_id]
        rp = [hero_to_id[h] for h in g["red_picks"] if h in hero_to_id]
        bb = [hero_to_id[h] for h in g["blue_bans"] if h in hero_to_id]
        rb = [hero_to_id[h] for h in g["red_bans"] if h in hero_to_id]

        g_key = (str(g.get("series_id", "")), int(g.get("game_number", 0)))
        if g_key in train_lane_lookup:
            lane_bp_names, lane_rp_names = train_lane_lookup[g_key]
            for lane_idx, h_name in enumerate(lane_bp_names[:5]):
                if h_name in hero_to_id:
                    hid = hero_to_id[h_name]
                    if hid not in pre_rework:
                        train_lane_counts[hid, lane_idx] += w
            for lane_idx, h_name in enumerate(lane_rp_names[:5]):
                if h_name in hero_to_id:
                    hid = hero_to_id[h_name]
                    if hid not in pre_rework:
                        train_lane_counts[hid, lane_idx] += w
        elif not g.get("is_true_order", False):
            for lane_idx, h_id in enumerate(bp[:5]):
                if h_id not in pre_rework:
                    train_lane_counts[h_id, lane_idx] += w
            for lane_idx, h_id in enumerate(rp[:5]):
                if h_id not in pre_rework:
                    train_lane_counts[h_id, lane_idx] += w

        for hp in bp:
            if hp in pre_rework:
                continue
            for hb in bb:
                if hb not in pre_rework:
                    co_ban_same[hp, hb] += w
            for hb in bb[2:]:
                if hb not in pre_rework:
                    co_p2ban_same[hp, hb] += w
        for hp in rp:
            if hp in pre_rework:
                continue
            for hb in rb:
                if hb not in pre_rework:
                    co_ban_same[hp, hb] += w
            for hb in rb[2:]:
                if hb not in pre_rework:
                    co_p2ban_same[hp, hb] += w

        for h in bp:
            if h in pre_rework:
                continue
            raw_pick_counts[h] += w
            pick_counts[h] += w * blue_win_mult
            lg_pick_counts[lg_id, h] += w_2026 * blue_win_mult
            if bw == 1:
                hero_wins_train[h] += w
            pick_2026[h] += w_patch * blue_win_mult
        for h in rp:
            if h in pre_rework:
                continue
            raw_pick_counts[h] += w
            pick_counts[h] += w * red_win_mult
            lg_pick_counts[lg_id, h] += w_2026 * red_win_mult
            if bw == 0:
                hero_wins_train[h] += w
            pick_2026[h] += w_patch * red_win_mult

        p1_bans = [h for h in (bb[:2] + rb[:2]) if h >= 0 and h not in pre_rework]
        for b_i in p1_bans:
            for b_j in p1_bans:
                if b_i != b_j:
                    ban_co_p1[b_i, b_j] += w

        for h in bb[:2] + rb[:2]:
            if h in pre_rework:
                continue
            raw_ban_p1_counts[h] += 1.0
            ban_p1_counts[h] += w
            lg_ban_p1_counts[lg_id, h] += w_2026
            ban_p1_2026[h] += w_patch
        for h in bb[2:] + rb[2:]:
            if h in pre_rework:
                continue
            ban_p2_counts[h] += w
            lg_ban_p2_counts[lg_id, h] += w_2026
            ban_p2_2026[h] += w_patch

        is_to = bool(g.get("is_true_order", False))
        bp_p1 = bp[:3] if is_to else bp
        rp_p1 = rp[:3] if is_to else rp
        w_br = w if is_to else 0.5 * w
        for eb_h in rb[2:]:
            if eb_h in pre_rework:
                continue
            for bp_h in bp_p1:
                if bp_h not in pre_rework:
                    ban_response_mat[eb_h, bp_h] += w_br
        for bb_h in bb[2:]:
            if bb_h in pre_rework:
                continue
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

    # Compute hero node features, lane probabilities, and priority scores strictly from train_games.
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
    feature_list = []
    lane_probs_list = []
    skill_flags_list = []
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
        if total_p > 0:
            l_prob = lane_counts / total_p
        else:
            l_prob = np.array(role_to_lane.get(p_role, [0.2] * 5), dtype=np.float32)
        lane_probs_list.append(l_prob)

        skill_flags = [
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
        skill_flags_list.append(skill_flags)

        wp = float(raw_pick_counts[i])
        wb = float(ban_all_counts[i])
        # Pre-release / pre-rework games would count as pros skipping or using the old kit:
        # divide by eligible post-date weight, floored so a handful of games cannot blow up rates.
        hero_denom_w = (
            max(float(eligible_w[i]), NEW_HERO_MIN_ELIGIBLE_SHARE * denom_w, 1.0)
            if i in effective_ord_by_id
            else denom_w
        )
        pick_rate_pct = (wp / hero_denom_w) * 100.0
        ban_rate_pct = (wb / hero_denom_w) * 100.0
        presence_pct = ((wp + wb) / hero_denom_w) * 100.0
        smoothed_wr_pct = ((float(hero_wins_train[i]) + 3.0) / (wp + 6.0)) * 100.0
        meta_stats = [
            pick_rate_pct / 50.0,
            ban_rate_pct / 50.0,
            presence_pct / 100.0,
            (smoothed_wr_pct - 50.0) / 20.0,
        ]

        priority_scores[i] = presence_pct + 0.5 * float(raw_ban_p1_counts[i]) / 42.08
        feat_vec = np.concatenate([r_vec, l_prob, skill_flags, meta_stats]).astype(np.float32)
        feature_list.append(feat_vec)

    base_features = np.stack(feature_list, axis=0)  # (130, 25)
    rich_stat_features = _load_rich_hero_stat_features(hero_names, heroes_df, ref_ord=ref_train_ord)  # (130, 12)
    hero_features = np.concatenate([base_features, rich_stat_features], axis=1).astype(np.float32)  # (130, 37)
    lane_probs = np.stack(lane_probs_list, axis=0)  # (130, 5)
    skill_matrix = np.array(skill_flags_list, dtype=np.float32)  # (130, 10)

    co_pick_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    synergy_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    counter_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    counter_pick_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_target_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_unlock_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    ban_chain_mat = np.zeros((num_heroes, num_heroes), dtype=np.float32)
    cnt_g_eff = cnt_g.copy()
    hero_support = np.clip(raw_pick_counts / (raw_pick_counts + 15.0), 0.15, 1.0).astype(np.float32)

    hero_base_win_prob = np.clip((hero_wins_train + 5.0) / (raw_pick_counts + 10.0), 0.05, 0.95).astype(np.float32)
    hero_base_logit = np.log(hero_base_win_prob / (1.0 - hero_base_win_prob)).astype(np.float32)
    hero_base_win_adv = (hero_base_win_prob - 0.5).astype(np.float32)

    lane_norms = np.linalg.norm(lane_probs, axis=1, keepdims=True) + 1e-6
    lane_unit = lane_probs / lane_norms
    total_team_w = max(1.0, 2.0 * total_effective_w)
    ban_all_counts = ban_p1_counts + ban_p2_counts

    def get_censor_imputation_idx(c_idx: int, t_idx: int, exp_wr_ct: float) -> tuple[float, float]:
        obs_b = float(co_ban_same[t_idx, c_idx] + 1.5 * co_p2ban_same[t_idx, c_idx])
        exp_b = float(raw_pick_counts[t_idx]) * (
            float(ban_all_counts[c_idx] + 1.5 * ban_p2_counts[c_idx]) / total_team_w
        )
        excess_b = max(0.0, obs_b - exp_b)
        b_lift = (obs_b + 5.0) / (exp_b + 5.0)
        b_z = (obs_b - exp_b) / math.sqrt(exp_b + 2.0)

        c_row = heroes_df.iloc[c_idx]
        t_row = heroes_df.iloc[t_idx]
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
            # Bradley-Terry Log-Odds expected win rate + Censoring-Adjusted Empirical Bayes shrinkage (Delta-2)
            exp_syn_ij = 1.0 / (1.0 + math.exp(-float(hero_base_logit[i] + hero_base_logit[j])))
            exp_cnt_ij = 1.0 / (1.0 + math.exp(-float(hero_base_logit[i] - hero_base_logit[j])))
            synergy_mat[i, j] = ((syn_w[i, j] + 12.0 * exp_syn_ij) / (syn_g[i, j] + 12.0)) - exp_syn_ij

            g_cen_fwd, w_cen_fwd = get_censor_imputation_idx(i, j, exp_cnt_ij)
            g_cen_rev, w_cen_rev = get_censor_imputation_idx(j, i, 1.0 - exp_cnt_ij)
            g_cen_ij = g_cen_fwd + g_cen_rev
            w_cen_ij = w_cen_fwd + (g_cen_rev - w_cen_rev)
            cnt_g_eff[i, j] = cnt_g[i, j] + g_cen_ij
            counter_mat[i, j] = (
                (cnt_w[i, j] + w_cen_ij + 12.0 * exp_cnt_ij) / (cnt_g[i, j] + g_cen_ij + 12.0)
            ) - exp_cnt_ij
            exp_cb = float(raw_pick_counts[i]) * (float(ban_all_counts[j]) / total_team_w)
            lift_cb = (float(co_ban_same[i, j]) + 3.0) / (exp_cb + 3.0)
            ban_unlock_mat[i, j] = max(0.0, math.log(lift_cb)) * (math.log1p(float(co_ban_same[i, j])) / 4.0)
            exp_bb = float(ban_p1_counts[i]) * (float(ban_p1_counts[j]) / max(1.0, 4.0 * total_effective_w))
            lift_bb = (float(ban_co_p1[i, j]) + 3.0) / (exp_bb + 3.0)
            ban_chain_mat[i, j] = max(0.0, math.log(lift_bb)) * (math.log1p(float(ban_co_p1[i, j])) / 4.0)

    adj_copick = row_normalize_adj(co_pick_mat)
    adj_synergy = row_normalize_adj(np.maximum(synergy_mat, 0.0) * np.log1p(syn_g))
    adj_counter = row_normalize_adj(np.maximum(counter_mat, 0.0) * np.log1p(cnt_g_eff))
    adj_countered_by = row_normalize_adj(np.maximum(-counter_mat, 0.0) * np.log1p(cnt_g_eff))

    global_pick_prob = (pick_2026 + 0.5) / (pick_2026.sum() + 0.5 * num_heroes)
    global_ban1_prob = (ban_p1_2026 + 0.5) / (ban_p1_2026.sum() + 0.5 * num_heroes)
    global_ban2_prob = (ban_p2_2026 + 0.5) / (ban_p2_2026.sum() + 0.5 * num_heroes)

    # Hierarchical Dirichlet smoothing toward performance-adjusted global 2026 distribution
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
        "pick_log_prior": np.log((pick_counts + 1.0) / (pick_counts.sum() + num_heroes)).astype(np.float32),
        "ban_p1_log_prior": np.log((ban_p1_counts + 1.0) / (ban_p1_counts.sum() + num_heroes)).astype(np.float32),
        "ban_p2_log_prior": np.log((ban_p2_counts + 1.0) / (ban_p2_counts.sum() + num_heroes)).astype(np.float32),
        "pick_2026_log_prior": np.log(global_pick_prob).astype(np.float32),
        "ban_p1_2026_log_prior": np.log(global_ban1_prob).astype(np.float32),
        "ban_p2_2026_log_prior": np.log(global_ban2_prob).astype(np.float32),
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


def order_team_picks_by_draft_logic(team_picks_ids, enemy_phase2_ban_ids, lane_probs, priority_scores):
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


SIMULTANEOUS_PARTNER_STEP = {5: 6, 7: 8, 15: 16}


def build_tensor_dataset(
    games,
    hero_to_id,
    lane_probs,
    priority_scores,
    augment_factor=1,
    team_elo_lookup: dict[tuple[str, int], tuple[float, float]] | None = None,
    recency_half_life: float = 90.0,
    recency_floor: float = 0.15,
):
    """
    Pre-build contiguous PyTorch TensorDataset in memory.
    When augment_factor >= 2, only swaps simultaneous double-pick turns within the SAME phase
    (e.g., Blue P2<->P3, Blue P4<->P5, Red P1<->P2) without corrupting Phase 1 vs Phase 2 boundaries.
    """
    num_heroes = len(hero_to_id)
    valid_games = []
    for g in games:
        bp = [hero_to_id[h] for h in g["blue_picks"] if h in hero_to_id]
        rp = [hero_to_id[h] for h in g["red_picks"] if h in hero_to_id]
        bb = [hero_to_id.get(h, -1) for h in g["blue_bans"]]
        rb = [hero_to_id.get(h, -1) for h in g["red_bans"]]
        if (
            len(bp) == 5
            and len(rp) == 5
            and len(bb) == 4
            and len(rb) == 4
            and (sum(1 for x in bb if x == -1) + sum(1 for x in rb if x == -1) <= 1)
            and g.get("blue_win") in (0, 1)
        ):
            valid_games.append((g, bp, rp, bb, rb))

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

    elo_to_logit = math.log(10.0) / 400.0
    release_ord_by_id = {
        hero_to_id[name]: rel_ord for name, rel_ord in load_hero_release_ordinals().items() if name in hero_to_id
    }
    rework_ord_by_id = {
        hero_to_id[name]: rew_ord for name, rew_ord in load_hero_rework_ordinals().items() if name in hero_to_id
    }
    ref_ord = (
        max(datetime(*_parse_game_sort_key(g)[:3]).toordinal() for g, *_ in valid_games)
        if valid_games
        else datetime(2026, 1, 1).toordinal()
    )
    row_idx = 0
    for g, b_picks_raw, r_picks_raw, b_bans, r_bans in valid_games:
        b_gban = [hero_to_id[h] for h in g.get("blue_global_bans", []) if h in hero_to_id]
        r_gban = [hero_to_id[h] for h in g.get("red_global_bans", []) if h in hero_to_id]
        year_val = int(g.get("year", 2026)) if str(g.get("year", "2026")).isdigit() else 2026
        lg_id = encode_league_id(g.get("league", ""))
        lg_vec = [1.0 if i == lg_id else 0.0 for i in range(4)]
        recency_w = _compute_match_recency_weight(g, ref_ord, half_life_days=recency_half_life, min_floor=recency_floor)
        g_ord = game_ordinal(g)
        # Heroes not yet released or pre-rework were unavailable in their current kit: keep them out of softmax.
        unreleased = [hid for hid, rel_ord in release_ord_by_id.items() if rel_ord > g_ord]
        pre_rework = {hid for hid, rew_ord in rework_ord_by_id.items() if rew_ord > g_ord}
        blue_win = int(g["blue_win"])
        is_true_order = bool(g.get("is_true_order", False))

        b_elo, r_elo = (
            team_elo_lookup.get((str(g.get("series_id", "")), int(g.get("game_number", 0))), (1500.0, 1500.0))
            if team_elo_lookup
            else (1500.0, 1500.0)
        )
        blue_elo_logit = float((b_elo - r_elo) * elo_to_logit)

        if is_true_order:
            bp_canonical = list(b_picks_raw)
            rp_canonical = list(r_picks_raw)
        else:
            r_p2_bans = [x for x in r_bans[2:4] if x != -1]
            b_p2_bans = [x for x in b_bans[2:4] if x != -1]
            bp_canonical = order_team_picks_by_draft_logic(b_picks_raw, r_p2_bans, lane_probs, priority_scores)
            rp_canonical = order_team_picks_by_draft_logic(r_picks_raw, b_p2_bans, lane_probs, priority_scores)

        orderings = [(bp_canonical, rp_canonical)]
        if eff_aug >= 2:
            # Swap only simultaneous double-pick turns within the same phase:
            # Blue simultaneous: (P2, P3) and (P4, P5); Red simultaneous: (P1, P2)
            bp_swap = [bp_canonical[0], bp_canonical[2], bp_canonical[1], bp_canonical[4], bp_canonical[3]]
            rp_swap = [rp_canonical[1], rp_canonical[0], rp_canonical[2], rp_canonical[3], rp_canonical[4]]
            orderings.append((bp_swap, rp_swap))

        for bp_seq, rp_seq in orderings:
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

            cur_b_bans, cur_r_bans = [], []
            cur_b_picks, cur_r_picks = [], []
            history_events = []

            for step_idx, phase, action_type, side in DRAFT_STEPS:
                target_hero = step_targets[step_idx]
                if side == 0:
                    ally_picks, enemy_picks = cur_b_picks, cur_r_picks
                    ally_bans, enemy_bans = cur_b_bans, cur_r_bans
                    ally_gbans, enemy_gbans = b_gban, r_gban
                    acting_win = float(blue_win == 1)
                else:
                    ally_picks, enemy_picks = cur_r_picks, cur_b_picks
                    ally_bans, enemy_bans = cur_r_bans, cur_b_bans
                    ally_gbans, enemy_gbans = r_gban, b_gban
                    acting_win = float(blue_win == 0)

                for h in ally_picks:
                    ap_arr[row_idx, h] = 1.0
                    mask_arr[row_idx, h] = True
                for h in enemy_picks:
                    ep_arr[row_idx, h] = 1.0
                    mask_arr[row_idx, h] = True
                for h in ally_bans:
                    if h != -1:
                        ab_arr[row_idx, h] = 1.0
                        mask_arr[row_idx, h] = True
                for h in enemy_bans:
                    if h != -1:
                        eb_arr[row_idx, h] = 1.0
                        mask_arr[row_idx, h] = True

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

                for h in ally_gbans:
                    if not mask_arr[row_idx, h] or action_type == 1:
                        agb_arr[row_idx, h] = 1.0
                for h in enemy_gbans:
                    if not mask_arr[row_idx, h] or action_type == 0:
                        egb_arr[row_idx, h] = 1.0

                is_missing_step = target_hero == -1
                is_pre_rework_target = not is_missing_step and target_hero in pre_rework
                safe_target = 0 if is_missing_step else target_hero
                if not is_missing_step:
                    mask_arr[row_idx, target_hero] = False
                    agb_arr[row_idx, target_hero] = 0.0
                    egb_arr[row_idx, target_hero] = 0.0

                if is_true_order and step_idx in SIMULTANEOUS_PARTNER_STEP:
                    partner_h = step_targets[SIMULTANEOUS_PARTNER_STEP[step_idx]]
                    if partner_h >= 0 and partner_h != target_hero and partner_h not in pre_rework:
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
                elo_logit_arr[row_idx] = blue_elo_logit if side == 0 else -blue_elo_logit
                step_idx_arr[row_idx] = step_idx

                # Decoupled supervision:
                # 1. Win-value loss applies to valid observed steps (zeroed on missing ban steps so target=0 is not blamed)
                win_weight_arr[row_idx] = 0.0 if is_missing_step else recency_w

                # 2. Policy loss applies to all bans (chronological on Liquipedia) and verified picks,
                #    with Advantage-Weighted Policy Imitation (1.25x for winning side picks, 0.75x for losing side picks)
                #    For missing ban steps, pol_weight is strictly 0.0 (Masked Loss: no gradient)
                if is_missing_step or is_pre_rework_target:
                    pol_weight_arr[row_idx] = 0.0
                elif action_type == 0:
                    pol_weight_arr[row_idx] = recency_w
                elif is_true_order:
                    win_mult = 1.25 if acting_win >= 0.5 else 0.75
                    pol_weight_arr[row_idx] = recency_w * win_mult
                else:
                    pol_weight_arr[row_idx] = 0.0

                if not is_missing_step:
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

    return TensorDataset(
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
