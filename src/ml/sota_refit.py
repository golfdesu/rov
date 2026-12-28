"""Stage-2 full-refit step budgeting, floating-point weight averaging, and shared v2.1 recipe helpers.

Used by src/ml/train_sota_model.py, src/ml/hpo_sota_optuna.py, and src/ml/compare_candidates.py.
"""

from __future__ import annotations

import json
import math
import random
from typing import Any

import numpy as np
import torch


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


def _pick_prior_mult(acting_win: float, elo_logit: float, mode: str, elo_residual_beta: float) -> float:
    if mode == "plain":
        return 1.0
    if mode == "elo_residual":
        clamped = max(-20.0, min(20.0, float(elo_logit)))
        exp_win = 1.0 / (1.0 + math.exp(-clamped))
        return float(np.clip(1.0 + elo_residual_beta * (acting_win - exp_win), 0.70, 1.30))
    return 1.25 if acting_win >= 0.5 else 0.75


def load_recipe_from_json(path) -> dict[str, Any]:
    """Load winning_recipe/recipe dict from an ablation or study JSON file."""
    if not path:
        return {}
    if not path.exists():
        raise FileNotFoundError(f"Recipe JSON file not found: {path}")
    raw = json.loads(path.read_text(encoding="utf-8"))
    loaded = raw.get("winning_recipe") or raw.get("recipe") or {}
    return dict(loaded) if isinstance(loaded, dict) else {}


def resolve_v21_recipe(args, study_cfg: dict) -> dict:
    """Unified precedence: defaults -> study_config.recipe -> --recipe-json -> --v21-full -> CLI."""
    recipe = dict(DEFAULT_V21_RECIPE)
    if isinstance(study_cfg.get("recipe"), dict):
        recipe.update(study_cfg["recipe"])
    if getattr(args, "recipe_json", None):
        recipe.update(load_recipe_from_json(args.recipe_json))
    if getattr(args, "v21_full", False):
        recipe.update(V21_FULL_RECIPE)
    if getattr(args, "legacy_target_gb", False):
        recipe["target_independent_gb"] = False
    for attr, key in (
        ("heuristic_ban_p2_weight", "heuristic_ban_p2_weight"),
        ("order_mode", "order_mode"),
        ("pick_weight_mode", "pick_weight_mode"),
        ("pick_prior_weight_mode", "pick_prior_weight_mode"),
        ("elo_residual_beta", "elo_residual_beta"),
        ("skew_sym_rank", "skew_sym_rank"),
        ("sim_swap_prob", "sim_swap_prob"),
        ("set_mass_loss_weight", "set_mass_loss_weight"),
        ("refit_avg_mode", "refit_avg_mode"),
        ("refit_ema_decay", "refit_ema_decay"),
    ):
        val = getattr(args, attr, None)
        if val is not None:
            recipe[key] = val
    for attr, key in (
        ("verified_only_ban_response", "verified_only_ban_response"),
        ("inlane_counter_pooling", "use_inlane_counter_pooling"),
        ("signed_patch_features", "use_signed_patch_features"),
        ("mechanical_duel_prior", "use_mechanical_duel_prior"),
        ("v21_ban2_features", "use_v21_ban2_features"),
        ("bipartite_lane_deficit", "use_bipartite_lane_deficit"),
        ("channel_gnn_gate", "use_channel_gnn_gate"),
        ("omit_dead_value_head", "omit_dead_value_head"),
        ("dueling_centering", "use_dueling_centering"),
        ("skew_sym_value", "use_skew_sym_value"),
        ("grouped_value_calibration", "use_grouped_value_calibration"),
        ("refit_match_steps", "refit_match_steps"),
    ):
        if getattr(args, attr, False):
            recipe[key] = True
    return recipe


def load_tuned_params(args, best_params_dir) -> tuple[dict, dict]:
    """Load Optuna best_params or top5 JSON if requested via CLI flags."""
    best_params_file = args.best_params_path or (best_params_dir / "sota_rov_best_params.json")
    top5_file = args.top5_path or (best_params_dir / "sota_rov_top5_trials.json")
    tuned: dict = {}
    study_cfg: dict = {}
    if top5_file.exists() and (args.top_rank is not None or args.use_safest):
        try:
            t5_data = json.loads(top5_file.read_text(encoding="utf-8"))
            study_cfg = t5_data.get("study_config", {})
            if args.use_safest and t5_data.get("safest_recommended_trial"):
                chosen = t5_data["safest_recommended_trial"]
                tuned = chosen.get("params", {})
                print(
                    f"Loaded [SAFEST] HPO candidate (Rank #{chosen.get('rank')}, Trial #{chosen.get('trial_number')}, "
                    f"Val={chosen.get('val_loss')}, Gap={chosen.get('overfit_gap')}): {tuned}",
                    flush=True,
                )
            elif args.top_rank is not None:
                candidates = t5_data.get("top_5_trials", [])
                if candidates:
                    chosen = candidates[min(max(0, args.top_rank - 1), len(candidates) - 1)]
                    tuned = chosen.get("params", {})
                    print(
                        f"Loaded Top-{args.top_rank} HPO candidate (Trial #{chosen.get('trial_number')}, "
                        f"Val={chosen.get('val_loss')}, Gap={chosen.get('overfit_gap')}): {tuned}",
                        flush=True,
                    )
        except Exception as e:  # noqa: BLE001
            print(f"Warning: could not read {top5_file}: {e}", flush=True)
    elif best_params_file.exists():
        try:
            bp_data = json.loads(best_params_file.read_text(encoding="utf-8"))
            study_cfg = bp_data.get("study_config", {})
            if bp_data.get("safest_recommended_trial"):
                chosen = bp_data["safest_recommended_trial"]
                tuned = chosen.get("params", bp_data.get("best_params", {}))
                print(f"Loaded safest tuned hyperparameters from {best_params_file.name}: {tuned}", flush=True)
            else:
                tuned = bp_data.get("best_params", {})
                print(f"Loaded tuned hyperparameters from {best_params_file.name}: {tuned}", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"Warning: could not read {best_params_file}: {e}", flush=True)
    return tuned, study_cfg


NO_DECAY_KEYS = (
    "neural_temp",
    "adv_scale",
    "edge_scale",
    "w_ban_edges",
    "w_pinch",
    "win_edge_scale",
    "w_ban2_v21",
    "w_momentum",
    "w_ban_win_v21",
    "skew_gate",
)

V21_FULL_RECIPE: dict[str, Any] = {
    "target_independent_gb": True,
    "heuristic_ban_p2_weight": 0.0,
    "verified_only_ban_response": True,
    "use_inlane_counter_pooling": True,
    "use_v21_ban2_features": True,
    "use_bipartite_lane_deficit": True,
    "omit_dead_value_head": True,
    "use_dueling_centering": True,
    "use_grouped_value_calibration": True,
}

DEFAULT_V21_RECIPE: dict[str, Any] = {
    "target_independent_gb": True,
    "heuristic_ban_p2_weight": 1.0,
    "order_mode": "legacy",
    "verified_only_ban_response": False,
    "use_inlane_counter_pooling": False,
    "use_signed_patch_features": False,
    "use_mechanical_duel_prior": False,
    "pick_weight_mode": "win_fixed",
    "pick_prior_weight_mode": "win_fixed",
    "elo_residual_beta": 0.5,
    "use_v21_ban2_features": False,
    "use_bipartite_lane_deficit": False,
    "use_channel_gnn_gate": False,
    "omit_dead_value_head": False,
    "use_dueling_centering": False,
    "use_skew_sym_value": False,
    "skew_sym_rank": 8,
    "use_grouped_value_calibration": False,
    "sim_swap_prob": 0.0,
    "set_mass_loss_weight": 0.0,
}

# Strictly causal baseline (target-independent GB + no future-ban heuristic P2 supervision).
CAUSAL_BASE_RECIPE: dict[str, Any] = {"heuristic_ban_p2_weight": 0.0, "order_mode": "propensity"}
VALUE_ONLY_ARMS = frozenset({"C07_grouped_calib", "C08_dueling_center", "C09_skew_sym_rank8"})

# C14_mech_duel_prior is excluded from the default ranked matrix due to indirect full-data lane/build provenance.
ABLATION_ARMS: dict[str, dict[str, Any]] = {
    "A04_clean_baseline": {**CAUSAL_BASE_RECIPE},
    "A03_legacy_order_gb_clean": {"heuristic_ban_p2_weight": 1.0, "order_mode": "legacy"},
    "B02_verified_ban_resp": {**CAUSAL_BASE_RECIPE, "verified_only_ban_response": True},
    "B03_propensity_p1_w25": {"order_mode": "propensity", "heuristic_ban_p2_weight": 0.25},
    "B05_v21_ban2_features": {**CAUSAL_BASE_RECIPE, "use_v21_ban2_features": True},
    "B08_bipartite_lanes": {**CAUSAL_BASE_RECIPE, "use_bipartite_lane_deficit": True},
    "B10_inlane_counters": {**CAUSAL_BASE_RECIPE, "use_inlane_counter_pooling": True},
    "C01_plain_pick": {**CAUSAL_BASE_RECIPE, "pick_weight_mode": "plain"},
    "C02_elo_residual_policy": {**CAUSAL_BASE_RECIPE, "pick_weight_mode": "elo_residual"},
    "C03_elo_residual_both": {
        **CAUSAL_BASE_RECIPE,
        "pick_weight_mode": "elo_residual",
        "pick_prior_weight_mode": "elo_residual",
    },
    "C04_sim_swap_25": {**CAUSAL_BASE_RECIPE, "sim_swap_prob": 0.25},
    "C05_sim_swap_50": {**CAUSAL_BASE_RECIPE, "sim_swap_prob": 0.50},
    "C06_set_mass_10": {**CAUSAL_BASE_RECIPE, "set_mass_loss_weight": 0.10},
    "C07_grouped_calib": {**CAUSAL_BASE_RECIPE, "use_grouped_value_calibration": True},
    "C08_dueling_center": {**CAUSAL_BASE_RECIPE, "use_dueling_centering": True},
    "C09_skew_sym_rank8": {**CAUSAL_BASE_RECIPE, "use_skew_sym_value": True, "skew_sym_rank": 8},
    "C10_channel_gnn_gate": {**CAUSAL_BASE_RECIPE, "use_channel_gnn_gate": True},
    "C15_signed_patch": {**CAUSAL_BASE_RECIPE, "use_signed_patch_features": True},
    "V21_core_combo": {**V21_FULL_RECIPE, "order_mode": "propensity"},
}

REFIT_REPLAY_MODES: dict[str, dict[str, Any]] = {
    "R0_epochs": {"refit_match_steps": False, "refit_avg_mode": "none"},
    "R1_matched_steps": {"refit_match_steps": True, "refit_avg_mode": "none"},
    "R2_ema": {"refit_match_steps": False, "refit_avg_mode": "ema"},
    "R3_matched_ema": {"refit_match_steps": True, "refit_avg_mode": "ema"},
    "R4_tail_avg": {"refit_match_steps": True, "refit_avg_mode": "tail"},
}


def recipe_to_cli_args(recipe: dict[str, Any]) -> list[str]:
    """Convert a recipe dict into CLI flags accepted by train_sota_model.py."""
    args: list[str] = []
    if recipe.get("target_independent_gb") is False:
        args.append("--legacy-target-gb")
    if "heuristic_ban_p2_weight" in recipe:
        args.extend(["--heuristic-ban-p2-weight", str(recipe["heuristic_ban_p2_weight"])])
    if recipe.get("order_mode") in ("legacy", "propensity"):
        args.extend(["--order-mode", str(recipe["order_mode"])])
    bool_flags = (
        ("verified_only_ban_response", "--verified-only-ban-response"),
        ("use_inlane_counter_pooling", "--inlane-counter-pooling"),
        ("use_signed_patch_features", "--signed-patch-features"),
        ("use_mechanical_duel_prior", "--mechanical-duel-prior"),
        ("use_v21_ban2_features", "--v21-ban2-features"),
        ("use_bipartite_lane_deficit", "--bipartite-lane-deficit"),
        ("use_channel_gnn_gate", "--channel-gnn-gate"),
        ("omit_dead_value_head", "--omit-dead-value-head"),
        ("use_dueling_centering", "--dueling-centering"),
        ("use_skew_sym_value", "--skew-sym-value"),
        ("use_grouped_value_calibration", "--grouped-value-calibration"),
        ("refit_match_steps", "--refit-match-steps"),
    )
    for key, flag in bool_flags:
        if recipe.get(key):
            args.append(flag)
    for key, flag in (
        ("pick_weight_mode", "--pick-weight-mode"),
        ("pick_prior_weight_mode", "--pick-prior-weight-mode"),
        ("elo_residual_beta", "--elo-residual-beta"),
        ("skew_sym_rank", "--skew-sym-rank"),
        ("sim_swap_prob", "--sim-swap-prob"),
        ("set_mass_loss_weight", "--set-mass-loss-weight"),
        ("refit_avg_mode", "--refit-avg-mode"),
        ("refit_ema_decay", "--refit-ema-decay"),
    ):
        if key in recipe and recipe[key] is not None:
            args.extend([flag, str(recipe[key])])
    return args


def model_config_from_recipe(base_cfg: dict[str, Any], recipe: dict[str, Any]) -> dict[str, Any]:
    """Attach enabled SOTA v2.1 architectural flags onto a base model_config dict."""
    cfg = dict(base_cfg)
    for key in (
        "use_v21_ban2_features",
        "use_bipartite_lane_deficit",
        "use_channel_gnn_gate",
        "omit_dead_value_head",
        "use_dueling_centering",
        "use_skew_sym_value",
        "use_grouped_value_calibration",
    ):
        if recipe.get(key):
            cfg[key] = True
    if recipe.get("use_skew_sym_value"):
        cfg["skew_sym_rank"] = int(recipe.get("skew_sym_rank", 8))
    return cfg


def aggregate_series_losses(
    per_row_losses: torch.Tensor,
    per_row_valid: torch.Tensor,
    game_series_ids: list[str],
) -> dict[str, list[float]]:
    """Aggregate per-row CE losses into {series_id: [loss_sum, step_count]} for bootstrap CIs."""
    n_games = len(game_series_ids)
    if n_games == 0 or per_row_losses.numel() < n_games * 18:
        return {}
    losses = per_row_losses[: n_games * 18].view(n_games, 18)
    valid = per_row_valid[: n_games * 18].view(n_games, 18)
    game_sums = (losses * valid.float()).sum(dim=1).tolist()
    game_cnts = valid.sum(dim=1).tolist()
    out: dict[str, list[float]] = {}
    for sid, l_sum, cnt in zip(game_series_ids, game_sums, game_cnts, strict=True):
        if cnt <= 0:
            continue
        bucket = out.get(sid)
        if bucket is None:
            out[sid] = [float(l_sum), float(cnt)]
        else:
            bucket[0] += float(l_sum)
            bucket[1] += float(cnt)
    return out


def compute_stage2_step_budget(
    best_epoch: int,
    stage1_rows: int,
    batch_size: int,
    base_epochs: int = 30,
) -> tuple[int, int]:
    """Compute exact Stage-1 optimizer update count and cosine schedule T_max in steps.

    Returns ``(target_steps, t_max_steps)`` matching ``best_epoch * ceil(stage1_rows / batch_size)``
    and ``base_epochs * ceil(stage1_rows / batch_size)``.
    """
    steps_per_epoch = max(1, math.ceil(max(1, int(stage1_rows)) / max(1, int(batch_size))))
    target_steps = max(1, int(best_epoch)) * steps_per_epoch
    t_max_steps = max(target_steps, max(1, int(base_epochs)) * steps_per_epoch)
    return target_steps, t_max_steps


class ModelWeightAverager:
    """Tracks EMA or uniform tail average over floating-point state_dict entries only.

    Integer and boolean buffers (e.g., ``perm_5``, masks) are never interpolated.
    """

    def __init__(
        self,
        model: torch.nn.Module,
        mode: str = "none",
        ema_decay: float = 0.96,
        start_frac: float = 0.60,
        tail_steps: int | None = None,
        total_planned_steps: int = 1,
    ):
        if mode not in ("none", "ema", "tail"):
            raise ValueError(f"Unsupported averaging mode: {mode}")
        self.mode = mode
        self.ema_decay = float(ema_decay)
        self.total_planned_steps = max(1, int(total_planned_steps))
        self.start_step = max(1, int(math.floor(self.total_planned_steps * float(start_frac))))
        if tail_steps is None:
            self.tail_start_step = max(1, int(math.floor(self.total_planned_steps * 0.65)))
        else:
            self.tail_start_step = max(1, self.total_planned_steps - int(tail_steps) + 1)

        self.step_count = 0
        self.avg_count = 0
        self._shadow: dict[str, torch.Tensor] | None = None
        self._float_keys = {k for k, v in model.state_dict().items() if torch.is_floating_point(v)}

    @torch.no_grad()
    def update(self, model: torch.nn.Module) -> None:
        if self.mode == "none":
            return
        self.step_count += 1
        if self.mode == "ema":
            if self.step_count < self.start_step:
                return
            state = model.state_dict()
            if self._shadow is None:
                self._shadow = {k: state[k].detach().clone() for k in self._float_keys}
                self.avg_count = 1
                return
            d = self.ema_decay
            for k in self._float_keys:
                self._shadow[k].mul_(d).add_(state[k].detach(), alpha=1.0 - d)
            self.avg_count += 1
        elif self.mode == "tail":
            if self.step_count < self.tail_start_step:
                return
            state = model.state_dict()
            if self._shadow is None:
                self._shadow = {k: state[k].detach().float().clone() for k in self._float_keys}
                self.avg_count = 1
                return
            self.avg_count += 1
            inv = 1.0 / float(self.avg_count)
            for k in self._float_keys:
                self._shadow[k].lerp_(state[k].detach().float(), inv)

    @property
    def has_average(self) -> bool:
        return self._shadow is not None and self.avg_count > 0

    @torch.no_grad()
    def apply_to(self, model: torch.nn.Module) -> bool:
        """Copy averaged floating-point weights into ``model`` in-place. Returns True if applied."""
        if not self.has_average or self._shadow is None:
            return False
        state = model.state_dict()
        for k, v in self._shadow.items():
            if k in state and torch.is_floating_point(state[k]):
                state[k].copy_(v.to(dtype=state[k].dtype, device=state[k].device))
        if hasattr(model, "invalidate_gnn_cache"):
            model.invalidate_gnn_cache()
        return True
