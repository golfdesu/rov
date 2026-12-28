import argparse
import copy
import json
import logging
import random
import sqlite3
import sys
import time
import warnings
from pathlib import Path

_SRC_DIR = str(Path(__file__).resolve().parent)
_REPO_ROOT = str(Path(__file__).resolve().parents[2])
for _p in (_REPO_ROOT, _SRC_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import numpy as np
import optuna
import torch
import torch.nn.functional as F
from optuna.pruners import MedianPruner
from optuna.samplers import TPESampler
from torch.utils.data import DataLoader

# Suppress PyTorch prototype nested tensor warning in TransformerEncoder
warnings.filterwarnings("ignore", message=".*nested tensors.*")
warnings.filterwarnings("ignore", category=UserWarning, module="torch.nn.modules.transformer")

try:
    import mlflow

    # MLflow SQL-based backend requires SQLite >= 3.31.0; silence and disable if incompatible
    sqlite_ver = tuple(map(int, sqlite3.sqlite_version.split(".")[:2]))
    if sqlite_ver < (3, 31):
        logging.getLogger("mlflow").setLevel(logging.ERROR)
        HAS_MLFLOW = False
    else:
        HAS_MLFLOW = True
except Exception:  # noqa: BLE001
    HAS_MLFLOW = False

try:
    from src.ml.compare_candidates import load_production_trial
    from src.ml.sota_refit import DEFAULT_V21_RECIPE, NO_DECAY_KEYS, load_recipe_from_json, model_config_from_recipe
    from src.ml.train_sota_model import (
        BEST_PARAMS_DIR,
        MODEL_DIR,
        SEED,
        GPUTensorBatcher,
        RoVDraftGNNTransformer,
        build_tensor_dataset,
        calibrate_grouped_value_temperatures,
        calibrate_value_head_temperature,
        compute_policy_step_loss,
        compute_rolling_team_elo,
        evaluate_sota_model,
        load_sota_data_and_graphs,
    )
except ImportError:
    from compare_candidates import load_production_trial
    from sota_refit import DEFAULT_V21_RECIPE, NO_DECAY_KEYS, model_config_from_recipe
    from train_sota_model import (
        BEST_PARAMS_DIR,
        MODEL_DIR,
        SEED,
        GPUTensorBatcher,
        RoVDraftGNNTransformer,
        build_tensor_dataset,
        calibrate_grouped_value_temperatures,
        calibrate_value_head_temperature,
        compute_policy_step_loss,
        compute_rolling_team_elo,
        evaluate_sota_model,
        load_sota_data_and_graphs,
    )

optuna.logging.set_verbosity(optuna.logging.WARNING)


def set_seed(seed=SEED):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def parse_args():
    parser = argparse.ArgumentParser(description="Fast GPU-Resident Optuna HPO for RoVDraftGNNTransformer")
    parser.add_argument("--n-trials", type=int, default=40, help="Number of Optuna HPO trials")
    parser.add_argument("--trial-epochs", type=int, default=14, help="Max epochs per HPO trial")
    parser.add_argument(
        "--d-model",
        type=int,
        default=256,
        help="Locked Transformer embedding dimension (default: 256, Trial #43 Safest)",
    )
    parser.add_argument(
        "--nhead",
        type=int,
        default=4,
        help="Locked Multi-head attention heads (default: 4, head_dim=64)",
    )
    parser.add_argument(
        "--num-layers",
        type=int,
        default=1,
        help="Locked Transformer encoder layers (default: 1, 100% receptive field on <=17 tokens)",
    )
    parser.add_argument(
        "--dataset-path",
        type=Path,
        default=None,
        help="Path to training matches JSON (default: data/matches_training.json or data/matches_draft_full.json)",
    )
    parser.add_argument(
        "--output-best-params",
        type=Path,
        default=None,
        help="Custom output path for best params JSON (default: best_params/sota_rov_best_params.json)",
    )
    parser.add_argument(
        "--output-top5",
        type=Path,
        default=None,
        help="Custom output path for top 5 trials JSON (default: best_params/sota_rov_top5_trials.json)",
    )
    parser.add_argument(
        "--output-model-path",
        type=Path,
        default=None,
        help="Custom output path for best model checkpoint (default: models/sota_draft_gnn_transformer.pt)",
    )
    parser.add_argument(
        "--recency-half-life",
        type=float,
        default=45.0,
        help="Exponential recency decay half-life in days (default: 45.0, matching Trial #62)",
    )
    parser.add_argument(
        "--recipe-json",
        type=Path,
        default=None,
        help="Optional ablation JSON containing winning_recipe/recipe flags for SOTA v2.1 HPO",
    )
    parser.add_argument(
        "--scheduler-t-max",
        type=int,
        default=30,
        help="Cosine learning-rate period in epochs (default: 30, the --preset h100 training schedule)",
    )
    parser.add_argument(
        "--no-global-ban-context",
        action="store_true",
        help="Disable Global Ban pool context embeddings in Transformer",
    )
    parser.add_argument(
        "--legacy-v1",
        action="store_true",
        help="Run legacy v1 HPO search instead of SOTA v2",
    )
    return parser.parse_args()


def main():
    global HAS_MLFLOW
    args = parse_args()
    set_seed(SEED)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        torch.backends.cudnn.benchmark = True

    use_amp = device.type == "cuda" and torch.cuda.is_bf16_supported()
    print(f"=== Fast Optuna HPO for RoVDraftGNNTransformer on {device} (BF16 AMP={use_amp}) ===", flush=True)

    if HAS_MLFLOW:
        try:
            mlflow.set_experiment("RoV_Draft_Intelligence")
            print("MLflow tracking active (Experiment: 'RoV_Draft_Intelligence')", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"Warning: MLflow set_experiment error: {e}. Disabling MLflow for this run.", flush=True)
            logging.getLogger("mlflow").setLevel(logging.ERROR)
            HAS_MLFLOW = False

    use_v2 = not args.legacy_v1
    use_global_ban_ctx = not args.no_global_ban_context
    recipe = dict(DEFAULT_V21_RECIPE)
    if args.recipe_json:
        recipe.update(load_recipe_from_json(args.recipe_json))
    t0 = time.time()
    need_elo = (
        use_v2
        or recipe.get("pick_weight_mode") == "elo_residual"
        or recipe.get("pick_prior_weight_mode") == "elo_residual"
    )
    team_elo_lookup = compute_rolling_team_elo() if need_elo else None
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
        recency_half_life=args.recency_half_life,
        verified_only_ban_response=bool(recipe["verified_only_ban_response"]),
        use_inlane_counter_pooling=bool(recipe["use_inlane_counter_pooling"]),
        use_signed_patch_features=bool(recipe["use_signed_patch_features"]),
        use_mechanical_duel_prior=bool(recipe["use_mechanical_duel_prior"]),
        pick_prior_weight_mode=str(recipe["pick_prior_weight_mode"]),
        elo_residual_beta=float(recipe["elo_residual_beta"]),
        team_elo_lookup=team_elo_lookup,
    )
    print(
        f"Pre-building and caching datasets (feat_dim={hero_features.shape[1]}, "
        f"half_life={args.recency_half_life:.0f}d, gb_ctx={use_global_ban_ctx}, v2={use_v2})...",
        flush=True,
    )
    train_ds = build_tensor_dataset(
        train_games,
        hero_to_id,
        lane_probs,
        priority_scores,
        augment_factor=1,
        team_elo_lookup=team_elo_lookup,
        recency_half_life=args.recency_half_life,
        target_independent_gb=bool(recipe["target_independent_gb"]),
        heuristic_ban_p2_weight=float(recipe["heuristic_ban_p2_weight"]),
        order_mode=str(recipe["order_mode"]),
        p1_pick_propensity=priors.get("p1_pick_propensity"),
        pick_weight_mode=str(recipe["pick_weight_mode"]),
        elo_residual_beta=float(recipe["elo_residual_beta"]),
        rework_ord_by_id=priors.get("rework_ord_by_id"),
    )
    val_ds = build_tensor_dataset(
        val_games,
        hero_to_id,
        lane_probs,
        priority_scores,
        augment_factor=1,
        team_elo_lookup=team_elo_lookup,
        recency_half_life=args.recency_half_life,
        target_independent_gb=bool(recipe["target_independent_gb"]),
        heuristic_ban_p2_weight=float(recipe["heuristic_ban_p2_weight"]),
        order_mode=str(recipe["order_mode"]),
        p1_pick_propensity=priors.get("p1_pick_propensity"),
        pick_weight_mode=str(recipe["pick_weight_mode"]),
        elo_residual_beta=float(recipe["elo_residual_beta"]),
        rework_ord_by_id=priors.get("rework_ord_by_id"),
    )

    sim_swap_prob = float(recipe.get("sim_swap_prob", 0.0))
    if device.type == "cuda":
        val_loader = GPUTensorBatcher(val_ds, batch_size=2048, shuffle=False, device=device)
        train_cache = {
            size: GPUTensorBatcher(
                train_ds,
                batch_size=size,
                shuffle=True,
                device=device,
                sim_swap_prob=sim_swap_prob,
                swap_seed=SEED + 1000,
            )
            for size in (512, 1024)
        }
    else:
        val_loader = DataLoader(val_ds, batch_size=1024, shuffle=False)
        train_cache = {size: DataLoader(train_ds, batch_size=size, shuffle=True) for size in (512, 1024)}

    print(
        f"Datasets ready in {time.time() - t0:.1f}s | Train: {len(train_ds):,} | Val: {len(val_ds):,}",
        flush=True,
    )

    global_best = {
        "val_loss": float("inf"),
        "val_metrics": None,
        "val_win_acc": 0.0,
        "model_config": None,
        "params": None,
        "state_dict": None,
        "trial_number": -1,
    }
    trial_records = []

    def objective(trial: optuna.Trial):
        t_start = time.time()
        set_seed(SEED)  # same init and shuffling for every trial, so only the hyperparameters differ
        # Structural architecture parameters are locked based on 50-trial H100 findings
        # (num_layers=1 gives 100% global receptive field on <=17 draft tokens; d_model=256, nhead=4)
        d_model = trial.suggest_categorical("d_model", [args.d_model])
        nhead = trial.suggest_categorical("nhead", [args.nhead])
        num_layers = trial.suggest_categorical("num_layers", [args.num_layers])
        dropout = trial.suggest_float("dropout", 0.12, 0.45)
        neural_scale = (
            trial.suggest_float("neural_scale", 0.40, 2.20)
            if use_v2
            else trial.suggest_float("neural_scale", 0.25, 1.35)
        )
        lr = trial.suggest_float("lr", 4e-4, 3.5e-3, log=True)
        weight_decay = trial.suggest_float("weight_decay", 2e-4, 5e-2, log=True)
        label_smoothing = trial.suggest_float("label_smoothing", 0.0, 0.12)
        # Keep win_loss_weight compact so value loss does not degrade Policy Val Loss / Top-K
        win_loss_weight = trial.suggest_float("win_loss_weight", 0.02, 0.18)
        batch_size = trial.suggest_categorical("batch_size", [512, 1024])
        augment_factor = trial.suggest_categorical("augment_factor", [1])  # locked, AGENTS.md rule 12

        train_loader = train_cache[batch_size]
        if hasattr(train_loader, "reset_swap_rng"):
            train_loader.reset_swap_rng(SEED + 1000)
        model_config = {
            "d_model": d_model,
            "nhead": nhead,
            "num_layers": num_layers,
            "dropout": dropout,
            "neural_scale": neural_scale,
            "use_global_ban_context": use_global_ban_ctx,
        }
        if use_v2:
            model_config.update(
                {
                    "max_neural_temp": 3.0,
                    "use_ban_unlock_edges": True,
                    "use_dual_global_ban": True,
                    "use_anti_sym_value": True,
                }
            )
        model_config = model_config_from_recipe(model_config, recipe)
        model = RoVDraftGNNTransformer(
            num_heroes=len(hero_names),
            hero_features=hero_features,
            lane_probs=lane_probs,
            graphs=graphs,
            priors=priors,
            **model_config,
        ).to(device)
        num_params = sum(p.numel() for p in model.parameters() if p.requires_grad)

        if HAS_MLFLOW:
            try:
                mlflow.start_run(run_name=f"trial_{trial.number:02d}", nested=True)
                mlflow.log_params(trial.params)
                mlflow.log_param("num_params", num_params)
            except Exception as e:  # noqa: BLE001
                print(f"Warning: MLflow start_run error on trial {trial.number}: {e}", flush=True)

        elo_alpha_param = torch.nn.Parameter(torch.tensor(0.5, dtype=torch.float32, device=device)) if use_v2 else None
        side_bias_param = torch.nn.Parameter(torch.tensor(0.0, dtype=torch.float32, device=device)) if use_v2 else None
        no_decay_params = [
            p for n, p in model.named_parameters() if any(k in n for k in NO_DECAY_KEYS) and p.requires_grad
        ]
        if elo_alpha_param is not None:
            no_decay_params.append(elo_alpha_param)
        if side_bias_param is not None:
            no_decay_params.append(side_bias_param)
        param_groups = [
            {
                "params": [
                    p for n, p in model.named_parameters() if not any(k in n for k in NO_DECAY_KEYS) and p.requires_grad
                ],
                "weight_decay": weight_decay,
            },
            {
                "params": no_decay_params,
                "weight_decay": 0.0,
            },
        ]
        optimizer = torch.optim.AdamW([g for g in param_groups if g["params"]], lr=lr)
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.scheduler_t_max))

        def _trial_forward_and_loss(batch_tensors):
            ap, ep_v, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, target, win_lbl = batch_tensors[:14]
            sw_pol = batch_tensors[14] if len(batch_tensors) > 14 else torch.ones_like(win_lbl)
            sw_win = batch_tensors[15] if len(batch_tensors) > 15 else sw_pol
            elo_diff = batch_tensors[16] if len(batch_tensors) > 16 else torch.zeros_like(win_lbl)
            agb = batch_tensors[18] if len(batch_tensors) > 18 else None
            egb = batch_tensors[19] if len(batch_tensors) > 19 else None
            partner_t = batch_tensors[20] if (use_v2 and len(batch_tensors) > 20) else None

            if model.use_dual_global_ban and agb is not None and egb is not None:
                policy_logits, q_win_logits = model(ap, ep_v, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph, agb, egb)
            else:
                policy_logits, q_win_logits = model(ap, ep_v, ab, eb, mask, th, tt, ts, tpad, mctx, act, ph)

            if use_v2:
                pol_raw = compute_policy_step_loss(
                    policy_logits,
                    target,
                    mask,
                    partner_target=partner_t,
                    label_smoothing=label_smoothing,
                    set_mass_loss_weight=float(recipe.get("set_mass_loss_weight", 0.0)),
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

        best_trial_loss = float("inf")
        best_trial_train_loss = float("inf")
        best_trial_ep = 1
        best_trial_metrics = None
        best_trial_win = 0.0
        best_trial_state = None

        for ep in range(1, args.trial_epochs + 1):
            model.train()
            ep_train_loss_t = torch.zeros((), dtype=torch.float64, device=device)
            ep_train_n_t = torch.zeros((), dtype=torch.float64, device=device)
            for batch in train_loader:
                if batch[0].device != device:
                    batch = [x.to(device, non_blocking=True) for x in batch]
                optimizer.zero_grad(set_to_none=True)

                if use_amp:
                    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                        policy_logits, loss, sw_pol, target = _trial_forward_and_loss(batch)
                else:
                    policy_logits, loss, sw_pol, target = _trial_forward_and_loss(batch)

                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                if elo_alpha_param is not None:
                    torch.nn.utils.clip_grad_norm_([elo_alpha_param], 1.0)
                if side_bias_param is not None:
                    torch.nn.utils.clip_grad_norm_([side_bias_param], 1.0)
                optimizer.step()

                # Accumulate unsmoothed CE on GPU; single CPU sync per epoch
                with torch.no_grad():
                    mf = (sw_pol > 0).to(torch.float64)
                    raw_ce = F.cross_entropy(policy_logits, target, reduction="none").to(torch.float64)
                    ep_train_loss_t = ep_train_loss_t + (raw_ce * mf).sum()
                    ep_train_n_t = ep_train_n_t + mf.sum()

            scheduler.step()
            ep_sum, ep_cnt = torch.stack([ep_train_loss_t, ep_train_n_t]).cpu().tolist()
            cur_train_ce = ep_sum / max(1.0, ep_cnt)
            cur_elo_alpha = float(F.softplus(elo_alpha_param).item()) if elo_alpha_param is not None else 0.0
            val_loss, val_metrics, val_win_acc = evaluate_sota_model(model, val_loader, device, elo_alpha=cur_elo_alpha)

            if HAS_MLFLOW:
                try:
                    mlflow.log_metrics(
                        {
                            "val_loss": val_loss,
                            "train_pol_loss": cur_train_ce,
                            "win_acc_pct": val_win_acc,
                        },
                        step=ep,
                    )
                except Exception:  # noqa: BLE001
                    pass

            if val_loss < best_trial_loss:
                best_trial_loss = val_loss
                best_trial_train_loss = cur_train_ce
                best_trial_ep = ep
                best_trial_metrics = val_metrics
                best_trial_win = val_win_acc
                if val_loss < global_best["val_loss"]:
                    best_trial_state = copy.deepcopy(model.state_dict())

            trial.report(val_loss, step=ep)
            if trial.should_prune():
                print(
                    f"  [Trial {trial.number:02d}/{args.n_trials:02d}] PRUNED at ep {ep:02d} ({time.time() - t_start:.1f}s) | "
                    f"Best Val: {best_trial_loss:.4f} (d={d_model}, L={num_layers}, drop={dropout:.2f}, aug={augment_factor})",
                    flush=True,
                )
                if HAS_MLFLOW:
                    try:
                        mlflow.set_tag("status", "PRUNED")
                        mlflow.end_run(status="KILLED")
                    except Exception:  # noqa: BLE001
                        pass
                raise optuna.TrialPruned()

        ov = best_trial_metrics["overall"]
        t1 = ov["top1"] / ov["total"] * 100
        t3 = ov["top3"] / ov["total"] * 100
        t5 = ov["top5"] / ov["total"] * 100
        t10 = ov["top10"] / ov["total"] * 100
        overfit_gap = best_trial_loss - best_trial_train_loss

        rec = {
            "trial_number": trial.number,
            "val_loss": round(best_trial_loss, 5),
            "train_pol_loss": round(best_trial_train_loss, 5),
            "overfit_gap": round(overfit_gap, 5),
            "best_epoch": best_trial_ep,
            "top1_pct": round(t1, 2),
            "top3_pct": round(t3, 2),
            "top5_pct": round(t5, 2),
            "top10_pct": round(t10, 2),
            "win_acc_pct": round(best_trial_win, 2),
            "num_params": num_params,
            "params": dict(trial.params),
        }
        trial_records.append(rec)

        is_global_best = best_trial_loss < global_best["val_loss"]
        star = " *NEW BEST*" if is_global_best else ""
        print(
            f"  [Trial {trial.number:02d}/{args.n_trials:02d}] ({time.time() - t_start:.1f}s) | "
            f"Val: {best_trial_loss:.4f} (Train: {best_trial_train_loss:.4f}, Gap: {overfit_gap:+.4f}, ep={best_trial_ep:02d}) | "
            f"Top-1: {t1:.2f}% | Top-3: {t3:.2f}% | Top-5: {t5:.2f}% | Top-10: {t10:.2f}% | "
            f"(d={d_model}, h={nhead}, L={num_layers}, drop={dropout:.2f}, temp={neural_scale:.2f}, lr={lr:.4f}, aug={augment_factor}){star}",
            flush=True,
        )

        if HAS_MLFLOW:
            try:
                mlflow.log_metrics(
                    {
                        "best_val_loss": best_trial_loss,
                        "best_train_pol_loss": best_trial_train_loss,
                        "overfit_gap": overfit_gap,
                        "top1_pct": t1,
                        "top3_pct": t3,
                        "top5_pct": t5,
                        "top10_pct": t10,
                        "win_acc_pct": best_trial_win,
                    }
                )
                mlflow.set_tag("is_global_best", str(is_global_best))
                mlflow.end_run()
            except Exception:  # noqa: BLE001
                pass

        if is_global_best and best_trial_state is not None:
            global_best["val_loss"] = best_trial_loss
            global_best["val_metrics"] = best_trial_metrics
            global_best["val_win_acc"] = best_trial_win
            global_best["model_config"] = model_config
            global_best["params"] = dict(trial.params)
            global_best["state_dict"] = best_trial_state
            global_best["trial_number"] = trial.number

        # Guide TPE toward low val_loss AND narrow generalization gap (Top-5/SAFEST still track raw metrics)
        return best_trial_loss + 0.10 * max(0.0, overfit_gap)

    study = optuna.create_study(
        direction="minimize",
        sampler=TPESampler(seed=SEED, n_startup_trials=15),
        pruner=MedianPruner(n_startup_trials=8, n_warmup_steps=3),
    )

    # Enqueue locked-architecture benchmarks for MedianPruner & TPE warm-start:
    # The production settings, at the locked capacity of this study
    study.enqueue_trial(
        {
            **load_production_trial()["params"],
            "d_model": args.d_model,
            "nhead": args.nhead,
            "num_layers": args.num_layers,
        }
    )
    # 1. Trial #00 (Safest Rank #1 in Nov 18 3,530-game H100 run: val_loss=2.78122, overfit_gap=+0.11577)
    study.enqueue_trial(
        {
            "d_model": args.d_model,
            "nhead": args.nhead,
            "num_layers": args.num_layers,
            "dropout": 0.2513,
            "neural_scale": 1.3326,
            "lr": 0.001211,
            "weight_decay": 0.001459,
            "label_smoothing": 0.0395,
            "win_loss_weight": 0.1266,
            "batch_size": 512,
            "augment_factor": 1,
        }
    )
    # 2. Trial #31 (Rank #1 in Nov 17 3,523-game H100 run: val_loss=2.78136, overfit_gap=+0.22531)
    study.enqueue_trial(
        {
            "d_model": args.d_model,
            "nhead": args.nhead,
            "num_layers": args.num_layers,
            "dropout": 0.25116776789853273,
            "neural_scale": 1.3345978038910433,
            "lr": 0.0009022652855896566,
            "weight_decay": 0.001827671190185757,
            "label_smoothing": 0.024972029184531237,
            "win_loss_weight": 0.17301897344910794,
            "batch_size": 512,
            "augment_factor": 1,
        }
    )

    parent_run = None
    if HAS_MLFLOW:
        try:
            parent_run = mlflow.start_run(run_name=f"hpo_study_{args.n_trials}trials_{int(time.time())}")
            mlflow.log_params({"n_trials": args.n_trials, "trial_epochs": args.trial_epochs})
        except Exception as e:  # noqa: BLE001
            print(f"Warning: MLflow parent run start error: {e}", flush=True)

    hpo_start = time.time()
    study.optimize(objective, n_trials=args.n_trials)
    hpo_elapsed = time.time() - hpo_start

    # Sort all completed trial records by val_loss ascending and select Top 5
    trial_records.sort(key=lambda r: r["val_loss"])
    top5_trials = []
    for rank_idx, rec in enumerate(trial_records[:5], start=1):
        r_copy = dict(rec)
        r_copy["rank"] = rank_idx
        top5_trials.append(r_copy)

    # Also identify the "safest" candidate among Top 5 (lowest overfit_gap + compact capacity)
    safest_trial = (
        min(top5_trials, key=lambda r: r["val_loss"] + 0.25 * max(0.0, r["overfit_gap"])) if top5_trials else None
    )

    print("\n" + "=" * 95, flush=True)
    print(f"Optuna HPO Finished {args.n_trials} Trials in {hpo_elapsed:.1f}s!", flush=True)
    print("TOP 5 HYPERPARAMETER CANDIDATES (Sorted by Val Loss + Overfit Gap Safety Metrics):", flush=True)
    print("-" * 95, flush=True)
    for item in top5_trials:
        p = item["params"]
        safe_tag = " [SAFEST]" if safest_trial and item["trial_number"] == safest_trial["trial_number"] else ""
        print(
            f"  Rank #{item['rank']} (Trial {item['trial_number']:02d}){safe_tag}: "
            f"Val={item['val_loss']:.4f} | Train={item['train_pol_loss']:.4f} | Gap={item['overfit_gap']:+.4f} | "
            f"Top-1={item['top1_pct']:.2f}% | Top-3={item['top3_pct']:.2f}% | Top-5={item['top5_pct']:.2f}% | Top-10={item['top10_pct']:.2f}% | "
            f"Params={item['num_params']:,}\n"
            f"      -> d_model={p['d_model']}, nhead={p['nhead']}, layers={p['num_layers']}, dropout={p['dropout']:.3f}, "
            f"neural_scale={p['neural_scale']:.3f}, lr={p['lr']:.5f}, wd={p['weight_decay']:.5f}, "
            f"smooth={p['label_smoothing']:.3f}, batch={p['batch_size']}, aug={p['augment_factor']}",
            flush=True,
        )
    print("=" * 95, flush=True)

    study_cfg = {
        "use_global_ban_context": use_global_ban_ctx,
        "recency_half_life": args.recency_half_life,
        "hero_feat_dim": int(hero_features.shape[1]),
        "max_neural_temp": 3.0 if use_v2 else 1.5,
        "use_ban_unlock_edges": use_v2,
        "use_dual_global_ban": use_v2,
        "use_anti_sym_value": use_v2,
        "elo_deconfound": use_v2,
        "recipe": recipe,
    }
    top5_path = args.output_top5 or (BEST_PARAMS_DIR / "sota_rov_top5_trials.json")
    with open(top5_path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "n_trials": args.n_trials,
                "elapsed_seconds": round(hpo_elapsed, 2),
                "study_config": study_cfg,
                "safest_recommended_trial": safest_trial,
                "top_5_trials": top5_trials,
            },
            f,
            indent=2,
        )
    print(f"Saved Top 5 HPO candidates to: {top5_path}", flush=True)

    best_params_payload = {
        "best_trial_number": study.best_trial.number,
        "best_val_loss": study.best_value,
        "best_penalized_objective": study.best_value,
        "best_params": study.best_params,
        "best_raw_trial_number": global_best["trial_number"],
        "best_raw_val_loss": round(float(global_best["val_loss"]), 5)
        if global_best["state_dict"] is not None
        else None,
        "best_raw_params": global_best["params"],
        "study_config": study_cfg,
        "safest_recommended_trial": safest_trial,
        "top_5_trials": top5_trials,
        "n_trials": args.n_trials,
        "elapsed_seconds": round(hpo_elapsed, 2),
    }
    best_params_path = args.output_best_params or (BEST_PARAMS_DIR / "sota_rov_best_params.json")
    with open(best_params_path, "w", encoding="utf-8") as f:
        json.dump(best_params_payload, f, indent=2)
    print(f"Saved best hyperparameters to: {best_params_path}", flush=True)

    if global_best["state_dict"] is not None:
        if use_v2 and global_best["model_config"] is not None:
            cal_model = RoVDraftGNNTransformer(
                num_heroes=len(hero_names),
                hero_features=hero_features,
                lane_probs=lane_probs,
                graphs=graphs,
                priors=priors,
                **global_best["model_config"],
            ).to(device)
            cal_model.load_state_dict(global_best["state_dict"])
            if cal_model.use_grouped_value_calibration:
                cal_rep = calibrate_grouped_value_temperatures(cal_model, val_loader, device)
                print(
                    f"Calibrated Best HPO Value Head (grouped): {cal_rep['group_scales']}",
                    flush=True,
                )
            else:
                best_scale, cal_brier = calibrate_value_head_temperature(cal_model, val_loader, device)
                print(
                    f"Calibrated Best HPO Value Head: win_logit_scale={best_scale:.2f} -> Term Brier={cal_brier:.4f}",
                    flush=True,
                )
            _, cal_metrics, cal_win = evaluate_sota_model(cal_model, val_loader, device)
            global_best["state_dict"] = cal_model.state_dict()
            global_best["val_metrics"] = cal_metrics
            global_best["val_win_acc"] = cal_win
        ckpt = {
            "architecture": "RoVDraftGNNTransformer",
            "model_config": global_best["model_config"],
            "model_state_dict": global_best["state_dict"],
            "hero_names": hero_names,
            "hero_to_id": hero_to_id,
            "hero_features": hero_features,
            "lane_probs": lane_probs,
            "graphs": graphs,
            "priors": priors,
            "val_loss": global_best["val_loss"],
            "val_win_acc": global_best["val_win_acc"],
            "best_trial_number": global_best["trial_number"],
            "best_params": global_best["params"] or study.best_params,
            "training_recipe": recipe,
            "top_5_trials": top5_trials,
        }
        out_ckpt_path = args.output_model_path or (MODEL_DIR / "sota_draft_gnn_transformer.pt")
        torch.save(ckpt, out_ckpt_path)
        print(f"Saved best HPO checkpoint to: {out_ckpt_path}", flush=True)

        print("\n=== Best HPO Model Validation Metrics (Out of 130 Heroes) ===", flush=True)
        for k, label in [
            ("ban_p1", "Ban Phase 1 (Steps 1-4)"),
            ("pick_p1", "Pick Phase 1 (Steps 5-10)"),
            ("ban_p2", "Ban Phase 2 (Steps 11-14)"),
            ("pick_p2", "Pick Phase 2 (Steps 15-18)"),
            ("overall", "Overall All 18 Steps"),
        ]:
            m = global_best["val_metrics"][k]
            tot = max(1, m["total"])
            print(
                f"{label:28s} -> Top-1: {m['top1'] / tot * 100:5.2f}% | Top-3: {m['top3'] / tot * 100:5.2f}% | "
                f"Top-5: {m['top5'] / tot * 100:5.2f}% | Top-10: {m['top10'] / tot * 100:5.2f}%",
                flush=True,
            )
        print(f"Saved Best SOTA checkpoint to: {out_ckpt_path}", flush=True)

    if HAS_MLFLOW and parent_run is not None:
        try:
            mlflow.log_metrics(
                {
                    "best_study_val_loss": study.best_value,
                    "best_study_trial": study.best_trial.number,
                    "elapsed_seconds": round(hpo_elapsed, 2),
                }
            )
            if top5_path.exists():
                mlflow.log_artifact(str(top5_path))
            if best_params_path.exists():
                mlflow.log_artifact(str(best_params_path))
            if global_best and out_ckpt_path.exists():
                mlflow.log_artifact(str(out_ckpt_path))
            mlflow.end_run()
            print("MLflow: Logged HPO Study summary and artifacts to experiment 'RoV_Draft_Intelligence'", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"Warning: MLflow finalize error: {e}", flush=True)


if __name__ == "__main__":
    main()
