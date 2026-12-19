#!/bin/bash
# ==============================================================================
# SLURM Job Script: Tournament-Boundary Training Window & Recency-Floor Ablation
# Target Hardware: compute4 node (NVIDIA H100 80GB HBM3) on 'gpu-h100'
# Output Target  : best_params/ablate_window_*.json (production files untouched)
# ==============================================================================
#SBATCH --job-name=rov_ablate_win_h100
#SBATCH --output=logs/%x_%j.out
#SBATCH --error=logs/%x_%j.out
#SBATCH --partition=gpu-h100
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=16
#SBATCH --gres=gpu:1
#SBATCH --mem=64G
#SBATCH --time=00:25:00

set -eo pipefail

mkdir -p logs models best_params

echo "=============================================================================="
echo "SLURM Job ID        : $SLURM_JOB_ID"
echo "Allocated Node      : $SLURMD_NODENAME"
echo "Partition           : $SLURM_JOB_PARTITION"
echo "Job Name            : $SLURM_JOB_NAME"
echo "Start Time          : $(date '+%Y-%m-%d %H:%M:%S')"
echo "Working Directory   : $(pwd)"
echo "Target Task         : Training Window & Recency-Floor Ablation (5 arms x 3 seeds)"
echo "Unified Log File    : logs/${SLURM_JOB_NAME}_${SLURM_JOB_ID}.out"
echo "=============================================================================="

if command -v module &> /dev/null; then
    module purge
    module load cuda/12.4 2>/dev/null || module load cuda 2>/dev/null || true
fi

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

echo "Python Executable   : $(which python)"
nvidia-smi
echo "------------------------------------------------------------------------------"

export PYTHONUNBUFFERED=1
export NVIDIA_TF32_OVERRIDE=1
export TORCH_CUDA_ARCH_LIST="9.0"
export CUDA_DEVICE_ORDER="PCI_BUS_ID"
export OMP_NUM_THREADS=16

python -c "import torch; assert torch.cuda.is_available(), f'CUDA unavailable (torch {torch.__version__}); run: uv sync --locked --no-default-groups --group train --group cu124 (or cu126)'; print(f'PyTorch: {torch.__version__}, CUDA Available: True'); print(f'Device 0: {torch.cuda.get_device_name(0)}')"

TOTAL_START=$(date +%s)
SLICE_FROM="${SLICE_FROM:-2026-12-07}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

python -c "
import json
from pathlib import Path
cfg = json.loads(Path('configs/selected_production_params.json').read_text(encoding='utf-8'))
trial = cfg['models']['sota_rov_gnn_transformer']['selected_for_production_safest']
Path('$WORK_DIR/prod_trial.json').write_text(json.dumps({'safest_recommended_trial': trial}), encoding='utf-8')
"

run_arm() {
    local arm="$1"
    local floor="$2"
    local train_from="$3"
    echo ""
    echo ">>> [$(date '+%H:%M:%S')] Arm: $arm (floor=$floor, train_from=${train_from:-all})"
    local extra=()
    if [ -n "$train_from" ]; then
        extra+=(--train-from "$train_from")
    fi
    python -u src/ml/train_sota_model.py --preset h100 --use-safest --top5-path "$WORK_DIR/prod_trial.json" \
        --recency-half-life 60 --recency-floor "$floor" --seeds 201 202 203 --slice-from "$SLICE_FROM" \
        --output-model-path "$WORK_DIR/${arm}.pt" --metrics-out "best_params/ablate_window_${arm}.json" \
        "${extra[@]}"
}

run_arm "A_2025_all_f15" "0.15" ""
run_arm "B_2025_all_f05" "0.05" ""
run_arm "C_from_apl2025" "0.15" "2025-05-20"
run_arm "D_from_winter2025" "0.15" "2025-08-01"
run_arm "E_2026_only" "0.15" "2026-01-01"

python -c "
import json, statistics
from pathlib import Path

arms = [
    ('A_2025_all_f15', '2025-all (floor=0.15)'),
    ('B_2025_all_f05', '2025-all (floor=0.05)'),
    ('C_from_apl2025', 'From APL 2025 (2025-05-20)'),
    ('D_from_winter2025', 'From Winter 2025 (2025-08-01)'),
    ('E_2026_only', '2026-only (2026-01-01)'),
]
print('\n=== Training-Window Ablation Summary (identical Stage-1 val window, 3 seeds) ===')
print(f\"{'Arm':<30s} | {'ValLoss':>9s} | {'SD':>7s} | {'Top-1':>6s} | {'Top-5':>6s} | {'Gap':>7s} | {'Brier':>7s} | {'SliceVal':>8s}\")
print('-' * 98)
for key, label in arms:
    data = json.loads((Path('best_params') / f'ablate_window_{key}.json').read_text(encoding='utf-8'))
    runs = data['runs']
    m = lambda k: statistics.fmean(r[k] for r in runs)
    sd = statistics.pstdev(r['val_loss'] for r in runs)
    slices = [r['slice']['val_loss'] for r in runs if r.get('slice')]
    sl = f'{statistics.fmean(slices):8.5f}' if slices else '     n/a'
    print(f\"{label:<30s} | {m('val_loss'):9.5f} | {sd:7.5f} | {m('top1_pct'):5.2f}% | {m('top5_pct'):5.2f}% | {m('overfit_gap'):+7.4f} | {m('terminal_brier'):7.4f} | {sl}\")
"

TOTAL_END=$(date +%s)
echo ">>> WINDOW ABLATION COMPLETED IN $(( (TOTAL_END - TOTAL_START) / 60 ))m ($((TOTAL_END - TOTAL_START))s)"
