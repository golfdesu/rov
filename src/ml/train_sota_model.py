"""Train the SOTA RoVDraftGNNTransformer (local CPU or ERAWAN H100): CLI arguments and the training entry point.

Data loading lives in src/ml/sota_data.py and the model in src/ml/sota_model.py; their public names are re-exported
here, so `from src.ml.train_sota_model import ...` keeps working.
"""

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
if _REPO_ROOT not in sys.path:  # run as a script (e.g. the ERAWAN .sbatch jobs): make `src` importable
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
from src.ml.sota_model import (
    GPUTensorBatcher,
    RoVDraftGNNTransformer,
    calibrate_value_head_temperature,
    compute_policy_step_loss,
    evaluate_sota_model,
)

# Public API: scripts, tests, the HPO driver and the ERAWAN jobs import these names from this module.
__all__ = [
    "BEST_PARAMS_DIR",
    "build_tensor_dataset",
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
    parser.add_argument("--preset", choices=["local", "h100"], default="local", help="Hardware preset configuration")
    parser.add_argument("--d-model", type=int, default=None, help="Transformer & GNN embedding dimension")
    parser.add_argument("--nhead", type=int, default=None, help="Number of attention heads")
    parser.add_argument("--num-layers", type=int, default=None, help="Number of Transformer encoder layers")
    parser.add_argument("--dropout", type=float, default=None, help="Dropout rate")
    parser.add_argument("--neural-scale", type=float, default=None, help="Initial cosine neural logit temperature")
    parser.add_argument("--epochs", type=int, default=None, help="Training epochs")
    parser.add_argument("--batch-size", type=int, default=None, help="Mini-batch size")
    parser.add_argument(
        "--augment-factor",
        type=int,
        choices=[1, 2],
        default=None,
        help="Simultaneous pick-pair augmentation (1 or 2; >2 overfits, AGENTS.md rule 12)",
    )
    parser.add_argument("--lr", type=float, default=None, help="Peak learning rate")
    parser.add_argument("--weight-decay", type=float, default=None, help="AdamW weight decay")
    parser.add_argument("--label-smoothing", type=float, default=None, help="Cross-entropy label smoothing")
    parser.add_argument("--win-loss-weight", type=float, default=None, help="Weight of auxiliary win-value loss")
    parser.add_argument(
        "--elo-deconfound",
        action="store_true",
        help="De-confound Value Head training using chronological rolling Team Elo residuals",
    )
    parser.add_argument(
        "--cross-value-head",
        action="store_true",
        help="Enable anti-symmetric 5v5 Set-Interaction + Cross-Attention Value Head",
    )
    parser.add_argument(
        "--global-ban-context",
        action="store_true",
        help="Feed active Global Ban pool embeddings & lane depletion into Transformer context",
    )
    parser.add_argument(
        "--legacy-v1",
        action="store_true",
        help="Use legacy v1 architecture/loss instead of SOTA v2 defaults",
    )
    parser.add_argument(
        "--recency-half-life",
        type=float,
        default=None,
        help="Exponential recency decay half-life in days (default: 90.0 or study_config value; <=0 uses legacy year weights)",
    )
    parser.add_argument(
        "--ablate-half-life",
        type=float,
        nargs="+",
        default=None,
        help="Benchmark multiple recency half-life candidates in days on Stage-1 85/15 validation (e.g. 45 60 90) and select the lowest Val Loss",
    )
    parser.add_argument(
        "--seeds",
        type=int,
        nargs="+",
        default=[SEED],
        help="Stage-1 seeds; with several, every half-life is trained on each and compared by its mean Val Loss",
    )
    parser.add_argument(
        "--slice-from",
        default=None,
        help="Also report validation metrics for games from this ISO date on (never used to choose)",
    )
    parser.add_argument(
        "--cutoff-ratio",
        type=float,
        default=1.0,
        help="Stage-1 chronological cutoff ratio in (0.0, 1.0] for rolling validation folds",
    )
    parser.add_argument(
        "--train-from",
        default=None,
        help="Filter train_games to dates on or after YYYY-MM-DD (after train/val split so val stays fixed)",
    )
    parser.add_argument(
        "--recency-floor",
        type=float,
        default=0.15,
        help="Minimum recency weight floor before league scaling (default: 0.15)",
    )
    parser.add_argument("--metrics-out", type=Path, default=None, help="Write the metrics of every Stage-1 run to JSON")
    parser.add_argument(
        "--refit-full",
        action="store_true",
        help="After Stage-1 chronological 85/15 validation, refit a production checkpoint on 100%% of games for best_epoch using Stage-1 calibrated value scale",
    )
    parser.add_argument(
        "--top-rank",
        type=int,
        default=None,
        choices=[1, 2, 3, 4, 5],
        help="Select rank 1..5 from sota_rov_top5_trials.json",
    )
    parser.add_argument("--use-safest", action="store_true", help="Automatically use safest_recommended_trial from HPO")
    parser.add_argument(
        "--dataset-path",
        type=Path,
        default=None,
        help="Path to training matches JSON (default: data/matches_training.json or data/matches_draft_full.json)",
    )
    parser.add_argument(
        "--output-model-path",
        type=Path,
        default=None,
        help="Custom output checkpoint path (default: models/sota_draft_gnn_transformer.pt)",
    )
    parser.add_argument(
        "--top5-path",
        type=Path,
        default=None,
        help="Custom path to top 5 HPO trials JSON (default: best_params/sota_rov_top5_trials.json)",
    )
    parser.add_argument(
        "--best-params-path",
        type=Path,
        default=None,
        help="Custom path to best params JSON (default: best_params/sota_rov_best_params.json)",
    )
    return parser.parse_args()


def main():
    global HAS_MLFLOW
    args = parse_args()

    # Load Optuna best_params / top_5_trials if available
    best_params_file = args.best_params_path or (BEST_PARAMS_DIR / "sota_rov_best_params.json")
    top5_file = args.top5_path or (BEST_PARAMS_DIR / "sota_rov_top5_trials.json")
    tuned = {}
    study_cfg = {}
    if top5_file.exists() and (args.top_rank is not None or args.use_safest):
        try:
            with open(top5_file, "r", encoding="utf-8") as f:
                t5_data = json.load(f)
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
                idx = min(max(0, args.top_rank - 1), len(candidates) - 1)
                if candidates:
                    chosen = candidates[idx]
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
            with open(best_params_file, "r", encoding="utf-8") as f:
                bp_data = json.load(f)
                study_cfg = bp_data.get("study_config", {})
                if bp_data.get("safest_recommended_trial"):
                    chosen = bp_data["safest_recommended_trial"]
                    tuned = chosen.get("params", bp_data.get("best_params", {}))
                    print(
                        f"Loaded safest tuned hyperparameters from {best_params_file.name} "
                        f"(Rank #{chosen.get('rank')}, Val={chosen.get('val_loss')}, Gap={chosen.get('overfit_gap')}): {tuned}",
                        flush=True,
                    )
                else:
                    tuned = bp_data.get("best_params", {})
                    print(f"Loaded tuned hyperparameters from {best_params_file.name}: {tuned}", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"Warning: could not read {best_params_file}: {e}", flush=True)

    if args.preset == "h100":
        # Production locked architecture: d_model=256, nhead=4, num_layers=1 (Trial #1 Safest)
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

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True

    use_v2 = not args.legacy_v1
    recency_half_life = (
        float(args.recency_half_life)
        if args.recency_half_life is not None
        else float(study_cfg.get("recency_half_life", 90.0))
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

    team_elo_lookup = compute_rolling_team_elo() if use_elo_deconfound else None
    if use_elo_deconfound:
        print(f"Loaded leak-free rolling Team Elo for {len(team_elo_lookup):,} game records.", flush=True)

    model_config = {
        "d_model": d_model,
        "nhead": nhead,
        "num_layers": num_layers,
        "dropout": dropout,
        "neural_scale": neural_scale,
    }
    if use_cross_value:
        model_config["use_cross_value_head"] = True
    if use_anti_sym_value:
        model_config["use_anti_sym_value"] = True
    if use_global_ban_ctx:
        model_config["use_global_ban_context"] = True
    if pre_norm:
        model_config["pre_norm"] = True
    if cosine_policy:
        model_config["cosine_policy"] = True
    if use_ban_unlock_edges:
        model_config["use_ban_unlock_edges"] = True
    if use_dual_global_ban:
        model_config["use_dual_global_ban"] = True
    if abs(max_neural_temp - 1.5) > 1e-6:
        model_config["max_neural_temp"] = max_neural_temp

    use_amp = device.type == "cuda" and torch.cuda.is_bf16_supported()
    out_model_path = args.output_model_path or (MODEL_DIR / "sota_draft_gnn_transformer.pt")

    def _run_training_stage(
        stage_half_life: float,
        train_ratio: float,
        max_epochs: int,
        scheduler_t_max: int,
        stage_label: str,
        fixed_win_scale: float | None = None,
        stage_seed: int = SEED,
        stage_cutoff_ratio: float = 1.0,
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
        )

        print(
            f"[{args.preset.upper()} | {stage_label}] Building vectorized SOTA tensors "
            f"(augment_factor={augment_factor}, half_life={stage_half_life:.0f}d, "
            f"gb_ctx={use_global_ban_ctx}) from {len(train_games)} train games & {len(val_games)} val games...",
            flush=True,
        )
        train_ds = build_tensor_dataset(
            train_games,
            hero_to_id,
            lane_probs,
            priority_scores,
            augment_factor=augment_factor,
            team_elo_lookup=team_elo_lookup,
            recency_half_life=stage_half_life,
            recency_floor=args.recency_floor,
        )
        has_val = len(val_games) > 0
        if has_val:
            val_ds = build_tensor_dataset(
                val_games,
                hero_to_id,
                lane_probs,
                priority_scores,
                augment_factor=1,
                team_elo_lookup=team_elo_lookup,
                recency_half_life=stage_half_life,
                recency_floor=args.recency_floor,
            )
            print(
                f"Train decision steps: {len(train_ds):,} | Val decision steps: {len(val_ds):,} "
                f"(built in {time.time() - t_stage:.1f}s)",
                flush=True,
            )
        else:
            val_ds = None
            print(
                f"Full-refit decision steps: {len(train_ds):,} (built in {time.time() - t_stage:.1f}s)",
                flush=True,
            )

        if device.type == "cuda":
            train_loader = GPUTensorBatcher(train_ds, batch_size=batch_size, shuffle=True, device=device)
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
        print(
            f"Initialized RoVDraftGNNTransformer (d_model={d_model}, nhead={nhead}, layers={num_layers}, "
            f"dropout={dropout:.2f}, neural_scale={neural_scale:.2f} | {total_params:,} params) on {device}",
            flush=True,
        )

        elo_alpha_param = (
            nn.Parameter(torch.tensor(0.5, dtype=torch.float32, device=device)) if use_elo_deconfound else None
        )
        side_bias_param = (
            nn.Parameter(torch.tensor(0.0, dtype=torch.float32, device=device)) if use_elo_deconfound else None
        )
        no_decay_keys = ("neural_temp", "adv_scale", "edge_scale", "w_ban_edges", "w_pinch", "win_edge_scale")
        decay_params = [
            p for n, p in model.named_parameters() if p.requires_grad and not any(k in n for k in no_decay_keys)
        ]
        no_decay_params = [
            p for n, p in model.named_parameters() if p.requires_grad and any(k in n for k in no_decay_keys)
        ]
        if elo_alpha_param is not None:
            no_decay_params.append(elo_alpha_param)
        if side_bias_param is not None:
            no_decay_params.append(side_bias_param)
        optimizer = torch.optim.AdamW(
            [
                {"params": decay_params, "weight_decay": weight_decay},
                {"params": no_decay_params, "weight_decay": 0.0},
            ],
            lr=lr,
        )
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, scheduler_t_max))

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
                )
            else:
                pol_raw = F.cross_entropy(policy_logits, target, label_smoothing=label_smoothing, reduction="none")
            pol_loss = (pol_raw * sw_pol).sum() / torch.clamp(sw_pol.sum(), min=1e-5)

            chosen_q = q_win_logits.gather(1, target.unsqueeze(1)).squeeze(1)
            if elo_alpha_param is not None:
                eff_elo_alpha = F.softplus(elo_alpha_param)
                chosen_q = chosen_q + eff_elo_alpha * elo_diff
            if side_bias_param is not None:
                # mctx[:, 3] is 0.0 for Blue, 1.0 for Red -> +1 for Blue, -1 for Red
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
        patience = 8
        bad_epochs = 0
        final_train_pol_loss = 0.0

        for epoch in range(1, max_epochs + 1):
            ep_start = time.time()
            model.train()
            train_pol_loss = 0.0
            train_n = 0

            for batch in train_loader:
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

                # Track unsmoothed cross-entropy on verified steps for apples-to-apples comparison with Val Loss
                with torch.no_grad():
                    train_mask = sw_pol > 0
                    if train_mask.any():
                        raw_ce = F.cross_entropy(policy_logits[train_mask], target[train_mask], reduction="sum")
                        train_pol_loss += raw_ce.item()
                        train_n += int(train_mask.sum().item())

            scheduler.step()
            train_loss_display = train_pol_loss / max(1, train_n)
            final_train_pol_loss = train_loss_display

            if val_loader is not None:
                cur_elo_alpha = float(F.softplus(elo_alpha_param).item()) if elo_alpha_param is not None else 0.0
                val_loss, val_metrics, val_win_acc = evaluate_sota_model(
                    model, val_loader, device, elo_alpha=cur_elo_alpha
                )
                ov = val_metrics["overall"]
                tot = max(1, ov["total"])
                t1 = ov["top1"] / tot * 100
                t3 = ov["top3"] / tot * 100
                t5 = ov["top5"] / tot * 100
                t10 = ov["top10"] / tot * 100
                we = val_metrics.get("win_eval", {})
                is_best = val_loss < best_val_loss
                marker = " *BEST*" if is_best else ""
                elo_tag = f" | TermWin: {we.get('terminal_acc', 0.0):.1f}% (Brier={we.get('terminal_brier', 0.0):.4f})"
                if args.elo_deconfound or use_elo_deconfound:
                    elo_tag += f" | +Elo: {we.get('draft_plus_elo_acc', 0.0):.1f}% (a={cur_elo_alpha:.2f})"
                print(
                    f"  Epoch {epoch:02d}/{max_epochs:02d} ({time.time() - ep_start:.1f}s) | "
                    f"Pol Loss: {train_loss_display:.4f} | Val Loss: {val_loss:.4f} | "
                    f"Top-1: {t1:.2f}% | Top-3: {t3:.2f}% | Top-5: {t5:.2f}% | Top-10: {t10:.2f}% | "
                    f"WinAcc: {val_win_acc:.1f}%{elo_tag}{marker}",
                    flush=True,
                )

                if is_best:
                    best_val_loss = val_loss
                    best_train_pol_loss = train_loss_display
                    best_metrics = val_metrics
                    best_win_acc = val_win_acc
                    best_epoch = epoch
                    best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
                    bad_epochs = 0
                else:
                    bad_epochs += 1
                    if bad_epochs >= patience:
                        print(
                            f"  Early stopping triggered at epoch {epoch} (best Val Loss: {best_val_loss:.4f})",
                            flush=True,
                        )
                        break
            else:
                print(
                    f"  [Refit] Epoch {epoch:02d}/{max_epochs:02d} ({time.time() - ep_start:.1f}s) | "
                    f"Pol Loss: {train_loss_display:.4f}",
                    flush=True,
                )

        calibrated_win_scale = fixed_win_scale if fixed_win_scale is not None else 1.0
        cal_brier = 0.25
        if val_loader is not None:
            if best_state_dict is not None:
                model.load_state_dict({k: v.to(device) for k, v in best_state_dict.items()})
            if model.use_cross_value_head or model.use_anti_sym_value:
                calibrated_win_scale, cal_brier = calibrate_value_head_temperature(model, val_loader, device)
                print(
                    f"Calibrated Value Head temperature: win_logit_scale={calibrated_win_scale:.2f} -> Term Brier={cal_brier:.4f}",
                    flush=True,
                )
                _, best_metrics, best_win_acc = evaluate_sota_model(
                    model,
                    val_loader,
                    device,
                    elo_alpha=float(F.softplus(elo_alpha_param).item()) if elo_alpha_param is not None else 0.0,
                )
                best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            elif best_metrics is None:
                _, best_metrics, best_win_acc = evaluate_sota_model(
                    model,
                    val_loader,
                    device,
                    elo_alpha=float(F.softplus(elo_alpha_param).item()) if elo_alpha_param is not None else 0.0,
                )
                best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        else:
            if fixed_win_scale is not None:
                _apply_win_logit_scale(model, fixed_win_scale)
            best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        slice_metrics = None
        slice_games = games_from(val_games, args.slice_from) if args.slice_from else []
        if slice_games:
            slice_ds = build_tensor_dataset(
                slice_games, hero_to_id, lane_probs, priority_scores, team_elo_lookup=team_elo_lookup
            )
            slice_loss, slice_raw, _ = evaluate_sota_model(model, DataLoader(slice_ds, batch_size=1024), device)
            slice_metrics = {"games": len(slice_games), **summarize_metrics(slice_loss, slice_raw)}

        checkpoint = {
            "architecture": "RoVDraftGNNTransformer",
            "model_config": model_config,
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
            "cal_brier": float(cal_brier),
            "total_params": int(total_params),
            "cutoff_ratio": float(stage_cutoff_ratio),
            "train_games": train_games,
            "val_games": val_games,
            "checkpoint": checkpoint,
        }

    # Stage 1: Chronological 85/15 Validation (plus optional Recency Half-Life Ablation)
    if args.ablate_half_life:
        seen_hl: set[float] = set()
        candidate_half_lives: list[float] = []
        for raw_hl in args.ablate_half_life:
            hl_val = float(raw_hl)
            if hl_val not in seen_hl:
                seen_hl.add(hl_val)
                candidate_half_lives.append(hl_val)
    else:
        candidate_half_lives = [float(recency_half_life)]

    stage1_runs: list[dict] = []
    for hl_val in candidate_half_lives:
        for stage_seed in args.seeds:
            res = _run_training_stage(
                stage_half_life=hl_val,
                train_ratio=0.85,
                max_epochs=epochs,
                scheduler_t_max=epochs,
                stage_label=f"Stage-1 Val (hl={hl_val:.0f}d, seed={stage_seed}, cut={args.cutoff_ratio:.2f})",
                stage_seed=stage_seed,
                stage_cutoff_ratio=args.cutoff_ratio,
            )
            stage1_runs.append(res)
    stage1_results = average_by_half_life(stage1_runs)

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
        args.metrics_out.parent.mkdir(parents=True, exist_ok=True)
        args.metrics_out.write_text(
            json.dumps(
                {
                    "cutoff_ratio": float(args.cutoff_ratio),
                    "train_from": args.train_from,
                    "recency_floor": float(args.recency_floor),
                    "params": used_params,
                    "runs": [summarize_stage(r) for r in stage1_runs],
                },
                indent=2,
            ),
            encoding="utf-8",
        )

    if len(stage1_results) > 1:
        print("\n=== Recency Half-Life Ablation Summary (Stage-1 85/15 Validation) ===", flush=True)
        print(
            f"{'Half-Life':>10s} | {'BestEp':>6s} | {'TrainLoss':>9s} | {'ValLoss':>9s} | {'Gap':>8s} | "
            f"{'Top-1':>7s} | {'Top-5':>7s} | {'WinAcc':>7s} | {'TermBrier':>9s}",
            flush=True,
        )
        print("-" * 88, flush=True)
        for res in stage1_results:
            ov = res["best_metrics"]["overall"]
            tot = max(1, ov["total"])
            we = res["best_metrics"].get("win_eval", {})
            gap = res["best_val_loss"] - res["best_train_pol_loss"]
            print(
                f"{res['half_life']:8.0f}d | {res['best_epoch']:6d} | {res['best_train_pol_loss']:9.5f} | "
                f"{res['best_val_loss']:9.5f} | {gap:+8.5f} | {ov['top1'] / tot * 100:6.2f}% | "
                f"{ov['top5'] / tot * 100:6.2f}% | {res['best_win_acc']:6.2f}% | {we.get('terminal_brier', 0.0):9.4f}",
                flush=True,
            )

    winner = min(stage1_results, key=lambda r: r["best_val_loss"])
    winning_hl = winner["half_life"]
    best_val_loss = winner["best_val_loss"]
    best_win_acc = winner["best_win_acc"]
    best_metrics = winner["best_metrics"]
    if len(stage1_results) > 1:
        print(
            f"Selected winning recency_half_life={winning_hl:.0f}d "
            f"(Val Loss={best_val_loss:.5f}, best_epoch={winner['best_epoch']}, WinAcc={best_win_acc:.2f}%).",
            flush=True,
        )

    # Stage 2 (Optional): Refit Production Model on 100% of Curated Games
    if args.refit_full:
        refit_epochs = max(1, winner["best_epoch"])
        print(
            f"\n>>> [Stage-2 Full Refit] Training fresh production checkpoint on 100% of games "
            f"for {refit_epochs} epochs (half_life={winning_hl:.0f}d, win_logit_scale={winner['calibrated_win_scale']:.2f})...",
            flush=True,
        )
        refit_res = _run_training_stage(
            stage_half_life=winning_hl,
            train_ratio=1.0,
            max_epochs=refit_epochs,
            scheduler_t_max=epochs,
            stage_label=f"Stage-2 Full Refit (hl={winning_hl:.0f}d)",
            fixed_win_scale=winner["calibrated_win_scale"],
        )
        final_ckpt = refit_res["checkpoint"]
        # Preserve honest Stage-1 holdout validation metrics alongside full-refit provenance
        final_ckpt["val_loss"] = best_val_loss
        final_ckpt["val_win_acc"] = best_win_acc
        final_ckpt["refit_full"] = True
        final_ckpt["refit_epochs"] = refit_epochs
        final_ckpt["refit_num_games"] = len(refit_res["train_games"])
        final_ckpt["refit_latest_date"] = (
            str(refit_res["train_games"][-1].get("date", "")) if refit_res["train_games"] else ""
        )
        print(
            f"Stage-2 Refit Complete: {final_ckpt['refit_num_games']:,} games through "
            f"'{final_ckpt['refit_latest_date']}' | Final Train Pol Loss={refit_res['final_train_pol_loss']:.4f}",
            flush=True,
        )
    else:
        final_ckpt = winner["checkpoint"]

    out_model_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(final_ckpt, out_model_path)

    print("\n=== SOTA RoVDraftGNNTransformer Validation Metrics (Out of 130 Heroes) ===", flush=True)
    for k, label in [
        ("ban_p1", "Ban Phase 1 (Steps 1-4)"),
        ("pick_p1", "Pick Phase 1 (Steps 5-10)"),
        ("ban_p2", "Ban Phase 2 (Steps 11-14)"),
        ("pick_p2", "Pick Phase 2 (Steps 15-18)"),
        ("overall", "Overall All 18 Steps"),
    ]:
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
        f"Terminal 5v5 (Draft-Only): {we.get('terminal_acc', 0.0):5.2f}% (Brier={we.get('terminal_brier', 0.0):.4f}) | "
        f"Team Elo Only: {we.get('elo_only_acc', 0.0):5.2f}% | "
        f"Draft+Elo: {we.get('draft_plus_elo_acc', 0.0):5.2f}%",
        flush=True,
    )
    print(f"Saved SOTA checkpoint to: {out_model_path}", flush=True)

    if HAS_MLFLOW:
        try:
            mlflow.set_experiment("RoV_Draft_Intelligence")
            mlflow.start_run(run_name=f"sota_train_{args.preset}_{int(time.time())}")
            mlflow.log_params(model_config)
            mlflow.log_params(
                {
                    "lr": lr,
                    "weight_decay": weight_decay,
                    "label_smoothing": label_smoothing,
                    "win_loss_weight": win_loss_weight,
                    "batch_size": batch_size,
                    "preset": args.preset,
                    "total_params": winner["total_params"],
                    "recency_half_life": winning_hl,
                    "refit_full": bool(args.refit_full),
                    "best_epoch": winner["best_epoch"],
                    "val_split": "Chronological 85/15 (series-grouped)",
                }
            )
            ov = best_metrics["overall"]
            tot = max(1, ov["total"])
            mlflow.log_metrics(
                {
                    "best_val_loss": best_val_loss,
                    "best_win_acc_pct": best_win_acc,
                    "final_top1_pct": ov["top1"] / tot * 100,
                    "final_top3_pct": ov["top3"] / tot * 100,
                    "final_top5_pct": ov["top5"] / tot * 100,
                    "final_top10_pct": ov["top10"] / tot * 100,
                }
            )
            if out_model_path.exists():
                mlflow.log_artifact(str(out_model_path))
            mlflow.end_run()
            print("MLflow: Logged final SOTA training run and checkpoint artifact", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"Warning: MLflow finalize error: {e}", flush=True)


if __name__ == "__main__":
    main()
