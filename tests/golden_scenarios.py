"""Draft states replayed from real pro games, used to pin predictor output across refactors."""

import json
from pathlib import Path

MATCHES_PATH = Path(__file__).resolve().parents[1] / "data" / "matches_draft_full.json"

# (step_idx, phase, action, side) of the 18 tournament draft steps
_STEPS = [
    (1, "ban", "blue"), (1, "ban", "red"), (1, "ban", "blue"), (1, "ban", "red"),
    (1, "pick", "blue"), (1, "pick", "red"), (1, "pick", "red"), (1, "pick", "blue"),
    (1, "pick", "blue"), (1, "pick", "red"),
    (2, "ban", "red"), (2, "ban", "blue"), (2, "ban", "red"), (2, "ban", "blue"),
    (2, "pick", "red"), (2, "pick", "blue"), (2, "pick", "blue"), (2, "pick", "red"),
]  # fmt: skip

GAME_INDICES = (0, 1000, 2500, 4100)
STEP_INDICES = (0, 3, 4, 6, 9, 10, 13, 15, 17)


def golden_payloads() -> list[tuple[str, dict]]:
    """Replays a few real games to several draft steps, as `/predict` request bodies."""
    matches = json.loads(MATCHES_PATH.read_text(encoding="utf-8"))
    out: list[tuple[str, dict]] = []
    for g in GAME_INDICES:
        m = matches[g]
        for step in STEP_INDICES:
            done = {("blue", "pick"): 0, ("red", "pick"): 0, ("blue", "ban"): 0, ("red", "ban"): 0}
            for _phase, action, side in _STEPS[:step]:
                done[(side, action)] += 1
            phase, action, side = _STEPS[step]
            other = "red" if side == "blue" else "blue"
            req = {
                "mode": action,
                "side": side,
                "phase": phase,
                "ally_picks": m[f"{side}_picks"][: done[(side, "pick")]],
                "enemy_picks": m[f"{other}_picks"][: done[(other, "pick")]],
                "ally_bans": m[f"{side}_bans"][: done[(side, "ban")]],
                "enemy_bans": m[f"{other}_bans"][: done[(other, "ban")]],
                "top_k": 20,
            }
            out.append((f"g{g}_s{step}", req))
    return out


def golden_requests() -> list:
    """The same states as Python `DraftStateRequest` objects (for the Python predictor and its dump scripts)."""
    from src.backend.schemas import DraftStateRequest

    return [(name, DraftStateRequest(**payload)) for name, payload in golden_payloads()]
