# Trace: H100 Optuna HPO & True Pick Order Experiments

This trace records the empirical findings from ERAWAN HPC H100 optimization and the True Pick Order vs Heuristic Order ablation.

---

## 1. 80-Trial Policy-Focused HPO (`best_params/sota_rov_top5_trials.json`)

- **Run Metadata**: `80` Optuna trials, `14` epochs/trial, total wall time `1,228.89s` (`~20.5m`) on NVIDIA H100 80GB.
- **Study Configuration**: `hero_feat_dim = 37`, `recency_half_life = 90.0` days, `use_global_ban_context = true`, `3,535` games (`3,004` train / `531` val).
- **Top Candidates Comparison**:
  - **Rank #1 & Safest (`Trial #31`)**: `val_loss = 2.76992`, `train_pol_loss = 2.61219`, `overfit_gap = +0.15773`, `best_epoch = 6`, `Top-1 = 24.70%`, `Top-3 = 48.16%`, `Top-5 = 61.92%`, `Top-10 = 79.89%`, `WinAcc = 51.18%`, `num_params = 2,606,112`, `batch_size = 512`, `augment_factor = 1`.
  - **Rank #2 (`Trial #3`)**: `val_loss = 2.77099`, `train_pol_loss = 2.58288`, `overfit_gap = +0.18812`, `best_epoch = 6`, `Top-1 = 24.03%`, `Top-5 = 61.54%`, `WinAcc = 51.18%`, `batch_size = 1024`, `augment_factor = 1`.
  - **Rank #3 (`Trial #64`)**: `val_loss = 2.78491`, `train_pol_loss = 2.61202`, `overfit_gap = +0.17289`, `Top-1 = 23.49%`, `Top-5 = 61.56%`.
- **Key Takeaway**: Every single top candidate converged on `d_model = 256`, `nhead = 4`, `num_layers = 1`, and `augment_factor = 1`. Higher dropout (`~0.313`) in Trial #31 suppressed the overfit gap to `+0.15773` while achieving the highest Top-1 (`24.70%`) and Top-5 (`61.92%`).

---

## 2. Heuristic 0% True Pick Order Ablation (`best_params/heuristic_sota_top5_trials.json`)

- **Purpose**: Evaluated how `RoVDraftGNNTransformer` behaves when trained on `data/matches_training_heuristic.json` (0% screenshot-verified pick order; relies purely on `order_team_picks_by_draft_logic()` lane heuristics).
- **Run Metadata**: `50` Optuna trials, `585.43s` on H100 (`num_params = 2,468,896`).
- **Results**:
  - Rank #1 (`Trial #1`): `val_loss = 2.7586`, `overfit_gap = 0.40037`, `Top-1 = 23.76%`, `Top-5 = 61.62%`, `WinAcc = 50.91%`.
  - Safest (`Trial #43`, Rank #5): `val_loss = 2.77981`, `overfit_gap = 0.18729`, `Top-1 = 22.85%`, `Top-5 = 60.16%`, `WinAcc = 49.86%`.
- **Key Takeaway**: Without screenshot-verified true pick orders, models memorized artificial lane-order patterns (`overfit_gap = 0.40` on Rank #1) and lost Top-1/WinAcc fidelity compared to the 51.9% true-order dataset.

---

## 3. SOTA v1 vs Round 1 v2 vs Round 2 Parsimonious SOTA v2 Ablation (8 Epochs, Local CPU)

- **Purpose**: Isolate the exact impact of SOTA v2 upgrades under identical data splits (`3,562` games: `3,027` train / `535` val, `52.2%` true pick order, `90d` recency half-life, seed `42`, `epochs = 8`, using Trial #31 v1 hyperparameters prior to v2 HPO).
- **Side-by-Side Comparison**:
  - **v1 (`--legacy-v1`)**: Best Epoch 06 `Val Loss = 2.8103`, `Top-1 = 24.11%`, `Top-5 = 60.70%`, `TermWin = 54.58%` (`Brier = 0.2491`).
  - **Round 1 Un-Pruned v2** (`pre_norm=True`, `cosine_policy=True`, 660K-param `DraftCrossValueHead`, `2*(d_model+6)` Dual-GB, `pair_alpha=0.35`): Best Epoch 07 `Val Loss = 2.8235`, `Top-1 = 23.64%`, `Top-5 = 59.90%`, `TermWin = 52.34%` (forced `win_logit_scale = 0.25` -> `Brier = 0.2488`).
  - **Round 2 Parsimonious SOTA v2** (`pre_norm=False`, `cosine_policy=False`, `max_neural_temp=3.0`, 34K-param detached `anti_sym_mlp`, `d_model+12` Dual-GB, zero-init ban/pinch gates, Partner-Guided Label Smoothing, `2,643,177` params): Best Epoch 05 **`Val Loss = 2.8062`** (`-0.0041` vs v1), `Top-1 = 23.34%`, **`Top-5 = 61.19%`** (`+0.49%`), `Top-10 = 79.02%`, `Phase-2 WinAcc = 57.80%`, **`TermWin (Draft-Only) = 59.25%`** (`+4.67%` vs v1), **`Term Brier = 0.2378`** (`win_logit_scale = 0.52`, `-0.0113`), `Team Elo Only = 64.67% -> Draft+Elo = 66.17%`.
- **Key Engineering Lessons**:
  1. L2-normalizing `H_gnn` (`cosine_policy=True`) stripped hero norm salience essential for Ban Phase 1 (`34.61% -> 33.21%`), and hard `pair_alpha=0.35` pushed 35% probability mass off the evaluated 1-hot target.
  2. Heavy 660K-param cross-attention value heads (`DraftCrossValueHead`) overfit binary 3,027-game outcomes, whereas compact 34K-param odd anti-symmetric `anti_sym_mlp` with `.detach()` backbone inputs + temperature scaling delivered `+4.67%` `TermWin` and `-0.0113` Brier improvement without hurting Policy `Val Loss`.
  3. Full architecture reference & research citations: [`../wiki/sota_v2_architecture_and_principles.md`](../wiki/sota_v2_architecture_and_principles.md).

---

## 4. Parsimonious SOTA v2 Full 80-Trial HPO (ERAWAN Job 88146, Dec 6, 2026)

- **Run Metadata**: `80` Optuna trials on ERAWAN `mixed` (`compute3`, `1571.9s`), `3,570` games (`3,034` train / `536` val, `52.3%` true pick order, Dec 6, 2026 AIC Swiss Stage).
- **Rank #1 & `[SAFEST]` (`Trial #50`)**: `val_loss = 2.78369`, `train_pol_loss = 2.62858`, `overfit_gap = +0.15511`, `best_epoch = 5`, `Top-1 = 23.46%`, `Top-3 = 48.36%`, `Top-5 = 61.91%`, `Top-10 = 79.51%`, **`WinAcc = 58.21%`** (`+6.52%` over v1 served checkpoint `51.69%`), `Term Brier = 0.2339` (`win_logit_scale = 0.63`), `num_params = 2,643,177`, `batch_size = 1024`, `augment_factor = 1`.
- **ONNX Export**: `models/sota_draft_gnn_transformer.onnx` (`8.08 MB`, 14-input Dual-GB graph) + `.meta.npz` (`73.9 KB`), parity diff `logits <= 4.29e-06` (`bs=1`) / `3.84e-06` (`bs=8`), CPU latency `0.81 ms` vs PyTorch `2.02 ms`.
