"""Decide whether new HPO settings really beat the production settings, by retraining both on several seeds.

A single HPO trial can win by luck, so the job does this after the search:
1. Preliminary round: every Top-5 candidate on PRELIM_SEEDS; the best mean validation loss is the challenger.
2. Final round: the challenger against the production settings on FINAL_SEEDS (paired by seed).
The challenger replaces the production settings only if it passes every rule in decide().
No round reuses the search seed (42): the Top 5 were picked on it, so it would favour them.

The output has the schema of sota_rov_top5_trials.json, so train_sota_model.py --use-safest reads it directly.
"""

import argparse
import json
import math
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:  # run as a script (e.g. the ERAWAN .sbatch jobs): make `src` importable
    sys.path.insert(0, str(ROOT))

from src.ml.hero_releases import game_ordinal

PRODUCTION_PARAMS_PATH = ROOT / "configs" / "selected_production_params.json"
PRELIM_SEEDS = (101, 102, 103)
FINAL_SEEDS = (201, 202, 203, 204, 205)
ROLLING_FINAL_SEEDS = (201, 202, 203)
MIN_GAIN = 0.005  # mean validation loss must drop by at least this much
MIN_SE_RATIO = 2.0  # and by this many standard errors of the paired difference
MIN_WIN_SHARE = 0.8  # and on 4 of 5 seeds
MAX_FOLD_REGRESSION = 0.005  # no individual rolling fold may regress worse than this


def load_production_trial(path: Path = PRODUCTION_PARAMS_PATH) -> dict:
    """The trial whose hyperparameters are in production now."""
    models = json.loads(path.read_text(encoding="utf-8"))["models"]
    return models["sota_rov_gnn_transformer"]["selected_for_production_safest"]


def games_from(games: list[dict], start_date: str) -> list[dict]:
    """Games played on or after an ISO date."""
    start = datetime.strptime(start_date, "%Y-%m-%d").toordinal()
    return [g for g in games if game_ordinal(g) >= start]


def summarize_metrics(val_loss: float, metrics: dict) -> dict:
    """Flat numbers from evaluate_sota_model()."""
    ov = metrics["overall"]
    tot = max(1, ov["total"])
    we = metrics.get("win_eval", {})
    return {
        "val_loss": round(float(val_loss), 5),
        "top1_pct": round(ov["top1"] / tot * 100, 2),
        "top5_pct": round(ov["top5"] / tot * 100, 2),
        "win_acc_pct": round(we.get("phase2_acc", 0.0), 2),
        "terminal_brier": round(we.get("terminal_brier", 0.0), 4),
        "steps": ov["total"],
    }


def summarize_stage(res: dict) -> dict:
    """One Stage-1 run of train_sota_model.py as a JSON-ready record."""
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
    """Merge the seeds of each half-life: mean loss and win scale, median best epoch, first seed's checkpoint."""
    groups: dict[float, list[dict]] = {}
    for res in results:
        groups.setdefault(res["half_life"], []).append(res)
    merged = []
    for runs in groups.values():
        means = {
            key: statistics.fmean(r[key] for r in runs)
            for key in ("best_val_loss", "best_train_pol_loss", "best_win_acc", "calibrated_win_scale")
        }
        epoch = int(statistics.median_low(r["best_epoch"] for r in runs))
        merged.append({**runs[0], **means, "best_epoch": epoch})
    return merged


def decide(baseline: list[float], challenger: list[float]) -> dict:
    """Paired comparison of validation losses from the same seeds; lower is better."""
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


def decide_rolling(baseline_by_fold: dict[float, list[float]], challenger_by_fold: dict[float, list[float]]) -> dict:
    """Paired comparison across expanding chronological validation folds; lower loss is better."""
    folds = sorted(baseline_by_fold)
    if len(folds) < 2 or sorted(challenger_by_fold) != folds:
        raise ValueError("Both sides need the same two or more rolling folds")
    gains: list[float] = []
    fold_gains: dict[float, float] = {}
    for fold in folds:
        base_losses = baseline_by_fold[fold]
        chal_losses = challenger_by_fold[fold]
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
    return {
        "mean_gain": round(mean_gain, 5),
        "std_error": round(std_error, 5),
        "wins": wins,
        "pairs": len(gains),
        "folds": folds,
        "fold_gains": {str(f): g for f, g in fold_gains.items()},
        "fold_wins": fold_wins,
        "promote": promote,
    }


def _mean(runs: list[dict], key: str) -> float:
    return statistics.fmean(r[key] for r in runs)


def _report(label: str, runs: list[dict]) -> str:
    text = (
        f"  {label:22s} val={_mean(runs, 'val_loss'):.5f} (sd {statistics.pstdev(r['val_loss'] for r in runs):.5f}) | "
        f"gap={_mean(runs, 'overfit_gap'):+.4f} | top1={_mean(runs, 'top1_pct'):.2f}% | "
        f"top5={_mean(runs, 'top5_pct'):.2f}% | brier={_mean(runs, 'terminal_brier'):.4f}"
    )
    slices = [r["slice"] for r in runs if r.get("slice")]
    if slices:
        text += f" | newest games: val={_mean(slices, 'val_loss'):.4f}, top5={_mean(slices, 'top5_pct'):.2f}%"
    return text


def train_on_seeds(
    trial: dict, study_config: dict, seeds: tuple[int, ...], args, work_dir: Path, cutoff_ratio: float = 1.0
) -> list[dict]:
    """Stage-1 training of one setting on each seed, through the production trainer."""
    trial_path, metrics_path = work_dir / "trial.json", work_dir / "metrics.json"
    trial_path.write_text(
        json.dumps({"study_config": study_config, "safest_recommended_trial": trial}), encoding="utf-8"
    )
    metrics_path.unlink(missing_ok=True)
    command = [
        *(sys.executable, "-u", str(ROOT / "src" / "ml" / "train_sota_model.py")),
        *("--preset", "h100", "--use-safest", "--top5-path", str(trial_path)),
        *("--recency-half-life", str(args.half_life), "--seeds", *map(str, seeds)),
        *("--output-model-path", str(work_dir / "candidate.pt"), "--metrics-out", str(metrics_path)),
    ]
    if args.dataset_path:
        command += ["--dataset-path", str(args.dataset_path)]
    if cutoff_ratio < 1.0:
        command += ["--cutoff-ratio", str(cutoff_ratio)]
    elif args.slice_from:
        command += ["--slice-from", str(args.slice_from)]
    if args.epochs:
        command += ["--epochs", str(args.epochs)]
    subprocess.run(command, check=True)
    payload = json.loads(metrics_path.read_text(encoding="utf-8"))
    wrong = {k: (v, trial["params"][k]) for k, v in payload["params"].items() if v != trial["params"].get(k)}
    if wrong:  # the trainer falls back to defaults when it cannot read the file
        raise RuntimeError(f"The trainer did not use the candidate's settings: {wrong}")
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
    folds = sorted(dict.fromkeys(round(float(f), 4) for f in args.rolling_folds))
    if not folds or any(f <= 0.0 or f > 1.0 for f in folds):
        raise ValueError(f"--rolling-folds values must be in (0.0, 1.0], got {args.rolling_folds}")
    latest_fold = folds[-1]
    # The production settings also run in the search; as a candidate they would only compete with themselves.
    candidates = [t for t in search["top_5_trials"] if t["params"] != production["params"]]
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
                final = {"trial_number": challenger["trial_number"], "runs": chal_by_fold[latest_fold], **verdict}
            else:
                verdict = decide_rolling(
                    {f: [r["val_loss"] for r in base_by_fold[f]] for f in folds},
                    {f: [r["val_loss"] for r in chal_by_fold[f]] for f in folds},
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
    all_base_runs = [r for f in folds for r in base_by_fold[f]]
    print("\n=== Candidate comparison (Stage-1 validation, mean over seeds) ===", flush=True)
    for row in prelim:
        print(_report(f"prelim trial #{row['trial_number']}", row["runs"]), flush=True)
    if len(folds) == 1:
        print(_report("final production", base_runs), flush=True)
        if final:
            print(_report(f"final trial #{final['trial_number']}", final["runs"]), flush=True)
            print(
                f"  Gain {final['mean_gain']:+.5f} +/- {final['std_error']:.5f}, better on {final['wins']}/{final['seeds']} "
                f"seeds (needs >= {MIN_GAIN}, > {MIN_SE_RATIO:g} standard errors and {MIN_WIN_SHARE:.0%} of seeds)",
                flush=True,
            )
    else:
        for fold in folds:
            print(_report(f"fold {fold:.2f} production", base_by_fold[fold]), flush=True)
            if final:
                print(_report(f"fold {fold:.2f} #{final['trial_number']}", chal_by_fold[fold]), flush=True)
        print(_report("rolling production", all_base_runs), flush=True)
        if final:
            print(_report(f"rolling trial #{final['trial_number']}", final["runs"]), flush=True)
            fold_str = ", ".join(f"{f}={g:+.5f}" for f, g in final["fold_gains"].items())
            print(
                f"  Rolling Gain {final['mean_gain']:+.5f} +/- {final['std_error']:.5f}, "
                f"pairs {final['wins']}/{final['pairs']}, folds {final['fold_wins']}/{len(folds)} ({fold_str})",
                flush=True,
            )
    print(f"  Selected: {winner} settings (trial #{chosen.get('trial_number')})", flush=True)

    if len(folds) == 1:
        final_runs = final["runs"] if winner == "challenger" else base_runs
        prod_record = base_runs
    else:
        final_runs = (chal_by_fold if winner == "challenger" else base_by_fold)[latest_fold]
        prod_record = {"by_fold": {str(f): base_by_fold[f] for f in folds}, "latest_runs": base_runs}
    result = {
        "n_trials": search.get("n_trials"),
        "study_config": study_config,
        "rolling_folds": folds,
        "safest_recommended_trial": {
            "trial_number": chosen.get("trial_number"),
            "val_loss": round(_mean(final_runs, "val_loss"), 5),
            "overfit_gap": round(_mean(final_runs, "overfit_gap"), 5),
            "params": chosen["params"],
        },
        "top_5_trials": search["top_5_trials"],
        "selection": {"winner": winner, "prelim": prelim, "production_runs": prod_record, "final": final},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"Saved selection to: {args.output}", flush=True)
    return result


def score(args) -> dict:
    """Score a saved checkpoint on games it has not seen (pass a date after its last training game)."""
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
        raise SystemExit(f"No games on or after {args.slice_from}")
    model = RoVDraftGNNTransformer(
        num_heroes=len(ckpt["hero_names"]),
        **{key: ckpt[key] for key in ("hero_features", "lane_probs", "graphs", "priors")},
        **ckpt["model_config"],
    )
    model.load_state_dict(ckpt["model_state_dict"])
    tensors = build_tensor_dataset(
        games, ckpt["hero_to_id"], ckpt["lane_probs"], priority_scores, team_elo_lookup=compute_rolling_team_elo()
    )
    val_loss, metrics, _ = evaluate_sota_model(
        model, torch.utils.data.DataLoader(tensors, batch_size=1024), torch.device("cpu")
    )
    result = {"games": len(games), "trained_through": last_seen, **summarize_metrics(val_loss, metrics)}
    print(f"{args.checkpoint.name} on {len(games)} games from {args.slice_from} (trained through {last_seen}):")
    print(json.dumps(result), flush=True)
    return result


def parse_args(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    pick = commands.add_parser("select", help="Compare the Top 5 with the production settings (GPU job)")
    pick.add_argument("--top5-path", type=Path, required=True, help="Top-5 JSON written by hpo_sota_optuna.py")
    pick.add_argument("--output", type=Path, required=True, help="Selection JSON, read by train_sota_model.py")
    pick.add_argument("--production-path", type=Path, default=PRODUCTION_PARAMS_PATH)
    pick.add_argument("--slice-from", help="Also report the validation games from this ISO date on (never decides)")
    pick.add_argument(
        "--rolling-folds",
        type=float,
        nargs="+",
        default=[1.0],
        help="Expanding chronological cutoff ratios for the final comparison (default: 1.0)",
    )
    pick.add_argument("--epochs", type=int, help="Override the trainer's epochs (smoke tests)")
    check = commands.add_parser("score", help="Score a checkpoint on games played after its training data (CPU)")
    check.add_argument("--checkpoint", type=Path, default=ROOT / "models" / "sota_draft_gnn_transformer.pt")
    check.add_argument("--slice-from", required=True, help="First ISO date to score")
    for command in (pick, check):
        command.add_argument("--dataset-path", type=Path, default=None)
        command.add_argument("--half-life", type=float, default=60.0)
    return parser.parse_args(argv)


if __name__ == "__main__":
    cli_args = parse_args()
    (select if cli_args.command == "select" else score)(cli_args)
