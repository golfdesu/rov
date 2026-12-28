"""Train the SOTA RoVDraftGNNTransformer (local CPU or ERAWAN H100): CLI arguments and training loop.

Data loading lives in src/ml/sota_data.py, tensor building in src/ml/sota_tensors.py,
the model in src/ml/sota_model.py, loss/calibration/eval in src/ml/sota_eval.py,
and refit/recipe helpers in src/ml/sota_refit.py. Public names are re-exported here.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import torch
import torch.nn.functional as F
from torch import nn
from torch.utils.data import DataLoader

_REPO_ROOT = str(Path(__file__).resolve().parents[2])
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from src.ml.compare_candidates import average_by_half_life, games_from, summarize_metrics, summarize_stage
from src.ml.sota_common import (
    BEST_PARAMS_DIR,
    DATA_DIR,
    DRAFT_STEPS,
    HAS_MLFLOW,
    MAX_HISTORY_LEN,
    MODEL_DIR,
    PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS,
    SEED,
    encode_league_id,
    get_league_vector,
    mlflow,
)
from src.ml.sota_data import (
    _apply_win_logit_scale,
    _compute_match_recency_weight,
    _seed_all,
    build_tensor_dataset,
    compute_rolling_team_elo,
    load_sota_data_and_graphs,
    order_team_picks_by_draft_logic,
    row_normalize_adj,
)
from src.ml.sota_eval import (
    calibrate_grouped_value_temperatures,
    calibrate_value_head_temperature,
    compute_policy_step_loss,
    evaluate_sota_model,
)
from src.ml.sota_model import GPUTensorBatcher, RoVDraftGNNTransformer
from src.ml.sota_refit import (
    NO_DECAY_KEYS,
    ModelWeightAverager,
    aggregate_series_losses,
    compute_stage2_step_budget,
    load_tuned_params,
    model_config_from_recipe,
    resolve_v21_recipe,
)

__all__ = [
    "BEST_PARAMS_DIR",
    "build_tensor_dataset",
    "calibrate_grouped_value_temperatures",
    "calibrate_value_head_temperature",
    "_compute_match_recency_weight",
    "compute_policy_step_loss",
    "compute_rolling_team_elo",
    "DATA_DIR",
    "DRAFT_STEPS",
    "encode_league_id",
    "evaluate_sota_model",
    "get_league_vector",
    "GPUTensorBatcher",
    "HAS_MLFLOW",
    "load_sota_data_and_graphs",
    "main",
    "MAX_HISTORY_LEN",
    "MODEL_DIR",
    "order_team_picks_by_draft_logic",
    "parse_args",
    "PERFORMANCE_GLOBAL_LEAGUE_WEIGHTS",
    "RoVDraftGNNTransformer",
    "row_normalize_adj",
    "SEED",
]


def parse_args():
    parser = argparse.ArgumentParser(description="Train SOTA RoVDraftGNNTransformer (Local CPU or ERAWAN H100 GPU)")
    parser.add_argument("--preset", choices=["local", "h100"], default="local")
    parser.add_argument("--d-model", type=int, default=None)
    parser.add_argument("--nhead", type=int, default=None)
    parser.add_argument("--num-layers", type=int, default=None)
    parser.add_argument("--dropout", type=float, default=None)
    parser.add_argument("--neural-scale", type=float, default=None)
    parser.add_argument("--epochs", type=int, default=None)
    parser.add_argument("--batch-size", type=int, default=None)
    parser.add_argument("--augment-factor", type=int, choices=[1, 2], default=None)
    parser.add_argument("--lr", type=float, default=None)
    parser.add_argument("--weight-decay", type=float, default=None)
    parser.add_argument("--label-smoothing", type=float, default=None)
    parser.add_argument("--win-loss-weight", type=float, default=None)
    parser.add_argument("--elo-deconfound", action="store_true")
    parser.add_argument("--cross-value-head", action="store_true")
    parser.add_argument("--global-ban-context", action="store_true")
    parser.add_argument("--legacy-v1", action="store_true")
    parser.add_argument("--recency-half-life", type=float, default=None)
    parser.add_argument("--ablate-half-life", type=float, nargs="+", default=None)
    parser.add_argument("--seeds", type=int, nargs="+", default=[SEED])
    parser.add_argument("--slice-from", default=None)
    parser.add_argument("--cutoff-ratio", type=float, default=1.0)
    parser.add_argument("--train-from", default=None)
    parser.add_argument("--recency-floor", type=float, default=0.15)
    parser.add_argument("--metrics-out", type=Path, default=None)
    parser.add_argument("--refit-full", action="store_true")
    parser.add_argument("--top-rank", type=int, default=None, choices=[1, 2, 3, 4, 5])
    parser.add_argument("--use-safest", action="store_true")
    parser.add_argument("--dataset-path", type=Path, default=None)
    parser.add_argument("--output-model-path", type=Path, default=None)
    parser.add_argument("--top5-path", type=Path, default=None)
    parser.add_argument("--best-params-path", type=Path, default=None)

    # SOTA v2.1 data, supervision, architecture, and Stage-2 refit flags
    parser.add_argument("--v21-full", action="store_true", help="Enable the clean SOTA v2.1 bundle")
    parser.add_argument("--legacy-target-gb", action="store_true", help="Opt out of target-independent GB encoding")
    parser.add_argument("--heuristic-ban-p2-weight", type=float, default=None)
    parser.add_argument("--order-mode", choices=["legacy", "propensity"], default=None)
    parser.add_argument("--verified-only-ban-response", action="store_true")
    parser.add_argument("--inlane-counter-pooling", action="store_true")
    parser.add_argument("--signed-patch-features", action="store_true")
    parser.add_argument("--mechanical-duel-prior", action="store_true")
    parser.add_argument("--pick-weight-mode", choices=["win_fixed", "plain", "elo_residual"], default=None)
    parser.add_argument("--pick-prior-weight-mode", choices=["win_fixed", "plain", "elo_residual"], default=None)
    parser.add_argument("--elo-residual-beta", type=float, default=None)
    parser.add_argument("--v21-ban2-features", action="store_true")
    parser.add_argument("--bipartite-lane-deficit", action="store_true")
    parser.add_argument("--channel-gnn-gate", action="store_true")
    parser.add_argument("--omit-dead-value-head", action="store_true")
    parser.add_argument("--dueling-centering", action="store_true")
    parser.add_argument("--skew-sym-value", action="store_true")
    parser.add_argument("--skew-sym-rank", type=int, default=None)
    parser.add_argument("--grouped-value-calibration", action="store_true")
    parser.add_argument("--sim-swap-prob", type=float, default=None)
    parser.add_argument("--set-mass-loss-weight", type=float, default=None)
    parser.add_argument("--refit-match-steps", action="store_true")
    parser.add_argument("--refit-avg-mode", choices=["none", "ema", "tail"], default=None)
    parser.add_argument("--refit-ema-decay", type=float, default=None)
    parser.add_argument("--recipe-json", type=Path, default=None, help="Optional JSON containing winning_recipe/recipe")
    return parser.parse_args()


def main():
    global HAS_MLFLOW
    args = parse_args()
    tuned, study_cfg = load_tuned_params(args, BEST_PARAMS_DIR)
    recipe = resolve_v21_recipe(args, study_cfg)

    if args.preset == "h100":
        d_model = args.d_model or tuned.get("d_model", 256)
        nhead = args.nhead or tuned.get("nhead", 4)
        num_layers = args.num_layers or tuned.get("num_layers", 1)
        dropout = args.dropout if args.dropout is not None else tuned.get("dropout", 0.2513)
        neural_scale = args.neural_scale if args.neural_scale is not None else tuned.get("neural_scale", 1.3326)
        epochs = args.epochs or 30
        batch_size = args.batch_size or tuned.get("batch_size", 512)
        augment_factor = args.augment_factor or tuned.get("augment_factor", 1)
        lr = args.lr or tuned.get("lr", 0.001211)
        weight_decay = args.weight_decay if args.weight_decay is not None else tuned.get("weight_decay", 0.001459)
        label_smoothing = (
            args.label_smoothing if args.label_smoothing is not None else tuned.get("label_smoothing", 0.0395)
        )
        win_loss_weight = (
            args.win_loss_weight if args.win_loss_weight is not None else tuned.get("win_loss_weight", 0.1266)
        )
    else:
        d_model = args.d_model or tuned.get("d_model", 128)
        nhead = args.nhead or tuned.get("nhead", 4)
        num_layers = args.num_layers or tuned.get("num_layers", 1)
        dropout = args.dropout if args.dropout is not None else tuned.get("dropout", 0.20)
        neural_scale = args.neural_scale if args.neural_scale is not None else tuned.get("neural_scale", 0.65)
        epochs = args.epochs or 8
        batch_size = args.batch_size or 512
        augment_factor = args.augment_factor or 1
        lr = args.lr or 2.0e-3
        weight_decay = args.weight_decay if args.weight_decay is not None else 5e-3
        label_smoothing = args.label_smoothing if args.label_smoothing is not None else 0.04
        win_loss_weight = args.win_loss_weight if args.win_loss_weight is not None else 0.20

    refit_avg_mode = args.refit_avg_mode or recipe.get("refit_avg_mode") or study_cfg.get("refit_avg_mode", "none")
    refit_ema_decay = float(
        args.refit_ema_decay if args.refit_ema_decay is not None else recipe.get("refit_ema_decay", 0.96)
    )
    refit_match_steps = bool(
        args.refit_match_steps or recipe.get("refit_match_steps") or study_cfg.get("refit_match_steps", False)
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True

    use_v2 = not args.legacy_v1
    recency_half_life = (
        float(args.recency_half_life)
        if args.recency_half_life is not None
        else float(study_cfg.get("recency_half_life", 45.0))
    )
    use_global_ban_ctx = bool(args.global_ban_context or study_cfg.get("use_global_ban_context", use_v2))
    use_elo_deconfound = bool(args.elo_deconfound or study_cfg.get("elo_deconfound", use_v2))
    use_cross_value = bool(args.cross_value_head or study_cfg.get("use_cross_value_head", False))
    use_anti_sym_value = bool(study_cfg.get("use_anti_sym_value", use_v2 and not use_cross_value))
    pre_norm = bool(study_cfg.get("pre_norm", False))
    cosine_policy = bool(study_cfg.get("cosine_policy", False))
    use_ban_unlock_edges = bool(study_cfg.get("use_ban_unlock_edges", use_v2))
    use_dual_global_ban = bool(study_cfg.get("use_dual_global_ban", use_v2))
    max_neural_temp = float(study_cfg.get("max_neural_temp", 3.0 if use_v2 else 1.5))

    need_elo = (
        use_elo_deconfound
        or recipe.get("pick_weight_mode") == "elo_residual"
        or recipe.get("pick_prior_weight_mode") == "elo_residual"
    )
    team_elo_lookup = compute_rolling_team_elo() if need_elo else None
    if need_elo and team_elo_lookup is not None:
        print(f"Loaded leak-free rolling Team Elo for {len(team_elo_lookup):,} game records.", flush=True)

    base_model_config: dict = {
        "d_model": d_model,
        "nhead": nhead,
        "num_layers": num_layers,
        "dropout": dropout,
        "neural_scale": neural_scale,
    }
    if use_cross_value:
        base_model_config["use_cross_value_head"] = True
    if use_anti_sym_value:
        base_model_config["use_anti_sym_value"] = True
    if use_global_ban_ctx:
        base_model_config["use_global_ban_context"] = True
    if pre_norm:
        base_model_config["pre_norm"] = True
    if cosine_policy:
        base_model_config["cosine_policy"] = True
    if use_ban_unlock_edges:
        base_model_config["use_ban_unlock_edges"] = True
    if use_dual_global_ban:
        base_model_config["use_dual_global_ban"] = True
    if abs(max_neural_temp - 1.5) > 1e-6:
        base_model_config["max_neural_temp"] = max_neural_temp
    model_config = model_config_from_recipe(base_model_config, recipe)

    use_amp = device.type == "cuda" and torch.cuda.is_bf16_supported()
    out_model_path = args.output_model_path or (MODEL_DIR / "sota_draft_gnn_transformer.pt")

    def _run_training_stage(
        stage_half_life: float,
        train_ratio: float,
        max_epochs: int,
        scheduler_t_max: int,
        stage_label: str,
        fixed_win_scale: float | None = None,
        fixed_group_scales: list[float] | None = None,
        stage_seed: int = SEED,
        stage_cutoff_ratio: float = 1.0,
        target_steps: int | None = None,
        scheduler_t_max_steps: int | None = None,
        avg_mode: str = "none",
    ) -> dict:
        _seed_all(stage_seed)
        t_stage = time.time()
        (
            hero_names,
            hero_to_id,
            hero_features,
            lane_probs,
            priority_scores,
            graphs,
            priors,
            train_games,
            val_games,
        ) = load_sota_data_and_graphs(
            args.dataset_path,
            recency_half_life=stage_half_life,
            train_ratio=train_ratio,
            cutoff_ratio=stage_cutoff_ratio,
            train_from=args.train_from,
            recency_floor=args.recency_floor,
            verified_only_ban_response=bool(recipe["verified_only_ban_response"]),
            use_inlane_counter_pooling=bool(recipe["use_inlane_counter_pooling"]),
            use_signed_patch_features=bool(recipe["use_signed_patch_features"]),
            use_mechanical_duel_prior=bool(recipe["use_mechanical_duel_prior"]),
            pick_prior_weight_mode=str(recipe["pick_prior_weight_mode"]),
            elo_residual_beta=float(recipe["elo_residual_beta"]),
            team_elo_lookup=team_elo_lookup,
        )

        ds_shared_kwargs = {
            "team_elo_lookup": team_elo_lookup,
            "recency_half_life": stage_half_life,
            "recency_floor": args.recency_floor,
            "target_independent_gb": bool(recipe["target_independent_gb"]),
            "heuristic_ban_p2_weight": float(recipe["heuristic_ban_p2_weight"]),
            "order_mode": str(recipe["order_mode"]),
            "p1_pick_propensity": priors.get("p1_pick_propensity"),
            "pick_weight_mode": str(recipe["pick_weight_mode"]),
            "elo_residual_beta": float(recipe["elo_residual_beta"]),
            "rework_ord_by_id": priors.get("rework_ord_by_id"),
        }
        train_ds = build_tensor_dataset(
            train_games, hero_to_id, lane_probs, priority_scores, augment_factor=augment_factor, **ds_shared_kwargs
        )
        has_val = len(val_games) > 0
        if has_val:
            val_ds = build_tensor_dataset(
                val_games, hero_to_id, lane_probs, priority_scores, augment_factor=1, **ds_shared_kwargs
            )
            print(
                f"[{args.preset.upper()} | {stage_label}] Train steps: {len(train_ds):,} ({len(train_games)}g) | "
                f"Val steps: {len(val_ds):,} ({len(val_games)}g) | built in {time.time() - t_stage:.1f}s",
                flush=True,
            )
        else:
            val_ds = None
            print(
                f"[{args.preset.upper()} | {stage_label}] Refit steps: {len(train_ds):,} ({len(train_games)}g) | "
                f"built in {time.time() - t_stage:.1f}s",
                flush=True,
            )

        sim_swap_prob = float(recipe.get("sim_swap_prob", 0.0))
        if device.type == "cuda":
            train_loader = GPUTensorBatcher(
                train_ds,
                batch_size=batch_size,
                shuffle=True,
                device=device,
                sim_swap_prob=sim_swap_prob,
                swap_seed=stage_seed + 1000,
            )
            val_loader = GPUTensorBatcher(val_ds, batch_size=2048, shuffle=False, device=device) if has_val else None
        else:
            train_loader = DataLoader(train_ds, batch_size=batch_size, shuffle=True)
            val_loader = DataLoader(val_ds, batch_size=1024, shuffle=False) if has_val else None

        model = RoVDraftGNNTransformer(
            num_heroes=len(hero_names),
            hero_features=hero_features,
            lane_probs=lane_probs,
            graphs=graphs,
            priors=priors,
            **model_config,
        ).to(device)
        total_params = sum(p.numel() for p in model.parameters() if p.requires_grad)

        elo_alpha_param = (
            nn.Parameter(torch.tensor(0.5, dtype=torch.float32, device=device)) if use_elo_deconfound else None
        )
        side_bias_param = (
            nn.Parameter(torch.tensor(0.0, dtype=torch.float32, device=device)) if use_elo_deconfound else None
        )
        decay_params = [
            p for n, p in model.named_parameters() if p.requires_grad and not any(k in n for k in NO_DECAY_KEYS)
        ]
        no_decay_params = [
            p for n, p in model.named_parameters() if p.requires_grad and any(k in n for k in NO_DECAY_KEYS)
        ]
        if elo_alpha_param is not None:
            no_decay_params.append(elo_alpha_param)
        if side_bias_param is not None:
            no_decay_params.append(side_bias_param)
        optimizer = torch.optim.AdamW(
            [{"params": decay_params, "weight_decay": weight_decay}, {"params": no_decay_params, "weight_decay": 0.0}],
            lr=lr,
        )
        step_wise_sched = scheduler_t_max_steps is not None and target_steps is not None
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
            optimizer, T_max=max(1, int(scheduler_t_max_steps if step_wise_sched else scheduler_t_max))
        )
        planned_steps = (
            int(target_steps) if target_steps is not None else max(1, max_epochs * max(1, len(train_loader)))
        )
        averager = ModelWeightAverager(
            model, mode=avg_mode, ema_decay=refit_ema_decay, total_planned_steps=planned_steps
        )
        set_mass_w = float(recipe.get("set_mass_loss_weight", 0.0))

        def _compute_step_loss(batch_tensors):
            ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, target, win_lbl = batch_tensors[:14]
            sw_pol = batch_tensors[14] if len(batch_tensors) > 14 else torch.ones_like(win_lbl)
            sw_win = batch_tensors[15] if len(batch_tensors) > 15 else sw_pol
            elo_diff = batch_tensors[16] if len(batch_tensors) > 16 else torch.zeros_like(win_lbl)
            agb = batch_tensors[18] if len(batch_tensors) > 18 else None
            egb = batch_tensors[19] if len(batch_tensors) > 19 else None
            partner_t = batch_tensors[20] if (use_v2 and len(batch_tensors) > 20) else None
            if model.use_dual_global_ban and agb is not None and egb is not None:
                policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, agb, egb)
            else:
                policy_logits, q_win_logits = model(ap, ep, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)
            if use_v2:
                pol_raw = compute_policy_step_loss(
                    policy_logits,
                    target,
                    mask,
                    partner_target=partner_t,
                    label_smoothing=label_smoothing,
                    set_mass_loss_weight=set_mass_w,
                )
            else:
                pol_raw = F.cross_entropy(policy_logits, target, label_smoothing=label_smoothing, reduction="none")
            pol_loss = (pol_raw * sw_pol).sum() / torch.clamp(sw_pol.sum(), min=1e-5)
            chosen_q = q_win_logits.gather(1, target.unsqueeze(1)).squeeze(1)
            if elo_alpha_param is not None:
                chosen_q = chosen_q + F.softplus(elo_alpha_param) * elo_diff
            if side_bias_param is not None:
                chosen_q = chosen_q + side_bias_param * (1.0 - 2.0 * mctx[:, 3])
            win_raw = F.binary_cross_entropy_with_logits(chosen_q, win_lbl, reduction="none")
            win_loss = (win_raw * sw_win).sum() / torch.clamp(sw_win.sum(), min=1e-5)
            return policy_logits, pol_loss + win_loss_weight * win_loss, sw_pol, target

        best_val_loss = float("inf")
        best_train_pol_loss = 0.0
        best_metrics = None
        best_win_acc = 0.0
        best_epoch = 1
        best_state_dict: dict[str, torch.Tensor] | None = None
        best_elo_alpha_val = 0.5
        best_side_bias_val = 0.0
        patience = 8
        bad_epochs = 0
        final_train_pol_loss = 0.0
        global_steps = 0
        loop_epochs = (
            max_epochs if not step_wise_sched else max(1, (target_steps + len(train_loader) - 1) // len(train_loader))
        )

        for epoch in range(1, loop_epochs + 1):
            ep_start = time.time()
            model.train()
            train_pol_loss_t = torch.zeros((), dtype=torch.float64, device=device)
            train_n_t = torch.zeros((), dtype=torch.float64, device=device)
            for batch in train_loader:
                if target_steps is not None and global_steps >= target_steps:
                    break
                if batch[0].device != device:
                    batch = [x.to(device, non_blocking=True) for x in batch]
                optimizer.zero_grad(set_to_none=True)
                if use_amp:
                    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                        policy_logits, loss, sw_pol, target = _compute_step_loss(batch)
                else:
                    policy_logits, loss, sw_pol, target = _compute_step_loss(batch)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                if elo_alpha_param is not None:
                    torch.nn.utils.clip_grad_norm_([elo_alpha_param], 1.0)
                if side_bias_param is not None:
                    torch.nn.utils.clip_grad_norm_([side_bias_param], 1.0)
                optimizer.step()
                global_steps += 1
                if step_wise_sched:
                    scheduler.step()
                averager.update(model)
                with torch.no_grad():
                    train_mask = sw_pol > 0
                    mf = train_mask.to(torch.float64)
                    per_ce = F.cross_entropy(policy_logits, target, reduction="none").to(torch.float64)
                    train_pol_loss_t = train_pol_loss_t + (per_ce * mf).sum()
                    train_n_t = train_n_t + mf.sum()

            if not step_wise_sched:
                scheduler.step()
            t_sum, t_cnt = torch.stack([train_pol_loss_t, train_n_t]).cpu().tolist()
            train_loss_display = t_sum / max(1.0, t_cnt)
            final_train_pol_loss = train_loss_display

            if val_loader is not None:
                cur_elo_alpha = float(F.softplus(elo_alpha_param).item()) if elo_alpha_param is not None else 0.0
                val_loss, val_metrics, val_win_acc = evaluate_sota_model(
                    model, val_loader, device, elo_alpha=cur_elo_alpha
                )
                ov = val_metrics["overall"]
                tot = max(1, ov["total"])
                we = val_metrics.get("win_eval", {})
                is_best = val_loss < best_val_loss
                marker = " *BEST*" if is_best else ""
                print(
                    f"  Epoch {epoch:02d}/{loop_epochs:02d} ({time.time() - ep_start:.1f}s) | "
                    f"Pol: {train_loss_display:.4f} | Val: {val_loss:.4f} | "
                    f"T1: {ov['top1'] / tot * 100:.2f}% | T5: {ov['top5'] / tot * 100:.2f}% | "
                    f"Win: {val_win_acc:.1f}% | Brier: {we.get('terminal_brier', 0.0):.4f}{marker}",
                    flush=True,
                )
                if is_best:
                    best_val_loss = val_loss
                    best_train_pol_loss = train_loss_display
                    best_metrics = val_metrics
                    best_win_acc = val_win_acc
                    best_epoch = epoch
                    best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
                    if elo_alpha_param is not None:
                        best_elo_alpha_val = float(elo_alpha_param.detach().item())
                    if side_bias_param is not None:
                        best_side_bias_val = float(side_bias_param.detach().item())
                    bad_epochs = 0
                else:
                    bad_epochs += 1
                    if bad_epochs >= patience:
                        print(f"  Early stopping at epoch {epoch} (best Val={best_val_loss:.4f})", flush=True)
                        break
            else:
                print(
                    f"  [Refit] Epoch {epoch:02d}/{loop_epochs:02d} ({time.time() - ep_start:.1f}s) | "
                    f"steps={global_steps}/{planned_steps} | Pol: {train_loss_display:.4f}",
                    flush=True,
                )
            if target_steps is not None and global_steps >= target_steps:
                break

        calibrated_win_scale = fixed_win_scale if fixed_win_scale is not None else 1.0
        calibrated_group_scales = list(fixed_group_scales) if fixed_group_scales is not None else [1.0] * 5
        cal_brier = 0.25
        series_losses: dict[str, list[float]] = {}
        cal_report = None

        if val_loader is not None:
            if avg_mode != "none" and averager.has_average:
                averager.apply_to(model)
            elif best_state_dict is not None:
                model.load_state_dict({k: v.to(device) for k, v in best_state_dict.items()})
            if elo_alpha_param is not None:
                with torch.no_grad():
                    elo_alpha_param.fill_(best_elo_alpha_val)
            if side_bias_param is not None:
                with torch.no_grad():
                    side_bias_param.fill_(best_side_bias_val)
            eff_elo_alpha = float(F.softplus(elo_alpha_param).item()) if elo_alpha_param is not None else 0.0

            if model.use_grouped_value_calibration:
                cal_report = calibrate_grouped_value_temperatures(model, val_loader, device)
                calibrated_win_scale = 1.0
                calibrated_group_scales = list(cal_report["group_scales"])
                cal_brier = float(cal_report["groups"].get("terminal", {}).get("post_brier", 0.25))
                print(
                    f"Grouped Value Calibration: {calibrated_group_scales} (global={cal_report['global_scale']})",
                    flush=True,
                )
            elif model.use_cross_value_head or model.use_anti_sym_value:
                calibrated_win_scale, cal_brier = calibrate_value_head_temperature(model, val_loader, device)
                print(
                    f"Calibrated Value Head: win_logit_scale={calibrated_win_scale:.2f} -> Brier={cal_brier:.4f}",
                    flush=True,
                )

            best_val_loss, best_metrics, best_win_acc = evaluate_sota_model(
                model, val_loader, device, elo_alpha=eff_elo_alpha, return_per_row_losses=True
            )
            if "_per_row_losses" in best_metrics and val_ds is not None:
                r_losses, r_valid = best_metrics.pop("_per_row_losses")
                series_losses = aggregate_series_losses(r_losses, r_valid, getattr(val_ds, "game_series_ids", []))
            best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        else:
            if avg_mode != "none" and averager.has_average:
                averager.apply_to(model)
            if model.use_grouped_value_calibration and fixed_group_scales is not None:
                with torch.no_grad():
                    model.win_logit_group_scales.copy_(
                        torch.tensor(fixed_group_scales, dtype=torch.float32, device=device)
                    )
                _apply_win_logit_scale(model, 1.0)
            elif fixed_win_scale is not None:
                _apply_win_logit_scale(model, fixed_win_scale)
            best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        slice_metrics = None
        slice_games = games_from(val_games, args.slice_from) if args.slice_from else []
        if slice_games:
            slice_ds = build_tensor_dataset(
                slice_games, hero_to_id, lane_probs, priority_scores, augment_factor=1, **ds_shared_kwargs
            )
            slice_loss, slice_raw, _ = evaluate_sota_model(model, DataLoader(slice_ds, batch_size=1024), device)
            slice_metrics = {"games": len(slice_games), **summarize_metrics(slice_loss, slice_raw)}

        trained_game_keys = [[str(g.get("series_id", "")), int(g.get("game_number", 0))] for g in train_games]
        checkpoint = {
            "architecture": "RoVDraftGNNTransformer",
            "model_config": model_config,
            "training_recipe": recipe,
            "model_state_dict": best_state_dict,
            "hero_names": hero_names,
            "hero_to_id": hero_to_id,
            "hero_features": hero_features,
            "lane_probs": lane_probs,
            "graphs": graphs,
            "priors": priors,
            "val_loss": best_val_loss if val_loader is not None else 0.0,
            "val_win_acc": best_win_acc if val_loader is not None else 0.0,
            "recency_half_life": float(stage_half_life),
            "refit_full": not has_val,
            "best_epoch": int(best_epoch),
            "best_elo_alpha": float(best_elo_alpha_val),
            "best_side_bias": float(best_side_bias_val),
            "trained_game_keys": trained_game_keys,
        }
        return {
            "seed": int(stage_seed),
            "slice_metrics": slice_metrics,
            "half_life": float(stage_half_life),
            "best_epoch": int(best_epoch),
            "best_val_loss": float(best_val_loss),
            "best_train_pol_loss": float(best_train_pol_loss),
            "final_train_pol_loss": float(final_train_pol_loss),
            "best_win_acc": float(best_win_acc),
            "best_metrics": best_metrics,
            "calibrated_win_scale": float(calibrated_win_scale),
            "calibrated_group_scales": calibrated_group_scales,
            "cal_report": cal_report,
            "cal_brier": float(cal_brier),
            "total_params": int(total_params),
            "cutoff_ratio": float(stage_cutoff_ratio),
            "train_rows": len(train_ds),
            "train_games": train_games,
            "val_games": val_games,
            "series_losses": series_losses,
            "checkpoint": checkpoint,
        }

    if args.ablate_half_life:
        candidate_half_lives = list(dict.fromkeys(float(x) for x in args.ablate_half_life))
    else:
        candidate_half_lives = [float(recency_half_life)]

    # Stage-1 selection always evaluates unaveraged best-epoch weights; refit_avg_mode applies to Stage 2 only.
    stage1_runs = [
        _run_training_stage(
            stage_half_life=hl_val,
            train_ratio=0.85,
            max_epochs=epochs,
            scheduler_t_max=epochs,
            stage_label=f"Stage-1 Val (hl={hl_val:.0f}d, seed={stage_seed}, cut={args.cutoff_ratio:.2f})",
            stage_seed=stage_seed,
            stage_cutoff_ratio=args.cutoff_ratio,
            avg_mode="none",
        )
        for hl_val in candidate_half_lives
        for stage_seed in args.seeds
    ]
    stage1_results = average_by_half_life(stage1_runs)
    winner = min(stage1_results, key=lambda r: r["best_val_loss"])
    winning_hl = winner["half_life"]
    best_val_loss = winner["best_val_loss"]
    best_win_acc = winner["best_win_acc"]
    best_metrics = winner["best_metrics"]

    if args.metrics_out:
        used_params = {
            "d_model": d_model,
            "nhead": nhead,
            "num_layers": num_layers,
            "dropout": dropout,
            "neural_scale": neural_scale,
            "lr": lr,
            "weight_decay": weight_decay,
            "batch_size": batch_size,
            "label_smoothing": label_smoothing,
            "win_loss_weight": win_loss_weight,
            "augment_factor": augment_factor,
        }
        run_summaries = []
        for r in stage1_runs:
            rec = summarize_stage(r)
            rec["series_losses"] = r["series_losses"]
            rec["intermediate_pick_brier"] = round(
                float(r["best_metrics"].get("win_eval", {}).get("intermediate_pick_brier", 0.0)), 5
            )
            run_summaries.append(rec)
        args.metrics_out.parent.mkdir(parents=True, exist_ok=True)
        args.metrics_out.write_text(
            json.dumps(
                {
                    "cutoff_ratio": float(args.cutoff_ratio),
                    "train_from": args.train_from,
                    "recency_floor": float(args.recency_floor),
                    "params": used_params,
                    "model_config": model_config,
                    "training_recipe": recipe,
                    "runs": run_summaries,
                },
                indent=2,
            ),
            encoding="utf-8",
        )

    if args.refit_full:
        refit_epochs = max(1, winner["best_epoch"])
        t_steps = t_max_steps = None
        if refit_match_steps:
            t_steps, t_max_steps = compute_stage2_step_budget(
                refit_epochs, winner["train_rows"], batch_size, base_epochs=epochs
            )
        refit_res = _run_training_stage(
            stage_half_life=winning_hl,
            train_ratio=1.0,
            max_epochs=refit_epochs,
            scheduler_t_max=epochs,
            stage_label=f"Stage-2 Full Refit (hl={winning_hl:.0f}d, cut={args.cutoff_ratio:.2f}, avg={refit_avg_mode})",
            fixed_win_scale=winner["calibrated_win_scale"],
            fixed_group_scales=winner["calibrated_group_scales"],
            stage_cutoff_ratio=args.cutoff_ratio,
            target_steps=t_steps,
            scheduler_t_max_steps=t_max_steps,
            avg_mode=refit_avg_mode,
        )
        final_ckpt = refit_res["checkpoint"]
        final_ckpt["val_loss"] = best_val_loss
        final_ckpt["val_win_acc"] = best_win_acc
        final_ckpt["refit_full"] = True
        final_ckpt["refit_epochs"] = refit_epochs
        final_ckpt["refit_match_steps"] = refit_match_steps
        final_ckpt["refit_avg_mode"] = refit_avg_mode
        final_ckpt["refit_num_games"] = len(refit_res["train_games"])
        final_ckpt["refit_latest_date"] = (
            str(refit_res["train_games"][-1].get("date", "")) if refit_res["train_games"] else ""
        )
    else:
        final_ckpt = winner["checkpoint"]

    out_model_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(final_ckpt, out_model_path)

    print("\n=== SOTA RoVDraftGNNTransformer Validation Metrics (Out of 130 Heroes) ===", flush=True)
    for k, label in (
        ("ban_p1", "Ban Phase 1 (Steps 1-4)"),
        ("pick_p1", "Pick Phase 1 (Steps 5-10)"),
        ("ban_p2", "Ban Phase 2 (Steps 11-14)"),
        ("pick_p2", "Pick Phase 2 (Steps 15-18)"),
        ("overall", "Overall All 18 Steps"),
    ):
        m = best_metrics[k]
        tot = max(1, m["total"])
        set_tag = f" | Set-Top1: {m['set_top1'] / tot * 100:5.2f}%" if "set_top1" in m else ""
        print(
            f"{label:28s} -> Top-1: {m['top1'] / tot * 100:5.2f}% | Top-3: {m['top3'] / tot * 100:5.2f}% | "
            f"Top-5: {m['top5'] / tot * 100:5.2f}% | Top-10: {m['top10'] / tot * 100:5.2f}%{set_tag}",
            flush=True,
        )
    we = best_metrics.get("win_eval", {})
    print(
        f"Win Value Metrics            -> Phase-2: {we.get('phase2_acc', best_win_acc):5.2f}% | "
        f"Term: {we.get('terminal_acc', 0.0):5.2f}% (Brier={we.get('terminal_brier', 0.0):.4f}) | "
        f"MidPick Brier={we.get('intermediate_pick_brier', 0.0):.4f}",
        flush=True,
    )
    print(f"Saved SOTA checkpoint to: {out_model_path}", flush=True)

    if HAS_MLFLOW:
        try:
            mlflow.set_experiment("RoV_Draft_Intelligence")
            mlflow.start_run(run_name=f"sota_train_{args.preset}_{int(time.time())}")
            mlflow.log_params({**model_config, "recency_half_life": winning_hl, "refit_full": bool(args.refit_full)})
            ov = best_metrics["overall"]
            tot = max(1, ov["total"])
            mlflow.log_metrics({"best_val_loss": best_val_loss, "final_top5_pct": ov["top5"] / tot * 100})
            if out_model_path.exists():
                mlflow.log_artifact(str(out_model_path))
            mlflow.end_run()
        except Exception as e:  # noqa: BLE001
            print(f"Warning: MLflow finalize error: {e}", flush=True)


if __name__ == "__main__":
    main()
