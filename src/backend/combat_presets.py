"""Hero build preset loading, lane selection, composition, and stage-budget derivation.

Supports owner-provided preset catalogs (such as ``data/hero_meta_builds.json``) while keeping
any local file optional and gitignored. Combines lane-matched AIC runes/enchantments with a
complete 6-item build from another lane when a direct full lane preset is absent, retaining
both sources as ``composed``.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from src.backend.combat_build import Build

# Documented gold budgets for early/mid stages when observed purchase sequences are unavailable.
STAGE_GOLD_BUDGETS: dict[str, int] = {
    "lv4": 1600,
    "lv10": 5200,
}

# Tier-1 component fallback when only boots fit cleanly under the Lv.4 gold budget.
STARTER_ITEM_BY_CATEGORY: dict[str, str] = {
    "Attack": "Short Sword",
    "Magic": "Spell Tome",
    "Defense": "Light Armor",
    "Jungle": "Kukri",
    "Support": "Earth Gem",
}

_LANE_ALIASES: dict[str, str] = {
    "ds lane": "DS_Lane",
    "ds_lane": "DS_Lane",
    "dragon lane": "Dragon_Lane",
    "dragon_lane": "Dragon_Lane",
    "jungle": "Jungle",
    "mid": "Mid",
    "roam": "Roam",
    "support": "Roam",
}


def normalize_lane_key(lane: str | None) -> str:
    """Normalize display or canonical lane labels to canonical lane keys."""
    raw = (lane or "").strip()
    if not raw:
        return ""
    return _LANE_ALIASES.get(raw.lower(), raw.replace(" ", "_"))


def load_hero_meta_builds(path: str | Path | None) -> dict[str, list[dict[str, Any]]]:
    """Load build presets by hero from an explicit local JSON path, or return {} if missing."""
    if path is None:
        return {}
    p = Path(path)
    if not p.is_file():
        return {}
    raw = json.loads(p.read_text(encoding="utf-8"))
    heroes_obj = raw.get("heroes") if isinstance(raw, dict) else None
    if not isinstance(heroes_obj, dict):
        return {}
    out: dict[str, list[dict[str, Any]]] = {}
    for hero, entry in heroes_obj.items():
        if isinstance(entry, dict) and isinstance(entry.get("sets"), list):
            out[hero] = [dict(s) for s in entry["sets"] if isinstance(s, dict)]
        elif isinstance(entry, list):
            out[hero] = [dict(s) for s in entry if isinstance(s, dict)]
    return out


def _pick_preferred_set(sets: list[dict[str, Any]]) -> dict[str, Any]:
    for s in sets:
        if s.get("is_default"):
            return s
    return sets[0]


def _has_rune_setup(preset_set: dict[str, Any]) -> bool:
    return bool(
        preset_set.get("arcana") or preset_set.get("primary_enchantments") or preset_set.get("secondary_enchantments")
    )


def _is_boot_item(name: str, items_db: dict[str, dict[str, Any]]) -> bool:
    info = items_db.get(name, {})
    if info.get("category") == "Movement":
        return True
    lower = name.lower()
    return "boots" in lower or "greaves" in lower or "kicks" in lower


def _item_price(name: str, items_db: dict[str, dict[str, Any]]) -> int:
    return int((items_db.get(name) or {}).get("price") or 0)


def select_hero_preset(
    hero: str,
    lane: str,
    presets_by_hero: dict[str, list[dict[str, Any]]],
) -> dict[str, Any] | None:
    """Select the best preset for (hero, lane), composing AIC runes + 6-item build if needed."""
    sets = presets_by_hero.get(hero) or []
    if not sets:
        return None

    target_lane = normalize_lane_key(lane)
    complete_sets = [s for s in sets if len([x for x in (s.get("items") or []) if x]) >= 6]
    rune_only_sets = [s for s in sets if len([x for x in (s.get("items") or []) if x]) == 0 and _has_rune_setup(s)]

    # 1. Complete 6-item set matching the target lane
    matching_complete = [s for s in complete_sets if normalize_lane_key(s.get("lane")) == target_lane]
    if matching_complete:
        chosen = _pick_preferred_set(matching_complete)
        src_id = str(chosen.get("id") or chosen.get("name") or "preset")
        src_name = str(chosen.get("name") or src_id)
        return {
            **chosen,
            "hero": hero,
            "target_lane": target_lane,
            "preset_lane": normalize_lane_key(chosen.get("lane")),
            "build_source": "complete",
            "item_source_id": src_id,
            "item_source_name": src_name,
            "rune_source_id": src_id,
            "rune_source_name": src_name,
        }

    # 2. Composed preset: lane-matched AIC rune/enchantment set + full 6-item build from another lane
    matching_rune = [s for s in rune_only_sets if normalize_lane_key(s.get("lane")) == target_lane]
    if matching_rune and complete_sets:
        rune_set = _pick_preferred_set(matching_rune)
        item_set = _pick_preferred_set(complete_sets)
        item_id = str(item_set.get("id") or item_set.get("name") or "item_preset")
        item_name = str(item_set.get("name") or item_id)
        rune_id = str(rune_set.get("id") or rune_set.get("name") or "rune_preset")
        rune_name = str(rune_set.get("name") or rune_id)
        return {
            "id": f"composed:{rune_id}+{item_id}",
            "name": f"{rune_name} + {item_name}",
            "hero": hero,
            "lane": target_lane,
            "target_lane": target_lane,
            "preset_lane": normalize_lane_key(rune_set.get("lane")),
            "item_preset_lane": normalize_lane_key(item_set.get("lane")),
            "items": list(item_set.get("items") or []),
            "arcana": dict(rune_set.get("arcana") or {}),
            "primary_faction": rune_set.get("primary_faction"),
            "primary_enchantments": list(rune_set.get("primary_enchantments") or []),
            "secondary_faction": rune_set.get("secondary_faction"),
            "secondary_enchantments": list(rune_set.get("secondary_enchantments") or []),
            "stage_items": rune_set.get("stage_items") or item_set.get("stage_items"),
            "items_lv4": rune_set.get("items_lv4") or item_set.get("items_lv4"),
            "items_lv10": rune_set.get("items_lv10") or item_set.get("items_lv10"),
            "build_source": "composed",
            "item_source_id": item_id,
            "item_source_name": item_name,
            "rune_source_id": rune_id,
            "rune_source_name": rune_name,
        }

    # 3. Complete 6-item set from another lane as fallback
    if complete_sets:
        chosen = _pick_preferred_set(complete_sets)
        src_id = str(chosen.get("id") or chosen.get("name") or "preset")
        src_name = str(chosen.get("name") or src_id)
        return {
            **chosen,
            "hero": hero,
            "target_lane": target_lane,
            "preset_lane": normalize_lane_key(chosen.get("lane")),
            "build_source": "complete_fallback_lane",
            "item_source_id": src_id,
            "item_source_name": src_name,
            "rune_source_id": src_id,
            "rune_source_name": src_name,
        }

    return None


def derive_stage_items(
    preset: dict[str, Any],
    stage: str,
    items_db: dict[str, dict[str, Any]],
) -> tuple[list[str], str, int]:
    """Derive Lv.4 / Lv.10 / Lv.15 items from observed stage lists or documented gold budgets."""
    full_items = [str(x) for x in (preset.get("items") or []) if x]
    if stage not in ("lv4", "lv10"):
        chosen = full_items[:6]
        return chosen, "full_preset", sum(_item_price(x, items_db) for x in chosen)

    observed = preset.get(f"items_{stage}")
    if observed is None and isinstance(preset.get("stage_items"), dict):
        observed = preset["stage_items"].get(stage)
    if isinstance(observed, list) and observed:
        chosen = [str(x) for x in observed if x]
        return chosen, "observed", sum(_item_price(x, items_db) for x in chosen)

    budget = STAGE_GOLD_BUDGETS[stage]
    max_items = 2 if stage == "lv4" else 3
    selected: list[str] = []
    spent = 0

    boots = [x for x in full_items if _is_boot_item(x, items_db)]
    non_boots = [x for x in full_items if not _is_boot_item(x, items_db)]

    # Prioritize boots first, then core preset items in preset order under gold budget.
    for candidate in boots[:1] + non_boots:
        if len(selected) >= max_items:
            break
        price = _item_price(candidate, items_db)
        if price > 0 and spent + price <= budget:
            selected.append(candidate)
            spent += price

    # If Lv.4 only afforded boots, pair with a Tier-1 component matching the first core item category.
    if stage == "lv4" and len(selected) < 2 and non_boots:
        cat = str((items_db.get(non_boots[0]) or {}).get("category") or "Attack")
        starter = STARTER_ITEM_BY_CATEGORY.get(cat, "Short Sword")
        if starter in items_db and starter not in selected:
            starter_price = _item_price(starter, items_db)
            if spent + starter_price <= budget:
                selected.append(starter)
                spent += starter_price

    if not selected and full_items:
        cheapest = min(full_items, key=lambda x: _item_price(x, items_db) or 99999)
        selected = [cheapest]
        spent = _item_price(cheapest, items_db)

    return selected, "estimated_budget", spent


def preset_to_build(
    hero: str,
    preset: dict[str, Any],
    stage: str,
    items_db: dict[str, dict[str, Any]],
    custom_items: list[str] | None = None,
) -> tuple[Build, dict[str, Any]]:
    """Build a CombatEngine Build plus structured provenance metadata from a selected preset."""
    level = 4 if stage == "lv4" else (10 if stage == "lv10" else 15)
    if custom_items is not None:
        items = list(custom_items)
        stage_source = "custom_override"
        cost = sum(_item_price(x, items_db) for x in items)
    else:
        items, stage_source, cost = derive_stage_items(preset, stage, items_db)

    build = Build(
        hero=hero,
        level=level,
        items=items,
        arcana=dict(preset.get("arcana") or {}),
        primary_faction=preset.get("primary_faction") or None,
        primary_enchantments=list(preset.get("primary_enchantments") or []),
        secondary_faction=preset.get("secondary_faction") or None,
        secondary_enchantments=list(preset.get("secondary_enchantments") or []),
        enable_kiting=True,
        enable_actives=True,
    )
    provenance = {
        "build_source": str(preset.get("build_source") or "preset"),
        "stage_items_source": stage_source,
        "item_source_id": preset.get("item_source_id"),
        "item_source_name": preset.get("item_source_name"),
        "rune_source_id": preset.get("rune_source_id"),
        "rune_source_name": preset.get("rune_source_name"),
        "preset_lane": preset.get("preset_lane") or normalize_lane_key(preset.get("lane")),
        "estimated_cost": cost,
    }
    return build, provenance
