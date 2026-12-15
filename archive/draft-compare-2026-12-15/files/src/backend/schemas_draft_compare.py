"""Request and response models of the two-pick comparison (POST /draft/compare)."""

from typing import Literal

from pydantic import BaseModel, Field, model_validator

from src.backend.schemas import DraftStateRequest
from src.backend.schemas_common import FinitePct, HeroStr, LaneKey, _canon_hero_key


class DraftCompareRequest(DraftStateRequest):
    """The board as sent to /predict, plus the two picks to compare."""

    mode: Literal["pick"] = Field(default="pick", description="Only pick turns can be compared")
    candidate_a: HeroStr = Field(description="First candidate pick of the acting team")
    candidate_b: HeroStr = Field(description="Second candidate pick of the acting team")
    opponent_override_picks: list[HeroStr] = Field(
        default_factory=list,
        max_length=2,
        description="The opponent's next picks, in order, in place of the predicted ones",
    )

    @model_validator(mode="after")
    def validate_candidates(self) -> "DraftCompareRequest":
        named = [self.candidate_a, self.candidate_b, *self.opponent_override_picks]
        keys = [_canon_hero_key(name) for name in named]
        if not all(keys):
            raise ValueError("Empty hero name in the comparison")
        if len(set(keys)) != len(keys):
            raise ValueError("The candidates and the opponent's picks must be different heroes")
        return self


class DraftCompareStep(BaseModel):
    """One simulated action after the candidate is locked."""

    step_idx: int = Field(ge=0, le=17, description="Index in the 18-step tournament order")
    side: Literal["blue", "red"]
    role: Literal["partner", "response", "ban", "follow_up", "reply"] = Field(
        description="partner: acting team's pick before the opponent's turn; response: the opponent's next pick turn; "
        "ban: predicted ban; follow_up: later opponent pick before the reply; reply: acting team's next pick turn",
    )
    hero_name: str
    lane: LaneKey | None = Field(default=None, description="Lane of a pick; null for bans and lane clashes")


class DraftCompareLine(BaseModel):
    win_rate_pct: FinitePct = Field(description="Acting team's win estimate after the opponent's response")
    steps: list[DraftCompareStep]


class DraftComparePoolLeft(BaseModel):
    """Hero Pool of the candidate's lane that the acting team can still use in the next game of the series."""

    count: int = Field(ge=0)
    heroes: list[str] = Field(max_length=6, description="First heroes of that list, in Hero Pool order")


class DraftCompareBranch(BaseModel):
    hero_name: str
    lane: LaneKey | None = Field(description="Lane the candidate fills; null when its lanes are already taken")
    open_lanes: list[LaneKey] = Field(description="Lanes still open after the candidate is locked")
    likely: DraftCompareLine = Field(description="The most likely response")
    threat: DraftCompareLine | None = Field(
        description="The worst response searched; null when the likely one is the worst or no response is left",
    )
    other_candidate: Literal["kept", "taken", "at_risk", "open"] = Field(
        description="The other candidate in this branch: picked by the acting team, taken in the likely response, "
        "taken in the worst response, or left alone",
    )
    countered_by: list[str] = Field(max_length=2, description="Opponent's simulated picks that counter the candidate")
    pool_left: DraftComparePoolLeft | None = None


class DraftCompareResponse(BaseModel):
    side: Literal["blue", "red"]
    candidate_a: DraftCompareBranch
    candidate_b: DraftCompareBranch
    verdict: Literal["a", "b", "even"]
    likely_delta_pct: float = Field(allow_inf_nan=False, description="A minus B after the likely responses")
    threat_delta_pct: float = Field(allow_inf_nan=False, description="A minus B after the worst responses")
    opponent_slots: int = Field(ge=0, le=2, description="How many opponent picks the request may override")
