"""One hero build: level, items, arcana, enchantments and skill choices."""

from dataclasses import dataclass, field

from src.backend.combat_data import (  # re-exported for existing importers
    DUEL_MAX_SECONDS as DUEL_MAX_SECONDS,
)
from src.backend.combat_sim import (  # re-exported for existing importers
    _emit_damage as _emit_damage,
)
from src.backend.combat_sim import (
    _take_damage as _take_damage,
)
from src.backend.combat_sim_setup import (  # re-exported for existing importers
    _calc_live_damage as _calc_live_damage,
)
from src.backend.combat_sim_setup import (
    _init_sim_side as _init_sim_side,
)


@dataclass
class Build:
    hero: str
    level: int = 12
    items: list[str] = field(default_factory=list)
    arcana: dict[str, int] = field(default_factory=dict)
    primary_faction: str | None = None
    primary_enchantments: list[str] = field(default_factory=list)
    secondary_faction: str | None = None
    secondary_enchantments: list[str] = field(default_factory=list)
    skill_levels: dict[str, int] = field(default_factory=dict)
    skill_hits: dict[str, int] = field(default_factory=dict)
    skill_charges: dict[str, float] = field(default_factory=dict)
    active_combo_slots: list[str] | None = None
    enable_kiting: bool = True
    enable_actives: bool = True
    yan_recast_config: dict | None = None
