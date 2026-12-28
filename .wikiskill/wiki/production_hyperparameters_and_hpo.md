# Production Hyperparameters & HPO Parsimony Selection

Hyperparameter optimization for `RoVDraftGNNTransformer` is executed on ERAWAN HPC (NVIDIA H100) via `src/ml/hpo_sota_optuna.py` and curated via the **1% epsilon-tolerance parsimony rule** (Hastie et al., 2009; Breiman et al., 1984) inside `.agents/skills/hpo-parsimony-selector/`.

> **Quote-Sync Rule**: Always verify live metrics by running `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py` rather than relying on stale static notes.

---

## 1. Current Study & Dataset Configuration (`configs/selected_production_params.json`)

- **Dataset**: `2,807` curated pro games from `2025-08-01` through `2026-12-27` (`2,385` train / `422` validation at 85/15 split, `130` heroes, `71.1%` true pick order, including AIC 2026 Grand Final).
- **Feature & Context Settings**:
  - `hero_feat_dim = 37`
  - `recency_half_life = 60.0` days (selected by 3-seed Stage-1 half-life ablation `45d/60d/90d` in Job `91522`; HPO ran at `45` days)
  - Clean Rust-parity encoding & Ban-2 hygiene (`A04_clean_baseline`: `target_independent_gb = true`, `heuristic_ban_p2_weight = 0.0`, `order_mode = "propensity"`)
  - Release-date masking + reworked-hero reset (`src/ml/hero_releases.py`)
  - `use_global_ban_context = true`
  - Search budget of `100` policy-focused Optuna trials.

---

## 2. Served Checkpoint and HPO Selection

The 2026-12-28 promotion retains SOTA v2 Trial `#62` hyperparameters (`selected_for_production_safest`, winning rolling confirmation over Job `91522` challenger Trial `#58`, `mean_gain = +0.00005`, `95% CI [-0.00316, +0.00258]`; Trial `#84` is recorded as `selected_for_production_rank1` from single-seed HPO).

Production serves the exported ONNX model (`models/sota_draft_gnn_transformer.onnx`, `8.08 MB`, `max_abs_diff = 1.91e-06` on realistic 24-row corpus) and its matching metadata. The checkpoint was built in two stages:
- **Stage 1:** with Trial `#62`'s hyperparameters under `A04_clean_baseline` (`seeds 301-303` on `2,807` games `2025-08-01..2026-12-27`), a 3-seed half-life ablation selected `60` days (`val = 2.91587` vs `45d = 2.91713` and `90d = 2.92291`).
- **Stage 2:** a full-data matched-step EMA refit (`R3_matched_ema`: `refit_match_steps = true`, `refit_avg_mode = "ema"`, `2,807` games through Dec 27, 2026; calibrated `win_logit_scale = 0.2433`).

| Metric | Served checkpoint (Trial #62, 60d clean GB, Stage-1) | Single-seed HPO Rank #1 (Trial #84, 45d) |
| :--- | :--- | :--- |
| Validation loss | `2.91587` | `2.88394` |
| Overfit gap | `+0.29524` | `+0.31366` |
| Top-1 / Top-5 | `23.98%` / `59.00%` | `24.73%` / `59.72%` |
| Win accuracy | `54.20%` | `54.99%` |
| Terminal Brier | `0.2473` | — |
| Parameters | `2,643,177` | `2,643,177` |

---

## 3. Selected Production Hyperparameters (Trial #62)

| Hyperparameter | Value | Guardrail Status |
| :--- | :--- | :--- |
| `d_model` | `256` | Locked SOTA capacity |
| `nhead` | `4` | Locked (`head_dim = 64`) |
| `num_layers` | `1` | Locked (100% global receptive field for `<= 17` tokens) |
| `augment_factor` | `1` | Locked (`<= 2`; `1` swept all Top 5 ranks) |
| `batch_size` | `1024` | GPU-resident batcher |
| `dropout` | `0.1375651732` | Checkpoint regularization |
| `neural_scale` | `1.9216326261` | Bounded neural temperature gate scale |

For constrained edge/CPU deployments, the compact fallback architecture is locked to `d_model = 128`, `num_layers = 1`, `nhead = 4` (`643K` parameters).

Use the [selected parameters](../../configs/selected_production_params.json) for exact training values. The served checkpoint uses the `60`-day recency half-life (`A04_clean_baseline` + `R3_matched_ema`) with pre-`2025-08-01` early-meta noise excluded.

---

## 4. Choosing New Hyperparameters (from 2026-12-13)

`run_hpo_rov_h100.sbatch` searches under production conditions (`45`-day half-life, 30-epoch LR schedule, `augment_factor = 1`, fixed seed, and production settings enqueued). `src/ml/compare_candidates.py select` then decides over rolling chronological folds (`0.70, 0.85, 1.0`):

1. **Preliminary round:** the Top 5 on `3` new seeds (`fold 1.0`); the lowest mean validation loss is the challenger.
2. **Final round:** the challenger against production across expanding rolling folds (`3` seeds each, paired). Promotion requires mean gain `>= 0.005`, `> 2` standard errors, winning `>= 2/3` folds without regressing any fold worse than `-0.005`, and positive gain on the latest fold.

---

## Decisions & experiments

### Lock model capacity and augmentation (2026-11-22)

- **Tried:** Deeper Transformers, heavier augmentation and cross-phase shuffling. A compact CPU configuration was also considered for constrained deployments.
- **Result:** Extra depth degraded validation generalization, and heavier or cross-phase augmentation caused severe overfitting. See the [depth and augmentation findings](draft_invariants_and_pitfalls.md#4-data-augmentation-overfitting-augment_factor), including the 80-trial H100 result.
- **Chosen:** The capacity, compact CPU option and augmentation limits in [Section 3](#3-selected-production-hyperparameters-trial-62), with phase boundaries preserved and production/HPO constrained by [hard-constraint tests](../../tests/test_hard_constraints.py).
- **Why:** The draft sequence is short enough for a single layer to attend to every prior ban and pick. Phase boundaries preserve draft causality.
- **Sources:** `13758c4`; November 22 [changelog](../../docs/changelog/2026-11-22.md), [HPO trace](../traces/h100_hpo_and_training_trace.md), [AGENTS.md](../../AGENTS.md) and [selected parameters](../../configs/selected_production_params.json).

### Standardize 45-day half-life default and recipe-aware candidate selection (2026-12-28)

- **Tried / Added:** Aligned default `--recency-half-life` / `--half-life` in `src/ml/hpo_sota_optuna.py` and `src/ml/compare_candidates.py` from `60.0` to `45.0` (matching Trial `#62`), added `--recipe-json` forwarding across `ablate` -> `hpo_sota_optuna.py` -> `select` -> `train_sota_model.py`, added per-arm recipe signatures so identical-hyperparameter recipe challengers are not filtered out, added `(series_id, game_number)` overlap detection to `score`, and added deterministic 10,000-resample series-clustered bootstrap 95% CIs to `decide_rolling`.
- **Result:** Verified in `tests/test_compare_candidates.py` and `tests/test_sota_v21.py`; full H100 matrix runs via `RUN_MODE=ablate_and_hpo sbatch run_hpo_rov_h100.sbatch`.
- **Chosen:** Keep `configs/selected_production_params.json` unchanged until the H100 run produces a promoted candidate in `best_params/cand_ablation.json` and `best_params/cand_selection.json`.

### ERAWAN H100 Job 91522 SOTA v2.1 ablation, rolling confirmation & R3_matched_ema promotion (2026-12-28)

- **Tier-0 Frozen Audit (68 unseen AIC 2026 Playoffs games Dec 14-27, `overlap_games = 0`):** rescoring the Dec 14 Trial `#62` checkpoint confirmed a `+0.00307` target-dependent GB leak (`2.77135` legacy -> `2.77442` clean Rust-parity).
- **19-Arm Screening vs 3-Fold Rolling Confirmation (`0.70 / 0.85 / 1.00`, 9 paired seeds):** top single-fold screening challengers (`C04_sim_swap_25 = 2.91388`, `C01_plain_pick = 2.91493`, `B05_v21_ban2_features = 2.91784` vs `A04_clean_baseline = 2.92900`) all failed 3-fold rolling confirmation (`C04` `-0.00911`, `C01` `-0.00461`, `B05` `-0.00303` — won folds `0.85` and `1.0` but regressed `-0.02138` on older fold `0.7`). Value arms (`C08_dueling_center` `+0.00085`, `C07_grouped_calib` `+0.00035`) were below the `+0.001` Brier gate. `A04_clean_baseline` remained the cleanest, leak-free serving recipe.
- **Outer-Fold Stage-2 Refit Replay (422 held-out games, `leak_games = 0`):** `R3_matched_ema` (`val = 2.88362`, `T1 = 24.72%`, `T5 = 59.38%`) beat `R0_epochs` (`2.90722`) by **`-0.02360` nats**, `R2_ema` (`2.88466`), `R4_tail_avg` (`2.89536`), and `R1_matched_steps` (`2.95146`).
- **Rolling HPO Selection & Half-Life Ablation:** 100-trial HPO top challenger Trial `#58` tied Trial `#62` (`mean_gain = +0.00005`, `95% CI [-0.00316, +0.00258]`), so Trial `#62` hyperparameters were retained. 3-seed Stage-1 half-life ablation picked `60d` (`2.91587`, `newest68 = 3.21313`) over `45d` (`2.91713`) and `90d` (`2.92291`).
- **Chosen:** Promoted the `2,807`-game (through Dec 27, 2026) `A04_clean_baseline` + `R3_matched_ema` (`hl=60d`) checkpoint and ONNX export (`8.08 MB`, identical 14-input / 2-output serving contract, `win_logit_scale = 0.2433`).
- **Sources:** ERAWAN H100 Job `91522`; `configs/selected_production_params.json`, `best_params/sota_rov_{best_params,top5_trials}.json`, `models/sota_draft_gnn_transformer.{pt,onnx,meta.npz}`.
- **Why:** Prevents promoting single-seed or unverified changes while eliminating stale 60-day defaults and recipe blind spots.
- **Sources:** `src/ml/compare_candidates.py`, `src/ml/hpo_sota_optuna.py`, `src/ml/sota_refit.py`, `tests/test_compare_candidates.py`.

---

## Related Wiki Articles

- [`erawan_hpc_playbook.md`](erawan_hpc_playbook.md)
- [`draft_invariants_and_pitfalls.md`](draft_invariants_and_pitfalls.md)
- [`../traces/h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md)
