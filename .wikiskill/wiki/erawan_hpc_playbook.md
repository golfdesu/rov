# ERAWAN HPC & NVIDIA H100 Playbook

This project executes heavy Optuna HPO and full `RoVDraftGNNTransformer` training on the **ERAWAN HPC cluster** (`compute4` node, **NVIDIA H100 80GB HBM3**).

---

## 1. Non-Negotiable SLURM & Environment Rules

1. **Partition & GPU Allocation**:
   - Every `.sbatch` script MUST specify `#SBATCH --partition=gpu-h100` and `#SBATCH --gres=gpu:1`.
   - `run_sota_rov_h100.sbatch` also enforces a runtime hardware assertion checking that `nvidia-smi` reports `*H100*` before launching training.
2. **STRICT BAN on `torch.compile()`**:
   - The Rocky Linux container/OS environment on `compute4` lacks `Python.h` (`python3-devel`) headers. Calling `torch.compile()` crashes immediately during Inductor/Triton compilation. Always run in PyTorch CUDA eager mode.
3. **No Artificial VRAM Throttling**:
   - Never call `torch.cuda.set_per_process_memory_fraction(...)` on H100 nodes; use the full 80GB HBM3 for resident dataset caching.
4. **Hopper TF32 & Determinism Environment Variables**:
   - SLURM scripts export `NVIDIA_TF32_OVERRIDE=1`, `TORCH_CUDA_ARCH_LIST="9.0"`, `CUDA_DEVICE_ORDER="PCI_BUS_ID"`, and `PYTHONUNBUFFERED=1`.
5. **Fail fast and keep the CUDA environment**:
   - Every `run_*.sbatch` starts with `set -eo pipefail`, so a failed step (including one piped into `tee`) ends the job instead of training on bad output.
   - Before any work each script asserts `torch.cuda.is_available()` and aborts with a message if PyTorch is the CPU build.
   - **Managed Python only (`only-managed`)**: the login node's `/usr/bin/python3` is 3.12.11 while `compute4` has `/usr/bin/python3` = 3.6.8. `pyproject.toml` sets `python-preference = "only-managed"` so `.venv/bin/python` symlinks to `~/.local/share/uv/python/cpython-3.12.*` instead of `/usr/bin/python3`. Sync on the login node with `uv sync --locked --reinstall --python 3.12 --python-preference only-managed --no-default-groups --group train --group cu126` (driver 590.44 / CUDA 13.1; or `--group cu124`) and verify `readlink -f .venv/bin/python` before `sbatch`.
   - The scripts prepend `$HOME/.local/bin:$HOME/.cargo/bin` to `PATH`, prefer `uv run --offline --no-sync python` against `./.venv` (aborting if `.venv/bin/python` points under `/usr/bin/*` or `/bin/*`), and otherwise fall back to `.venv`, `$HOME/project/HPO/.venv`, `../environment/.venv`, `../.venv`, `$HOME/project/my-model/.venv`, then `$HOME/.venv`.
   - Never run bare `uv sync` or `uv run` inside the ERAWAN checkout: `default-groups` includes `cpu` and would replace CUDA PyTorch with CPU PyTorch.

---

## 2. High-Throughput GPU Execution Architecture

- **`GPUTensorBatcher` (`src/ml/sota_eval.py`, re-exported by `src/ml/sota_model.py`, used by `src/ml/train_sota_model.py` and `src/ml/hpo_sota_optuna.py`)**:
  - Pre-loads the entire encoded tensor dataset onto GPU memory once before the epoch loop so `batch_size = 512` / `1024` steps run with zero CPU-to-GPU DataLoader bottlenecks.
- **Vectorized Evaluation (`evaluate_sota_model()`)**:
  - Computes validation loss, Top-1/3/5/10 accuracy, and WinAcc in pure vectorized tensor operations—never insert per-sample `.item()` synchronization loops on GPU.

---

## 3. SLURM Job Catalog

| Script | Purpose | Key Command |
| :--- | :--- | :--- |
| `run_hpo_rov_h100.sbatch` | SOTA v2.1 ablation matrix (`compare_candidates.py ablate`), 100-trial Optuna HPO (`14` epochs/trial, 45-day half-life), rolling-fold comparison, half-life ablation and Stage-2 refit (using replay-selected mode, falling back to matched-step EMA when no ablation JSON exists; `RUN_MODE=ablate_and_hpo\|ablate_only\|hpo_only`). Writes `cand_*` files only | `sbatch run_hpo_rov_h100.sbatch` |
| `run_sota_rov_h100.sbatch` | Direct SOTA training with `--preset h100 --use-safest` + hardware H100 check (optional explicit `RECIPE_JSON`) | `sbatch run_sota_rov_h100.sbatch` |
| `run_cand_w2025_h100.sbatch` | Trains the selected trial with the `--train-from 2025-08-01` cutoff. Writes `best_params/cand_w2025_metrics.json` and `models/cand_w2025_sota_draft_gnn_transformer.pt` only | `sbatch run_cand_w2025_h100.sbatch` |
| `run_ablate_window_h100.sbatch` | Tournament-boundary training window and recency-floor ablation. Writes `best_params/ablate_window_*.json` only | `sbatch run_ablate_window_h100.sbatch` |
| `run_hpo_heuristic_h100.sbatch` | 50-trial ablation HPO on 0% true pick order (`matches_training_heuristic.json`) | `sbatch run_hpo_heuristic_h100.sbatch` |

---

## Decisions & experiments

### Add RUN_MODE ablation-first H100 job pipeline (2026-12-28)

- **Tried / Added:** Updated `run_hpo_rov_h100.sbatch` with `RUN_MODE` (`ablate_and_hpo` default, `ablate_only`, `hpo_only`), H100 hardware assertion, import pre-flight check, 6-hour walltime, and `compare_candidates.py ablate --output best_params/cand_ablation.json` before HPO, forwarding `--recipe-json` through `hpo_sota_optuna.py`, `compare_candidates.py select`, and `train_sota_model.py --refit-full` (using replay-selected refit mode, or `--refit-match-steps --refit-avg-mode ema` fallback when no ablation JSON is supplied). Updated `run_sota_rov_h100.sbatch` to accept an explicit opt-in `RECIPE_JSON` without auto-loading experimental `cand_*` files.
- **Result:** Retains strict LF line endings, `#SBATCH --partition=gpu-h100`, `#SBATCH --gres=gpu:1`, and never touches production artifact paths in `run_hpo_rov_h100.sbatch`.
- **Chosen:** Run ablation and HPO in one controlled H100 workflow writing exclusively to `cand_*` artifacts before manual promotion.
- **Why:** Ensures architecture/data recipe selection happens before hyperparameter search and keeps production checkpoints immutable during evaluation.
- **Sources:** `run_hpo_rov_h100.sbatch`, `run_sota_rov_h100.sbatch`, `src/ml/compare_candidates.py`, `tests/test_compare_candidates.py`.

---

## Related Wiki Articles

- [`production_hyperparameters_and_hpo.md`](production_hyperparameters_and_hpo.md)
- [`../traces/h100_hpo_and_training_trace.md`](../traces/h100_hpo_and_training_trace.md)
- [`../skills/scripts/preflight_check.py`](../skills/scripts/preflight_check.py)
