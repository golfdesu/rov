"""Decide whether new HPO settings or SOTA v2.1 recipes beat production across seeds and folds.

Subcommands:
- select: compare Top-5 HPO trials vs production settings (paired seeds / rolling folds).
- score : score a saved checkpoint on games played after its training cutoff (with overlap guard).
- ablate: run the SOTA v2.1 Tier-0/1/2 ablation matrix + rolling confirmation + refit replay.

The output JSON keeps the schema of sota_rov_top5_trials.json so train_sota_model.py reads it.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.ml.hero_releases import game_ordinal
from src.ml.sota_refit import (
    ABLATION_ARMS,
    CAUSAL_BASE_RECIPE,
    DEFAULT_V21_RECIPE,
    REFIT_REPLAY_MODES,
    VALUE_ONLY_ARMS,
    load_recipe_from_json,
    recipe_to_cli_args,
)
from src.ml.sota_tensors import _parse_game_sort_key

PRODUCTION_PARAMS_PATH = ROOT / "configs" / "selected_production_params.json"
DEFAULT_PRODUCTION_MODEL = ROOT / "models" / "sota_draft_gnn_transformer.pt"
PRELIM_SEEDS = (101, 102, 103)
FINAL_SEEDS = (201, 202, 203, 204, 205)
ROLLING_FINAL_SEEDS = (201, 202, 203)
MIN_GAIN = 0.005
MIN_SE_RATIO = 2.0
MIN_WIN_SHARE = 0.8
MAX_FOLD_REGRESSION = 0.005


def load_production_trial(path: Path = PRODUCTION_PARAMS_PATH) -> dict:
    models = json.loads(path.read_text(encoding="utf-8"))["models"]
    return models["sota_rov_gnn_transformer"]["selected_for_production_safest"]


def games_from(games: list[dict], start_date: str) -> list[dict]:
    start = datetime.strptime(start_date, "%Y-%m-%d").toordinal()
    return [g for g in games if game_ordinal(g) >= start]


def summarize_metrics(val_loss: float, metrics: dict) -> dict:
    ov = metrics["overall"]
    tot = max(1, ov["total"])
    we = metrics.get("win_eval", {})
    return {
        "val_loss": round(float(val_loss), 5),
        "top1_pct": round(ov["top1"] / tot * 100, 2),
        "top5_pct": round(ov["top5"] / tot * 100, 2),
        "win_acc_pct": round(we.get("phase2_acc", 0.0), 2),
        "terminal_brier": round(we.get("terminal_brier", 0.0), 4),
        "intermediate_pick_brier": round(we.get("intermediate_pick_brier", 0.0), 4),
        "steps": ov["total"],
    }


def summarize_stage(res: dict) -> dict:
    return {
        "seed": res["seed"],
        "half_life": res["half_life"],
        "cutoff_ratio": res.get("cutoff_ratio", 1.0),
        "best_epoch": res["best_epoch"],
        "overfit_gap": round(res["best_val_loss"] - res["best_train_pol_loss"], 5),
        **summarize_metrics(res["best_val_loss"], res["best_metrics"]),
        "slice": res.get("slice_metrics"),
    }


def average_by_half_life(results: list[dict]) -> list[dict]:
    groups: dict[float, list[dict]] = {}
    for res in results:
        groups.setdefault(res["half_life"], []).append(res)
    merged = []
    for runs in groups.values():
        means: dict[str, Any] = {
            key: statistics.fmean(r[key] for r in runs)
            for key in ("best_val_loss", "best_train_pol_loss", "best_win_acc", "calibrated_win_scale")
        }
        group_lists = [
            r["calibrated_group_scales"]
            for r in runs
            if isinstance(r.get("calibrated_group_scales"), list) and len(r["calibrated_group_scales"]) == 5
        ]
        if group_lists:
            means["calibrated_group_scales"] = [float(statistics.fmean(gl[i] for gl in group_lists)) for i in range(5)]
        epoch = int(statistics.median_low(r["best_epoch"] for r in runs))
        merged.append({**runs[0], **means, "best_epoch": epoch})
    return merged


def bootstrap_series_gains(
    series_baseline_losses: dict[str, list[float]],
    series_challenger_losses: dict[str, list[float]],
    n_boot: int = 10000,
    seed: int = 42,
) -> list[float] | None:
    """Deterministic series-clustered bootstrap 95% CI on paired mean CE drop (baseline - challenger)."""
    if set(series_baseline_losses) != set(series_challenger_losses):
        raise ValueError("Baseline and challenger series keys must match for paired bootstrap")
    common = sorted(series_baseline_losses)
    diff_means = np.empty(len(common), dtype=np.float64)
    for i, sid in enumerate(common):
        b_sum, b_cnt = float(series_baseline_losses[sid][0]), float(series_baseline_losses[sid][1])
        c_sum, c_cnt = float(series_challenger_losses[sid][0]), float(series_challenger_losses[sid][1])
        if abs(b_cnt - c_cnt) > 1e-6 or b_cnt <= 0.0:
            raise ValueError(f"Mismatched step counts for series {sid}: baseline={b_cnt}, challenger={c_cnt}")
        diff_means[i] = (b_sum - c_sum) / b_cnt
    if len(common) < 2:
        return None
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(common), size=(int(n_boot), len(common)))
    boot_means = diff_means[idx].mean(axis=1)
    lo, hi = np.percentile(boot_means, [2.5, 97.5])
    return [round(float(lo), 5), round(float(hi), 5)]


def decide(baseline: list[float], challenger: list[float]) -> dict:
    if len(baseline) != len(challenger) or len(baseline) < 2:
        raise ValueError("Both sides need the same two or more seeds")
    gains = [b - c for b, c in zip(baseline, challenger, strict=True)]
    mean_gain = statistics.fmean(gains)
    std_error = statistics.stdev(gains) / math.sqrt(len(gains))
    wins = sum(g > 0 for g in gains)
    return {
        "mean_gain": round(mean_gain, 5),
        "std_error": round(std_error, 5),
        "wins": wins,
        "seeds": len(gains),
        "promote": mean_gain >= MIN_GAIN
        and mean_gain > MIN_SE_RATIO * std_error
        and wins >= math.ceil(MIN_WIN_SHARE * len(gains)),
    }


def _merge_series_losses(runs: list[dict]) -> dict[str, list[float]]:
    """Aggregate per-series losses namespaced by (cutoff_ratio, series_id) across matched seeds."""
    merged: dict[str, list[float]] = {}
    for r in runs:
        fold_tag = f"{float(r.get('cutoff_ratio', 1.0)):.4f}"
        for sid, pair in (r.get("series_losses") or {}).items():
            if len(pair) != 2:
                continue
            key = f"{fold_tag}|{sid}"
            bucket = merged.get(key)
            if bucket is None:
                merged[key] = [float(pair[0]), float(pair[1])]
            else:
                bucket[0] += float(pair[0])
                bucket[1] += float(pair[1])
    return merged


def decide_rolling(
    baseline_by_fold: dict[float, list[float]],
    challenger_by_fold: dict[float, list[float]],
    series_baseline_losses: dict[str, list[float]] | None = None,
    series_challenger_losses: dict[str, list[float]] | None = None,
) -> dict:
    folds = sorted(baseline_by_fold)
    if len(folds) < 2 or sorted(challenger_by_fold) != folds:
        raise ValueError("Both sides need the same two or more rolling folds")
    gains: list[float] = []
    fold_gains: dict[float, float] = {}
    for fold in folds:
        base_losses, chal_losses = baseline_by_fold[fold], challenger_by_fold[fold]
        if len(base_losses) != len(chal_losses) or len(base_losses) < 2:
            raise ValueError(f"Fold {fold}: both sides need the same two or more seeds")
        fg = [b - c for b, c in zip(base_losses, chal_losses, strict=True)]
        gains.extend(fg)
        fold_gains[fold] = round(statistics.fmean(fg), 5)

    mean_gain = statistics.fmean(gains)
    std_error = statistics.stdev(gains) / math.sqrt(len(gains))
    wins = sum(g > 0 for g in gains)
    fold_wins = sum(g > 0 for g in fold_gains.values())
    latest_fold = folds[-1]
    promote = (
        mean_gain >= MIN_GAIN
        and mean_gain > MIN_SE_RATIO * std_error
        and fold_wins >= math.ceil(0.66 * len(folds))
        and min(fold_gains.values()) >= -MAX_FOLD_REGRESSION
        and fold_gains[latest_fold] > 0
    )
    out: dict[str, Any] = {
        "mean_gain": round(mean_gain, 5),
        "std_error": round(std_error, 5),
        "wins": wins,
        "pairs": len(gains),
        "folds": folds,
        "fold_gains": {str(f): g for f, g in fold_gains.items()},
        "fold_wins": fold_wins,
        "promote": promote,
    }
    if series_baseline_losses is not None or series_challenger_losses is not None:
        ci = bootstrap_series_gains(series_baseline_losses or {}, series_challenger_losses or {})
        if ci is not None:
            out["series_bootstrap_ci95"] = ci
    return out


def _mean(runs: list[dict], key: str) -> float:
    return statistics.fmean(r[key] for r in runs)


def _report(label: str, runs: list[dict]) -> str:
    text = (
        f"  {label:24s} val={_mean(runs, 'val_loss'):.5f} (sd {statistics.pstdev(r['val_loss'] for r in runs):.5f}) | "
        f"gap={_mean(runs, 'overfit_gap'):+.4f} | top1={_mean(runs, 'top1_pct'):.2f}% | "
        f"top5={_mean(runs, 'top5_pct'):.2f}% | brier={_mean(runs, 'terminal_brier'):.4f}"
    )
    slices = [r["slice"] for r in runs if r.get("slice")]
    if slices:
        text += f" | newest: val={_mean(slices, 'val_loss'):.4f}, top5={_mean(slices, 'top5_pct'):.2f}%"
    return text


def _trial_signature(trial: dict) -> str:
    """Canonical signature distinguishing both hyperparameters and arm-level recipe/CLI overrides."""
    payload = {
        "params": trial.get("params", {}),
        "recipe": trial.get("recipe", {}),
        "extra_cli_args": trial.get("extra_cli_args", []),
    }
    return json.dumps(payload, sort_keys=True)


def train_on_seeds(
    trial: dict,
    study_config: dict,
    seeds: tuple[int, ...],
    args,
    work_dir: Path,
    cutoff_ratio: float = 1.0,
) -> list[dict]:
    trial_path, metrics_path = work_dir / "trial.json", work_dir / "metrics.json"
    merged_sc = dict(study_config)
    if isinstance(trial.get("recipe"), dict):
        merged_sc["recipe"] = {**(study_config.get("recipe") or {}), **trial["recipe"]}
    trial_path.write_text(json.dumps({"study_config": merged_sc, "safest_recommended_trial": trial}), encoding="utf-8")
    metrics_path.unlink(missing_ok=True)
    command = [
        sys.executable,
        "-u",
        str(ROOT / "src" / "ml" / "train_sota_model.py"),
        "--preset",
        "h100",
        "--use-safest",
        "--top5-path",
        str(trial_path),
        "--recency-half-life",
        str(args.half_life),
        "--seeds",
        *map(str, seeds),
        "--output-model-path",
        str(work_dir / "candidate.pt"),
        "--metrics-out",
        str(metrics_path),
    ]
    if getattr(args, "dataset_path", None):
        command += ["--dataset-path", str(args.dataset_path)]
    if cutoff_ratio < 1.0:
        command += ["--cutoff-ratio", str(cutoff_ratio)]
    elif getattr(args, "slice_from", None):
        command += ["--slice-from", str(args.slice_from)]
    if getattr(args, "epochs", None):
        command += ["--epochs", str(args.epochs)]
    extra_args = list(trial.get("extra_cli_args") or [])
    if extra_args:
        command += extra_args
    subprocess.run(command, check=True)
    payload = json.loads(metrics_path.read_text(encoding="utf-8"))
    wrong = {k: (v, trial["params"][k]) for k, v in payload["params"].items() if v != trial["params"].get(k)}
    if wrong:
        raise RuntimeError(f"The trainer did not use the candidate's settings: {wrong}")
    expected_recipe = merged_sc.get("recipe")
    actual_recipe = payload.get("training_recipe")
    if isinstance(expected_recipe, dict):
        if not isinstance(actual_recipe, dict):
            raise RuntimeError("The trainer omitted training_recipe from metrics payload")
        bad_r = {k: (actual_recipe.get(k), v) for k, v in expected_recipe.items() if actual_recipe.get(k) != v}
        if bad_r:
            raise RuntimeError(f"The trainer did not apply the candidate recipe: {bad_r}")
    return payload["runs"]


def _run_for_fold(
    trial: dict, study_config: dict, seeds: tuple[int, ...], args, work_dir: Path, fold: float
) -> list[dict]:
    if fold >= 1.0:
        return train_on_seeds(trial, study_config, seeds, args, work_dir)
    return train_on_seeds(trial, study_config, seeds, args, work_dir, cutoff_ratio=fold)


def select(args) -> dict:
    search = json.loads(args.top5_path.read_text(encoding="utf-8"))
    production = load_production_trial(args.production_path)
    study_config = {**search["study_config"], "recency_half_life": args.half_life}
    recipe_json = getattr(args, "recipe_json", None)
    if recipe_json:
        loaded_recipe = load_recipe_from_json(Path(recipe_json))
        if loaded_recipe:
            study_config["recipe"] = {**(study_config.get("recipe") or {}), **loaded_recipe}
    folds = sorted(dict.fromkeys(round(float(f), 4) for f in args.rolling_folds))
    if not folds or any(f <= 0.0 or f > 1.0 for f in folds):
        raise ValueError(f"--rolling-folds values must be in (0.0, 1.0], got {args.rolling_folds}")
    latest_fold = folds[-1]
    prod_sig = _trial_signature(production)
    candidates = [t for t in search["top_5_trials"] if _trial_signature(t) != prod_sig]
    prelim, final = [], None
    chosen, winner = production, "production"
    base_by_fold: dict[float, list[dict]] = {}
    chal_by_fold: dict[float, list[dict]] = {}

    with tempfile.TemporaryDirectory() as tmp:
        work_dir = Path(tmp)
        for trial in candidates:
            runs = _run_for_fold(trial, study_config, PRELIM_SEEDS, args, work_dir, latest_fold)
            prelim.append(
                {"trial_number": trial["trial_number"], "mean_val_loss": _mean(runs, "val_loss"), "runs": runs}
            )
        final_seeds = FINAL_SEEDS if len(folds) == 1 else ROLLING_FINAL_SEEDS
        for fold in folds:
            base_by_fold[fold] = _run_for_fold(production, study_config, final_seeds, args, work_dir, fold)
        if candidates:
            best = min(range(len(candidates)), key=lambda i: prelim[i]["mean_val_loss"])
            challenger = candidates[best]
            for fold in folds:
                chal_by_fold[fold] = _run_for_fold(challenger, study_config, final_seeds, args, work_dir, fold)
            if len(folds) == 1:
                verdict = decide(
                    [r["val_loss"] for r in base_by_fold[latest_fold]],
                    [r["val_loss"] for r in chal_by_fold[latest_fold]],
                )
                ci = bootstrap_series_gains(
                    _merge_series_losses(base_by_fold[latest_fold]),
                    _merge_series_losses(chal_by_fold[latest_fold]),
                )
                if ci is not None:
                    verdict["series_bootstrap_ci95"] = ci
                final = {"trial_number": challenger["trial_number"], "runs": chal_by_fold[latest_fold], **verdict}
            else:
                verdict = decide_rolling(
                    {f: [r["val_loss"] for r in base_by_fold[f]] for f in folds},
                    {f: [r["val_loss"] for r in chal_by_fold[f]] for f in folds},
                    series_baseline_losses=_merge_series_losses([r for f in folds for r in base_by_fold[f]]),
                    series_challenger_losses=_merge_series_losses([r for f in folds for r in chal_by_fold[f]]),
                )
                final = {
                    "trial_number": challenger["trial_number"],
                    "runs": [r for f in folds for r in chal_by_fold[f]],
                    "runs_by_fold": {str(f): chal_by_fold[f] for f in folds},
                    **verdict,
                }
            if verdict["promote"]:
                chosen, winner = challenger, "challenger"

    base_runs = base_by_fold[latest_fold]
    if len(folds) == 1:
        final_runs = final["runs"] if winner == "challenger" else base_runs
        prod_record: Any = base_runs
    else:
        final_runs = (chal_by_fold if winner == "challenger" else base_by_fold)[latest_fold]
        prod_record = {"by_fold": {str(f): base_by_fold[f] for f in folds}, "latest_runs": base_runs}
    winning_study_config = dict(study_config)
    effective_recipe = (
        {**(study_config.get("recipe") or {}), **chosen["recipe"]}
        if isinstance(chosen.get("recipe"), dict)
        else (dict(study_config["recipe"]) if isinstance(study_config.get("recipe"), dict) else None)
    )
    if effective_recipe is not None:
        winning_study_config["recipe"] = effective_recipe
    safest_entry: dict[str, Any] = {
        "trial_number": chosen.get("trial_number"),
        "val_loss": round(_mean(final_runs, "val_loss"), 5),
        "overfit_gap": round(_mean(final_runs, "overfit_gap"), 5),
        "params": chosen["params"],
    }
    if effective_recipe is not None:
        safest_entry["recipe"] = dict(effective_recipe)
    if chosen.get("extra_cli_args"):
        safest_entry["extra_cli_args"] = list(chosen["extra_cli_args"])
    result = {
        "n_trials": search.get("n_trials"),
        "study_config": winning_study_config,
        "rolling_folds": folds,
        "safest_recommended_trial": safest_entry,
        "top_5_trials": search["top_5_trials"],
        "selection": {"winner": winner, "prelim": prelim, "production_runs": prod_record, "final": final},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"Saved selection to: {args.output}", flush=True)
    return result


def score(args) -> dict:
    import torch

    from src.ml.train_sota_model import (
        RoVDraftGNNTransformer,
        build_tensor_dataset,
        compute_rolling_team_elo,
        evaluate_sota_model,
        load_sota_data_and_graphs,
    )

    ckpt = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    data = load_sota_data_and_graphs(args.dataset_path, recency_half_life=args.half_life)
    priority_scores, games = data[4], games_from([*data[7], *data[8]], args.slice_from)
    last_seen = ckpt.get("refit_latest_date") or "unknown"
    if not games:
        skipped = {
            "skipped": True,
            "games": 0,
            "trained_through": last_seen,
            "reason": f"no games >= {args.slice_from}",
        }
        print(json.dumps(skipped), flush=True)
        return skipped

    trained_keys_raw = ckpt.get("trained_game_keys")
    overlap_games = 0
    provenance_verified = False
    if trained_keys_raw:
        provenance_verified = True
        trained_set = {(str(s), int(gn)) for s, gn in trained_keys_raw}
        overlap_games = sum(
            1 for g in games if (str(g.get("series_id", "")), int(g.get("game_number", 0))) in trained_set
        )
    elif last_seen != "unknown":
        y, m, d = _parse_game_sort_key({"date": str(last_seen), "year": 0})[:3]
        if y > 0:
            provenance_verified = True
            cutoff_ord = datetime(y, m, d).toordinal()
            overlap_games = sum(1 for g in games if game_ordinal(g) <= cutoff_ord)
    if getattr(args, "strict_unseen", False) and not provenance_verified:
        raise ValueError(f"Cannot verify unseen slice under --strict-unseen: unparseable provenance ({last_seen!r})")
    if overlap_games > 0:
        msg = (
            f"WARNING: {overlap_games}/{len(games)} scored games overlap checkpoint training data (through {last_seen})"
        )
        print(msg, flush=True)
        if getattr(args, "strict_unseen", False):
            raise ValueError(msg)

    model = RoVDraftGNNTransformer(
        num_heroes=len(ckpt["hero_names"]),
        **{key: ckpt[key] for key in ("hero_features", "lane_probs", "graphs", "priors")},
        **ckpt["model_config"],
    )
    model.load_state_dict(ckpt["model_state_dict"])
    ckpt_recipe = ckpt.get("training_recipe") or {}
    legacy_gb_cli = bool(getattr(args, "legacy_target_gb", False))
    eff_target_indep_gb = False if legacy_gb_cli else bool(ckpt_recipe.get("target_independent_gb", True))
    eff_heur_ban_p2_w = float(ckpt_recipe.get("heuristic_ban_p2_weight", 1.0))
    tensors = build_tensor_dataset(
        games,
        ckpt["hero_to_id"],
        ckpt["lane_probs"],
        priority_scores,
        team_elo_lookup=compute_rolling_team_elo(),
        target_independent_gb=eff_target_indep_gb,
        heuristic_ban_p2_weight=eff_heur_ban_p2_w,
        order_mode=str(ckpt_recipe.get("order_mode", "legacy")),
        p1_pick_propensity=ckpt.get("priors", {}).get("p1_pick_propensity"),
        rework_ord_by_id=ckpt.get("priors", {}).get("rework_ord_by_id"),
    )
    val_loss, metrics, _ = evaluate_sota_model(
        model, torch.utils.data.DataLoader(tensors, batch_size=1024), torch.device("cpu")
    )
    result = {
        "games": len(games),
        "overlap_games": overlap_games,
        "trained_through": last_seen,
        "target_independent_gb": eff_target_indep_gb,
        "heuristic_ban_p2_weight": eff_heur_ban_p2_w,
        **summarize_metrics(val_loss, metrics),
    }
    print(json.dumps(result), flush=True)
    return result


def _run_refit_replay(production: dict, winning_recipe: dict, args, work_dir: Path) -> dict:
    """Replay Stage-2 refit on cutoff=0.85 prefix and score strictly on untouched outer 0.85..1.00 games."""
    import torch

    from src.ml.sota_data import compute_rolling_team_elo, load_sota_data_and_graphs
    from src.ml.sota_eval import evaluate_sota_model
    from src.ml.sota_model import RoVDraftGNNTransformer
    from src.ml.sota_tensors import build_tensor_dataset

    *_, outer_train, outer_val = load_sota_data_and_graphs(
        args.dataset_path, recency_half_life=args.half_life, train_ratio=0.85, cutoff_ratio=1.0
    )
    outer_keys = {(str(g.get("series_id", "")), int(g.get("game_number", 0))) for g in outer_val}
    if not outer_val:
        return {"skipped": True, "reason": "no outer holdout games"}
    results: dict[str, Any] = {
        "outer_games": len(outer_val),
        "evaluation_note": "model_selection_replay_on_outer_fold",
        "modes": {},
    }
    elo_lookup = compute_rolling_team_elo()
    base_data = load_sota_data_and_graphs(
        args.dataset_path, recency_half_life=args.half_life, train_ratio=1.0, cutoff_ratio=0.85
    )
    priority_scores = base_data[4]
    for mode_name, mode_flags in REFIT_REPLAY_MODES.items():
        ckpt_path = work_dir / f"replay_{mode_name}.pt"
        recipe = {**DEFAULT_V21_RECIPE, **winning_recipe}
        trial_path = work_dir / f"replay_{mode_name}.json"
        trial_path.write_text(
            json.dumps(
                {
                    "study_config": {"recency_half_life": args.half_life, "recipe": recipe},
                    "safest_recommended_trial": production,
                }
            ),
            encoding="utf-8",
        )
        cmd = [
            sys.executable,
            "-u",
            str(ROOT / "src" / "ml" / "train_sota_model.py"),
            "--preset",
            "h100",
            "--use-safest",
            "--top5-path",
            str(trial_path),
            "--recency-half-life",
            str(args.half_life),
            "--cutoff-ratio",
            "0.85",
            "--refit-full",
            "--seeds",
            "201",
            "--output-model-path",
            str(ckpt_path),
            *recipe_to_cli_args(mode_flags),
        ]
        if args.dataset_path:
            cmd += ["--dataset-path", str(args.dataset_path)]
        if args.epochs:
            cmd += ["--epochs", str(args.epochs)]
        subprocess.run(cmd, check=True)
        ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        trained_keys_raw = ckpt.get("trained_game_keys")
        if not trained_keys_raw:
            raise RuntimeError(f"Replay checkpoint {mode_name} missing trained_game_keys provenance")
        trained_set = {(str(s), int(gn)) for s, gn in trained_keys_raw}
        leak_cnt = len(trained_set & outer_keys)
        if leak_cnt > 0:
            raise RuntimeError(f"Replay {mode_name} leaked {leak_cnt} outer holdout games")
        model = RoVDraftGNNTransformer(
            num_heroes=len(ckpt["hero_names"]),
            **{k: ckpt[k] for k in ("hero_features", "lane_probs", "graphs", "priors")},
            **ckpt["model_config"],
        )
        model.load_state_dict(ckpt["model_state_dict"])
        ds = build_tensor_dataset(
            outer_val,
            ckpt["hero_to_id"],
            ckpt["lane_probs"],
            priority_scores,
            team_elo_lookup=elo_lookup,
            target_independent_gb=bool(recipe.get("target_independent_gb", True)),
            heuristic_ban_p2_weight=float(recipe.get("heuristic_ban_p2_weight", 0.0)),
            order_mode=str(recipe.get("order_mode", "propensity")),
            p1_pick_propensity=ckpt["priors"].get("p1_pick_propensity"),
            rework_ord_by_id=ckpt["priors"].get("rework_ord_by_id"),
        )
        loss, metrics, _ = evaluate_sota_model(
            model, torch.utils.data.DataLoader(ds, batch_size=1024), torch.device("cpu")
        )
        results["modes"][mode_name] = {"leak_games": leak_cnt, **summarize_metrics(loss, metrics)}
    return results


def ablate(args) -> dict:
    production = load_production_trial(args.production_path)
    selected_arms = args.arms if args.arms else list(ABLATION_ARMS.keys())
    unknown = [a for a in selected_arms if a not in ABLATION_ARMS]
    if unknown:
        raise ValueError(f"Unknown ablation arms: {unknown}")
    if "A04_clean_baseline" not in selected_arms:
        selected_arms = ["A04_clean_baseline", *selected_arms]

    prelim_seeds = tuple(args.prelim_seeds)
    confirm_seeds = tuple(args.confirm_seeds)
    folds = sorted(dict.fromkeys(round(float(f), 4) for f in args.rolling_folds))
    latest_fold = folds[-1]
    base_sc = {"recency_half_life": args.half_life}

    tier0: dict[str, Any] = {}
    if getattr(args, "score_frozen", False) and args.frozen_checkpoint.exists() and args.slice_from:
        for label, legacy_flag in (("A00_frozen_leaked", True), ("A01_frozen_clean_gb", False)):
            s_args = argparse.Namespace(
                checkpoint=args.frozen_checkpoint,
                slice_from=args.slice_from,
                dataset_path=args.dataset_path,
                half_life=args.half_life,
                legacy_target_gb=legacy_flag,
                strict_unseen=False,
            )
            tier0[label] = score(s_args)

    screening: dict[str, Any] = {}
    with tempfile.TemporaryDirectory() as tmp:
        work_dir = Path(tmp)
        for arm_name in selected_arms:
            recipe = {**DEFAULT_V21_RECIPE, **ABLATION_ARMS[arm_name]}
            trial = {**production, "recipe": recipe, "arm": arm_name}
            runs = _run_for_fold(trial, base_sc, prelim_seeds, args, work_dir, latest_fold)
            screening[arm_name] = {
                "recipe": recipe,
                "mean_val_loss": round(_mean(runs, "val_loss"), 5),
                "mean_top5_pct": round(_mean(runs, "top5_pct"), 2),
                "mean_brier": round(_mean(runs, "terminal_brier"), 4),
                "mean_inter_brier": round(
                    statistics.fmean(r.get("intermediate_pick_brier", r["terminal_brier"]) for r in runs), 4
                ),
                "runs": runs,
            }
            print(_report(arm_name, runs), flush=True)

        base_screen = screening["A04_clean_baseline"]["mean_val_loss"]
        base_comp_brier = 0.5 * (
            screening["A04_clean_baseline"]["mean_brier"] + screening["A04_clean_baseline"]["mean_inter_brier"]
        )
        ranked_policy = sorted(
            (a for a in screening if a != "A04_clean_baseline" and a not in VALUE_ONLY_ARMS),
            key=lambda a: screening[a]["mean_val_loss"],
        )
        top_winners = ranked_policy[:3]
        rolling_confirm: dict[str, Any] = {}
        if len(folds) >= 2 and top_winners and not getattr(args, "skip_confirm", False):
            base_recipe = screening["A04_clean_baseline"]["recipe"]
            base_by_fold = {
                f: _run_for_fold({**production, "recipe": base_recipe}, base_sc, confirm_seeds, args, work_dir, f)
                for f in folds
            }
            for arm_name in top_winners:
                recipe = screening[arm_name]["recipe"]
                chal_by_fold = {
                    f: _run_for_fold({**production, "recipe": recipe}, base_sc, confirm_seeds, args, work_dir, f)
                    for f in folds
                }
                verdict = decide_rolling(
                    {f: [r["val_loss"] for r in base_by_fold[f]] for f in folds},
                    {f: [r["val_loss"] for r in chal_by_fold[f]] for f in folds},
                    series_baseline_losses=_merge_series_losses([r for f in folds for r in base_by_fold[f]]),
                    series_challenger_losses=_merge_series_losses([r for f in folds for r in chal_by_fold[f]]),
                )
                rolling_confirm[arm_name] = {"recipe": recipe, **verdict}

        best_arm = "A04_clean_baseline"
        best_gain = 0.0
        if rolling_confirm:
            for arm_name, rec in rolling_confirm.items():
                if rec.get("promote") and rec["mean_gain"] > best_gain:
                    best_arm, best_gain = arm_name, float(rec["mean_gain"])
        elif ranked_policy and screening[ranked_policy[0]]["mean_val_loss"] < base_screen:
            best_arm = ranked_policy[0]
            best_gain = round(base_screen - screening[best_arm]["mean_val_loss"], 5)

        winning_recipe = dict(screening[best_arm]["recipe"])
        # Evaluate detached value-branch arms separately by composite Brier with policy non-regression.
        value_screening: dict[str, Any] = {}
        best_val_arm: str | None = None
        best_val_brier_gain = 0.0
        for v_arm in sorted(a for a in screening if a in VALUE_ONLY_ARMS):
            s_rec = screening[v_arm]
            comp_brier = 0.5 * (s_rec["mean_brier"] + s_rec["mean_inter_brier"])
            brier_gain = round(base_comp_brier - comp_brier, 5)
            pol_ok = s_rec["mean_val_loss"] <= base_screen + 0.002
            value_screening[v_arm] = {
                "composite_brier": round(comp_brier, 5),
                "brier_gain": brier_gain,
                "policy_non_inferior": pol_ok,
            }
            if pol_ok and brier_gain >= 0.001 and brier_gain > best_val_brier_gain:
                best_val_arm, best_val_brier_gain = v_arm, brier_gain
        if best_val_arm is not None:
            for k, v in ABLATION_ARMS[best_val_arm].items():
                if k not in CAUSAL_BASE_RECIPE:
                    winning_recipe[k] = v

        refit_replay = (
            _run_refit_replay(production, winning_recipe, args, work_dir)
            if getattr(args, "run_refit_replay", False)
            else None
        )
        if refit_replay and refit_replay.get("modes"):
            clean_modes = [m for m, r in refit_replay["modes"].items() if r.get("leak_games", 0) == 0]
            if clean_modes:
                best_refit = min(clean_modes, key=lambda m: refit_replay["modes"][m]["val_loss"])
                refit_replay["winning_refit_mode"] = best_refit
                winning_recipe.update(REFIT_REPLAY_MODES[best_refit])

    payload = {
        "baseline_arm": "A04_clean_baseline",
        "winning_arm": best_arm,
        "winning_gain": round(best_gain, 5),
        "winning_value_arm": best_val_arm,
        "winning_value_brier_gain": round(best_val_brier_gain, 5),
        "winning_recipe": winning_recipe,
        "extra_cli_args": recipe_to_cli_args(winning_recipe),
        "tier0_frozen": tier0,
        "screening": screening,
        "value_screening": value_screening,
        "rolling_confirm": rolling_confirm,
        "refit_replay": refit_replay,
        "study_config": {**base_sc, "recipe": winning_recipe},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Saved ablation report to: {args.output} (winner={best_arm}, gain={best_gain:+.5f})", flush=True)
    return payload


def parse_args(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)

    pick = commands.add_parser("select", help="Compare Top-5 HPO trials with production settings")
    pick.add_argument("--top5-path", type=Path, required=True)
    pick.add_argument("--output", type=Path, required=True)
    pick.add_argument("--production-path", type=Path, default=PRODUCTION_PARAMS_PATH)
    pick.add_argument("--slice-from")
    pick.add_argument("--rolling-folds", type=float, nargs="+", default=[1.0])
    pick.add_argument("--epochs", type=int)
    pick.add_argument("--recipe-json", type=Path, default=None)

    check = commands.add_parser("score", help="Score a checkpoint on games after its training cutoff")
    check.add_argument("--checkpoint", type=Path, default=DEFAULT_PRODUCTION_MODEL)
    check.add_argument("--slice-from", required=True)
    check.add_argument("--legacy-target-gb", action="store_true")
    check.add_argument("--strict-unseen", action="store_true")

    abl = commands.add_parser("ablate", help="Run the SOTA v2.1 ablation matrix and save winning recipe")
    abl.add_argument("--output", type=Path, default=ROOT / "best_params" / "cand_ablation.json")
    abl.add_argument("--production-path", type=Path, default=PRODUCTION_PARAMS_PATH)
    abl.add_argument("--frozen-checkpoint", type=Path, default=DEFAULT_PRODUCTION_MODEL)
    abl.add_argument("--score-frozen", action="store_true")
    abl.add_argument("--slice-from")
    abl.add_argument("--arms", nargs="+", default=None)
    abl.add_argument("--prelim-seeds", type=int, nargs="+", default=list(PRELIM_SEEDS))
    abl.add_argument("--confirm-seeds", type=int, nargs="+", default=list(ROLLING_FINAL_SEEDS))
    abl.add_argument("--rolling-folds", type=float, nargs="+", default=[0.70, 0.85, 1.0])
    abl.add_argument("--epochs", type=int)
    abl.add_argument("--skip-confirm", action="store_true")
    abl.add_argument("--run-refit-replay", action="store_true")

    for cmd in (pick, check, abl):
        cmd.add_argument("--dataset-path", type=Path, default=None)
        cmd.add_argument("--half-life", type=float, default=45.0)
    return parser.parse_args(argv)


if __name__ == "__main__":
    cli_args = parse_args()
    dispatch = {"select": select, "score": score, "ablate": ablate}
    dispatch[cli_args.command](cli_args)
