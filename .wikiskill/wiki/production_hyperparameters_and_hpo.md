# Production Hyperparameters & HPO Parsimony Selection

Hyperparameter optimization for `RoVDraftGNNTransformer` is executed on ERAWAN HPC (NVIDIA H100) via `src/ml/hpo_sota_optuna.py` and curated via the **1% epsilon-tolerance parsimony rule** (Hastie et al., 2009; Breiman et al., 1984) inside `.agents/skills/hpo-parsimony-selector/`.

> **Quote-Sync Rule**: Always verify live metrics by running `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py` rather than relying on stale static notes.

---

## 1. Current Study & Dataset Configuration (`configs/selected_production_params.json`)

- **Dataset**: `2,739` curated pro games from `2025-08-01` through `2026-12-13` (`2,328` train / `411` validation at 85/15 split, `130` heroes, `70.4%` true pick order).
- **Feature & Context Settings**:
  - `hero_feat_dim = 37`
  - `recency_half_life = 45.0` days (continuous temporal decay selected by 3-seed half-life ablation; HPO ran at `60` days)
  - Release-date masking + reworked-hero reset (`src/ml/hero_releases.py`)
  - `use_global_ban_context = true`
  - Search budget of `100` policy-focused Optuna trials.

---

## 2. Served Checkpoint and HPO Selection

The 2026-12-14 promotion selects SOTA v2 Trial `#62` (`selected_for_production_safest`, winning multi-seed prelim and `3/3` rolling chronological folds / `8/9` seeds with mean gain `+0.02810` in Job 89339; Trial `#82` remains recorded as `selected_for_production_rank1` from single-seed HPO).

Production serves the exported ONNX model and its matching metadata. The checkpoint was built in two stages:
- **Stage 1:** with Trial `#62`'s hyperparameters and `--train-from 2025-08-01` (`seeds 301-303`), a half-life ablation selected `45` days.
- **Stage 2:** a full-data refit (`5` epochs, `2,739` games `2025-08-01` through Dec 13, 2026).

| Metric | Served checkpoint (Trial #62, 45d + Winter 2025 cutoff, Stage-1) | Single-seed HPO Rank #1 (Trial #82, 60d) |
| :--- | :--- | :--- |
| Validation loss | `2.82107` | `2.82085` |
| Overfit gap | `+0.17325` | `+0.09169` |
| Top-1 / Top-5 | `24.39%` / `61.47%` | `24.44%` / `61.16%` |
| Win accuracy | `55.71%` | `55.32%` |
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

Use the [selected parameters](../../configs/selected_production_params.json) for exact training values. The served checkpoint uses the `45`-day recency half-life with pre-`2025-08-01` early-meta noise excluded.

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
- **Why:** Prevents promoting single-seed or unverified changes while eliminating stale 60-day defaults and recipe blind spots.
- **Sources:** `src/ml/compare_candidates.py`, `src/ml/hpo_sota_optuna.py`, `src/ml/sota_refit.py`, `tests/test_compare_candidates.py`.

---

## Related Wiki Articles

- [`erawan_hpc_playbook.md`](erawan_hpc_playbook.md)
- [`draft_invariants_and_pitfalls.md`](draft_invariants_and_pitfalls.md)
- [`../traces/h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md)
