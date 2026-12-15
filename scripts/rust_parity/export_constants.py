"""Export constant tables from the Python backend modules to JSON for the Rust port.

    python scripts/rust_parity/export_constants.py

The Rust crate embeds server/rov-core/data/*.json with include_str!, so tables are copied mechanically instead of
retyped. Run again whenever a listed Python table changes while both backends exist.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

OUT = ROOT / "server" / "rov-core" / "data"


def _jsonable(value):
    if isinstance(value, dict):
        return {("|".join(k) if isinstance(k, tuple) else str(k)): _jsonable(v) for k, v in value.items()}
    if isinstance(value, (set, frozenset)):
        return sorted(_jsonable(v) for v in value)
    if isinstance(value, tuple):
        return [_jsonable(v) for v in value]
    if isinstance(value, list):
        return [_jsonable(v) for v in value]
    return value


def write(name: str, tables: dict) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{name}.json"
    path.write_text(json.dumps(_jsonable(tables), ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {path.relative_to(ROOT)}")


def main() -> None:
    # Before anything builds a CombatEngine: its constructor merges auto-extracted mechanics into
    # HERO_SKILL_EFFECTS, and the Rust engine repeats that merge itself.
    from src.backend import combat_data as cd

    write(
        "combat_data",
        {
            "hero_aliases": cd.HERO_ALIASES,
            "default_item_aliases": cd.DEFAULT_ITEM_ALIASES,
            "active_slots": cd.ACTIVE_SLOTS,
            "arcana_key_map": cd.ARCANA_KEY_MAP,
            "arcana_aliases": cd.ARCANA_ALIASES,
            "stat_keys": cd.STAT_KEYS,
            "enchantment_aliases": cd.ENCHANTMENT_ALIASES,
            "faction_aliases": cd.FACTION_ALIASES,
            "hero_stack_passives": cd.HERO_STACK_PASSIVES,
            "stateful_passive_heroes": cd.STATEFUL_PASSIVE_HEROES,
            "hero_skill_effects": cd.HERO_SKILL_EFFECTS,
            "enchantment_effects": cd.ENCHANTMENT_EFFECTS,
        },
    )
    from src.backend import game_plan as gp
    from src.backend import game_plan_facts as gpf
    from src.backend import game_plan_macro as gpm
    from src.backend import skill_mechanics as sm

    write(
        "skill_mechanics",
        {
            "extended_stateful_passives": sm.EXTENDED_STATEFUL_PASSIVES,
            "extended_stack_passives": sm.EXTENDED_STACK_PASSIVES,
            "long_range_poke_heroes": sm.LONG_RANGE_POKE_HEROES,
            "short_immobile_ranged_heroes": sm.SHORT_IMMOBILE_RANGED_HEROES,
            "curated_skill_effects": sm.CURATED_SKILL_EFFECTS,
        },
    )
    write(
        "game_plan_facts",
        {
            "macro_overrides": gpf.MACRO_OVERRIDES,
            "team_healer_heroes": gpf.TEAM_HEALER_HEROES,
            "anti_heal_heroes": gpf.ANTI_HEAL_HEROES,
            "split_push_heroes": gpf.SPLIT_PUSH_HEROES,
            "global_pressure_heroes": gpf.GLOBAL_PRESSURE_HEROES,
            "global_join_heroes": gpf.GLOBAL_JOIN_HEROES,
            "mid_clear_tier_bonus": gpf.MID_CLEAR_TIER_BONUS,
        },
    )
    write(
        "game_plan_text",
        {
            "teamfight": gp.TEAMFIGHT,
            "against": gp.AGAINST,
            "timing": gp.TIMING,
            "counter_item_hints": gp.COUNTER_ITEM_HINTS,
            "macro_headlines": gpm.MACRO_HEADLINES,
            "macro_details": gpm.MACRO_DETAILS,
            "macro_check_lanes": gpm.MACRO_CHECK_LANES,
            "late_macro_headlines": gpm.LATE_MACRO_HEADLINES,
        },
    )


if __name__ == "__main__":
    main()
