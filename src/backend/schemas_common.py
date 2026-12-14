"""Field types shared by the request and response models: hero names, bounded numbers and lane assignments."""

import re
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    Field,
)

HeroStr = Annotated[str, Field(min_length=1, max_length=64)]

ShortStr = Annotated[str, Field(max_length=64)]

FinitePct = Annotated[float, Field(allow_inf_nan=False, ge=0.0, le=100.0)]

MAX_EPOCH_MS = 32_503_680_000_000  # 3000-01-01T00:00:00Z in epoch milliseconds

SQLITE_MAX_INT = (1 << 63) - 1

LaneKey = Literal["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"]


def _validate_pick_lane_keys(value: dict[str, LaneKey]) -> dict[str, LaneKey]:
    if any(not hero.strip() for hero in value):
        raise ValueError("Empty hero name in pickLanes")
    return value


PickLaneAssignments = Annotated[dict[HeroStr, LaneKey], Field(max_length=10), AfterValidator(_validate_pick_lane_keys)]

_SCHEMA_HERO_ALIASES: dict[str, str] = {
    "riktor": "riktor",
    "richter": "riktor",
    "mortos": "mortos",
    "arthur": "mortos",
    "celica": "celica",
    "brunhilda": "celica",
    "diaochan": "diaochan",
    "batman": "kaine",
    "joker": "stuart",
    "thejoker": "stuart",
    "payna": "helen",
    "peura": "helen",
    "kilgrooth": "kilgroth",
    "flowborn": "flowbornmarksman",
    "flowbornmm": "flowbornmarksman",
    "flowbornarcher": "flowbornmarksman",
    "doria": "dolia",
    "jinna": "jinnar",
    "illumia": "ilumia",
    "wiro": "wiro",
    "wirosableng": "wiro",
    "mingshiyin": "ming",
    "sikongzhen": "boltbaron",
}


def _canon_hero_key(name: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]", "", name.strip().lower())
    return _SCHEMA_HERO_ALIASES.get(cleaned, cleaned)
