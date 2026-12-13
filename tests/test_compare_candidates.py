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
    def run(seed, half_life, loss, epoch):
        return {
            "seed": seed,
            "half_life": half_life,
            "best_val_loss": loss,
            "best_epoch": epoch,
            "best_train_pol_loss": 2.6,
            "best_win_acc": 57.0,
            "calibrated_win_scale": 1.0,
            "checkpoint": seed,
        }

    merged = cc.average_by_half_life(
        [run(1, 45.0, 2.0, 4), run(2, 45.0, 3.0, 6), run(3, 45.0, 4.0, 9), run(1, 60.0, 5.0, 5)]
    )
    assert [(m["half_life"], m["best_val_loss"], m["best_epoch"], m["checkpoint"]) for m in merged] == [
        (45.0, 3.0, 6, 1),
        (60.0, 5.0, 5, 1),
    ]


@pytest.mark.parametrize(("challenger_loss", "winner"), [(2.70, 7), (2.759, 41)])
def test_select_writes_a_file_the_trainer_can_read(tmp_path, monkeypatch, challenger_loss, winner):
    production = cc.load_production_trial()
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
    assert saved["study_config"]["recency_half_life"] == 60.0
    # The production settings skip the preliminary round even when the search ranks them.
    assert calls == [(5, cc.PRELIM_SEEDS), (7, cc.PRELIM_SEEDS), (41, cc.FINAL_SEEDS), (7, cc.FINAL_SEEDS)]


def test_hpo_job_never_writes_production_files():
    job = (cc.ROOT / "run_hpo_rov_h100.sbatch").read_text(encoding="utf-8")
    for command in ("hpo_sota_optuna.py", "train_sota_model.py"):
        assert command in job
    for flag in ("--output-top5", "--output-best-params"):
        assert f'{flag} "$CAND_' in job
    assert '--output-model-path "$WORK_DIR/hpo.pt"' in job and '--output-model-path "$CAND_MODEL"' in job
    for production_file in ("best_params/sota_rov", "models/sota_draft", "configs/"):
        assert production_file not in job
