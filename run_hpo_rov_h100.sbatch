#!/bin/bash
# ==============================================================================
# SLURM Job Script: Fast GPU-Resident Optuna HPO for RoVDraftGNNTransformer
# Target Hardware: compute4 node (NVIDIA H100 80GB HBM3) on 'gpu-h100'
# Output Target  : best_params/cand_*.json and models/cand_sota_draft_gnn_transformer.pt
#                  (the production files are never written; promote by hand after review)
# ==============================================================================
#SBATCH --job-name=rov_hpo_h100
#SBATCH --output=logs/%x_%j.out
#SBATCH --error=logs/%x_%j.out
#SBATCH --partition=gpu-h100
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=16
#SBATCH --gres=gpu:1
#SBATCH --mem=64G
#SBATCH --time=01:30:00

set -eo pipefail

mkdir -p logs models best_params

echo "=============================================================================="
echo "SLURM Job ID        : $SLURM_JOB_ID"
echo "Allocated Node      : $SLURMD_NODENAME"
echo "Partition           : $SLURM_JOB_PARTITION"
echo "Job Name            : $SLURM_JOB_NAME"
echo "Start Time          : $(date '+%Y-%m-%d %H:%M:%S')"
echo "Working Directory   : $(pwd)"
echo "Target Task         : Optuna HPO (100 Trials) + Multi-Seed Comparison with Production + Final Training"
echo "Unified Log File    : logs/${SLURM_JOB_NAME}_${SLURM_JOB_ID}.out"
echo "=============================================================================="

# 1. Environment & CUDA Setup
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

if command -v module &> /dev/null; then
    module purge
    module load cuda/12.4 2>/dev/null || module load cuda 2>/dev/null || true
fi

ERAWAN_SYNC_CMD="uv sync --locked --reinstall --python 3.12 --python-preference only-managed --no-default-groups --group train --group cu126"

# Prefer native uv against local .venv (offline + no-sync so CUDA torch is never replaced)
if command -v uv &> /dev/null && [ -x ".venv/bin/python" ]; then
    VENV_PY_TARGET="$(readlink -f .venv/bin/python || true)"
    echo "uv Executable       : $(command -v uv) ($(uv --version))"
    echo "Resolved .venv py   : ${VENV_PY_TARGET}"
    case "$VENV_PY_TARGET" in
        /usr/bin/*|/bin/*)
            echo "ERROR: .venv/bin/python points to system Python ($VENV_PY_TARGET), which differs on compute4 (3.6.8)." >&2
            echo "Rebuild on the login node with: $ERAWAN_SYNC_CMD (or --group cu124)" >&2
            exit 1
            ;;
    esac
    PY_RUNNER=(uv run --offline --no-sync python)
else
    # Fallback: activate HPO .venv if present, or project environment .venv
    if [ -f ".venv/bin/activate" ]; then
        source .venv/bin/activate
    elif [ -f "$HOME/project/HPO/.venv/bin/activate" ]; then
        source "$HOME/project/HPO/.venv/bin/activate"
    elif [ -f "../environment/.venv/bin/activate" ]; then
        source ../environment/.venv/bin/activate
    elif [ -f "../.venv/bin/activate" ]; then
        source ../.venv/bin/activate
    elif [ -d "$HOME/project/my-model/.venv" ]; then
        source "$HOME/project/my-model/.venv/bin/activate"
    elif [ -f "$HOME/.venv/bin/activate" ]; then
        source "$HOME/.venv/bin/activate"
    else
        echo "Warning: No virtualenv found, using default python: $(which python)"
    fi
    PY_RUNNER=(python)
fi

echo "Python Runner       : ${PY_RUNNER[*]}"
"${PY_RUNNER[@]}" -c "import sys; print(f'Python Executable   : {sys.executable} ({sys.version.split()[0]})')"

# Verify optuna (required) and mlflow (optional) are installed in the active environment
"${PY_RUNNER[@]}" -c "import optuna" 2>/dev/null || { echo "ERROR: optuna not installed. Run on login node: $ERAWAN_SYNC_CMD (or --group cu124)" >&2; exit 1; }
"${PY_RUNNER[@]}" -c "import mlflow" 2>/dev/null || echo "Warning: mlflow not installed; skipping MLflow logging (install via --group train)"

# 2. Hardware Verification
echo "------------------------------------------------------------------------------"
nvidia-smi
echo "------------------------------------------------------------------------------"

# 3. High-Performance Hopper & H100 Settings
export PYTHONUNBUFFERED=1
export NVIDIA_TF32_OVERRIDE=1
export TORCH_CUDA_ARCH_LIST="9.0"
export CUDA_DEVICE_ORDER="PCI_BUS_ID"
export OMP_NUM_THREADS=16

"${PY_RUNNER[@]}" -c "import torch, optuna; assert torch.cuda.is_available(), f'CUDA unavailable (torch {torch.__version__}); run on login node: $ERAWAN_SYNC_CMD (or --group cu124)'; print(f'PyTorch: {torch.__version__} | Optuna: {optuna.__version__} | CUDA: True')"

TOTAL_START=$(date +%s)

CAND_TOP5="best_params/cand_top5_trials.json"
CAND_BEST="best_params/cand_best_params.json"
CAND_SELECTION="best_params/cand_selection.json"
CAND_METRICS="best_params/cand_final_metrics.json"
CAND_MODEL="models/cand_sota_draft_gnn_transformer.pt"
# First day after the production model's last training game: these games are reported separately.
SLICE_FROM="${SLICE_FROM:-2026-12-14}"
rm -f "$CAND_TOP5" "$CAND_BEST" "$CAND_SELECTION" "$CAND_METRICS" "$CAND_MODEL"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

banner() {
    echo ""
    echo "=============================================================================="
    echo ">>> [$(date '+%H:%M:%S')] $1"
    echo "=============================================================================="
}

banner "[STEP 1/4] Scoring the production model on games it has not seen (from $SLICE_FROM)..."
"${PY_RUNNER[@]}" -u src/ml/compare_candidates.py score --slice-from "$SLICE_FROM" || echo "[SKIP] No unseen games on or after $SLICE_FROM yet; continuing to HPO."

banner "[STEP 2/4] Optuna HPO (100 trials, 14 epochs/trial, 45-day half-life)..."
"${PY_RUNNER[@]}" -u src/ml/hpo_sota_optuna.py --n-trials 100 --trial-epochs 14 --recency-half-life 45 \
    --output-top5 "$CAND_TOP5" --output-best-params "$CAND_BEST" --output-model-path "$WORK_DIR/hpo.pt"

banner "[STEP 3/4] Comparing the Top 5 with the production settings across rolling chronological folds..."
"${PY_RUNNER[@]}" -u src/ml/compare_candidates.py select --top5-path "$CAND_TOP5" --output "$CAND_SELECTION" \
    --half-life 45 --rolling-folds 0.70 0.85 1.0 --slice-from "$SLICE_FROM"

banner "[STEP 4/4] Half-life ablation on 3 seeds, then the full-data refit..."
"${PY_RUNNER[@]}" -u src/ml/train_sota_model.py --preset h100 --use-safest --top5-path "$CAND_SELECTION" \
    --ablate-half-life 45 60 90 --seeds 301 302 303 --refit-full --slice-from "$SLICE_FROM" \
    --output-model-path "$CAND_MODEL" --metrics-out "$CAND_METRICS"

TOTAL_END=$(date +%s)
TOTAL_DIFF=$((TOTAL_END - TOTAL_START))
TOTAL_MIN=$((TOTAL_DIFF / 60))

echo ""
echo "=============================================================================="
echo ">>> ROV HPO + COMPARISON + TRAINING COMPLETED IN ${TOTAL_MIN}m (${TOTAL_DIFF}s)"
echo "Review $CAND_SELECTION and $CAND_METRICS before promoting $CAND_MODEL"
echo "Finished at : $(date '+%Y-%m-%d %H:%M:%S')"
echo "=============================================================================="
