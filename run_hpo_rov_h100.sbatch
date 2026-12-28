#!/bin/bash
# ==============================================================================
# SLURM Job Script: SOTA v2.1 Ablation + GPU-Resident Optuna HPO on H100
# Target Hardware: compute4 node (NVIDIA H100 80GB HBM3) on 'gpu-h100'
# Output Target  : best_params/cand_*.json and models/cand_sota_draft_gnn_transformer.pt
#                  (production artifacts are never overwritten; promote after review)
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
#SBATCH --time=06:00:00

set -eo pipefail

mkdir -p logs models best_params

RUN_MODE="${RUN_MODE:-ablate_and_hpo}"
case "$RUN_MODE" in
    ablate_and_hpo|ablate_only|hpo_only) ;;
    *)
        echo "ERROR: Invalid RUN_MODE='$RUN_MODE' (expected ablate_and_hpo|ablate_only|hpo_only)" >&2
        exit 1
        ;;
esac

echo "=============================================================================="
echo "SLURM Job ID        : $SLURM_JOB_ID"
echo "Allocated Node      : $SLURMD_NODENAME"
echo "Partition           : $SLURM_JOB_PARTITION"
echo "Job Name            : $SLURM_JOB_NAME"
echo "Start Time          : $(date '+%Y-%m-%d %H:%M:%S')"
echo "Working Directory   : $(pwd)"
echo "Run Mode            : $RUN_MODE"
echo "Unified Log File    : logs/${SLURM_JOB_NAME}_${SLURM_JOB_ID}.out"
echo "=============================================================================="

# 1. Environment & CUDA Setup
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

if command -v module &> /dev/null; then
    module purge
    module load cuda/12.4 2>/dev/null || module load cuda 2>/dev/null || true
fi

ERAWAN_SYNC_CMD="uv sync --locked --reinstall --python 3.12 --python-preference only-managed --no-default-groups --group train --group cu126"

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
"${PY_RUNNER[@]}" -c "import optuna" 2>/dev/null || { echo "ERROR: optuna not installed. Run on login node: $ERAWAN_SYNC_CMD (or --group cu124)" >&2; exit 1; }
"${PY_RUNNER[@]}" -c "import mlflow" 2>/dev/null || echo "Warning: mlflow not installed; skipping MLflow logging (install via --group train)"
"${PY_RUNNER[@]}" -c "import src.ml.sota_data, src.ml.sota_tensors, src.ml.sota_model, src.ml.sota_eval, src.ml.sota_refit, src.ml.compare_candidates; print('Pre-flight ML module imports: OK')"

# 2. Strict Hardware Verification: NVIDIA H100
echo "------------------------------------------------------------------------------"
nvidia-smi
GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1)
echo "Detected Primary GPU: ${GPU_NAME}"
if [[ "${GPU_NAME}" != *"H100"* ]]; then
    echo "FATAL ERROR: Detected GPU '${GPU_NAME}' is NOT an NVIDIA H100! Aborting." >&2
    exit 1
fi
echo "------------------------------------------------------------------------------"

# 3. High-Performance Hopper & H100 Settings
export PYTHONUNBUFFERED=1
export NVIDIA_TF32_OVERRIDE=1
export TORCH_CUDA_ARCH_LIST="9.0"
export CUDA_DEVICE_ORDER="PCI_BUS_ID"
export OMP_NUM_THREADS=16

"${PY_RUNNER[@]}" -c "import torch, optuna; assert torch.cuda.is_available(), f'CUDA unavailable (torch {torch.__version__}); run on login node: $ERAWAN_SYNC_CMD (or --group cu124)'; print(f'PyTorch: {torch.__version__} | Optuna: {optuna.__version__} | CUDA: True')"

TOTAL_START=$(date +%s)

CAND_ABLATION="best_params/cand_ablation.json"
CAND_TOP5="best_params/cand_top5_trials.json"
CAND_BEST="best_params/cand_best_params.json"
CAND_SELECTION="best_params/cand_selection.json"
CAND_METRICS="best_params/cand_final_metrics.json"
CAND_MODEL="models/cand_sota_draft_gnn_transformer.pt"
SLICE_FROM="${SLICE_FROM:-2026-12-14}"

if [ "$RUN_MODE" != "hpo_only" ]; then
    rm -f "$CAND_ABLATION"
fi
if [ "$RUN_MODE" != "ablate_only" ]; then
    rm -f "$CAND_TOP5" "$CAND_BEST" "$CAND_SELECTION" "$CAND_METRICS" "$CAND_MODEL"
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

banner() {
    echo ""
    echo "=============================================================================="
    echo ">>> [$(date '+%H:%M:%S')] $1"
    echo "=============================================================================="
}

if [ "$RUN_MODE" = "ablate_and_hpo" ] || [ "$RUN_MODE" = "ablate_only" ]; then
    banner "[STEP 1/4] Running SOTA v2.1 Tier-0 frozen score + ablation matrix + rolling confirmation + refit replay..."
    "${PY_RUNNER[@]}" -u src/ml/compare_candidates.py ablate --output "$CAND_ABLATION"         --half-life 45 --rolling-folds 0.70 0.85 1.0 --slice-from "$SLICE_FROM" --score-frozen --run-refit-replay
else
    banner "[STEP 1/4] Scoring the frozen checkpoint on games from $SLICE_FROM..."
    "${PY_RUNNER[@]}" -u src/ml/compare_candidates.py score --slice-from "$SLICE_FROM"
fi

if [ "$RUN_MODE" = "ablate_only" ]; then
    TOTAL_END=$(date +%s)
    echo ">>> ABLATION-ONLY COMPLETED IN $((TOTAL_END - TOTAL_START))s -> $CAND_ABLATION"
    exit 0
fi

RECIPE_ARGS=()
REFIT_FALLBACK_ARGS=(--refit-match-steps --refit-avg-mode ema)
if [ -n "${RECIPE_JSON:-}" ]; then
    RECIPE_ARGS=(--recipe-json "$RECIPE_JSON")
    REFIT_FALLBACK_ARGS=()
elif [ "$RUN_MODE" = "ablate_and_hpo" ] && [ -f "$CAND_ABLATION" ]; then
    RECIPE_ARGS=(--recipe-json "$CAND_ABLATION")
    REFIT_FALLBACK_ARGS=()
fi

banner "[STEP 2/4] Optuna HPO (100 trials, 14 epochs/trial, 45-day half-life)..."
"${PY_RUNNER[@]}" -u src/ml/hpo_sota_optuna.py --n-trials 100 --trial-epochs 14 --recency-half-life 45     "${RECIPE_ARGS[@]}"     --output-top5 "$CAND_TOP5" --output-best-params "$CAND_BEST" --output-model-path "$WORK_DIR/hpo.pt"

banner "[STEP 3/4] Comparing Top 5 with baseline settings across rolling chronological folds..."
"${PY_RUNNER[@]}" -u src/ml/compare_candidates.py select --top5-path "$CAND_TOP5" --output "$CAND_SELECTION"     "${RECIPE_ARGS[@]}"     --half-life 45 --rolling-folds 0.70 0.85 1.0 --slice-from "$SLICE_FROM"

banner "[STEP 4/4] Half-life ablation on 3 seeds, then the full-data refit..."
"${PY_RUNNER[@]}" -u src/ml/train_sota_model.py --preset h100 --use-safest --top5-path "$CAND_SELECTION"     "${RECIPE_ARGS[@]}"     --ablate-half-life 45 60 90 --seeds 301 302 303 --refit-full "${REFIT_FALLBACK_ARGS[@]}"     --slice-from "$SLICE_FROM"     --output-model-path "$CAND_MODEL" --metrics-out "$CAND_METRICS"

TOTAL_END=$(date +%s)
TOTAL_DIFF=$((TOTAL_END - TOTAL_START))
TOTAL_MIN=$((TOTAL_DIFF / 60))

echo ""
echo "=============================================================================="
echo ">>> ROV SOTA v2.1 PIPELINE ($RUN_MODE) COMPLETED IN ${TOTAL_MIN}m (${TOTAL_DIFF}s)"
echo "Review $CAND_ABLATION, $CAND_SELECTION and $CAND_METRICS before promoting $CAND_MODEL"
echo "Finished at : $(date '+%Y-%m-%d %H:%M:%S')"
echo "=============================================================================="
