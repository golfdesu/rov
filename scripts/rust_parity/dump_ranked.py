"""Record Ranked Assistant answers from the Python backend for the Rust parity test.

    python scripts/rust_parity/dump_ranked.py

Writes tests/fixtures/rust_parity/ranked_cases.json: random boards (enemy/ally picks with and without lanes,
hidden heroes, comfort pools in every mode) plus the response the scorer returns, bypassing the LRU cache.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend.predictor import LANE_KEYS, RoVDraftPredictor
from src.backend.schemas import RankedPredictRequest

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "ranked_cases.json"


def random_request(rng: random.Random, heroes: list[str]) -> dict:
    picked = rng.sample(heroes, 12)
    enemy = picked[: rng.randint(0, 5)]
    ally = picked[5 : 5 + rng.randint(0, 4)]
    lanes = list(LANE_KEYS)

    def lane_map(team: list[str]) -> dict[str, str]:
        if not team or rng.random() < 0.4:
            return {}
        chosen = rng.sample(team, rng.randint(1, len(team)))
        slots = rng.sample(lanes, len(chosen))
        return dict(zip(chosen, slots, strict=True))

    rest = [h for h in heroes if h not in picked]
    return {
        "position": rng.choice(lanes),
        "enemy_picks": enemy,
        "enemy_pick_lanes": lane_map(enemy),
        "ally_picks": ally,
        "ally_pick_lanes": lane_map(ally),
        "excluded_heroes": rng.sample(rest, rng.choice([0, 0, 2, 6])),
        "pool_heroes": rng.sample(rest, rng.choice([0, 3, 8])),
        "pool_mode": rng.choice(["off", "boost", "only"]),
        "top_k": rng.randint(3, 12),
    }


def main() -> None:
    predictor = RoVDraftPredictor()
    scorer = predictor._ranked_scorer
    rng = random.Random(20261215)
    heroes = list(predictor.hero_names)
    cases = []
    for _ in range(240):
        body = random_request(rng, heroes)
        try:
            response = scorer.predict(RankedPredictRequest(**body)).model_dump(mode="json")
        except ValueError as exc:
            response = {"error": str(exc)}
        cases.append({"request": body, "response": response})
    OUT.write_text(json.dumps(cases, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(cases)} cases to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
