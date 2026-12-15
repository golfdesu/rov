"""Record model inputs and outputs from the Python predictor on the golden boards for the Rust parity tests.

    python scripts/rust_parity/dump_model_io.py

Writes tests/fixtures/rust_parity/model_io.json: for every encode_batch call made while predicting the 36 golden
boards, the first rows' ModelInput fields, encoded token arrays and the post-processed model outputs.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import numpy as np

import src.backend.predictor as predictor_mod
import src.backend.predictor_forecast as forecast_mod
from src.backend.search import draft_mcts
from tests.golden_scenarios import golden_requests

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "model_io.json"
ROWS_PER_BATCH = 3


def main() -> None:
    records: list[dict] = []
    pending: list[list] = []
    real_encode, real_run = draft_mcts.encode_batch, draft_mcts.run_model

    def encode(inputs, num_heroes, dual_global_ban=False):
        pending.append(list(inputs)[:ROWS_PER_BATCH])
        return real_encode(inputs, num_heroes, dual_global_ban)

    def run(model, arrays, device=None):
        probs, win = real_run(model, arrays, device)
        inputs = pending.pop()
        for row, inp in enumerate(inputs):
            records.append(
                {
                    "input": {
                        "ally_picks": list(map(int, inp.ally_picks)),
                        "enemy_picks": list(map(int, inp.enemy_picks)),
                        "ally_bans": list(map(int, inp.ally_bans)),
                        "enemy_bans": list(map(int, inp.enemy_bans)),
                        "global_bans": list(map(int, inp.global_bans)),
                        "meta": [float(x) for x in inp.meta],
                        "act_type": int(inp.act_type),
                        "phase": int(inp.phase),
                        "ally_global_bans": list(map(int, inp.ally_global_bans)),
                        "enemy_global_bans": list(map(int, inp.enemy_global_bans)),
                    },
                    "dual_global_ban": len(arrays) == 14,
                    "tok_heroes": arrays[5][row].tolist(),
                    "tok_types": arrays[6][row].tolist(),
                    "tok_steps": arrays[7][row].tolist(),
                    "probs": [float(x) for x in np.asarray(probs[row], dtype=np.float32)],
                    "win": [float(x) for x in np.asarray(win[row], dtype=np.float32)],
                }
            )
        return probs, win

    for mod in (predictor_mod, forecast_mod):
        mod.encode_batch, mod.run_model = encode, run
    predictor = predictor_mod.RoVDraftPredictor()
    for _name, req in golden_requests():
        predictor._predict_uncached(req)
    OUT.write_text(json.dumps(records, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(records)} rows to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
