#!/bin/bash
# ==============================================================================
# SLURM Job Script: SOTA RoVDraftGNNTransformer Training on ERAWAN HPC
# Architecture   : Multi-Relational Hero GNN + Sequence Transformer + Dual Policy-Value
# Target Hardware: compute4 node (NVIDIA H100 80GB HBM3) on 'gpu-h100'
# Dataset        : Curated 2025-2026 Pro Drafts (data/matches_training.json)
# Output Target  : models/sota_draft_gnn_transformer.pt & logs/
# ==============================================================================
#SBATCH --job-name=rov_sota_h100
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

mkdir -p logs models

echo "=============================================================================="
echo "SLURM Job ID        : $SLURM_JOB_ID"
echo "Allocated Node      : $SLURMD_NODENAME"
echo "Partition           : $SLURM_JOB_PARTITION"
echo "Job Name            : $SLURM_JOB_NAME"
echo "Start Time          : $(date '+%Y-%m-%d %H:%M:%S')"
echo "Working Directory   : $(pwd)"
echo "Target Task         : SOTA RoVDraftGNNTransformer (H100 Preset + Tuned Best Params)"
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
"${PY_RUNNER[@]}" -c "import src.ml.sota_data, src.ml.sota_tensors, src.ml.sota_model, src.ml.sota_eval, src.ml.sota_refit; print('Pre-flight ML module imports: OK')"

# 2. Strict Hardware Assertion: NVIDIA H100 Verification
echo "------------------------------------------------------------------------------"
echo "Checking GPU Hardware..."
nvidia-smi
GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1)
echo "Detected Primary GPU: ${GPU_NAME}"

if [[ "${GPU_NAME}" != *"H100"* ]]; then
    echo "FATAL ERROR: Detected GPU '${GPU_NAME}' is NOT an NVIDIA H100! Aborting." >&2
    exit 1
fi
echo "Confirmed: Running strictly on NVIDIA H100 80GB HBM3."
echo "------------------------------------------------------------------------------"

# 3. High-Performance Hopper & H100 Settings
export PYTHONUNBUFFERED=1
export NVIDIA_TF32_OVERRIDE=1
export TORCH_CUDA_ARCH_LIST="9.0"
export CUDA_DEVICE_ORDER="PCI_BUS_ID"
export OMP_NUM_THREADS=16

"${PY_RUNNER[@]}" -c "import torch; assert torch.cuda.is_available(), f'CUDA unavailable (torch {torch.__version__}); run on login node: $ERAWAN_SYNC_CMD (or --group cu124)'; print(f'PyTorch: {torch.__version__}, CUDA Available: True'); print(f'Device 0: {torch.cuda.get_device_name(0)}')"

TOTAL_START=$(date +%s)

# 4. Execute SOTA GNN-Transformer Training (H100 Preset) + Demo Evaluation
echo ""
echo "=============================================================================="
echo ">>> [STARTED] Training SOTA RoVDraftGNNTransformer (--preset h100)..."
echo "=============================================================================="

# Only forward an explicit RECIPE_JSON if the operator opts in; never auto-load experimental cand_* files.
RECIPE_ARGS=()
if [ -n "${RECIPE_JSON:-}" ]; then
    RECIPE_ARGS=(--recipe-json "$RECIPE_JSON")
fi
"${PY_RUNNER[@]}" -u src/ml/train_sota_model.py --preset h100 --use-safest "${RECIPE_ARGS[@]}" --ablate-half-life 45 60 90 --refit-full

echo ""
echo "=============================================================================="
echo ">>> [STARTED] Running Pro Draft Prediction Scenarios with Trained H100 Model..."
echo "=============================================================================="

"${PY_RUNNER[@]}" -u src/ml/predict_draft_cli.py --demo

TOTAL_END=$(date +%s)
TOTAL_DIFF=$((TOTAL_END - TOTAL_START))
TOTAL_MIN=$((TOTAL_DIFF / 60))

echo ""
echo "=============================================================================="
echo ">>> ROV SOTA DRAFT AI TRAINING COMPLETED IN ${TOTAL_MIN}m (${TOTAL_DIFF}s)"
echo "Finished at : $(date '+%Y-%m-%d %H:%M:%S')"
echo "=============================================================================="
