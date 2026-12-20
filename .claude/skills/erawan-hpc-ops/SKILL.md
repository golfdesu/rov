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
5. **Virtual Environment Resolution**: the `.sbatch` jobs try, in order, `.venv/bin/activate`, `$HOME/project/HPO/.venv/bin/activate`, `../environment/.venv/bin/activate`, `../.venv/bin/activate`.

---

## 2. Standard ERAWAN Workflow Commands

### Submit Jobs on ERAWAN
```bash
git pull origin main
# Option A: HPO (100 trials) -> Top 5 vs production on new seeds -> half-life ablation -> full refit
# Writes best_params/cand_*.json and models/cand_sota_draft_gnn_transformer.pt, never the production files.
# SLICE_FROM = first day after the production model's last training game (default 2026-12-07).
sbatch run_hpo_rov_h100.sbatch

# Option B: Direct SOTA training with the locked best_params
sbatch run_sota_rov_h100.sbatch
```

### Monitor Jobs & View Real-Time Logs
```bash
squeue -j <JOB_ID>
tail -f logs/rov_hpo_h100_<JOB_ID>.out
```

### Experiment Tracking (MLflow)
`src/ml/train_sota_model.py` logs params, per-epoch metrics, and the checkpoint to the MLflow experiment `RoV_Draft_Intelligence` when `mlflow` is importable (it is in the `train` dependency group in `pyproject.toml`). To install or update the ERAWAN environment with `uv`, run `uv sync --locked --no-default-groups --group train --group cu124` (or `--group cu126` if `nvidia-smi` shows CUDA >= 12.6 / driver >= 560). Never run bare `uv sync` or `uv run` on ERAWAN, because `default-groups` includes `cpu` and would re-sync `.venv` to CPU PyTorch; always use the activated `python` or `uv run --no-sync`. The `.sbatch` scripts prefer `./.venv` and assert `torch.cuda.is_available()`. `mlruns/` and `mlflow.db` are gitignored, so copy them off the cluster yourself if you need the run history; only the checkpoint and `best_params/*.json` travel through Git.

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
1. Read `best_params/cand_selection.json`. The new settings win only if the final round (5 new seeds, paired) shows a mean gain of at least `0.005`, more than 2 standard errors, and 4 of 5 wins. Otherwise the refit uses the production settings on the new data.
2. Compare validation losses only inside one job: the validation window is the newest 15% of games, so it moves when games are added.
3. To promote, copy `cand_top5_trials.json`, `cand_best_params.json` and the candidate checkpoint over the `sota_rov_*` files and `models/sota_draft_gnn_transformer.pt`, set the chosen trial in `configs/selected_production_params.json`, then run `scripts/export_onnx.py` and continue below.

### After Pulling a New Checkpoint on Windows
1. `python .agents/skills/hpo-parsimony-selector/scripts/select_parsimonious_params.py`: confirm the served metrics and update the config / `AGENTS.md` table if they changed.
2. `cargo test --release` (in `server/`): `server/rov-server/tests/api/predictor_golden.rs` (`cargo test`) will fail because recommendations changed. Regenerate it on purpose (see `rov-draft-serving`).
3. Add a `CHANGELOG.md` entry.

---

### Related Skills

- [`hpo-parsimony-selector`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/hpo-parsimony-selector/SKILL.md): Audit Optuna HPO trials, select safe parsimonious parameters, and verify served checkpoint numbers.
- [`regression-guard`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/regression-guard/SKILL.md): Verify that newly pulled checkpoints preserve 36 golden draft states and combat duel benchmarks.
- [`rov-draft-serving`](file:///C:/Users/chaya/Documents/Program/Project/ROV/.agents/skills/rov-draft-serving/SKILL.md): Deploy and serve newly trained checkpoints via CLI, API, and web UI.
