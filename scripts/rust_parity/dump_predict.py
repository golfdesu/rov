"""Record /predict requests and full Python responses for the Rust predictor parity test.

    python scripts/rust_parity/dump_predict.py

Writes tests/fixtures/rust_parity/predict_cases.json: the 36 golden boards plus variants that exercise
Global Bans, series winners, manual pick lanes, Hero Pool modes, wide top_k and complete boards.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend.predictor import RoVDraftPredictor
from tests.golden_scenarios import golden_requests

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "predict_cases.json"


def variants(name: str, req):
    yield name, req
    board = {*req.ally_picks, *req.enemy_picks, *req.ally_bans, *req.enemy_bans}
    free = [h for h in ("Airi", "Lauriel", "Tulen", "Valhein", "Grakk", "Yena", "Liliana", "Thane") if h not in board]
    yield (
        f"{name}_gb",
        req.model_copy(update={"global_bans": free[:2], "blue_global_bans": free[2:3], "red_global_bans": free[3:4]}),
    )
    yield f"{name}_series", req.model_copy(update={"series_winning_heroes": free[4:6], "league": "RPL"})
    yield f"{name}_top30", req.model_copy(update={"top_k": 30, "league": "AOG"})
    pool = free[:6]
    yield f"{name}_pool_low", req.model_copy(update={"ally_pool": pool, "enemy_pool": pool[:3]})
    yield f"{name}_pool_high", req.model_copy(update={"pool_mode": "high", "ally_pool": pool, "enemy_pool": pool[:3]})
    yield (
        f"{name}_pool_lanes",
        req.model_copy(update={"pool_mode": "low", "ally_pool_lanes": {"Mid": pool[:2], "Roam": pool[2:4]}}),
    )
    if req.ally_picks:
        yield f"{name}_lanes", req.model_copy(update={"ally_pick_lanes": {req.ally_picks[0]: "Roam"}})


def main() -> None:
    predictor = RoVDraftPredictor()
    cases = []
    for name, req in golden_requests():
        for case_name, case_req in variants(name, req):
            resp = predictor._predict_uncached(case_req)
            cases.append({"name": case_name, "request": case_req.model_dump(), "response": resp.model_dump()})
    OUT.write_text(json.dumps(cases, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(cases)} cases to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
