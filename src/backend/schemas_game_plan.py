"""Game plan, lane estimate and coach brief models."""

from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
)

from src.backend.schemas_admin import (  # noqa: F401
    AdminAnalyticsResponse,
    AdminFeedbackItemSchema,
    AdminFeedbackResponse,
    AdminGrowthResponse,
    AdminGuestClientSchema,
    AdminInboxMessageSchema,
    AdminStatsResponse,
    AdminUserActivitySchema,
    AdminUsersResponse,
    DailyVisitRequest,
    DailyVisitResponse,
    FeedbackSubmitRequest,
    FeedbackSubmitResponse,
    HistoryEvent,
    HistoryEventGame,
    HistoryEventsResponse,
    InboxBody,
    InboxCategory,
    InboxMessageCreate,
    InboxMessageSchema,
    InboxReadRequest,
    InboxResponse,
    InboxTitle,
    PageVisitRequest,
    PricingSurveyRequest,
    PricingSurveyResponse,
    TelemetryEventRequest,
    TelemetryEventResponse,
    TelemetryMetricKey,
    TrackedPage,
)
from src.backend.schemas_combat import (  # noqa: F401
    CombatBuildRequest,
    CombatBuildsSyncSchema,
    CombatCatalogResponse,
    CombatDuelRequest,
    CombatDuelResponse,
    CombatRuneRecommendationResponse,
    CombatStatsRequest,
    CombatStatsResponse,
)
from src.backend.schemas_common import (  # noqa: F401
    _SCHEMA_HERO_ALIASES,
    MAX_EPOCH_MS,
    SQLITE_MAX_INT,
    FinitePct,
    HeroStr,
    LaneKey,
    PickLaneAssignments,
    ShortStr,
    _canon_hero_key,
    _validate_pick_lane_keys,
)
from src.backend.schemas_history import (  # noqa: F401
    ArchivedDraftGameSchema,
    DeletedGame,
    DraftGroupId,
    DraftHistoryItemSchema,
    DraftHistoryNameTarget,
    DraftSeriesAnchor,
    DraftSessionSaveRequest,
    DraftSessionStateSchema,
    GlobalBanListsSchema,
    GlobalBanStateSchema,
    HistoryDisplayName,
    PracticeHistoryEntrySchema,
    PracticeHistorySyncSchema,
    RecordedDraftGameSchema,
    RestoreGamesRequest,
    RestoreGamesResponse,
    TournamentRefSchema,
)

DraftSide = Literal["blue", "red"]

GamePlanPhase = Literal["early", "mid", "late"]

GamePlanArchetype = Literal["wombo_combo", "dive_mobility", "poke_siege", "hyper_sustain", "balanced"]


class GamePlanRequest(BaseModel):
    blue_picks: list[HeroStr] = Field(min_length=5, max_length=5)
    red_picks: list[HeroStr] = Field(min_length=5, max_length=5)
    blue_bans: list[HeroStr] = Field(default_factory=list, max_length=4)
    red_bans: list[HeroStr] = Field(default_factory=list, max_length=4)
    pick_lanes: PickLaneAssignments = Field(default_factory=dict)
    perspective: DraftSide = "blue"
    lang: Literal["th", "en"] = "th"


class GameLanesItem(BaseModel):
    blue_picks: list[ShortStr] = Field(default_factory=list, max_length=5)
    red_picks: list[ShortStr] = Field(default_factory=list, max_length=5)
    pick_lanes: PickLaneAssignments = Field(default_factory=dict)


class GameLanesRequest(BaseModel):
    games: list[GameLanesItem] = Field(min_length=1, max_length=200)


class GameLanesResponse(BaseModel):
    lanes: list[dict[str, LaneKey]] = Field(description="Lane per pick for each game, in request order")


class GamePlanTempo(BaseModel):
    phase: GamePlanPhase
    advantage: Literal["ally", "enemy", "even"]


class GamePlanCombo(BaseModel):
    heroes: tuple[str, str]
    kind: Literal["chain_control", "follow_up", "protect_carry", "coordinate"]
    note: str | None = None


class GamePlanLane(BaseModel):
    lane: LaneKey
    ally: str | None
    enemy: str | None
    edge: Literal["strong", "weak", "even", "unassigned"]


class GamePlanAlert(BaseModel):
    kind: Literal["anti_heal", "cleanse", "suppress", "physical_defense", "magic_defense"]
    heroes: list[str] = Field(default_factory=list)


GamePlanMacroKind = Literal["mid_prio", "river_control", "jungle_invade", "first_objective"]

GamePlanLateMacroKind = Literal["split_push", "objective_setup", "global_pressure"]

GamePlanMacroStatus = Literal["advantage", "caution", "even"]


class GamePlanMacroCall(BaseModel):
    kind: GamePlanMacroKind
    status: GamePlanMacroStatus
    headline: str
    detail: str
    heroes: list[str]


class GamePlanLateMacroCall(BaseModel):
    kind: GamePlanLateMacroKind
    status: GamePlanMacroStatus
    headline: str
    detail: str
    heroes: list[str] = Field(default_factory=list)


class GamePlanResponse(BaseModel):
    perspective: DraftSide
    tempo: list[GamePlanTempo]
    timing_advice: str
    ally_archetype: GamePlanArchetype
    enemy_archetype: GamePlanArchetype
    teamfight_plan: str
    combos: list[GamePlanCombo]
    lanes: list[GamePlanLane]
    alerts: list[GamePlanAlert]
    early_macro: list[GamePlanMacroCall] = Field(default_factory=list)
    mid_late_macro: list[GamePlanLateMacroCall] = Field(default_factory=list)


class CoachBriefQuota(BaseModel):
    daily_limit: int
    remaining_today: int
    reset_at: int


class GamePlanViewResponse(GamePlanResponse):
    coach_brief: CoachBriefQuota | None = None


COACH_BRIEF_HEADLINE_MAX = 160

COACH_BRIEF_FIELD_MAX = 500

CoachBriefDraftText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]

CoachBriefText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=COACH_BRIEF_FIELD_MAX)
]


class CoachBriefDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    headline: CoachBriefDraftText
    win_condition: CoachBriefDraftText
    early_game: CoachBriefDraftText
    mid_late_game: CoachBriefDraftText
    teamfight_plan: CoachBriefDraftText
    counter_items: CoachBriefDraftText


class CoachBrief(CoachBriefDraft):
    headline: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=COACH_BRIEF_HEADLINE_MAX)
    ]
    win_condition: CoachBriefText
    early_game: CoachBriefText
    mid_late_game: CoachBriefText
    teamfight_plan: CoachBriefText
    counter_items: CoachBriefText


class CoachBriefResponse(CoachBriefQuota):
    brief: CoachBrief
    cached: bool
