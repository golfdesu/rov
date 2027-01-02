"""Vectorized NumPy protective-ban censor imputation shared by SOTA training and draft stats."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import pandas as pd

_SUPPRESS_SPECIALISTS = frozenset({"Mina", "Roxie", "Baldum"})
_SUPPRESS_TARGETS = frozenset({"Fighter", "Warrior", "Assassin"})
_TRUE_DMG_TARGETS = frozenset({"Tank", "Fighter", "Warrior"})
_ASSASSIN_TARGETS = frozenset({"Carry", "Marksman", "Mage"})


def compute_counter_alignment_matrix(
    heroes_df: pd.DataFrame,
    hero_names: Sequence[str],
    lane_unit: np.ndarray,
) -> np.ndarray:
    """Return `(N, N)` alignment weight matrix `align_w[c, t]` for counter `c` vs target `t`."""
    lane_cos = np.asarray(lane_unit, dtype=np.float64) @ np.asarray(lane_unit, dtype=np.float64).T
    names_arr = np.asarray(list(hero_names), dtype=object)
    roles = heroes_df["primary_role"].fillna("").astype(str).to_numpy()
    has_suppress = heroes_df["has_suppress"].fillna(0).astype(bool).to_numpy()
    has_mobility = heroes_df["has_mobility"].fillna(0).astype(bool).to_numpy()
    has_immunity = heroes_df["has_immunity"].fillna(0).astype(bool).to_numpy()
    has_true_dmg = heroes_df["has_true_damage"].fillna(0).astype(bool).to_numpy()
    has_shield = heroes_df["has_shield"].fillna(0).astype(bool).to_numpy()
    has_heal = heroes_df["has_heal_sustain"].fillna(0).astype(bool).to_numpy()

    suppress_src = has_suppress | np.isin(names_arr, list(_SUPPRESS_SPECIALISTS))
    suppress_dst = has_mobility | has_immunity | np.isin(roles, list(_SUPPRESS_TARGETS))
    true_dst = has_shield | has_heal | np.isin(roles, list(_TRUE_DMG_TARGETS))
    is_mina = names_arr == "Mina"
    ass_src = roles == "Assassin"
    ass_dst = np.isin(roles, list(_ASSASSIN_TARGETS))

    kit_bonus = np.zeros_like(lane_cos, dtype=np.float64)
    kit_bonus += 0.45 * (suppress_src[:, None] & suppress_dst[None, :])
    kit_bonus += 0.35 * (has_true_dmg[:, None] & true_dst[None, :] & ((lane_cos >= 0.25) | is_mina[:, None]))
    kit_bonus += 0.35 * (ass_src[:, None] & ass_dst[None, :])

    return np.where((lane_cos < 0.30) & (kit_bonus < 0.35), 0.0, np.minimum(1.15, 0.35 + 0.85 * lane_cos + kit_bonus))


def compute_censor_imputation_matrices(
    co_ban_same: np.ndarray,
    co_p2ban_same: np.ndarray,
    raw_pick_counts: np.ndarray,
    ban_all_counts: np.ndarray,
    ban_p2_counts: np.ndarray,
    total_team_w: float,
    align_w: np.ndarray,
    exp_wr_mat: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized protective-ban censor imputation `(g_cen, w_cen, b_lift)` indexed `[counter, target]`.

    Matches the exact scalar formula:
        obs_b[c, t] = co_ban_same[t, c] + 1.5 * co_p2ban_same[t, c]
        exp_b[c, t] = raw_pick_counts[t] * (ban_all_counts[c] + 1.5 * ban_p2_counts[c]) / total_team_w
    """
    obs_b = np.asarray(co_ban_same, dtype=np.float64).T + 1.5 * np.asarray(co_p2ban_same, dtype=np.float64).T
    ban_rate = (np.asarray(ban_all_counts, dtype=np.float64) + 1.5 * np.asarray(ban_p2_counts, dtype=np.float64)) / max(
        1.0, float(total_team_w)
    )
    exp_b = ban_rate[:, None] * np.asarray(raw_pick_counts, dtype=np.float64)[None, :]
    excess_b = np.maximum(0.0, obs_b - exp_b)
    b_lift = (obs_b + 5.0) / (exp_b + 5.0)
    b_z = (obs_b - exp_b) / np.sqrt(exp_b + 2.0)

    active = (b_lift > 1.15) & (excess_b > 1.5) & (align_w > 0.0)
    g_cen = np.where(active, np.minimum(18.0, 0.45 * excess_b * align_w), 0.0)
    p_thr = np.minimum(0.82, exp_wr_mat + 0.14 + 0.04 * np.minimum(b_z, 4.0))
    w_cen = g_cen * p_thr
    return g_cen, w_cen, b_lift
