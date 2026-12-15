"""Record game plans and saved-game lanes from the Python backend for the Rust parity test.

    python scripts/rust_parity/dump_game_plan.py

Writes tests/fixtures/rust_parity/game_plan_cases.json: random finished drafts (partial or full lane
assignments, both perspectives and languages, Eland'orr forced into Dragon Lane in some), a few invalid
drafts (recorded as {"error": true}), and /draft/lanes inputs with empty, unknown and legacy names.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend.config import config
from src.backend.game_plan import build_game_plan
from src.backend.predictor import LANE_KEYS, RoVDraftPredictor
from src.backend.schemas import GamePlanRequest

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "game_plan_cases.json"


def lane_map(rng: random.Random, team: list[str]) -> dict[str, str]:
    mode = rng.random()
    if mode < 0.3:
        return {}
    chosen = team if mode > 0.7 else rng.sample(team, rng.randint(1, 4))
    return dict(zip(chosen, rng.sample(list(LANE_KEYS), len(chosen)), strict=True))


def plan_request(rng: random.Random, heroes: list[str], force_elandorr: bool) -> dict:
    picked = rng.sample([h for h in heroes if h != "Eland'orr"], 10)
    if force_elandorr:
        picked[rng.randrange(10)] = "Eland'orr"
    blue, red = picked[:5], picked[5:]
    lanes = lane_map(rng, blue) | lane_map(rng, red)
    if force_elandorr:
        hero = "Eland'orr"
        lanes = {h: lane for h, lane in lanes.items() if lane != "Dragon_Lane" or h == hero}
        team = blue if hero in blue else red
        for h in team:
            if lanes.get(h) == "Dragon_Lane":
                lanes.pop(h)
        lanes[hero] = "Dragon_Lane"
    rest = [h for h in heroes if h not in picked]
    bans = rng.sample(rest, 8)
    return {
        "blue_picks": blue,
        "red_picks": red,
        "blue_bans": bans[: rng.randint(0, 4)],
        "red_bans": bans[4 : 4 + rng.randint(0, 4)],
        "pick_lanes": lanes,
        "perspective": rng.choice(["blue", "red"]),
        "lang": rng.choice(["th", "en"]),
    }


def main() -> None:
    predictor = RoVDraftPredictor()
    rng = random.Random(1215)
    heroes = list(predictor.hero_names)
    plans = []
    for i in range(260):
        body = plan_request(rng, heroes, force_elandorr=i % 5 == 0)
        if i % 37 == 0:
            body["red_picks"][0] = body["blue_picks"][0]
        try:
            req = GamePlanRequest(**body)
            out = build_game_plan(req, predictor, config.paths.heroes_json_path, config.paths.hero_skills_json_path)
            response = out.model_dump(mode="json")
        except (KeyError, ValueError):
            response = {"error": True}
        plans.append({"request": body, "response": response})

    lanes = []
    for _ in range(80):
        picks = rng.sample(heroes, 5)
        if rng.random() < 0.3:
            picks[rng.randrange(5)] = rng.choice(["", "NotAHero", "Arthur", "richter", "  airi "])
        explicit = lane_map(rng, picks)
        lanes.append({"picks": picks, "pick_lanes": explicit, "response": predictor.saved_game_lanes(picks, explicit)})
    OUT.write_text(
        json.dumps({"plans": plans, "lanes": lanes}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    print(f"wrote {len(plans)} plans, {len(lanes)} lane cases to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
