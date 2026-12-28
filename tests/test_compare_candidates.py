"""Rules that decide whether new HPO settings replace the production settings (src/ml/compare_candidates.py)."""

import json

import pytest

from src.ml import compare_candidates as cc

BASE = [2.760, 2.765, 2.755, 2.762, 2.758]


@pytest.mark.parametrize(
    ("gains", "promote"),
    [
        ([0.010, 0.011, 0.009, 0.012, 0.010], True),
        ([0.004, 0.004, 0.004, 0.004, 0.004], False),  # steady but too small
        ([0.060, -0.010, 0.001, 0.001, 0.001], False),  # 4 of 5 wins, but one lucky seed carries the mean
        ([0.030, 0.030, 0.030, -0.001, -0.001], False),  # large mean, only 3 of 5 wins
        ([-0.010, -0.010, -0.010, -0.010, -0.010], False),
    ],
)
def test_decide_needs_size_certainty_and_wins(gains, promote):
    verdict = cc.decide(BASE, [b - g for b, g in zip(BASE, gains, strict=True)])
    assert verdict["promote"] is promote, verdict


def test_decide_rejects_unpaired_runs():
    with pytest.raises(ValueError):
        cc.decide(BASE, BASE[:3])


def test_search_seed_never_decides():
    from src.ml.sota_common import SEED

    assert SEED not in {*cc.PRELIM_SEEDS, *cc.FINAL_SEEDS}
    assert not set(cc.PRELIM_SEEDS) & set(cc.FINAL_SEEDS)


def test_average_by_half_life_merges_seeds():
    def run(seed, half_life, loss, epoch, gscales):
        return {
            "seed": seed,
            "half_life": half_life,
            "best_val_loss": loss,
            "best_epoch": epoch,
            "best_train_pol_loss": 2.6,
            "best_win_acc": 57.0,
            "calibrated_win_scale": 1.0,
            "calibrated_group_scales": gscales,
            "checkpoint": seed,
        }

    merged = cc.average_by_half_life(
        [
            run(1, 45.0, 2.0, 4, [0.8, 0.9, 1.0, 1.1, 1.2]),
            run(2, 45.0, 3.0, 6, [1.0, 1.1, 1.2, 1.3, 1.4]),
            run(3, 45.0, 4.0, 9, [1.2, 1.3, 1.4, 1.5, 1.6]),
            run(1, 60.0, 5.0, 5, [0.5, 0.5, 0.5, 0.5, 0.5]),
        ]
    )
    assert [(m["half_life"], m["best_val_loss"], m["best_epoch"], m["checkpoint"]) for m in merged] == [
        (45.0, 3.0, 6, 1),
        (60.0, 5.0, 5, 1),
    ]
    assert merged[0]["calibrated_group_scales"] == pytest.approx([1.0, 1.1, 1.2, 1.3, 1.4])


@pytest.mark.parametrize(("challenger_loss", "chal_wins"), [(2.70, True), (2.759, False)])
def test_select_writes_a_file_the_trainer_can_read(tmp_path, monkeypatch, challenger_loss, chal_wins):
    production = cc.load_production_trial()
    prod_id = production["trial_number"]
    winner = 7 if chal_wins else prod_id
    trials = [
        {"trial_number": 0, "params": dict(production["params"])},
        {"trial_number": 5, "params": {**production["params"], "lr": 0.002}},
        {"trial_number": 7, "params": {**production["params"], "lr": 0.003}},
    ]
    losses = {0.002: 2.80, 0.003: challenger_loss}
    calls = []

    def fake_train(trial, study_config, seeds, args, work_dir):
        calls.append((trial["trial_number"], seeds))
        mean = losses.get(trial["params"]["lr"], 2.76)
        metrics = {"overfit_gap": 0.1, "top1_pct": 25.0, "top5_pct": 63.0, "terminal_brier": 0.24, "slice": None}
        return [{"seed": s, "val_loss": mean + 0.001 * (s % 3), **metrics} for s in seeds]

    monkeypatch.setattr(cc, "train_on_seeds", fake_train)
    top5, out = tmp_path / "top5.json", tmp_path / "selection.json"
    top5.write_text(json.dumps({"study_config": {"recency_half_life": 90.0}, "top_5_trials": trials}), encoding="utf-8")
    cc.select(cc.parse_args(["select", "--top5-path", str(top5), "--output", str(out)]))

    saved = json.loads(out.read_text(encoding="utf-8"))
    assert saved["safest_recommended_trial"]["trial_number"] == winner
    assert saved["study_config"]["recency_half_life"] == 45.0
    # The production settings skip the preliminary round even when the search ranks them.
    assert calls == [(5, cc.PRELIM_SEEDS), (7, cc.PRELIM_SEEDS), (prod_id, cc.FINAL_SEEDS), (7, cc.FINAL_SEEDS)]


def test_hpo_job_never_writes_production_files():
    job = (cc.ROOT / "run_hpo_rov_h100.sbatch").read_text(encoding="utf-8")
    for command in ("hpo_sota_optuna.py", "train_sota_model.py"):
        assert command in job
    for flag in ("--output-top5", "--output-best-params"):
        assert f'{flag} "$CAND_' in job
    assert '--output-model-path "$WORK_DIR/hpo.pt"' in job and '--output-model-path "$CAND_MODEL"' in job
    for production_file in ("best_params/sota_rov", "models/sota_draft", "configs/"):
        assert production_file not in job


@pytest.mark.parametrize(
    ("fold_gains_by_fold", "promote"),
    [
        ({0.7: [0.008, 0.009, 0.007], 0.85: [0.010, 0.008, 0.009], 1.0: [0.007, 0.009, 0.008]}, True),
        (
            {0.7: [0.020, 0.020, 0.020], 0.85: [0.020, 0.020, 0.020], 1.0: [-0.001, -0.001, -0.001]},
            False,
        ),  # latest <= 0
        (
            {0.7: [-0.008, -0.008, -0.008], 0.85: [0.020, 0.020, 0.020], 1.0: [0.020, 0.020, 0.020]},
            False,
        ),  # fold regression
        (
            {0.7: [-0.002, -0.002, -0.002], 0.85: [-0.002, -0.002, -0.002], 1.0: [0.040, 0.040, 0.040]},
            False,
        ),  # only 1/3 folds
        ({0.7: [0.003, 0.004, 0.003], 0.85: [0.003, 0.004, 0.003], 1.0: [0.003, 0.004, 0.003]}, False),  # mean < 0.005
    ],
)
def test_decide_rolling_needs_gain_certainty_and_fold_consistency(fold_gains_by_fold, promote):
    seeds = [2.76, 2.77, 2.75]
    baseline = {f: list(seeds) for f in fold_gains_by_fold}
    challenger = {f: [b - g for b, g in zip(seeds, gs, strict=True)] for f, gs in fold_gains_by_fold.items()}
    verdict = cc.decide_rolling(baseline, challenger)
    assert verdict["promote"] is promote, verdict


def test_rolling_cutoff_ratio_produces_series_safe_expanding_folds():
    from src.ml.sota_data import load_sota_data_and_graphs

    folds = (0.70, 0.85, 1.0)
    splits = []
    for cutoff in folds:
        *_, train_games, val_games = load_sota_data_and_graphs(
            recency_half_life=60.0, train_ratio=0.85, cutoff_ratio=cutoff
        )
        train_series = {g["series_id"] for g in train_games}
        val_series = {g["series_id"] for g in val_games}
        assert not (train_series & val_series), f"Series leaked across train/val on fold {cutoff}"
        splits.append((len(train_games), len(val_games), val_series))

    assert splits[0][0] < splits[1][0] < splits[2][0]
    assert all(v_cnt > 250 for _, v_cnt, _ in splits)
    assert not (splits[0][2] & splits[1][2])
    assert not (splits[1][2] & splits[2][2])


def test_select_supports_rolling_folds(tmp_path, monkeypatch):
    production = cc.load_production_trial()
    trials = [
        {"trial_number": 5, "params": {**production["params"], "lr": 0.002}},
        {"trial_number": 7, "params": {**production["params"], "lr": 0.003}},
    ]
    calls = []

    def fake_train(trial, study_config, seeds, args, work_dir, cutoff_ratio=1.0):
        calls.append((trial["trial_number"], seeds, cutoff_ratio))
        mean = 2.74 if trial["params"]["lr"] == 0.003 else 2.76
        metrics = {"overfit_gap": 0.1, "top1_pct": 25.0, "top5_pct": 63.0, "terminal_brier": 0.24, "slice": None}
        return [{"seed": s, "cutoff_ratio": cutoff_ratio, "val_loss": mean + 0.001 * (s % 3), **metrics} for s in seeds]

    monkeypatch.setattr(cc, "train_on_seeds", fake_train)
    top5, out = tmp_path / "top5.json", tmp_path / "selection.json"
    top5.write_text(json.dumps({"study_config": {"recency_half_life": 60.0}, "top_5_trials": trials}), encoding="utf-8")
    cc.select(
        cc.parse_args(
            ["select", "--top5-path", str(top5), "--output", str(out), "--rolling-folds", "0.70", "0.85", "1.0"]
        )
    )

    saved = json.loads(out.read_text(encoding="utf-8"))
    assert saved["rolling_folds"] == [0.7, 0.85, 1.0]
    assert saved["safest_recommended_trial"]["trial_number"] == 7
    assert saved["selection"]["winner"] == "challenger"
    assert saved["selection"]["final"]["pairs"] == 9
    prod_id = production["trial_number"]
    assert (prod_id, cc.ROLLING_FINAL_SEEDS, 0.7) in calls and (7, cc.ROLLING_FINAL_SEEDS, 0.85) in calls


def test_select_keeps_recipe_challenger_with_same_hyperparams(tmp_path, monkeypatch):
    production = cc.load_production_trial()
    trials = [
        {"trial_number": 0, "params": dict(production["params"])},
        {
            "trial_number": 99,
            "params": dict(production["params"]),
            "recipe": {"use_v21_ban2_features": True},
        },
    ]
    calls = []

    def fake_train(trial, study_config, seeds, args, work_dir, cutoff_ratio=1.0):
        calls.append(trial["trial_number"])
        mean = 2.74 if trial["trial_number"] == 99 else 2.76
        metrics = {"overfit_gap": 0.1, "top1_pct": 25.0, "top5_pct": 63.0, "terminal_brier": 0.24, "slice": None}
        return [{"seed": s, "val_loss": mean + 0.001 * (s % 2), **metrics} for s in seeds]

    monkeypatch.setattr(cc, "train_on_seeds", fake_train)
    top5, out = tmp_path / "top5.json", tmp_path / "sel.json"
    top5.write_text(json.dumps({"study_config": {"recency_half_life": 45.0}, "top_5_trials": trials}), encoding="utf-8")
    res = cc.select(cc.parse_args(["select", "--top5-path", str(top5), "--output", str(out)]))
    assert 99 in calls
    assert res["selection"]["winner"] == "challenger"
    saved = json.loads(out.read_text(encoding="utf-8"))
    assert saved["study_config"]["recipe"]["use_v21_ban2_features"] is True
    assert saved["safest_recommended_trial"]["recipe"]["use_v21_ban2_features"] is True

    # Inherited study_config.recipe (normal HPO path where trials omit per-trial recipe) persists everywhere
    hpo_trials = [{"trial_number": 12, "params": {**production["params"], "lr": 0.0025}}]
    top5_inh, out_inh = tmp_path / "top5_inh.json", tmp_path / "sel_inh.json"
    top5_inh.write_text(
        json.dumps(
            {
                "study_config": {"recency_half_life": 45.0, "recipe": {"use_bipartite_lane_deficit": True}},
                "top_5_trials": hpo_trials,
            }
        ),
        encoding="utf-8",
    )
    cc.select(cc.parse_args(["select", "--top5-path", str(top5_inh), "--output", str(out_inh)]))
    saved_inh = json.loads(out_inh.read_text(encoding="utf-8"))
    assert saved_inh["study_config"]["recipe"]["use_bipartite_lane_deficit"] is True
    assert saved_inh["safest_recommended_trial"]["recipe"]["use_bipartite_lane_deficit"] is True

    from src.ml.sota_refit import load_recipe_from_json

    with pytest.raises(FileNotFoundError):
        load_recipe_from_json(tmp_path / "does_not_exist.json")


def test_series_bootstrap_ci_and_overlap_guard(tmp_path):
    base = {f"S{i}": [50.0, 18.0] for i in range(20)}
    chal = {f"S{i}": [48.0, 18.0] for i in range(20)}
    ci = cc.bootstrap_series_gains(base, chal, n_boot=500, seed=42)
    assert ci is not None and ci[0] > 0.0 and ci[1] >= ci[0]
    with pytest.raises(ValueError, match="Mismatched step counts"):
        cc.bootstrap_series_gains({"S0": [30.0, 10.0], "S1": [30.0, 10.0]}, {"S0": [24.0, 8.0], "S1": [30.0, 10.0]})
    verdict = cc.decide_rolling(
        {0.7: [2.76, 2.77], 0.85: [2.76, 2.77]},
        {0.7: [2.74, 2.75], 0.85: [2.74, 2.75]},
        series_baseline_losses=base,
        series_challenger_losses=chal,
    )
    assert verdict["promote"] is True
    assert verdict["series_bootstrap_ci95"] == ci

    # Fast mocked ablate smoke test verifying policy + separate value-arm selection and winning_recipe
    out = tmp_path / "ablation.json"
    fake_called = []

    def fake_run(trial, study_config, seeds, args, work_dir, fold):
        rec = trial.get("recipe") or {}
        arm = trial.get("arm") or ("v21" if rec.get("use_v21_ban2_features") else "base")
        fake_called.append((arm, fold))
        loss = 2.73 if rec.get("use_v21_ban2_features") else 2.76
        brier = 0.220 if rec.get("use_grouped_value_calibration") else 0.240
        metrics = {
            "overfit_gap": 0.1,
            "top1_pct": 25.0,
            "top5_pct": 63.0,
            "terminal_brier": brier,
            "intermediate_pick_brier": brier,
            "slice": None,
        }
        return [{"seed": s, "val_loss": loss + 0.001 * (s % 2), **metrics} for s in seeds]

    mp = pytest.MonkeyPatch()
    mp.setattr(cc, "_run_for_fold", fake_run)
    try:
        res = cc.ablate(
            cc.parse_args(
                [
                    "ablate",
                    "--output",
                    str(out),
                    "--arms",
                    "A04_clean_baseline",
                    "B05_v21_ban2_features",
                    "C07_grouped_calib",
                    "--prelim-seeds",
                    "101",
                    "102",
                    "--confirm-seeds",
                    "201",
                    "202",
                    "--rolling-folds",
                    "0.70",
                    "1.0",
                ]
            )
        )
    finally:
        mp.undo()
    assert res["winning_arm"] == "B05_v21_ban2_features"
    assert res["winning_value_arm"] == "C07_grouped_calib"
    assert res["winning_recipe"]["use_v21_ban2_features"] is True
    assert res["winning_recipe"]["use_grouped_value_calibration"] is True
    assert "--v21-ban2-features" in res["extra_cli_args"]
    assert "--grouped-value-calibration" in res["extra_cli_args"]
    assert "C14_mech_duel_prior" not in cc.ABLATION_ARMS
    assert out.exists()


def test_score_overlap_guard_strict_unseen(tmp_path):
    import torch

    from src.ml.sota_data import load_sota_data_and_graphs
    from src.ml.sota_model import RoVDraftGNNTransformer

    hero_names, hero_to_id, feat, lanes, _, graphs, priors, train_games, _ = load_sota_data_and_graphs(train_ratio=1.0)
    sample = train_games[-1]
    model = RoVDraftGNNTransformer(
        len(hero_names),
        feat,
        lanes,
        graphs,
        priors,
        d_model=64,
        nhead=4,
        num_layers=1,
        use_dual_global_ban=True,
        use_anti_sym_value=True,
    )
    ckpt_path = tmp_path / "ov.pt"
    torch.save(
        {
            "model_config": {
                "d_model": 64,
                "nhead": 4,
                "num_layers": 1,
                "use_dual_global_ban": True,
                "use_anti_sym_value": True,
            },
            "model_state_dict": model.state_dict(),
            "hero_names": hero_names,
            "hero_to_id": hero_to_id,
            "hero_features": feat,
            "lane_probs": lanes,
            "graphs": graphs,
            "priors": priors,
            "refit_latest_date": "2026-12-27",
            "trained_game_keys": [[sample["series_id"], int(sample["game_number"])]],
        },
        ckpt_path,
    )
    with pytest.raises(ValueError, match="overlap"):
        cc.score(
            cc.parse_args(["score", "--checkpoint", str(ckpt_path), "--slice-from", "2026-12-20", "--strict-unseen"])
        )

    # Legacy Liquipedia date string without trained_game_keys must also fail closed under --strict-unseen
    legacy_ckpt = tmp_path / "legacy_ov.pt"
    torch.save(
        {
            "model_config": {
                "d_model": 64,
                "nhead": 4,
                "num_layers": 1,
                "use_dual_global_ban": True,
                "use_anti_sym_value": True,
            },
            "model_state_dict": model.state_dict(),
            "hero_names": hero_names,
            "hero_to_id": hero_to_id,
            "hero_features": feat,
            "lane_probs": lanes,
            "graphs": graphs,
            "priors": priors,
            "refit_latest_date": "December 27, 2026 - 19:00",
        },
        legacy_ckpt,
    )
    with pytest.raises(ValueError, match="overlap"):
        cc.score(
            cc.parse_args(["score", "--checkpoint", str(legacy_ckpt), "--slice-from", "2026-12-20", "--strict-unseen"])
        )
    # Empty future slice returns structured skipped dict instead of raising SystemExit
    skipped = cc.score(cc.parse_args(["score", "--checkpoint", str(legacy_ckpt), "--slice-from", "2099-01-01"]))
    assert skipped["skipped"] is True and skipped["games"] == 0

    # score() restores checkpoint heuristic_ban_p2_weight=0.0 from training_recipe
    causal_ckpt = tmp_path / "causal_score.pt"
    torch.save(
        {
            "model_config": {
                "d_model": 64,
                "nhead": 4,
                "num_layers": 1,
                "use_dual_global_ban": True,
                "use_anti_sym_value": True,
            },
            "training_recipe": {"heuristic_ban_p2_weight": 0.0, "order_mode": "propensity"},
            "model_state_dict": model.state_dict(),
            "hero_names": hero_names,
            "hero_to_id": hero_to_id,
            "hero_features": feat,
            "lane_probs": lanes,
            "graphs": graphs,
            "priors": priors,
            "refit_latest_date": "2026-12-13",
        },
        causal_ckpt,
    )
    scored = cc.score(cc.parse_args(["score", "--checkpoint", str(causal_ckpt), "--slice-from", "2026-12-20"]))
    assert scored["heuristic_ban_p2_weight"] == 0.0 and scored["target_independent_gb"] is True
