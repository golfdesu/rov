# Production Hyperparameters & HPO Parsimony Selection

Hyperparameter optimization for `RoVDraftGNNTransformer` is executed on ERAWAN HPC (NVIDIA H100) via `src/ml/hpo_sota_optuna.py` and curated via the **1% epsilon-tolerance parsimony rule** (Hastie et al., 2009; Breiman et al., 1984) inside `.agents/skills/hpo-parsimony-selector/`.

> **Quote-Sync Rule**: Always verify live metrics by running `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py` rather than relying on stale static notes.

---

## 1. Current Study & Dataset Configuration (`configs/selected_production_params.json`)

- **Dataset**: `3,570` curated 2025–2026 pro games (`3,034` train / `536` validation, `130` heroes).
- **Feature & Context Settings**:
  - `hero_feat_dim = 37`
  - `recency_half_life = 60.0` days (continuous temporal decay weighting recent 2026 patches higher; HPO ran at 90 days)
  - Release-date masking (`src/ml/hero_releases.py`) ignores games played before each hero's release
  - `use_global_ban_context = true`
  - Search budget of `80` policy-focused Optuna trials.

---

## 2. Served Checkpoint and HPO Selection

The selector run on 2026-12-09 shows both selection entries (`safest` and `rank1`) agree on SOTA v2 Trial #41 (Job 88409, rank #1 and safest of 80 trials).

Production serves the exported ONNX model and its matching metadata. The checkpoint was built in two stages:
- **Stage 1:** with Trial #41's hyperparameters and release-date masking, a half-life ablation selected `60` days.
- **Stage 2:** a full-data refit (`6` epochs, `3,570` games through Dec 6, 2026).

| Metric | Served checkpoint (60d, Stage-1 validation) | HPO Trial #41 (90d) |
| :--- | :--- | :--- |
| Validation loss | `2.75513` | `2.78153` |
| Overfit gap | `+0.17291` | `+0.15366` |
| Top-1 / Top-5 | `24.97%` / `63.34%` | `24.03%` / `61.14%` |
| Win accuracy | `57.04%` | `58.12%` |
| Parameters | `2,643,177` | `2,643,177` |

---

## 3. Selected Production Hyperparameters (Trial #41)

| Hyperparameter | Value | Guardrail Status |
| :--- | :--- | :--- |
| `d_model` | `256` | Locked SOTA capacity |
| `nhead` | `4` | Locked (`head_dim = 64`) |
| `num_layers` | `1` | Locked (100% global receptive field for `<= 17` tokens) |
| `augment_factor` | `1` | Locked (`<= 2`; `1` swept all Top 5 ranks) |
| `batch_size` | `512` | GPU-resident batcher |
| `dropout` | `0.2771403426` | Checkpoint regularization |
| `neural_scale` | `0.7790907148` | Bounded neural temperature gate scale |

For constrained edge/CPU deployments, the compact fallback architecture is locked to `d_model = 128`, `num_layers = 1`, `nhead = 4` (`643K` parameters).

Use the [selected parameters](../../configs/selected_production_params.json) for exact training values. The [retrain checklist](../../docs/ROADMAP.md) records the planned 45-, 60-, and 90-day recency comparison. The served checkpoint uses the 60-day setting, selected by that comparison with release-date masking.

---

## 4. Choosing New Hyperparameters (from 2026-12-13)

`run_hpo_rov_h100.sbatch` searches under production conditions: 60-day half-life, the 30-epoch learning-rate schedule, `augment_factor = 1`, the same seed for every trial, and the production settings as a starting point. `src/ml/compare_candidates.py select` then decides:

1. **Preliminary round:** the Top 5 on 3 new seeds; the best mean validation loss is the challenger.
2. **Final round:** the challenger against the production settings on 5 other seeds, paired. It must gain at least `0.005` on average, more than 2 standard errors, and win on 4 of 5 seeds.

Several seeds remove training luck, not the bias of one validation window; rolling time splits are a possible later step. Games newer than the production model (`--slice-from`) are reported but never decide, because there are too few of them. `compare_candidates.py score` measures a saved checkpoint on such games before they enter its training data.

---

## Related Wiki Articles

- [`erawan_hpc_playbook.md`](erawan_hpc_playbook.md)
- [`draft_invariants_and_pitfalls.md`](draft_invariants_and_pitfalls.md)
- [`../traces/h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md)
