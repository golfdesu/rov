#!/bin/bash
# ==============================================================================
# SLURM Job Script: Trial #62 + Winter 2025 Cutoff (--train-from 2025-08-01)
# Target Hardware: compute4 node (NVIDIA H100 80GB HBM3) on 'gpu-h100'
# Output Target  : best_params/cand_w2025_metrics.json and
#                  models/cand_w2025_sota_draft_gnn_transformer.pt
#                  (leaves cand_sota_draft_gnn_transformer.pt & production untouched)
# ==============================================================================
#SBATCH --job-name=rov_cand_w2025_h100
#SBATCH --output=logs/%x_%j.out
#SBATCH --error=logs/%x_%j.out
#SBATCH --partition=gpu-h100
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=16
#SBATCH --gres=gpu:1
#SBATCH --mem=64G
#SBATCH --time=00:20:00

set -eo pipefail

mkdir -p logs models best_params

echo "=============================================================================="
echo "SLURM Job ID        : $SLURM_JOB_ID"
echo "Allocated Node      : $SLURMD_NODENAME"
echo "Partition           : $SLURM_JOB_PARTITION"
echo "Job Name            : $SLURM_JOB_NAME"
echo "Start Time          : $(date '+%Y-%m-%d %H:%M:%S')"
echo "Working Directory   : $(pwd)"
echo "Target Task         : Trial #62 + --train-from 2025-08-01 (Half-Life 45/60/90 x 3 Seeds + Refit)"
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

if [ ! -f "best_params/cand_selection.json" ]; then
    echo "ERROR: best_params/cand_selection.json not found. Run git pull first." >&2
    exit 1
fi

TOTAL_START=$(date +%s)
SLICE_FROM="${SLICE_FROM:-2026-12-07}"
OUT_METRICS="best_params/cand_w2025_metrics.json"
OUT_MODEL="models/cand_w2025_sota_draft_gnn_transformer.pt"

rm -f "$OUT_METRICS" "$OUT_MODEL"

echo ">>> [$(date '+%H:%M:%S')] Training Trial #62 with --train-from 2025-08-01 (hl 45/60/90 x seeds 301-303 + refit)..."
python -u src/ml/train_sota_model.py --preset h100 --use-safest --top5-path best_params/cand_selection.json \
    --train-from 2025-08-01 --ablate-half-life 45 60 90 --seeds 301 302 303 \
    --refit-full --slice-from "$SLICE_FROM" \
    --output-model-path "$OUT_MODEL" --metrics-out "$OUT_METRICS"

python -c "
import json, statistics
from pathlib import Path

base = json.loads(Path('best_params/cand_final_metrics.json').read_text(encoding='utf-8'))
w2025 = json.loads(Path('best_params/cand_w2025_metrics.json').read_text(encoding='utf-8'))

print('\n=== Trial #62 Paired Comparison (seeds 301-303): 2025-all vs >= 2025-08-01 ===')
print(f\"{'Arm':<24s} | {'HL':>4s} | {'ValLoss':>9s} | {'Gap':>7s} | {'Top-1':>6s} | {'Top-5':>6s} | {'WinAcc':>6s} | {'SliceVal':>8s} | {'SliceT5':>7s}\")
print('-' * 102)
best_base = min(
    (statistics.fmean(r['val_loss'] for r in base['runs'] if r['half_life'] == hl), hl)
    for hl in (45.0, 60.0, 90.0)
)
best_w = min(
    (statistics.fmean(r['val_loss'] for r in w2025['runs'] if r['half_life'] == hl), hl)
    for hl in (45.0, 60.0, 90.0)
)
for hl in (45.0, 60.0, 90.0):
    b_runs = [r for r in base['runs'] if r['half_life'] == hl]
    w_runs = [r for r in w2025['runs'] if r['half_life'] == hl]
    for label, rs in [('2025-all (cand_final)', b_runs), ('>=2025-08-01 (w2025)', w_runs)]:
        m = lambda k: statistics.fmean(r[k] for r in rs)
        sv = statistics.fmean(r['slice']['val_loss'] for r in rs if r.get('slice'))
        st5 = statistics.fmean(r['slice']['top5_pct'] for r in rs if r.get('slice'))
        print(f\"{label:<24s} | {hl:3.0f}d | {m('val_loss'):9.5f} | {m('overfit_gap'):+7.4f} | {m('top1_pct'):5.2f}% | {m('top5_pct'):5.2f}% | {m('win_acc_pct'):5.2f}% | {sv:8.5f} | {st5:6.2f}%\")
    gains = [b['val_loss'] - w['val_loss'] for b, w in zip(b_runs, w_runs, strict=True)]
    sgains = [b['slice']['val_loss'] - w['slice']['val_loss'] for b, w in zip(b_runs, w_runs, strict=True)]
    wins = sum(g > 0 for g in gains)
    print(f\"  -> Paired gain (w2025 beats 2025-all): val={statistics.fmean(gains):+.5f} ({wins}/3 seeds), slice={statistics.fmean(sgains):+.5f}\")
print('-' * 102)
print(f'Best 2025-all    : hl={best_base[1]:.0f}d val={best_base[0]:.5f} -> models/cand_sota_draft_gnn_transformer.pt')
print(f'Best >=2025-08-01: hl={best_w[1]:.0f}d val={best_w[0]:.5f} -> models/cand_w2025_sota_draft_gnn_transformer.pt')
"

TOTAL_END=$(date +%s)
echo ">>> COMPLETED IN $(( (TOTAL_END - TOTAL_START) / 60 ))m ($((TOTAL_END - TOTAL_START))s)"
