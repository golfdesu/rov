"""Request and response models: draft, ranked and auth here; other areas are re-exported from schemas_*.py."""

from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StringConstraints,
    model_validator,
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
from src.backend.schemas_game_plan import (  # noqa: F401
    COACH_BRIEF_FIELD_MAX,
    COACH_BRIEF_HEADLINE_MAX,
    CoachBrief,
    CoachBriefDraft,
    CoachBriefDraftText,
    CoachBriefQuota,
    CoachBriefResponse,
    CoachBriefText,
    DraftSide,
    GameLanesItem,
    GameLanesRequest,
    GameLanesResponse,
    GamePlanAlert,
    GamePlanArchetype,
    GamePlanCombo,
    GamePlanLane,
    GamePlanLateMacroCall,
    GamePlanLateMacroKind,
    GamePlanMacroCall,
    GamePlanMacroKind,
    GamePlanMacroStatus,
    GamePlanPhase,
    GamePlanRequest,
    GamePlanResponse,
    GamePlanTempo,
    GamePlanViewResponse,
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


class RankedPredictRequest(BaseModel):
    position: LaneKey
    enemy_picks: list[HeroStr] = Field(default_factory=list, max_length=5)
    enemy_pick_lanes: dict[HeroStr, LaneKey] = Field(default_factory=dict, max_length=5)
    ally_picks: list[HeroStr] = Field(default_factory=list, max_length=4)
    ally_pick_lanes: dict[HeroStr, LaneKey] = Field(default_factory=dict, max_length=4)
    excluded_heroes: list[HeroStr] = Field(default_factory=list, max_length=40)
    pool_heroes: list[HeroStr] = Field(default_factory=list, max_length=60)
    pool_mode: Literal["off", "boost", "only"] = "boost"
    top_k: StrictInt = Field(default=6, ge=3, le=12)

    @model_validator(mode="after")
    def validate_hero_lists(self):
        for heroes in (self.enemy_picks, self.ally_picks, self.excluded_heroes, self.pool_heroes):
            keys = {_canon_hero_key(name) for name in heroes}
            if "" in keys or len(keys) != len(heroes):
                raise ValueError("Each Ranked hero list must contain distinct, non-empty names")
        enemy_keys = set(map(_canon_hero_key, self.enemy_picks))
        ally_keys = set(map(_canon_hero_key, self.ally_picks))
        if enemy_keys & ally_keys:
            raise ValueError("A hero cannot be picked by both teams")
        for label, team_keys, lane_map in (
            ("Enemy", enemy_keys, self.enemy_pick_lanes),
            ("Ally", ally_keys, self.ally_pick_lanes),
        ):
            lane_heroes = set(map(_canon_hero_key, lane_map))
            if len(lane_heroes) != len(lane_map) or not lane_heroes <= team_keys:
                raise ValueError(f"{label} lane assignments must refer to distinct picked heroes")
            if len(set(lane_map.values())) != len(lane_map):
                raise ValueError(f"Each {label.lower()} lane can hold only one hero")
        return self


RankedReason = Literal[
    "safe_first",
    "comfort_pool",
    "counter_enemy",
    "survives_lane",
    "anti_phys_burst",
    "anti_cc",
    "combo_ally",
    "comp_magic",
    "comp_physical",
    "comp_frontline",
    "anti_threat",
    "fits_position",
]
RankedStageVerdict = Literal["advantage", "even", "disadvantage"]


class RankedCounterItem(BaseModel):
    item_name: str
    against_hero: str
    reason: str


class RankedPowerCurve(BaseModel):
    lv4: RankedStageVerdict
    lv10: RankedStageVerdict
    lv15: RankedStageVerdict
    focus_opponent: str | None = None


class RankedEnemyMatchup(BaseModel):
    """Pro 1v1 Lv.4/10/15 verdicts against one enemy on the board, selectable in the UI."""

    opponent: str
    lv4: RankedStageVerdict
    lv10: RankedStageVerdict
    lv15: RankedStageVerdict
    same_lane: bool = False
    counter_item: RankedCounterItem | None = None


class RankedRecommendation(BaseModel):
    rank: int
    hero_name: str
    score: FinitePct
    early_safety_pct: FinitePct
    matchup_delta_pct: float = Field(allow_inf_nan=False)
    synergy_delta_pct: float = Field(allow_inf_nan=False)
    in_pool: bool
    is_flex_pick: bool
    reason_code: RankedReason
    reason_heroes: list[str] = Field(default_factory=list, max_length=2)
    strong_against: list[str] = Field(default_factory=list, max_length=3)
    lane_strong_against: list[str] = Field(default_factory=list, max_length=3)
    watch_out: list[str] = Field(default_factory=list, max_length=3)
    synergizes_with: list[str] = Field(default_factory=list, max_length=3)
    # True when the list names heroes already on the board; False means forward-looking
    # meta picks the other side (or our team) could still take.
    strong_against_on_board: bool = False
    watch_out_on_board: bool = False
    synergizes_with_on_board: bool = False
    power_curve: RankedPowerCurve | None = None
    counter_items: list[RankedCounterItem] = Field(default_factory=list, max_length=2)
    enemy_matchups: list[RankedEnemyMatchup] = Field(default_factory=list, max_length=5)
    # Average verdicts across every enemy on the board (only when 2+ enemies have data).
    team_power_curve: RankedPowerCurve | None = None
    has_pro_matchup_tips: bool = False


class RankedPredictResponse(BaseModel):
    position: LaneKey
    enemy_count: int
    ally_count: int
    open_enemy_lanes: list[LaneKey]
    needs_magic_damage: bool
    needs_physical_damage: bool = False
    needs_frontline: bool
    recommendations: list[RankedRecommendation]


RANKED_POOL_LANE_LIMIT = 10  # comfort picks per lane in the Ranked Helper


class RankedPoolSyncSchema(BaseModel):
    position: LaneKey = "DS_Lane"
    mode: Literal["off", "boost", "only"] = "boost"
    lanes: dict[LaneKey, Annotated[list[HeroStr], Field(max_length=RANKED_POOL_LANE_LIMIT)]] = Field(
        default_factory=dict
    )
    updated_at: StrictInt = Field(default=0, ge=0, le=MAX_EPOCH_MS)
    # Version the client last loaded; required once a pool exists (stale writes get 409).
    base_updated_at: StrictInt | None = Field(default=None, ge=0, le=MAX_EPOCH_MS)


TierColorKey = Literal["gold", "amber", "sky", "emerald", "violet", "rose", "slate"]


class CustomTierRowSchema(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    label: str = Field(default="", max_length=12)
    color: TierColorKey = "slate"
    heroes: list[HeroStr] = Field(default_factory=list, max_length=130)


class CustomTierListSchema(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    title: str = Field(default="RoV Tier List", max_length=60)
    subtitle: str = Field(default="", max_length=80)
    rows: list[CustomTierRowSchema] = Field(default_factory=list, min_length=1, max_length=12)
    updatedAt: StrictInt = Field(default=0, ge=0, le=MAX_EPOCH_MS)


class TierListsSyncSchema(BaseModel):
    lists: list[CustomTierListSchema] = Field(default_factory=list, max_length=30)
    activeId: str = Field(default="", max_length=64)
    updatedAt: StrictInt = Field(default=0, ge=0, le=MAX_EPOCH_MS)


class TierListsSaveRequest(TierListsSyncSchema):
    baseUpdatedAt: StrictInt | None = Field(default=None, ge=0, le=MAX_EPOCH_MS)


class DraftStateRequest(BaseModel):
    mode: Literal["pick", "ban"] = Field(
        default="pick",
        description="Current draft action type: 'pick' or 'ban'",
    )
    side: Literal["blue", "red"] = Field(
        default="blue",
        description="Acting team side: 'blue' or 'red'",
    )
    phase: int = Field(
        default=1,
        ge=1,
        le=2,
        description="Draft phase: 1 (first ban/pick phase) or 2 (second ban/pick phase)",
    )
    ally_picks: list[HeroStr] = Field(
        default_factory=list,
        max_length=5,
        description="Heroes already picked by the acting team (0 to 4 heroes if mode='pick', up to 5 if mode='ban')",
    )
    enemy_picks: list[HeroStr] = Field(
        default_factory=list,
        max_length=5,
        description="Heroes already picked by the opposing team (0 to 5 heroes)",
    )
    ally_bans: list[HeroStr] = Field(
        default_factory=list,
        max_length=4,
        description="Heroes already banned by the acting team (0 to 4 heroes)",
    )
    enemy_bans: list[HeroStr] = Field(
        default_factory=list,
        max_length=4,
        description="Heroes already banned by the opposing team (0 to 4 heroes)",
    )
    global_bans: list[HeroStr] = Field(
        default_factory=list,
        max_length=60,
        description="Heroes unavailable due to Global Ban Pick rule from previous games in the series",
    )
    blue_global_bans: list[HeroStr] = Field(
        default_factory=list,
        max_length=35,
        description="Heroes unavailable specifically for Blue team due to being used in previous games",
    )
    red_global_bans: list[HeroStr] = Field(
        default_factory=list,
        max_length=35,
        description="Heroes unavailable specifically for Red team due to being used in previous games",
    )
    top_k: int = Field(
        default=5,
        ge=1,
        le=60,
        description="Number of top hero recommendations to return",
    )
    use_lookahead: bool = Field(
        default=False,
        description="Whether to execute multi-step Minimax lookahead search using Value Head",
    )
    lookahead_depth: int = Field(
        default=2,
        ge=1,
        le=4,
        description="Minimax search depth (lookahead turns)",
    )
    league: Literal["RPL", "AOG", "GCS", "INTL", "APL", "AIC", "GLOBAL"] = Field(
        default="GLOBAL",
        description="Target regional pro league meta conditioning: 'RPL' (TH), 'AOG' (VN), 'GCS' (TW), 'INTL'/'APL'/'AIC' (international), or 'GLOBAL' (performance-adjusted global blend)",
    )
    series_winning_heroes: list[HeroStr] = Field(
        default_factory=list,
        max_length=35,
        description="Heroes that won previous games in the current series and remain available for steal-pick or target-ban adaptation",
    )
    ally_pick_lanes: dict[HeroStr, LaneKey] = Field(
        default_factory=dict,
        max_length=5,
        description="Optional manual lane overrides for acting team's picked heroes",
    )
    enemy_pick_lanes: dict[HeroStr, LaneKey] = Field(
        default_factory=dict,
        max_length=5,
        description="Optional manual lane overrides for opposing team's picked heroes",
    )
    ally_pool: list[HeroStr] = Field(
        default_factory=list,
        max_length=130,
        description="Optional acting team's Hero Pool for pick prioritization or strict pool filtering",
    )
    enemy_pool: list[HeroStr] = Field(
        default_factory=list,
        max_length=130,
        description="Optional opponent's Hero Pool for target-ban prioritization",
    )
    pool_only: bool = Field(
        default=False,
        description="When true with available ally_pool (pick) or enemy_pool (ban) heroes, restrict recommendations strictly to that pool",
    )
    pool_mode: Literal["off", "low", "high"] | None = Field(
        default=None,
        description="Hero Pool influence mode: 'off' (pure meta), 'low' (mixture prior boost), 'high' (strict pool filter in pick/ban modes)",
    )
    ally_pool_lanes: dict[LaneKey, Annotated[list[HeroStr], Field(max_length=130)]] = Field(
        default_factory=dict,
        description="Optional acting team's 5-lane Hero Pool mapping so flex picks match the team's assigned lanes",
    )
    enemy_pool_lanes: dict[LaneKey, Annotated[list[HeroStr], Field(max_length=130)]] = Field(
        default_factory=dict,
        description="Optional opponent's 5-lane Hero Pool mapping; only used for the lanes shown on their picks",
    )

    @model_validator(mode="after")
    def validate_no_duplicate_or_overlapping_heroes(self) -> "DraftStateRequest":
        buckets: dict[str, list[str]] = {
            "ally_picks": self.ally_picks,
            "enemy_picks": self.enemy_picks,
            "ally_bans": self.ally_bans,
            "enemy_bans": self.enemy_bans,
        }
        seen_by_field: dict[str, set[str]] = {}
        for field_name, items in buckets.items():
            seen: set[str] = set()
            for raw in items:
                key = _canon_hero_key(raw)
                if not key:
                    raise ValueError(f"Empty hero name in {field_name}")
                if key in seen:
                    raise ValueError(f"Duplicate hero '{raw}' in {field_name}")
                seen.add(key)
            seen_by_field[field_name] = seen

        for extra_name, extra_items in (
            ("global_bans", self.global_bans),
            ("blue_global_bans", self.blue_global_bans),
            ("red_global_bans", self.red_global_bans),
            ("series_winning_heroes", self.series_winning_heroes),
        ):
            extra_seen: set[str] = set()
            for raw in extra_items:
                key = _canon_hero_key(raw)
                if not key:
                    raise ValueError(f"Empty hero name in {extra_name}")
                if key in extra_seen:
                    raise ValueError(f"Duplicate hero '{raw}' in {extra_name}")
                extra_seen.add(key)

        ap, ep = seen_by_field["ally_picks"], seen_by_field["enemy_picks"]
        ab, eb = seen_by_field["ally_bans"], seen_by_field["enemy_bans"]
        if ap & ep:
            raise ValueError(f"Overlapping heroes between ally_picks and enemy_picks: {sorted(ap & ep)}")
        if ab & eb:
            raise ValueError(f"Overlapping heroes between ally_bans and enemy_bans: {sorted(ab & eb)}")
        picked = ap | ep
        banned = ab | eb
        if picked & banned:
            raise ValueError(f"Heroes cannot be both picked and banned: {sorted(picked & banned)}")
        return self


class HeroRecommendation(BaseModel):
    rank: int
    hero_name: str
    probability_pct: float
    predicted_win_rate_pct: float
    lookahead_win_rate_pct: float | None = Field(
        default=None,
        description="Minimax adversarial lookahead expected win rate percentage",
    )
    primary_lane: str
    flex_lanes: list[str] = Field(
        default_factory=list, description="Primary lane and supported flex lane keys from pro play"
    )
    primary_role: str
    synergy_edge_pct: float
    counter_edge_pct: float
    capabilities: list[str]
    triggered_by: list[str] = Field(
        default_factory=list,
        description="Bans or picks that statistically triggered/unlocked this recommendation",
    )
    trigger_reason: Literal["counter", "combo", "ban_unlock", "protect"] | None = Field(
        default=None,
        description="Reason category for triggered_by: counter | combo | ban_unlock | protect",
    )


class DraftPredictionResponse(BaseModel):
    architecture: str
    mode: Literal["pick", "ban"]
    side: Literal["blue", "red"]
    phase: int
    missing_ally_lanes: list[str]
    recommendations: list[HeroRecommendation]
    blue_pick_lanes: dict[str, LaneKey] = Field(
        default_factory=dict,
        description="Lane of each Blue pick: the one its recommendation named, or the manual override",
    )
    red_pick_lanes: dict[str, LaneKey] = Field(
        default_factory=dict,
        description="Lane of each Red pick: the one its recommendation named, or the manual override",
    )
    blue_next_picks: list[HeroRecommendation] = Field(
        default_factory=list,
        description="Predicted next up to 2 picks for Blue side (ghost slot forecast)",
    )
    red_next_picks: list[HeroRecommendation] = Field(
        default_factory=list,
        description="Predicted next up to 2 picks for Red side (ghost slot forecast)",
    )
    blue_next_bans: list[HeroRecommendation] = Field(
        default_factory=list,
        description="Predicted next up to 2 bans for Blue side based on picked heroes",
    )
    red_next_bans: list[HeroRecommendation] = Field(
        default_factory=list,
        description="Predicted next up to 2 bans for Red side based on picked heroes",
    )
    ban_unlocked_heroes: list[HeroRecommendation] = Field(
        default_factory=list,
        description="Heroes unlocked / made significantly stronger by current bans on the board",
    )


class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    architecture: str | None = None
    num_heroes: int | None = None
    val_loss: float | None = None
    dataset_metadata: dict[str, Any] | None = None


class AuthRegisterRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(min_length=6, max_length=128)
    display_name: str | None = Field(default=None, max_length=40)


class AuthLoginRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(min_length=1, max_length=128)


class AuthProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: int = Field(gt=0)
    display_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class AuthUserSchema(BaseModel):
    id: int
    username: str
    display_name: str
    email: str | None = None
    auth_provider: Literal["password", "google", "discord"] = "password"
    display_name_is_custom: bool = False
    display_label: str
    display_name_changes_remaining: int
    display_name_next_change_at: int | None = None
    stripe_sandbox_enabled: bool = False
    stripe_livemode: bool = False
    draft_history_limit: int | None = None
    practice_history_limit: int | None = None
    practice_weekly_used: int | None = None
    practice_weekly_limit: int | None = None
    practice_weekly_reset_at: int | None = None
    is_paid: bool = False
    pass_tier: Literal["pro", "duo", "team_pro"] | None = None
    pass_source: Literal["paid", "promo_free", "team_member", "manual"] | None = None
    pass_expires_at: int | None = None


class PracticeQuotaConsumeResponse(BaseModel):
    used: int
    limit: int | None = None
    reset_at: int


class AuthStatusResponse(BaseModel):
    authenticated: bool
    user: AuthUserSchema | None = None
    google_login_enabled: bool = False
    discord_login_enabled: bool = False
    pricing_survey_answered: bool = False
    pricing_survey_choice: Literal["willing", "not_willing"] | None = None
    is_admin: bool = False
    stripe_sandbox_enabled: bool = False
    stripe_livemode: bool = False
    free_promo_until: int | None = None


class HeroPairingSchema(BaseModel):
    hero: str
    wins: int = Field(ge=0, description="Whose wins these are is named on each list of HeroCountersResponse")
    games: int = Field(ge=0)
    ban_lift: float | None = Field(
        default=None,
        ge=1.0,
        description="Protective ban multiplier when pro teams ban this counter out before enough games are played",
    )


class HeroDuelSchema(BaseModel):
    opponent: str
    verdicts: list[Literal["ahead", "even", "behind"]] = Field(
        min_length=3, max_length=3, description="Simulated 1v1 of this hero at Lv.4, Lv.10 and Lv.15"
    )


class HeroItemTipSchema(BaseModel):
    item: str
    reason: str
    heroes: list[str]


class HeroCountersResponse(BaseModel):
    """The facts of the public /counter/{slug} page, for the Tier List inside the app."""

    hero: str
    tier: Literal["S+", "S", "A", "B", "C"]
    lanes: list[LaneKey]
    lane_tiers: dict[LaneKey, Literal["S+", "S", "A", "B", "C"]] = Field(description="Main lane first")
    win_pct: FinitePct | None = Field(description="Null when the hero has too few games")
    pick_pct: FinitePct
    ban_pct: FinitePct
    picks: int = Field(ge=0)
    games: int = Field(ge=0, description="Pro games behind every count")
    first_year: str
    last_year: str
    last_game: str | None = Field(description="ISO date of the newest game")
    counters: list[HeroPairingSchema] = Field(description="Heroes that beat this one; wins are theirs")
    strong_against: list[HeroPairingSchema] = Field(description="Heroes this one beats; wins are this hero's")
    allies: list[HeroPairingSchema] = Field(description="Best partners; wins are the pair's")
    duels: list[HeroDuelSchema]
    items_against: list[HeroItemTipSchema] = Field(description="Items that let the listed heroes beat this one")
    items_for: list[HeroItemTipSchema] = Field(description="Items this hero buys to beat the listed heroes")


class TierHeroStatSchema(BaseModel):
    win_pct: FinitePct | None = Field(default=None, description="Pro win rate (%) when picks >= MIN_GAMES")
    pick_pct: FinitePct
    ban_pct: FinitePct
    presence_pct: FinitePct
    picks: int = Field(ge=0)


class TierStatsResponse(BaseModel):
    games: int = Field(ge=0)
    first_year: str
    last_year: str
    last_game: str | None = None
    heroes: dict[str, TierHeroStatSchema]
