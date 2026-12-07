# Production Hyperparameters & HPO Parsimony Selection

Hyperparameter optimization for `RoVDraftGNNTransformer` is executed on ERAWAN HPC (NVIDIA H100) via `src/hpo_sota_optuna.py` and curated via the **1% epsilon-tolerance parsimony rule** (Hastie et al., 2009; Breiman et al., 1984) inside `.agents/skills/hpo-parsimony-selector/`.

> **Quote-Sync Rule**: Always verify live metrics by running `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py` rather than relying on stale static notes.

---

## 1. Current Study & Dataset Configuration (`configs/selected_production_params.json`)

- **Dataset**: `3,570` curated 2025–2026 pro games (`3,034` train / `536` validation, `130` heroes).
- **Feature & Context Settings**:
  - `hero_feat_dim = 37`
  - `recency_half_life = 90.0` days (continuous temporal decay weighting recent 2026 patches higher)
  - `use_global_ban_context = true`
  - Search budget of `80` policy-focused Optuna trials.

---

## 2. Served Checkpoint and HPO Selection

The selector confirmed on 2026-12-07 that the served checkpoint and both selection entries agree on SOTA v2 Trial #50. Production serves the exported ONNX model and its matching metadata.

| Metric | Trial #50 |
| :--- | :--- |
| Validation loss | `2.78369` |
| Overfit gap | `+0.15511` |
| Top-1 / Top-5 | `23.46%` / `61.91%` |
| Win accuracy | `58.21%` |
| Parameters | `2,643,177` |

---

## 3. Selected Production Hyperparameters (Trial #50)

| Hyperparameter | Value | Guardrail Status |
| :--- | :--- | :--- |
| `d_model` | `256` | Locked SOTA capacity |
| `nhead` | `4` | Locked (`head_dim = 64`) |
| `num_layers` | `1` | Locked (100% global receptive field for `<= 17` tokens) |
| `augment_factor` | `1` | Locked (`<= 2`; `1` swept all Top 5 ranks) |
| `batch_size` | `1024` | GPU-resident batcher |
| `dropout` | `0.2128324242` | Checkpoint regularization |
| `neural_scale` | `1.1466448631` | Bounded neural temperature gate scale |

For constrained edge/CPU deployments, the compact fallback architecture is locked to `d_model = 128`, `num_layers = 1`, `nhead = 4` (`643K` parameters).

Use the [selected parameters](../../configs/selected_production_params.json) for exact training values. The [retrain checklist](../../docs/ROADMAP.md) records the planned 45-, 60-, and 90-day recency comparison. The served checkpoint uses the 90-day setting.

---

## Related Wiki Articles

- [`erawan_hpc_playbook.md`](erawan_hpc_playbook.md)
- [`draft_invariants_and_pitfalls.md`](draft_invariants_and_pitfalls.md)
- [`../traces/h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md)
