"""Owner dashboard, telemetry, survey, feedback and inbox models."""

from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StringConstraints,
    field_validator,
    model_validator,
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


class AdminStatsResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    generated_at_th: str
    users: dict[str, Any]
    survey: dict[str, Any]
    feedback: dict[str, Any] | None = None
    billing: dict[str, Any] | None = None
    cloudflare: dict[str, Any] | None = None
    retention: dict[str, Any] | None = None


class AdminUserActivitySchema(BaseModel):
    id: int
    username: str
    display_name: str
    email: str | None = None
    auth_provider: str = "password"
    created_at_th: str
    active_days: int = 0
    first_visit: str | None = None
    last_visit: str | None = None
    saved_series_games: int = 0
    draft_step_index: int = 0
    last_draft_save_th: str | None = None
    practice_games: int = 0
    practice_weekly_used: int = 0
    rank_games: int = 0
    last_practice_save_th: str | None = None
    predict_calls: int = 0
    draft_save_calls: int = 0
    active_sessions: int = 0
    survey_choice: Literal["willing", "not_willing"] | None = None
    pass_tier: str | None = None
    pass_source: Literal["paid", "promo_free", "team_member", "manual"] | None = None
    pass_expires_at_th: str | None = None
    pass_days_left: int | None = None
    pass_team_owner: str | None = None


class AdminGuestClientSchema(BaseModel):
    client_id: str
    active_days: int = 0
    first_visit: str | None = None
    last_visit: str | None = None
    predict_calls: int = 0
    device_type: str | None = None


class AdminUsersResponse(BaseModel):
    generated_at_th: str
    total_users: int
    users: list[AdminUserActivitySchema]
    top_guest_clients: list[AdminGuestClientSchema]


TelemetryMetricKey = Literal[
    "draft_completed_18",
    "practice_completed_18",
    "ai_adopt_top1",
    "ai_adopt_top2_5",
    "ai_adopt_top6_10",
    "ai_adopt_offmeta",
    "league_GLOBAL",
    "league_RPL",
    "league_GCS",
    "league_AOG",
    "league_INTL",
    "mode_bo1",
    "mode_bo3",
    "mode_bo5",
    "mode_bo7",
    "feat_timer_start",
    "feat_pick_lane",
    "feat_replace_hero",
    "feat_practice_hints_off",
    "tab_practice",
    "tab_rank",
    "rank_hide_hero",
    "rank_game_started",
    "tab_analytics",
    "tab_plans",
    "tab_profile",
    "feat_scouting_pdf",
    "feat_hero_pools",
    "feat_global_ban",
    "feat_practice_history",
    "feat_practice_review",
    "draft_started",
    "practice_started",
    "auth_skip_guest",
]


class TelemetryEventRequest(BaseModel):
    events: dict[TelemetryMetricKey, int] = Field(default_factory=dict, max_length=20)
    client_id: str | None = Field(default=None, min_length=8, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")

    @field_validator("events")
    @classmethod
    def validate_event_counts(cls, value: dict[TelemetryMetricKey, int]) -> dict[TelemetryMetricKey, int]:
        for k, v in value.items():
            if v < 1 or v > 50:
                raise ValueError(f"Invalid event increment for {k}")
        return value


class TelemetryEventResponse(BaseModel):
    recorded: bool


class AdminAnalyticsResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    generated_at_th: str
    markov_retention: dict[str, Any]
    kaplan_meier_survival: dict[str, Any] = Field(default_factory=dict)
    btyd_alive: dict[str, Any] = Field(default_factory=dict)
    bayesian_wtp: dict[str, Any]
    member_vs_guest_retention: dict[str, Any]
    usage_distribution: dict[str, Any]
    load_forecast: dict[str, Any]
    ai_trust: dict[str, Any]
    latency: dict[str, Any]
    guest_vs_member_predicts: dict[str, Any]
    feature_usage: dict[str, Any]
    behavioral_signals: list[dict[str, Any]] = Field(default_factory=list)
    experiment_guardrails: dict[str, Any] = Field(default_factory=dict)
    user_btyd_scores: dict[str, dict[str, Any]] = Field(default_factory=dict)


class AdminGrowthResponse(BaseModel):
    """Owner growth report: daily trend, member funnel, expired-promo win-back list and Ranked usage."""

    generated_at_th: str
    trend: list[dict[str, Any]]
    funnel: dict[str, Any]
    promo_expired: dict[str, Any]
    ranked: dict[str, Any]
    pages_7d: dict[str, Any] = Field(default_factory=dict)


class HistoryEventGame(BaseModel):
    id: str
    label: str
    fields: list[str] = Field(default_factory=list)


class HistoryEvent(BaseModel):
    id: int
    created_at: str
    username: str
    actor: str | None = None
    scope: Literal["personal", "team"]
    action: str
    cause: str
    game_count: int
    games_before: int | None = None
    games_after: int | None = None
    games: list[HistoryEventGame]
    client_build: str | None = None
    device: str | None = None


class HistoryEventsResponse(BaseModel):
    """Owner view of saved-game changes; ``unknown_7d`` counts losses no button explains."""

    items: list[HistoryEvent]
    unknown_7d: int


class DailyVisitRequest(BaseModel):
    client_id: str = Field(..., min_length=8, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    device_type: Literal["mobile", "desktop"] | None = None


class DailyVisitResponse(BaseModel):
    recorded: bool
    visit_date: str


TrackedPage = Literal["draft", "practice", "rank", "tier", "analytics", "plans", "profile"]


class PageVisitRequest(BaseModel):
    client_id: str = Field(..., min_length=8, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    page: TrackedPage


class PricingSurveyRequest(BaseModel):
    choice: Literal["willing", "not_willing"]
    client_id: str | None = Field(default=None, min_length=8, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")


class PricingSurveyResponse(BaseModel):
    recorded: bool
    choice: Literal["willing", "not_willing"]


class FeedbackSubmitRequest(BaseModel):
    message: str = Field(..., min_length=2, max_length=1500)
    client_id: str | None = Field(default=None, min_length=8, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    page_context: str | None = Field(default=None, max_length=32, pattern=r"^[a-zA-Z0-9_-]+$")

    @field_validator("message")
    @classmethod
    def validate_message(cls, value: str) -> str:
        clean = value.strip()
        if len(clean) < 2:
            raise ValueError("Feedback message must be at least 2 characters")
        if len(clean) > 1500:
            raise ValueError("Feedback message must not exceed 1500 characters")
        return clean


class FeedbackSubmitResponse(BaseModel):
    recorded: bool
    id: int
    created_at_th: str


class AdminFeedbackItemSchema(BaseModel):
    id: int
    message: str
    is_guest: bool
    username: str | None = None
    display_name: str | None = None
    email: str | None = None
    client_id: str | None = None
    page_context: str | None = None
    created_at_th: str
    user_id: int | None = None
    reply_count: int = 0
    last_replied_at: str | None = None


class AdminFeedbackResponse(BaseModel):
    generated_at_th: str
    total: int
    today: int
    member_total: int
    guest_total: int
    items: list[AdminFeedbackItemSchema]


InboxCategory = Literal["update", "direct", "billing", "promo"]

InboxTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]

InboxBody = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class InboxMessageCreate(BaseModel):
    target_user_id: int | None = Field(default=None, gt=0, le=2**63 - 1)
    target_username: str | None = Field(default=None, max_length=33, pattern=r"^@?[a-zA-Z0-9_.-]{3,32}$")
    reply_to_feedback_id: int | None = Field(default=None, gt=0, le=2**63 - 1)
    category: InboxCategory = "update"
    title: InboxTitle
    body: InboxBody

    @model_validator(mode="after")
    def validate_target(self) -> "InboxMessageCreate":
        if self.target_user_id is not None and self.target_username is not None:
            raise ValueError("Specify a single recipient")
        has_target = self.target_user_id is not None or self.target_username is not None
        if not has_target and (self.category == "direct" or self.reply_to_feedback_id is not None):
            raise ValueError("A direct message or reply requires a recipient")
        return self


class InboxMessageSchema(BaseModel):
    id: int
    category: InboxCategory
    title: str
    body: str
    title_th: str | None = None
    body_th: str | None = None
    created_at: str
    reply_to_feedback_id: int | None = None
    quoted_feedback: str | None = None
    is_read: bool = False
    is_broadcast: bool = False


class AdminInboxMessageSchema(BaseModel):
    id: int
    target_user_id: int | None
    target_username: str | None
    reply_to_feedback_id: int | None
    category: InboxCategory
    title: str
    body: str
    created_at: str


class InboxResponse(BaseModel):
    messages: list[InboxMessageSchema]
    unread_count: int


class InboxReadRequest(BaseModel):
    message_ids: list[Annotated[StrictInt, Field(gt=0, le=2**63 - 1)]] | None = Field(default=None, max_length=30)
