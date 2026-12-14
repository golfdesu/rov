"""Hero facts for the game plan: macro knowledge tables, per-hero macro scores and catalog-derived traits."""

import json
from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from src.backend.schemas import (
    LaneKey,
)
from src.backend.skill_mechanics import extract_all_hero_skill_mechanics

DAMAGE_TYPES = ("physical", "magic", "true")

MACRO_CORE: tuple[LaneKey, ...] = ("Mid", "Jungle", "Roam")

EARLY_SKILL_SLOTS = {"Passive", "Skill 1", "Skill 2"}

EARLY_AP_LV1_2 = 45.0

# Additive coaching adjustments in score points. Base scores still come from the catalog.
MACRO_OVERRIDES: dict[str, dict[str, float]] = {
    "Dirak": {"waveclear_lv1": 1.5},
    "Natalya": {"waveclear_lv1": 1.0},
    "Ormarr": {"skirmish_lv1_2": 1.4, "invade_power": 1.8},
    "Ryoma": {"skirmish_lv1_2": 0.6, "invade_power": 1.4},
    "Eland'orr": {"skirmish_lv1_2": 0.45, "objective_burn": 0.65},
    "Murad": {"skirmish_lv1_2": -1.25, "invade_power": -2.4},
    "Lindis": {"skirmish_lv1_2": -0.9, "invade_power": -1.8},
    "Zill": {"skirmish_lv1_2": -1.1, "invade_power": -2.0},
}

# Curated sustain & macro role pools so minor self-sustain or passive heals do not false-flag.
TEAM_HEALER_HEROES: frozenset[str] = frozenset({"Helen", "Dolia", "Ming", "Dyadia", "Mganga", "Sephera"})

ANTI_HEAL_HEROES: frozenset[str] = TEAM_HEALER_HEROES | frozenset(
    {
        "Florentino",
        "Lu Bu",
        "Veres",
        "Kil'Groth",
        "Taara",
        "Dextra",
        "Errol",
        "Amily",
        "Qi",
        "Arum",
        "Marja",
        "Lauriel",
        "Sinestrea",
        "Yan",
        "Y'bneth",
        "Ata",
        "Biron",
        "Skud",
        "Roxie",
        "Heino",
    }
)

SPLIT_PUSH_HEROES: frozenset[str] = frozenset(
    {
        "Omen",
        "Kil'Groth",
        "Florentino",
        "Airi",
        "Yena",
        "Allain",
        "Nakroth",
        "Riktor",
        "Yan",
        "Murad",
        "Eland'orr",
        "Zuka",
        "Errol",
        "Biron",
        "Tachi",
        "Qi",
        "Billow",
    }
)

GLOBAL_PRESSURE_HEROES: frozenset[str] = frozenset(
    {"Rouie", "Xeniel", "Max", "Bijan", "Paine", "Zip", "Ilumia", "Aoi", "Nakroth"}
)

GLOBAL_JOIN_HEROES: frozenset[str] = frozenset({"Xeniel", "Max", "Bijan", "Paine"})

MID_CLEAR_TIER_BONUS = {"S": 0.75, "A": 0.3, "B": 0.0, "C": -0.3}


@lru_cache(maxsize=2)
def _macro_knowledge() -> dict[str, Any]:
    path = Path(__file__).resolve().parents[2] / "configs" / "macro_knowledge.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _lookup_lane_matchup(knowledge: dict[str, Any], lane: str, ally: str, enemy: str) -> tuple[float, int] | None:
    lane_entries = knowledge.get("lane_matchups", {}).get(lane, {})
    direct = lane_entries.get(f"{ally}|{enemy}")
    if direct is not None:
        return float(direct["wr"]) - 0.5, int(direct["games"])
    inverse = lane_entries.get(f"{enemy}|{ally}")
    if inverse is not None:
        return 0.5 - float(inverse["wr"]), int(inverse["games"])
    return None


@dataclass(frozen=True)
class HeroMacroProfile:
    waveclear_lv1: float
    skirmish_lv1_2: float
    invade_power: float
    objective_burn: float


def _score_hero_macro(
    hero: dict[str, Any],
    skills: list[dict],
    status: dict,
    effects: dict[tuple[str, str], dict],
    macro_profile: dict[str, Any] | None = None,
) -> HeroMacroProfile:
    base = hero.get("base_stats") or {}
    hp = status.get("hp") or base.get("max_hp") or 3500
    attack = status.get("attack_damage") or base.get("attack_damage") or 170
    armor = status.get("armor") or base.get("armor") or 140
    attack_speed = status.get("attack_speed") or base.get("attack_speed") or 0
    ranged = hero.get("attack_range") == "Ranged"
    role = hero.get("primary_role")
    secondary_role = hero.get("secondary_role")
    ap = EARLY_AP_LV1_2 if (role == "Mage" or secondary_role == "Mage" or (role == "Support" and ranged)) else 0.0
    bulk = (hp / 3500 + armor / 140) / 2
    waveclear = passive_clear = true_damage = hp_damage = 0.0
    active_damage = []
    control = mobility = sustain = speed_buff = False
    for skill in skills:
        slot = skill["slot"]
        # Alternate forms and ultimate-linked skills are not reliably available before level four.
        if slot not in EARLY_SKILL_SLOTS:
            continue
        kind = (skill.get("type") or "").lower()
        tags = {tag.strip() for tag in kind.split("/")}
        scaling = skill.get("scaling") or {}
        effect = effects.get((hero["name"], slot), {})
        control |= "cc" in tags or any(
            tag in kind
            for tag in ("stun", "knock", "airborne", "control", "immobilize", "freeze", "silence", "suppress", "taunt")
        )
        mobility |= any(tag in kind for tag in ("mobility", "movement", "dash", "teleport", "speed up", "speed boost"))
        sustain |= "heal" in kind or "shield" in kind or any(key.startswith(("heal_", "shield_")) for key in effect)
        speed_buff |= "attack speed" in kind or "as_pct" in effect

        # Some non-damaging skills store a shield or heal in base_damage.
        if skill.get("damage_type") not in {"physical", "magic", "true", "mixed"}:
            continue
        damage = (
            (skill.get("base_damage") or [0])[0]
            + attack * float(scaling.get("ad_pct", 0)) / 100
            + ap * float(scaling.get("ap_pct", 0)) / 100
        )
        # Use level-one rank and a cooldown discount. Do not assume all hits land.
        cooldown = max((skill.get("cooldown") or [8])[0], 3)
        damage_rate = min(damage / 350 * (8 / cooldown) ** 0.5, 2.0)
        area = any(tag in kind for tag in ("aoe", "area dmg", "area damage", "bombardment", "piercing attack"))
        clear = damage_rate * (1 if area else 0.55 if ranged else 0.35)
        if slot == "Passive":
            passive_clear = clear
        else:
            waveclear = max(waveclear, clear)
            active_damage.append(damage_rate)
        if skill["damage_type"] == "true":
            true_damage = max(true_damage, min(damage_rate, 1.2))
        for key in ("target_hp_pct", "target_max_hp_pct", "target_current_hp_pct"):
            hp_damage = max(hp_damage, min(float(scaling.get(key, 0)), 6))

    # The best skill matters most on the first wave. At level two both skills contribute to a fight.
    strongest = max(active_damage, default=0)
    burst = strongest + 0.35 * (sum(active_damage) - strongest)
    scores = {
        "waveclear_lv1": 1.4 + 2.7 * waveclear + 0.65 * passive_clear + 0.8 * ranged + 0.55 * (role == "Mage"),
        "skirmish_lv1_2": 1.6 * bulk
        + 0.65 * attack / 170
        + 1.55 * burst
        + 1.1 * control
        + 0.65 * mobility
        + 0.65 * sustain,
        "invade_power": 1.15 * bulk + 1.65 * burst + 1.0 * control + 1.2 * mobility + 0.45 * sustain,
        "objective_burn": (
            1.55 * attack / 170
            + 1.05 * burst
            + 0.65 * true_damage
            + 0.24 * hp_damage
            + 1.1 * (role in {"Carry", "Marksman"})
            + 0.65 * speed_buff
            + 0.02 * attack_speed
        ),
    }
    overrides = MACRO_OVERRIDES.get(hero["name"], {})
    clear_bonus = MID_CLEAR_TIER_BONUS.get(str((macro_profile or {}).get("mid_clear_tier") or ""), 0.0)
    return HeroMacroProfile(
        **{
            key: min(
                10.0,
                max(0.0, value + overrides.get(key, 0) + (clear_bonus if key == "waveclear_lv1" else 0.0)),
            )
            for key, value in scores.items()
        }
    )


@dataclass(frozen=True)
class HeroFacts:
    carry: bool
    engage: bool
    diver: bool
    poke: bool
    heal: bool
    team_healer: bool
    shield: bool
    control: bool
    suppress: bool
    mobile: bool
    damage: tuple[float, ...]
    macro: HeroMacroProfile


@lru_cache(maxsize=2)
def _hero_facts(heroes_path: Path, skills_path: Path) -> dict[str, HeroFacts]:
    catalog = json.loads(heroes_path.read_text(encoding="utf-8"))
    skills_by_hero = json.loads(skills_path.read_text(encoding="utf-8"))["heroes"]
    mechanics = extract_all_hero_skill_mechanics(skills_by_hero)
    try:
        status_data = json.loads(heroes_path.with_name("hero_status_lv1.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        status_data = {}
    statuses = status_data.get("heroes", {}) if isinstance(status_data, dict) else {}
    profiles = _macro_knowledge().get("hero_macro_profiles", {})
    facts = {}
    for hero in catalog:
        name = hero["name"]
        role = hero["primary_role"]
        features = hero["features"]
        specialty = (hero.get("specialty") or "").lower()
        skills = skills_by_hero.get(name, hero.get("skills", []))
        effects = [mechanics.get((name, skill["slot"]), {}) for skill in skills]
        sources = Counter(skill.get("damage_type") for skill in skills)
        carry = role in {"Carry", "Marksman"}
        control = features["has_hard_cc"] or features["has_suppress"]
        mobile = features["has_mobility"]
        if carry:
            # Include sustained basic attacks unless the kit lists only magic damage.
            sources["magic" if sources["magic"] and not sources["physical"] else "physical"] += 1
        total = sum(sources[d] for d in DAMAGE_TYPES) or 1
        facts[name] = HeroFacts(
            carry=carry,
            engage=control and (role == "Tank" or "initiat" in specialty),
            diver=mobile and (role == "Assassin" or hero.get("secondary_role") == "Assassin"),
            poke=hero.get("attack_range") == "Ranged"
            and (role == "Mage" or "harass" in specialty or "poke" in specialty or name == "Elsu"),
            heal=name in ANTI_HEAL_HEROES,
            team_healer=name in TEAM_HEALER_HEROES,
            shield=features["has_shield"] or any("shield_base" in effect for effect in effects),
            control=control,
            suppress=features["has_suppress"],
            mobile=mobile,
            damage=tuple(sources[d] / total for d in DAMAGE_TYPES),
            macro=_score_hero_macro(hero, skills, statuses.get(name, {}), mechanics, profiles.get(name)),
        )
    return facts
