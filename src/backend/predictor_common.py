"""Lane labels, flex-lane thresholds and TeamDraft shared by RoVDraftPredictor and its mixins."""

from typing import NamedTuple

LANE_LABELS = [
    "DS_Lane (ออฟเลน)",
    "Jungle (ป่า)",
    "Mid (เมจ)",
    "Dragon_Lane (แครี่)",
    "Roam (โรมมิ่ง)",
]
LANE_KEYS = [label.split(" ")[0] for label in LANE_LABELS]
_LANE_INDEX = {key: idx for idx, key in enumerate(LANE_KEYS)}
ALL_LANE_KEYS = frozenset(LANE_KEYS)
FLEX_MIN_LANE_PROB = 0.04
STANDARD_FLEX_LANE_PROB = 0.015
EMERGING_FLEX_LANE_PROB = 0.012
EMERGING_FLEX_MIN_WEIGHTED_PICKS = 9.0
EMERGING_FLEX_WEIGHT = 0.50
STANDARD_FLEX_MIN_PROB = 0.025
EMERGING_FLEX_MIN_PROB = 0.015


class TeamDraft(NamedTuple):
    """One team's view of the board (canonical hero names)."""

    side: str
    picks: list[str]
    opp_picks: list[str]
    bans: list[str]
    opp_bans: list[str]
