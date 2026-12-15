"""Saved data models: draft history, the live draft session, game restore and practice history."""

from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    Field,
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


class DraftHistoryItemSchema(BaseModel):
    stepIndex: int = Field(default=0, ge=0, le=20)
    bluePicks: list[ShortStr] = Field(default_factory=list, max_length=5)
    redPicks: list[ShortStr] = Field(default_factory=list, max_length=5)
    blueBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    redBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    pickLanes: PickLaneAssignments | None = None


class GlobalBanListsSchema(BaseModel):
    teamAUsed: list[ShortStr] = Field(default_factory=list, max_length=60)
    teamBUsed: list[ShortStr] = Field(default_factory=list, max_length=60)
    universalBans: list[ShortStr] = Field(default_factory=list, max_length=60)


DraftGroupId = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")]

DraftSeriesAnchor = Annotated[str, Field(max_length=132)]

HistoryDisplayName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]

DraftHistoryNameTarget = Literal["tournament", "series", "game"]


class TournamentRefSchema(BaseModel):
    id: DraftGroupId
    name: ShortStr

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if not (name := value.strip()):
            raise ValueError("Tournament name is required")
        return name


class GlobalBanStateSchema(GlobalBanListsSchema):
    seriesName: DraftSeriesAnchor = Field(
        default="", description="Optional custom or derived series matchup name e.g. BRU vs FS"
    )
    seriesId: DraftGroupId | None = None
    seriesTitle: HistoryDisplayName | None = None
    tournament: TournamentRefSchema | None = None
    teamAName: ShortStr = "TEAM A"
    teamBName: ShortStr = "TEAM B"
    blueSideTeam: Literal["A", "B"] = "A"
    gameNumber: int = Field(default=1, ge=1, le=7)


class ArchivedDraftGameSchema(BaseModel):
    """A saved snapshot whose pick and ban slots are preserved for history sync."""

    id: ShortStr
    gameNumber: int = Field(default=1, ge=1, le=7)
    timestamp: str = Field(max_length=32)
    seriesName: DraftSeriesAnchor = Field(default="", description="Group or series matchup name e.g. BRU vs FS")
    seriesId: DraftGroupId | None = None
    seriesTitle: HistoryDisplayName | None = None
    gameName: HistoryDisplayName | None = None
    gameNameShared: bool = False
    teamNamesShared: bool = False
    tournament: TournamentRefSchema | None = None
    blueTeamName: ShortStr
    redTeamName: ShortStr
    blueSideTeam: Literal["A", "B"] = "A"
    blueBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    redBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    bluePicks: list[ShortStr] = Field(default_factory=list, max_length=5)
    redPicks: list[ShortStr] = Field(default_factory=list, max_length=5)
    pickLanes: PickLaneAssignments = Field(default_factory=dict)
    # Lanes the board showed when the game was saved. None for older games, so their sync fingerprint stays the same.
    shownLanes: PickLaneAssignments | None = None
    globalBans: GlobalBanListsSchema | None = None
    blueWinRate: FinitePct = 50.0
    winner: Literal["A", "B"] | None = None
    locked: bool = False


class RecordedDraftGameSchema(ArchivedDraftGameSchema):
    @model_validator(mode="after")
    def validate_unique_game_heroes(self):
        seen: set[str] = set()
        for slot in (*self.blueBans, *self.redBans, *self.bluePicks, *self.redPicks):
            raw = slot.strip()
            if not raw:
                continue
            key = _canon_hero_key(raw)
            if key in seen:
                raise ValueError(f"Duplicate hero within draft game: {raw}")
            seen.add(key)
        return self


class DraftSessionStateSchema(BaseModel):
    stepIndex: int = Field(default=0, ge=0, le=20)
    bluePicks: list[ShortStr] = Field(default_factory=list, max_length=5)
    redPicks: list[ShortStr] = Field(default_factory=list, max_length=5)
    blueBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    redBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    pickLanes: PickLaneAssignments = Field(default_factory=dict)
    history: list[DraftHistoryItemSchema] = Field(default_factory=list, max_length=25)
    winHistory: list[FinitePct | None] = Field(default_factory=list, max_length=25)
    blueWinRate: FinitePct = 50.0
    useLookahead: bool = False
    engine: Literal["sota"] = "sota"
    league: Literal["RPL", "AOG", "GCS", "INTL", "APL", "AIC", "GLOBAL"] = "GLOBAL"
    globalBans: GlobalBanStateSchema = Field(default_factory=GlobalBanStateSchema)
    fromTeamHistory: bool = False
    # Lanes of the team history game on the board, so a reload or another device shows the same ones.
    shownLanes: PickLaneAssignments | None = None
    seriesGames: list[ArchivedDraftGameSchema] = Field(default_factory=list, max_length=500)
    updatedAt: int = Field(
        default=0,
        ge=0,
        le=MAX_EPOCH_MS,
        description="Epoch milliseconds of last state update",
    )

    @field_validator("engine", mode="before")
    @classmethod
    def force_sota_engine(cls, _value: Any) -> Literal["sota"]:
        return "sota"


class DraftSessionSaveRequest(DraftSessionStateSchema):
    # Server version this edit is based on; a newer stored version gets 409. Old bundles omit it.
    baseUpdatedAt: int | None = Field(default=None, ge=0, le=MAX_EPOCH_MS)
    # Versions this browser sent since then. Their replies may be lost, so the stored one can be its own save.
    sentVersions: list[Annotated[int, Field(ge=0, le=MAX_EPOCH_MS)]] = Field(default_factory=list, max_length=20)
    # Which button removed a saved game, by game id. A game that is gone without one is logged as unexplained.
    removedGames: dict[str, Literal["game", "series"]] = Field(default_factory=dict)

    @field_validator("removedGames", mode="before")
    @classmethod
    def keep_valid_removals(cls, value: Any) -> dict:
        """This is only a note for the log, so a bad entry must never block the save."""
        if not isinstance(value, dict):
            return {}
        valid = [(key, cause) for key, cause in value.items() if isinstance(key, str) and cause in ("game", "series")]
        return dict(valid[-500:])


class DeletedGame(BaseModel):
    """A deleted saved game as the trash lists it. ``lost`` means no button explains why it is gone."""

    id: int
    deleted_at: int
    expires_at: int
    lost: bool
    status: Literal["ready", "pass_required", "number_taken"]
    series: str
    game_number: int
    blue_team: str
    red_team: str
    blue_picks: list[str]
    red_picks: list[str]


class RestoreGamesRequest(BaseModel):
    scope: Literal["personal", "team"]
    ids: list[Annotated[int, Field(gt=0, le=SQLITE_MAX_INT)]] = Field(min_length=1, max_length=500)


class RestoreGamesResponse(BaseModel):
    """Ids of the games that are back, how many were skipped, and the new session for the personal history."""

    restored: list[str]
    skipped: int
    session: DraftSessionStateSchema | None = None


class PracticeHistoryEntrySchema(BaseModel):
    id: ShortStr
    signature: str = Field(min_length=1, max_length=512)
    recordedAt: str = Field(min_length=1, max_length=64)
    gameNumber: int = Field(default=1, ge=1, le=7)
    gameCount: Literal[1, 3, 5, 7] = 1
    startingSide: Literal["blue", "red"] = "blue"
    playerSide: Literal["blue", "red"] = "blue"
    bluePicks: list[ShortStr] = Field(min_length=5, max_length=5)
    redPicks: list[ShortStr] = Field(min_length=5, max_length=5)
    blueBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    redBans: list[ShortStr] = Field(default_factory=list, max_length=4)
    playerEstimate: FinitePct = 50.0
    previousEstimates: dict[int, FinitePct | None] | None = Field(default=None, max_length=7)
    globalBans: GlobalBanStateSchema | None = None
    seriesGames: list[RecordedDraftGameSchema] | None = Field(default=None, max_length=7)

    @field_validator("previousEstimates")
    @classmethod
    def validate_previous_estimate_keys(cls, value: dict[int, float | None] | None) -> dict[int, float | None] | None:
        if value is None:
            return None
        for key in value:
            if key < 1 or key > 7:
                raise ValueError("Game number in previousEstimates must be between 1 and 7")
        return value


class PracticeHistorySyncSchema(BaseModel):
    entries: list[PracticeHistoryEntrySchema] = Field(default_factory=list, max_length=1000)
    updatedAt: int = Field(default=0, ge=0, le=MAX_EPOCH_MS)
    deletedIds: list[ShortStr] = Field(default_factory=list, max_length=100)
    clearedAt: int = Field(default=0, ge=0, le=MAX_EPOCH_MS)
