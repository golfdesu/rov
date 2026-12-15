"""Combat lab models: build, stats, duel, catalog and rune recommendation, plus synced builds."""

from typing import Annotated, Any

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    model_validator,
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


class CombatBuildRequest(BaseModel):
    hero: HeroStr
    level: StrictInt = Field(default=1, ge=1, le=15)
    items: list[ShortStr] = Field(default_factory=list, max_length=6)
    arcana: dict[ShortStr, Annotated[StrictInt, Field(ge=0, le=30)]] = Field(
        default_factory=dict,
        max_length=30,
        description="Tier 3 arcana name -> slot count",
    )
    primary_faction: ShortStr | None = None
    primary_enchantments: list[ShortStr] = Field(default_factory=list, max_length=3)
    secondary_faction: ShortStr | None = None
    secondary_enchantments: list[ShortStr] = Field(default_factory=list, max_length=2)
    skill_levels: dict[ShortStr, Annotated[StrictInt, Field(ge=0, le=10)]] = Field(
        default_factory=dict,
        max_length=16,
        description="Override auto skill point allocation",
    )
    skill_hits: dict[ShortStr, Annotated[StrictInt, Field(ge=1, le=50)]] = Field(
        default_factory=dict,
        max_length=16,
        description="Hits per cast for multi-hit skills",
    )
    skill_charges: dict[ShortStr, Annotated[float, Field(allow_inf_nan=False, ge=0.0, le=1.0)]] = Field(
        default_factory=dict,
        max_length=16,
        description="Charge ratio (0.0 to 1.0) for charging skills",
    )
    active_combo_slots: list[ShortStr] | None = Field(
        default=None,
        max_length=16,
        description="Active skill slots included in combo/duel",
    )
    enable_kiting: bool = Field(default=True, description="Whether ranged heroes kite melee opponents in 1v1 duels")
    enable_actives: bool = Field(
        default=True,
        description="Whether active item effects (Rock Shield, Bow of Slaughter, etc.) trigger automatically in 1v1 duels",
    )


class CombatStatsRequest(BaseModel):
    build: CombatBuildRequest
    target: CombatBuildRequest | None = Field(default=None, description="Optional target for skill damage")


FiniteCoord = Annotated[float, Field(ge=-10000.0, le=10000.0, allow_inf_nan=False)]


class WallSegmentSchema(BaseModel):
    x_min: FiniteCoord
    y_min: FiniteCoord
    x_max: FiniteCoord
    y_max: FiniteCoord
    label: ShortStr = "abstract_wall"

    @model_validator(mode="after")
    def _normalize_bounds(self) -> "WallSegmentSchema":
        if self.x_min > self.x_max:
            self.x_min, self.x_max = self.x_max, self.x_min
        if self.y_min > self.y_max:
            self.y_min, self.y_max = self.y_max, self.y_min
        return self


class CombatScenarioRequest(BaseModel):
    terrain_type: ShortStr = "open"
    label: ShortStr = "open_terrain"
    pos_a: tuple[FiniteCoord, FiniteCoord] = (0.0, 0.0)
    pos_b: tuple[FiniteCoord, FiniteCoord] = (0.0, 0.0)
    walls: list[WallSegmentSchema] = Field(default_factory=list, max_length=32)
    detour_waypoints: list[tuple[FiniteCoord, FiniteCoord]] = Field(default_factory=list, max_length=32)
    attack_range_a: float | None = Field(default=None, ge=0.5, le=20.0, allow_inf_nan=False)
    attack_range_b: float | None = Field(default=None, ge=0.5, le=20.0, allow_inf_nan=False)
    normal_wall_thickness_limit: float = Field(default=2.0, ge=0.0, le=20.0, allow_inf_nan=False)
    thick_wall_thickness_limit: float = Field(default=3.5, ge=0.0, le=20.0, allow_inf_nan=False)
    dash_overrides: dict[ShortStr, dict[str, Any]] = Field(default_factory=dict, max_length=16)


class CombatDuelRequest(BaseModel):
    a: CombatBuildRequest
    b: CombatBuildRequest
    scenario: CombatScenarioRequest | None = None


class CombatCatalogResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    heroes: list[dict[str, Any]]
    max_level: int
    skills: dict[str, list[dict[str, Any]]]
    items: list[dict[str, Any]]
    arcana: list[dict[str, Any]]
    arcana_slots_per_color: int
    factions: list[str]
    enchantments: list[dict[str, Any]]


class CombatStatsResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    hero: str
    level: int
    is_ranged: bool
    stats: dict[str, float]
    sources: dict[str, dict[str, float]]
    build_cost: int
    items_missing_price: list[str] = Field(default_factory=list)
    item_warnings: list[str] = Field(default_factory=list)
    enchantments_modeled: list[str] = Field(default_factory=list)
    enchantments_unmodeled: list[str] = Field(default_factory=list)
    skills: list[dict[str, Any]] | None = None
    basic_attack: dict[str, float] | None = None
    burst: float | None = None
    procs: list[dict[str, Any]] | None = None


class CombatDuelResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    a: dict[str, Any]
    b: dict[str, Any]
    simulation: dict[str, Any]
    assumptions: list[str]


class CombatRuneRecommendationResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    my_hero: str
    enemy_hero: str
    lane: str
    level: int
    standard_preset: dict[str, Any]
    recommended_preset: dict[str, Any]
    hp_advantage: float
    trade_verdict: str
    detailed_runes: list[dict[str, Any]]


class CombatBuildsSyncSchema(BaseModel):
    a: CombatBuildRequest | None = None
    b: CombatBuildRequest | None = None
    enable_kiting: bool = True
    enable_actives: bool = True
    updatedAt: int = Field(default=0, ge=0, le=MAX_EPOCH_MS)
