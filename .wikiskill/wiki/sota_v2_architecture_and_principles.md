# SOTA v2 Architecture, Research Foundations & Design Principles

This document records the design principles, mathematical invariants, research foundations, and empirical ablation findings behind **Parsimonious SOTA v2** for `RoVDraftGNNTransformer` (`src/ml/train_sota_model.py`, `src/ml/hpo_sota_optuna.py`, `src/shared/draft_mcts.py`, `server/rov-core/src/predictor/`, and `scripts/export_onnx.py`).

Full checkpoint backward compatibility with v1 is preserved via `--legacy-v1` (all v2 architectural flags default to `False` in `RoVDraftGNNTransformer.__init__`).

---

## 1. Research Foundations & Mapping to Implementation

| Component | Research Foundation | RoV Implementation (`src/`) |
| :--- | :--- | :--- |
| **Multi-Relational Hero Graph Encoder** | **R-GCN** — Schlichtkrull et al. (2018), *Modeling Relational Data with Graph Convolutional Networks* | `RelationalHeroGNN` propagates 37-dim hero features across 4 typed graphs: `adj_copick`, `adj_synergy`, `adj_counter`, `adj_countered_by`. |
| **Trajectory Sequence Encoder** | **Transformer** — Vaswani et al. (2017), *Attention Is All You Need* | 1-layer Transformer encoder (`d_model=256`, `nhead=4`, `num_layers=1`, `norm_first=False`) processes the `[CLS]` macro board token + up to 17 sequential ban/pick tokens. |
| **Draft Policy + Value** | **AlphaZero / JueWuDraft** — Silver et al. (2018); *Which Heroes to Pick? Learning to Draft in MOBA Games with Neural Networks and Tree Search* (Tencent AI Lab / SJTU) | Dual policy logits (`pick_query`, `ban1_query`, `ban2_query`) and terminal win-value (`q_win_logits`) over `DRAFT_STEPS` under Best-of-N Global Ban constraints. |
| **Partner-Guided Label Smoothing** | **Label Smoothing** — Müller, Kornblith & Hinton (2019), *When Does Label Smoothing Help?* | `compute_policy_step_loss()` retains `(1 - label_smoothing)` mass on the exact chosen hero and shares half of the `label_smoothing` budget with `partner_target` on unordered simultaneous double-pick turns (`SIMULTANEOUS_PARTNER_STEP = {5: 6, 7: 8, 15: 16}`). |
| **Post-Hoc Probability Calibration** | **Temperature Scaling** — Guo et al. (2017), *On Calibration of Modern Neural Networks* | `calibrate_value_head_temperature()` fits a single scalar `win_logit_scale` (search grid `0.20..1.50`) on validation terminal step-17 states to minimize Brier score without altering policy predictions. |
| **Parsimony & Capacity Control** | **Parsimony Rule** — Hastie et al. (2009), *The Elements of Statistical Learning*; Breiman et al. (1984) | Locked backbone capacity (`d_model=256, num_layers=1, nhead=4`), `augment_factor=1`, and compact ~34K-param anti-symmetric value head after rejecting over-parameterized Round 1 additions. |

---

## 2. Core Algorithmic & Domain Principles in SOTA v2

### A. Strict Temporal Leakage Prevention & Dual-Timescale Patch Priors
- **Train-Only Hero Feature & Graph Construction**: `_load_rich_hero_stat_features(..., ref_ord=ref_train_ord)` computes all 37 hero feature dimensions, empirical Bayes win priors, lane distributions, and adjacency matrices strictly from training games (`matches_training.json` train split), anchored to `ref_train_ord` so validation games never leak future meta rates.
- **Dual-Timescale Recency (`90d` + `35d`)**: Structural pro trends decay with a 90-day half-life (`recency_half_life`), while `w_patch` (`half_life_days=35.0`, floor `0.03`) captures fast post-patch meta shifts in `pick_2026_log_prior`, `ban_p1_2026_log_prior`, and `ban_p2_2026_log_prior`.

### B. Compact Dual-Side Global Ban Context & Causal Ban Graphs
- **Ally vs Enemy Pool Depletion**: In Global Ban Bo5/Bo7 series, a hero picked by Team A in Game 1 is unavailable to Team A for the remainder of the series while remaining legal for Team B (`ally_global_bans` vs `enemy_global_bans`). SOTA v2 forwards both vectors through `ModelInput`, `encode_batch(..., dual_global_ban=True)`, `OnnxDraftModel` (`ONNX_INPUT_NAMES_DUAL_GB`), and `OnnxDraftWrapperDualGB`.
- **Compact Projection (`d_model + 12`)**: Instead of duplicating two full `d_model` embeddings, `RoVDraftGNNTransformer` embeds the active pool mask (`acting_gb_emb`, `d_model`) plus compact ally/enemy Global Ban lane histograms and counts (`agb_lanes`, `agb_count`, `egb_lanes`, `egb_count`, 12 dims total), feeding zero-initialized `w_pinch` pinch-fit gates.
- **Causal Ban Graphs**: Replaces non-causal all-game ban heuristics with directional matrices restricted to valid chronological context: `ban_response_mat` (built against `bp[:3]`/`rp[:3]` on true pick order), `ban_unlock_mat`, and `ban_chain_mat`, gated by zero-initialized `w_ban_edges` (`no_decay_keys`) so the optimizer learns edge influence monotonically from zero.

### C. Anti-Symmetric Detached Value Head & Elo/Side Deconfounding
- **Exact Zero-Sum Swap Symmetry**: For 5v5 draft evaluation, swapping Blue and Red must invert the state win-logit (`v(A, B) = -v(B, A)`). `use_anti_sym_value=True` constructs the difference vector:
  - `diff_ae = [ally_p_emb - enemy_p_emb, ally_b_emb - enemy_b_emb, ally_skills - enemy_skills, ally_lanes - enemy_lanes]` (`2 * d_model + 15 = 527` dims)
  - Computes `v_state = 0.5 * (anti_sym_mlp(diff_ae) - anti_sym_mlp(-diff_ae))` (~34K parameters vs ~660K in `DraftCrossValueHead`), guaranteeing exact swap anti-symmetry (`|v_ab + v_ba| == 0`).
- **Backbone Gradient Detachment**: Both `diff_ae` (`ally_p_emb`, `enemy_p_emb`, `ally_b_emb`, `enemy_b_emb`) and `joint_state` / `H_gnn` inside the value branch call `.detach()`, preventing noisy binary game outcomes from corrupting policy embeddings.
- **Empirical Support Shrinkage (`hero_support`) & Rolling Elo/Side Deconfounding**: Candidate action advantages are shrunk by `hero_support` for low-sample heroes, while training incorporates `compute_rolling_team_elo()` (`elo_alpha_param` via `softplus`) and `side_bias_param` so draft value isolates drafting edge (`Draft+Elo`) from team skill gap.

### D. Post-Norm Preservation & Bounded Dot-Product Logits
- Because `RoVDraftGNNTransformer` uses a single Transformer encoder layer (`num_layers = 1`) without a trailing final `LayerNorm` on `nn.TransformerEncoder(..., norm=None)`, **Post-Norm (`pre_norm=False`)** preserves clean normalized outputs at `trans_cls` and converges faster in the 5–10 epoch sweet spot before overfitting on `3,027` games.
- Unnormalized dot-product policy logits (`cosine_policy=False`) preserve learned hero norm salience critical for Ban Phase 1 accuracy, paired with expanded temperature clamp `max_neural_temp = 3.0` (`neural_scale` HPO range `0.40..2.20`).

---

## 3. Verification & Serving Invariants (SOTA v2)

- **ONNX Dual-GB Export**: `scripts/export_onnx.py` auto-detects `use_dual_global_ban` and exports a 14-input ONNX graph (`ablation_v2.onnx`: `8.08 MB`, `max_abs_diff logits = 2.89e-06` at `bs=1`, CPU `1.70 ms` vs PyTorch `4.35 ms`).
- **Ablation Proof (Seed 42, 8 Epochs, Un-tuned v1 HPO Params)**: Parsimonious SOTA v2 improved Policy `Val Loss` (`2.8103 -> 2.8062`), `Top-5` (`60.70% -> 61.19%`), `Terminal 5v5 WinAcc` (`54.58% -> 59.25%`), and `Term Brier` (`0.2491 -> 0.2378`), with `Draft+Elo = 66.17%` over `Team Elo Only = 64.67%`.

---

## Decisions & experiments

### SOTA v2.1 ablation & hygiene pipeline (2026-12-28)

- **Tried / Added:** Split `src/ml/sota_tensors.py` (target-independent 14-input GB encoding matching `src/shared/draft_mcts.py` and `server/rov-core/src/encoding.rs`, propensity Phase-1 ordering, heuristic Phase-2 ban weighting), `src/ml/sota_eval.py` (set-mass loss, 5-group shrunk value calibration, single-sync GPU evaluation with `intermediate_pick_brier`), and `src/ml/sota_refit.py` (matched-step Stage-2 budget, EMA/tail floating-point weight averaging, shared recipe helpers). Added default-`False` architectural flags in `RoVDraftGNNTransformer` (`use_v21_ban2_features`, `use_bipartite_lane_deficit`, `use_channel_gnn_gate`, `omit_dead_value_head`, `use_dueling_centering`, `use_skew_sym_value`, `use_grouped_value_calibration`) plus GPU-side exact simultaneous-pair swaps in `GPUTensorBatcher`, chronological missing-ban slot preservation, `cutoff_ratio`-before-`train_ratio=1.0` scoping, and 2025+ rolling Elo boundaries.
- **Result:** All new flags preserve `strict=True` loading of the served Trial `#62` checkpoint and the exact 14-input / 2-output ONNX contract verified on a 24-row realistic draft corpus in `scripts/export_onnx.py`. Empirical ablation scores are pending ERAWAN H100 execution via `compare_candidates.py ablate`.
- **Chosen:** Default to target-independent GB encoding (`target_independent_gb=True`) while keeping every neural/data change opt-in per ablation arm until H100 rolling confirmation promotes winners.
- **Why:** Isolates causal supervision, feature, and calibration gains cleanly with series-clustered bootstrap CIs and zero serving-runtime changes.
- **Sources:** `src/ml/sota_data.py`, `src/ml/sota_tensors.py`, `src/ml/sota_model.py`, `src/ml/sota_eval.py`, `src/ml/sota_refit.py`, `src/ml/compare_candidates.py`, `scripts/export_onnx.py`, `tests/test_sota_v21.py`.

---

## Related Wiki Articles

- [`system_architecture_and_data.md`](system_architecture_and_data.md)
- [`production_hyperparameters_and_hpo.md`](production_hyperparameters_and_hpo.md)
- [`../traces/h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md)
- [`draft_invariants_and_pitfalls.md`](draft_invariants_and_pitfalls.md)
