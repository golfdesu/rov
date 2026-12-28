---
name: erawan-hpc-ops
description: >-
  Runbook for SLURM jobs, Optuna HPO and training on the ERAWAN H100 node (compute4). Use when editing .sbatch files, troubleshooting HPC jobs, or syncing logs and checkpoints with the cluster.
---

# ERAWAN HPC Operations & H100 Playbook

Use this skill whenever preparing, launching, monitoring, or syncing SLURM jobs on ERAWAN HPC (`compute4` node, NVIDIA H100 80GB HBM3).

---

## 1. Critical ERAWAN HPC Hardware & Software Constraints

1. **SLURM Partition & Node**: always `#SBATCH --partition=gpu-h100` and `#SBATCH --gres=gpu:1`.
2. **NEVER Use `torch.compile`**: Rocky Linux on `compute4` has no `python3-devel` (`Python.h`), so `torch.compile` crashes immediately. Use eager mode with Hopper TF32 + `bfloat16` AMP:
   ```python
   if device.type == "cuda":
       torch.backends.cuda.matmul.allow_tf32 = True
       torch.backends.cudnn.allow_tf32 = True
       torch.backends.cudnn.benchmark = True
   ```
3. **GPU-Resident Training**: use `GPUTensorBatcher` and the vectorized `evaluate_sota_model()`. No per-sample `.item()` loops on GPU.
4. **Line Endings Must Be LF**: `.gitattributes` forces `eol=lf` for `*.sbatch`, `*.sh`, and `*.py`, so SLURM never sees `\r`. If you write these files from Windows tools, check them with `file <path>` before committing.
5. **Virtual Environment & Native `uv` Resolution**: the login node's `/usr/bin/python3` is Python 3.12.11, whereas `compute4` only has `/usr/bin/python3` = Python 3.6.8. `pyproject.toml` pins `python-preference = "only-managed"` so `.venv/bin/python` always symlinks to uv-managed Python under `~/.local/share/uv/python/`. Both `.sbatch` jobs prepend `$HOME/.local/bin:$HOME/.cargo/bin` to `PATH`, prefer `uv run --offline --no-sync python` when `uv` and `./.venv/bin/python` exist (and abort if `readlink -f .venv/bin/python` points under `/usr/bin/*` or `/bin/*`), and otherwise fall back to `.venv/bin/activate`, `$HOME/project/HPO/.venv/bin/activate`, `../environment/.venv/bin/activate`, `../.venv/bin/activate`.

---

## 2. Standard ERAWAN Workflow Commands

### Submit Jobs on ERAWAN
```bash
git pull origin main
# Option A: SOTA v2.1 ablation matrix -> HPO (100 trials, 45d) -> rolling-fold comparison -> half-life ablation -> Stage-2 refit
# Writes best_params/cand_*.json and models/cand_sota_draft_gnn_transformer.pt, never the production files.
# RUN_MODE: ablate_and_hpo (default) | ablate_only | hpo_only
# SLICE_FROM = first day after the production model's last training game (default 2026-12-14).
sbatch run_hpo_rov_h100.sbatch
# Standalone ablation only (writes best_params/cand_ablation.json):
RUN_MODE=ablate_only sbatch run_hpo_rov_h100.sbatch

# Option B: Direct SOTA training with the locked best_params (set RECIPE_JSON=/path/to/recipe.json to opt in)
sbatch run_sota_rov_h100.sbatch
```

### Monitor Jobs & View Real-Time Logs
```bash
squeue -j <JOB_ID>
tail -f logs/rov_hpo_h100_<JOB_ID>.out
```

### Experiment Tracking (MLflow) & ERAWAN `uv` Sync
`src/ml/train_sota_model.py` logs params, per-epoch metrics, and the checkpoint to the MLflow experiment `RoV_Draft_Intelligence` when `mlflow` is importable (it is in the `train` dependency group in `pyproject.toml`). To install or update the ERAWAN environment on the **login node** with `uv`, run:
```bash
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
uv sync --locked --reinstall --python 3.12 --python-preference only-managed --no-default-groups --group train --group cu126
readlink -f .venv/bin/python  # must be ~/.local/share/uv/python/cpython-3.12.*/bin/python3.12, NOT /usr/bin/python3
```
Use `--group cu126` on `compute4` (driver 590.44 / CUDA 13.1), or `--group cu124` as fallback. Never run bare `uv sync` or `uv run` on ERAWAN, because `default-groups` includes `cpu` and would re-sync `.venv` to CPU PyTorch; always use `uv run --offline --no-sync python` or activated `python`. The `.sbatch` scripts prefer native `uv run --offline --no-sync python` with `./.venv` and assert `torch.cuda.is_available()`. `mlruns/` and `mlflow.db` are gitignored, so copy them off the cluster yourself if you need the run history; only the checkpoint and `best_params/*.json` travel through Git.

### Push Trained Artifacts Back from ERAWAN to GitHub
If `git push` on ERAWAN fails with `gnome-ssh-askpass: cannot open display`, disable GUI askpass first:
```bash
unset SSH_ASKPASS
unset GIT_ASKPASS
git config --global core.askPass ""
git add best_params/sota_rov_best_params.json best_params/sota_rov_top5_trials.json models/sota_draft_gnn_transformer.pt
git commit -m "Update H100 HPO results and trained SOTA checkpoint"
git push origin main
```

After Option A, add the candidate files instead: `git add best_params/cand_*.json models/cand_sota_draft_gnn_transformer.pt`.

### Promoting an HPO Candidate (Option A)
1. Read `best_params/cand_ablation.json` and `best_params/cand_selection.json`. Under rolling chronological folds (`0.70, 0.85, 1.0`, 3 paired seeds each = 9 pairs), a challenger wins only if mean gain is at least `0.005`, exceeds `2` standard errors, wins at least `2/3` folds with latest-fold gain `> 0` and worst-fold regression `<= 0.005` (and check the 95% series-clustered bootstrap CI). Otherwise the refit keeps the baseline settings on the new data.
2. Compare validation losses only inside one job: the validation window is the newest 15% of games, so it moves when games are added.
3. To promote, copy `cand_top5_trials.json`, `cand_best_params.json`, and `models/cand_sota_draft_gnn_transformer.pt` over the `sota_rov_*` files and `models/sota_draft_gnn_transformer.pt`, record the actual selected trial/recipe from `cand_selection.json` in `configs/selected_production_params.json`, then run `scripts/export_onnx.py` and continue below.

### After Pulling a New Checkpoint on Windows
1. `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py`: confirm the served metrics and update the config / `AGENTS.md` table if they changed.
2. `cargo test --release` (in `server/`): `server/rov-server/tests/api/predictor_golden.rs` (`cargo test`) will fail because recommendations changed. Regenerate it on purpose (see `rov-draft-serving`).
3. Add a `CHANGELOG.md` entry.

---

### Related Skills

- [`hpo-parsimony-selector`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/hpo-parsimony-selector/SKILL.md): Audit Optuna HPO trials, select safe parsimonious parameters, and verify served checkpoint numbers.
- [`regression-guard`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/regression-guard/SKILL.md): Verify that newly pulled checkpoints preserve 36 golden draft states and combat duel benchmarks.
- [`rov-draft-serving`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/rov-draft-serving/SKILL.md): Deploy and serve newly trained checkpoints via CLI, API, and web UI.
