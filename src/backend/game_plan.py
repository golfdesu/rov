"""Rules-based draft coaching from the hero catalog and served draft graph."""

import asyncio
import hashlib
import json
import re
from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations, permutations
from math import log
from pathlib import Path
from typing import Any, Literal
from unicodedata import category

import httpx

from src.backend.predictor import RoVDraftPredictor
from src.backend.schemas import (
    COACH_BRIEF_FIELD_MAX,
    COACH_BRIEF_HEADLINE_MAX,
    CoachBrief,
    CoachBriefDraft,
    GamePlanAlert,
    GamePlanArchetype,
    GamePlanCombo,
    GamePlanLane,
    GamePlanLateMacroCall,
    GamePlanLateMacroKind,
    GamePlanMacroCall,
    GamePlanMacroKind,
    GamePlanMacroStatus,
    GamePlanRequest,
    GamePlanResponse,
    GamePlanTempo,
    LaneKey,
)
from src.backend.skill_mechanics import extract_all_hero_skill_mechanics

LANES: tuple[LaneKey, ...] = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")
DAMAGE_TYPES = ("physical", "magic", "true")
EDGE_THRESHOLD = 0.02
COACH_PROMPT_VERSION = 4
COACH_PROVIDER_TIMEOUT = 12.0
COUNTER_ITEM_HINTS = {
    "anti_heal": ("Curse of Death", "Soul Scroll"),
    "cleanse": ("Support Cleanse item (team cleanse)", "Purify (self cleanse)"),
}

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

TEAMFIGHT = {
    "wombo_combo": (
        "คุมทางแคบใกล้จุดเกิดมังกร/ดาร์ก ให้คนเปิดไฟต์ก่อน แล้วค่อยลงสกิลวงกว้างตาม",
        "Control a choke point near the Abyssal Dragon or Dark Slayer. Let your initiator go first, then layer your area skills.",
    ),
    "dive_mobility": (
        "เข้าจากสองมุมพร้อมกัน รอให้แนวหลังใช้สกิลหนีแล้วค่อยตาม เก็บสกิลหนึ่งไว้ถอย",
        "Attack from two angles together. Wait for the backline to use its escape and keep one skill to get out.",
    ),
    "poke_siege": (
        "ดันครีปแล้วค่อยโป๊ก คุมพุ่มข้างก่อนเดินตีป้อม",
        "Push the wave and chip away from range. Cover the flanks before stepping up to the tower.",
    ),
    "hyper_sustain": (
        "ยืนในระยะช่วยกันได้ ค่อย ๆ แลกเลือดแล้วถอยมาฟื้นก่อนกลับเข้าไฟต์",
        "Stay in range to help each other. Trade in bursts, recover, then re-enter together.",
    ),
    "balanced": (
        "ดันครีปแล้วคุมพุ่มก่อนเปิดไฟต์ ให้แนวหน้าบังแครี่และเก็บสกิล CC ไว้กันตัวล้วง",
        "Push a wave and secure vision before fighting. Let the frontline screen and save control for threats to your carry.",
    ),
}
AGAINST = {
    "wombo_combo": (
        "เว้นระยะกัน และรอให้ฝั่งตรงข้ามใช้สกิลเปิดก่อนเข้า",
        "Spread out and wait for the enemy to spend its engage before committing.",
    ),
    "dive_mobility": (
        "คุมพุ่มข้างแล้วเก็บสกิล CC ไว้กันตัวล้วง",
        "Watch the flanks and hold a control skill for the hero diving your backline.",
    ),
    "poke_siege": (
        "เข้าผ่านพุ่มหรือเข้าจากด้านข้าง ลดเวลาที่ต้องเดินรับสกิลตรง ๆ",
        "Approach through brush or from the side to avoid taking poke on the way in.",
    ),
    "hyper_sustain": (
        "โฟกัสเป้าเดียวแล้วลงดาเมจพร้อมกันตอนสกิลฮีลอีกฝั่งติดคูลดาวน์",
        "Focus one target and burst together while the enemy's recovery skills are on cooldown.",
    ),
    "balanced": ("เห็นแนวหลังก่อนค่อยใช้สกิลเปิด", "Locate their backline before using your engage."),
}
TIMING = {
    "early": (
        "ต้นเกมให้ช่วยเลนที่ได้เปรียบ ดันครีปก่อนเข้าแม่น้ำ แล้วใช้พื้นที่ที่คุมได้ไปเอาป้อมหรือออปเจกต์",
        "Play around a favorable lane early. Push the wave before moving into river, then turn that space into a tower or objective.",
    ),
    "mid": (
        "กลางเกมให้รวมทีมตอนอัลติพร้อม ดันครีปก่อน แล้วค่อยคุมพื้นที่รอบมังกร/ดาร์ก",
        "Group when ultimates are ready in the mid game. Push waves first, then set up around the Abyssal Dragon or Dark Slayer.",
    ),
    "late": (
        "รักษาป้อมแล้วฟาร์มรอให้ตัวแบกได้ไอเทมหลัก ระหว่างนี้เลี่ยงไฟต์ยาว",
        "Protect towers and farm toward your damage dealers' core items. Avoid forcing extended fights before then.",
    ),
    "even": (
        "เลือกไฟต์ตอนครีปดันและสกิลหลักพร้อม ถ้าอีกทีมคุมพื้นที่ได้ก่อน ให้ไปแลกออปเจกต์อีกฝั่งของแผนที่",
        "Fight with pushed waves and key abilities ready. If you lose setup, trade for an objective across the map.",
    ),
}

MACRO_HEADLINES = {
    "mid_prio": ("ชิงจังหวะเดินจากเลนกลาง", "Mid priority"),
    "river_control": ("ไฟต์ 3v3 กลางแม่น้ำ", "River 3v3"),
    "jungle_invade": ("เวดป่าและกันบัฟแรก", "Jungle invade and defense"),
    "first_objective": ("มังกร / ดาร์กแรก", "First Dragon / Dark Slayer"),
}
MACRO_DETAILS = {
    "mid_prio": {
        "advantage": (
            "มีโอกาสเคลียร์เวฟแรกก่อน ใช้จังหวะนั้นคุมแม่น้ำหรือเดินช่วยเลนข้าง",
            "Look to clear the first wave faster, then rotate into river or toward a side lane.",
        ),
        "caution": (
            "เมจและโรมอีกฝั่งมีโอกาสเดินก่อน อย่าเดินเช็กพุ่มแม่น้ำคนเดียว",
            "Their mid and support can move first. Avoid checking river brush alone.",
        ),
        "even": (
            "เลนกลางเคลียร์สูสี ให้โรมช่วยดันเวฟแรกเพื่อชิงจังหวะเดิน",
            "Mid clear looks close. Have support help push the first wave to move first.",
        ),
    },
    "river_control": {
        "advantage": (
            "กลาง ป่า และโรมมีจังหวะบวกช่วงเลเวล 1–2 คุมพุ่มก่อนแย่งพื้นที่แม่น้ำ",
            "Mid, jungle, and support can contest at levels 1–2. Take brush control before fighting for river.",
        ),
        "caution": (
            "แกนกลางอีกฝั่งมีโอกาสบวกต้นเกมดีกว่า เลี่ยงไฟต์ 3v3 ก่อนเลเวล 4 แล้วฟาร์มแลกพื้นที่",
            "Their trio has the early edge. Avoid a river 3v3 before level 4 and farm across the map.",
        ),
        "even": (
            "รอให้กลางกับโรมเดินถึงพร้อมป่า แล้วค่อยตัดสินใจเข้าไฟต์",
            "Let mid, jungle, and support arrive together before committing.",
        ),
    },
    "jungle_invade": {
        "advantage": (
            "มีจังหวะกดดันบัฟแรกได้ ถ้าเคลียร์กลางก่อนและเห็นตำแหน่งป่าอีกฝั่ง",
            "Look to pressure their first buff if mid clears first and you know where their jungler is.",
        ),
        "caution": (
            "ระวังโดนเวด ให้โรมกับเมจช่วยเช็กทางเข้าป่าก่อนเริ่มบัฟแรก",
            "Watch for an invade. Have support and mid check the jungle entrances before starting your first buff.",
        ),
        "even": (
            "เปิดฟาร์มตามปกติ เช็กตำแหน่งป่าอีกฝั่งก่อนข้ามไปเช็กบัฟ",
            "Open with a normal clear. Locate their jungler before crossing to check a buff.",
        ),
    },
}
MACRO_CHECK_LANES = (
    "เช็กตำแหน่งฮีโร่ในเลนที่ยังไม่ชัดก่อนวางแผนเดิน",
    "Confirm the unclear lane assignments before planning a rotation.",
)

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

LATE_MACRO_HEADLINES: dict[GamePlanLateMacroKind, tuple[str, str]] = {
    "split_push": ("แยกดัน / 1-3-1", "Split push / 1-3-1"),
    "objective_setup": ("คุมดาร์ก / มังกรใหญ่", "Dark Slayer / Dragon setup"),
    "global_pressure": ("เดินเกมข้ามแผนที่ / Global", "Global & map pressure"),
}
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


def _duo_tempo_delta(duo_curves: dict[str, dict[str, Any]], picks: list[str], wr_key: str) -> float:
    deltas: list[float] = []
    for a, b in combinations(sorted(picks), 2):
        entry = duo_curves.get(f"{a}|{b}")
        if entry is not None and wr_key in entry:
            deltas.append(float(entry[wr_key]) - 0.5)
    return sum(deltas) / len(deltas) if deltas else 0.0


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


def _archetype(team: list[HeroFacts]) -> GamePlanArchetype:
    sustain_qualifies = any(h.team_healer for h in team) or sum(h.heal for h in team) >= 2
    sustain_score = (
        3 * sum(h.team_healer for h in team)
        + sum(h.heal and not h.team_healer for h in team)
        + sum(h.shield for h in team)
        if sustain_qualifies
        else 0
    )
    scores: dict[GamePlanArchetype, int] = {
        "wombo_combo": sum(h.engage for h in team) + sum(h.control and not h.suppress for h in team),
        "dive_mobility": 2 * sum(h.diver for h in team),
        "poke_siege": 2 * sum(h.poke for h in team),
        "hyper_sustain": sustain_score,
    }
    best = max(scores, key=scores.__getitem__)
    return best if scores[best] >= 4 else "balanced"


def _tempo(team: list[HeroFacts]) -> tuple[int, int, int]:
    return (
        sum(2 * h.diver + h.mobile + (h.control and not h.carry) for h in team),
        sum(2 * h.engage + h.control + h.poke for h in team),
        sum(3 * h.carry + h.shield + h.heal + bool(h.damage[2]) for h in team),
    )


def _combo(a: str, b: str, facts: dict[str, HeroFacts]) -> GamePlanCombo:
    first, second = facts[a], facts[b]
    if first.control and second.control:
        return GamePlanCombo(heroes=(a, b), kind="chain_control")
    if first.carry and (second.heal or second.shield or second.control):
        return GamePlanCombo(heroes=(b, a), kind="protect_carry")
    if second.carry and (first.heal or first.shield or first.control):
        return GamePlanCombo(heroes=(a, b), kind="protect_carry")
    if first.engage or second.engage:
        return GamePlanCombo(heroes=(a, b) if first.engage else (b, a), kind="follow_up")
    return GamePlanCombo(heroes=(a, b), kind="coordinate")


def _lanes_for(picks: list[str], assignments: dict[str, LaneKey], predictor: RoVDraftPredictor) -> dict[LaneKey, str]:
    lanes: dict[LaneKey, str] = {}
    explicit: dict[LaneKey, list[str]] = {}
    primary: dict[str, list[str]] = {}
    ordered_picks = sorted(picks)
    for hero in ordered_picks:
        if hero in assignments:
            explicit.setdefault(assignments[hero], []).append(hero)
        else:
            primary.setdefault(predictor.draft_primary_lane(hero), []).append(hero)

    for lane in LANES:
        candidates = explicit.get(lane, primary.get(lane, []))
        if len(candidates) == 1:
            lanes[lane] = candidates[0]

    assigned = set(lanes.values())
    remaining = [hero for hero in ordered_picks if hero not in assignments and hero not in assigned]
    if remaining:
        # Preserve explicit choices, including unresolved collisions in legacy drafts.
        open_lanes = [lane for lane in LANES if lane not in lanes and lane not in explicit]
        scores = {
            hero: {lane: log(max(predictor.draft_lane_probability(hero, lane), 1e-6)) for lane in open_lanes}
            for hero in remaining
        }
        # One team has at most five picks, so evaluate at most 5! assignments.
        best = max(
            permutations(open_lanes, len(remaining)),
            key=lambda order: sum(scores[hero][lane] for hero, lane in zip(remaining, order, strict=True)),
        )
        lanes.update(zip(best, remaining, strict=True))
    return lanes


def _threats(enemies: list[str], facts: dict[str, HeroFacts]) -> list[GamePlanAlert]:
    alerts = []
    for kind, names in (
        ("anti_heal", [name for name in enemies if facts[name].heal]),
        ("suppress", [name for name in enemies if facts[name].suppress]),
        ("cleanse", [name for name in enemies if facts[name].control and not facts[name].suppress]),
    ):
        if names:
            alerts.append(GamePlanAlert(kind=kind, heroes=names))
    damage = [sum(facts[name].damage[i] for name in enemies) for i in range(len(DAMAGE_TYPES))]
    total = sum(damage)
    for i, kind in enumerate(("physical_defense", "magic_defense")):
        if total and damage[i] / total > 0.7:
            alerts.append(GamePlanAlert(kind=kind))
    return alerts


def _macro_status(margin: float, threshold: float) -> GamePlanMacroStatus:
    return "advantage" if margin >= threshold else "caution" if margin <= -threshold else "even"


def _build_early_macro(lanes: list[GamePlanLane], facts: dict[str, HeroFacts], lang: int) -> list[GamePlanMacroCall]:
    ally = {row.lane: row.ally for row in lanes if row.ally}
    enemy = {row.lane: row.enemy for row in lanes if row.enemy}
    ally_profile = {lane: facts[hero].macro for lane, hero in ally.items()}
    enemy_profile = {lane: facts[hero].macro for lane, hero in enemy.items()}
    calls: list[GamePlanMacroCall] = []

    def add(kind: GamePlanMacroKind, status: GamePlanMacroStatus, detail: tuple[str, str], heroes: list[str]) -> None:
        calls.append(
            GamePlanMacroCall(
                kind=kind, status=status, headline=MACRO_HEADLINES[kind][lang], detail=detail[lang], heroes=heroes
            )
        )

    mid_heroes = [team["Mid"] for team in (ally, enemy) if "Mid" in team]
    mid_margin = 0.0
    if all("Mid" in team and "Roam" in team for team in (ally_profile, enemy_profile)):
        mid_margin = (
            ally_profile["Mid"].waveclear_lv1
            + 0.25 * ally_profile["Roam"].waveclear_lv1
            - enemy_profile["Mid"].waveclear_lv1
            - 0.25 * enemy_profile["Roam"].waveclear_lv1
        )
        mid_status = _macro_status(mid_margin, 0.75)
        add("mid_prio", mid_status, MACRO_DETAILS["mid_prio"][mid_status], mid_heroes)
    else:
        add("mid_prio", "caution", MACRO_CHECK_LANES, mid_heroes)

    core_heroes = [ally[lane] for lane in MACRO_CORE if lane in ally]
    objective_heroes = [ally[lane] for lane in ("Jungle", "Dragon_Lane", "Roam") if lane in ally]
    if any(lane not in team for lane in MACRO_CORE for team in (ally_profile, enemy_profile)):
        add("river_control", "caution", MACRO_CHECK_LANES, core_heroes)
        add("jungle_invade", "caution", MACRO_CHECK_LANES, core_heroes)
        add("first_objective", "caution", MACRO_CHECK_LANES, objective_heroes)
        return calls

    ally_fight = sum(ally_profile[lane].skirmish_lv1_2 for lane in MACRO_CORE) / 3
    enemy_fight = sum(enemy_profile[lane].skirmish_lv1_2 for lane in MACRO_CORE) / 3
    river_margin = ally_fight - enemy_fight
    river_status = _macro_status(river_margin, 0.7)
    add("river_control", river_status, MACRO_DETAILS["river_control"][river_status], core_heroes)

    ally_pressure, enemy_pressure = (
        (2 * team["Jungle"].invade_power + team["Mid"].invade_power + team["Roam"].invade_power) / 4
        for team in (ally_profile, enemy_profile)
    )
    ally_hold = 0.6 * ally_profile["Jungle"].invade_power + 0.4 * ally_fight
    enemy_hold = 0.6 * enemy_profile["Jungle"].invade_power + 0.4 * enemy_fight
    ally_invade, enemy_invade = ally_pressure - enemy_hold, enemy_pressure - ally_hold
    invade_status: GamePlanMacroStatus = "even"
    # A stronger invade still needs a playable mid wave. Favor opening safely in a close contest.
    if ally_invade >= 0.8 and ally_invade - enemy_invade >= 0.5 and mid_margin >= -0.75:
        invade_status = "advantage"
    elif enemy_invade >= 0.8 and enemy_invade - ally_invade >= 0.5 and mid_margin <= 0.75:
        invade_status = "caution"
    knowledge = _macro_knowledge()
    profiles = knowledge.get("hero_macro_profiles", {})
    rules = knowledge.get("patch_rules", {})
    obj_min = rules.get("first_objective_min", "2:00")
    shield_min = rules.get("tower_shield_end_min", "4:00")
    ally_jg_buff = profiles.get(ally["Jungle"], {}).get("start_buff")
    enemy_jg_buff = profiles.get(enemy["Jungle"], {}).get("start_buff")
    invade_detail = MACRO_DETAILS["jungle_invade"][invade_status]
    if invade_status == "advantage" and enemy_jg_buff == "blue":
        invade_detail = (
            "ป่าอีกฝั่งพึ่งบัฟฟ้า หากเคลียร์กลางก่อนให้กดดันฝั่งบัฟฟ้าและเช็กตำแหน่งป่าตั้งแต่ต้นเกม",
            "Their jungler relies on Blue buff. If mid clears first, pressure their Blue side early.",
        )
    elif invade_status == "advantage" and enemy_jg_buff == "red":
        invade_detail = (
            "ป่าอีกฝั่งเปิดบัฟแดงบ่อย หากเคลียร์กลางก่อนให้เช็กฝั่งแดงหรือเวดบัฟอีกฝั่งสวน",
            "Their jungler often starts Red. If mid clears first, contest their Red side or trade buffs.",
        )
    elif invade_status == "caution" and ally_jg_buff == "blue":
        invade_detail = (
            "ป่าเราพึ่งบัฟฟ้าและเสี่ยงโดนเวด ให้โรมกับเมจเช็กทางเข้าบัฟฟ้าก่อนเริ่มฟาร์ม",
            "Your jungler needs Blue buff and faces invade pressure. Have support and mid guard Blue entrances.",
        )
    elif invade_status == "caution" and ally_jg_buff == "red":
        invade_detail = (
            "ระวังโดนเวดต้นเกม ให้โรมช่วยเช็กทางเข้าบัฟแดงและพร้อมสลับไปเอาบัฟฝั่งตรงข้าม",
            "Watch for an early invade. Have support check Red entrances and be ready to split the map.",
        )
    add("jungle_invade", invade_status, invade_detail, core_heroes)

    if "Dragon_Lane" not in ally_profile or "Dragon_Lane" not in enemy_profile:
        add("first_objective", "caution", MACRO_CHECK_LANES, objective_heroes)
        return calls

    ally_burn, enemy_burn = (
        (2 * team["Jungle"].objective_burn + 2 * team["Dragon_Lane"].objective_burn + team["Mid"].objective_burn) / 5
        for team in (ally_profile, enemy_profile)
    )
    lv4_power = knowledge.get("hero_lv4_power", {})
    lv4_weights = (("Jungle", 0.35), ("Mid", 0.25), ("Dragon_Lane", 0.25), ("Roam", 0.15))
    ally_lv4 = sum(float(lv4_power.get(ally.get(ln, ""), 5.0)) * w for ln, w in lv4_weights)
    enemy_lv4 = sum(float(lv4_power.get(enemy.get(ln, ""), 5.0)) * w for ln, w in lv4_weights)
    edges = {row.lane: row.edge for row in lanes}
    side_priority = {"strong": 1, "weak": -1}.get(edges["Dragon_Lane"], 0) + {"strong": 1, "weak": -1}.get(
        edges["DS_Lane"], 0
    )
    objective_status = _macro_status(
        0.65 * river_margin + 0.55 * (ally_burn - enemy_burn) + 0.6 * side_priority + 0.25 * (ally_lv4 - enemy_lv4),
        0.65,
    )
    if river_status == "caution":
        objective_status = "caution"
    elif objective_status == "advantage" and edges["Dragon_Lane"] == "weak" and edges["DS_Lane"] != "strong":
        objective_status = "even"
    if objective_status == "advantage" and edges["DS_Lane"] == "strong" and edges["Dragon_Lane"] != "strong":
        detail = (
            f"เล่นรอบฝั่งออฟเลนที่ได้เปรียบ คุมทางเข้าดาร์กก่อนนาที {obj_min} แล้วค่อยเริ่มเมื่อเห็นป่าอีกฝั่ง",
            f"Play around your stronger offlane. Set up near Dark Slayer before {obj_min} and start only when you see their jungler.",
        )
        objective_heroes = [ally[lane] for lane in ("Jungle", "DS_Lane", "Roam")]
    elif objective_status == "advantage":
        if ally["Dragon_Lane"] == "Eland'orr":
            detail = (
                f"ดันเวฟ Dragon ด้วย Eland'orr (หัวร้อน) เพื่อชิงจังหวะเบิร์นมังกรนาที {obj_min} ก่อน แล้วรอเร่งตีป้อมเมื่อเกราะป้อมหมด {shield_min}",
                f"Push Dragon Lane with Eland'orr (Roar) to burst {obj_min} Dragon early, then press towers once armor drops at {shield_min}.",
            )
        else:
            detail = (
                f"ดันเวฟข้างก่อนมังกรเกิดนาที {obj_min} แล้วคุมจังหวะเก็บออปเจกต์ต่อ เพื่อรอเร่งตีป้อมเมื่อเกราะป้อมหมดนาที {shield_min}",
                f"Push side waves before {obj_min} Dragon to secure objective control, then press towers once armor drops at {shield_min}.",
            )
    elif objective_status == "caution":
        if enemy["Dragon_Lane"] == "Eland'orr":
            detail = (
                f"ระวัง Eland'orr (หัวร้อน) เทรดและเบิร์นมังกรนาที {obj_min} เร็ว ถ้าอีกฝั่งลงก่อนให้ดันเวฟหรือแลกออปเจกต์อีกฝั่ง แล้วค่อยกดดันป้อมช่วงเกราะป้อมหมด {shield_min}",
                f"Watch Eland'orr's Roar trades and fast {obj_min} Dragon burn. If they start first, shove waves or trade cross-map, then pressure towers at {shield_min} armor drop.",
            )
        else:
            detail = (
                f"ถ้าอีกฝั่งลงมังกรนาที {obj_min} ก่อน ให้ดันเวฟหรือแลกออปเจกต์อีกฝั่งแทนการฝืนแย่ง แล้วค่อยกดดันป้อมช่วงเกราะป้อมหมด {shield_min}",
                f"If they start {obj_min} Dragon first, shove waves or trade cross-map instead of forcing a contest, then pressure towers at {shield_min} armor drop.",
            )
    else:
        if ally["Dragon_Lane"] == "Eland'orr":
            detail = (
                f"ใช้จังหวะ Eland'orr (หัวร้อน) ชิงเทรดเลน Dragon ก่อนนาที {obj_min} แล้วดึงป่ากับโรมมาคุมโซนเปิดมังกร",
                f"Use Eland'orr's Roar trade window in Dragon Lane before {obj_min}, then bring jungle and support to secure the pit.",
            )
        elif enemy["Dragon_Lane"] == "Eland'orr":
            detail = (
                f"ระวัง Eland'orr (หัวร้อน) เทรดเลน Dragon ก่อนนาที {obj_min} ให้ป่ากับโรมเช็กฝั่งมังกรก่อนเริ่มออปเจกต์",
                f"Watch Eland'orr's Roar trade window in Dragon Lane before {obj_min}; bring jungle and support toward Dragon before starting.",
            )
        else:
            detail = (
                f"ดูว่าเลนไหนดันเวฟได้ก่อนนาที {obj_min} แล้วให้ป่ากับโรมเดินไปฝั่งนั้นก่อนเริ่มออปเจกต์",
                f"Play toward the lane that pushes first around {obj_min}. Move jungle and support there before starting.",
            )
    add("first_objective", objective_status, detail, objective_heroes)
    return calls


def _build_mid_late_macro(
    allies: list[str],
    enemies: list[str],
    lanes: list[GamePlanLane],
    facts: dict[str, HeroFacts],
    margins: list[float],
    lang: int,
) -> list[GamePlanLateMacroCall]:
    calls: list[GamePlanLateMacroCall] = []

    def add(
        kind: GamePlanLateMacroKind, status: GamePlanMacroStatus, detail: tuple[str, str], heroes: list[str]
    ) -> None:
        calls.append(
            GamePlanLateMacroCall(
                kind=kind, status=status, headline=LATE_MACRO_HEADLINES[kind][lang], detail=detail[lang], heroes=heroes
            )
        )

    edges = {row.lane: row.edge for row in lanes}
    ally_by_lane = {row.lane: row.ally for row in lanes if row.ally}
    enemy_by_lane = {row.lane: row.enemy for row in lanes if row.enemy}

    # 1. Split push / 1-3-1
    ally_split = sorted(hero for hero in allies if hero in SPLIT_PUSH_HEROES)
    enemy_split = sorted(hero for hero in enemies if hero in SPLIT_PUSH_HEROES)
    ds_edge = {"strong": 1.0, "weak": -1.0}.get(edges.get("DS_Lane", "even"), 0.0)
    split_status = _macro_status((len(ally_split) - len(enemy_split)) + 0.75 * ds_edge, 0.75)
    if split_status == "advantage" and not ally_split:
        split_status = "even"
    elif split_status == "caution" and not enemy_split:
        split_status = "even"
    if split_status == "advantage":
        split_detail = (
            "ดันครีปเลนข้างสุดทางแล้วดึงตัวกันมา ก่อนเดินอ้อมเข้าไฟต์ 5v4 หรือตีป้อมอีกฝั่ง",
            "Push a side wave deep to draw a defender, then flank for a 5v4 or pressure an opposite tower.",
        )
        split_heroes = ally_split[:3]
    elif split_status == "caution":
        split_detail = (
            "อีกฝั่งมีตัวแยกดันแรง อย่าเสียเวลาไฟต์ยืดเยื้อ คุมเวฟข้างไว้ก่อนเกิดออปเจกต์ใหญ่",
            "Their split threat is high. Keep side waves caught before objectives and avoid stalled fights.",
        )
        split_heroes = enemy_split[:3]
    else:
        split_detail = (
            "ดันครีปเลนข้างให้ข้ามกลางแม่น้ำก่อนรวมทีม อย่าเปิดไฟต์ขณะที่ป้อมข้างโดนดันติดตัว",
            "Push side waves past river before grouping; avoid fighting while enemy waves crash your side towers.",
        )
        split_heroes = ally_split[:2] or ([ally_by_lane["DS_Lane"]] if "DS_Lane" in ally_by_lane else [])
    add("split_push", split_status, split_detail, split_heroes)

    # 2. Objective setup (Dark Slayer / Abyssal Dragon)
    def _team_burn(by_lane: dict[LaneKey, str], roster: list[str]) -> float:
        if all(lane in by_lane for lane in ("Jungle", "Dragon_Lane", "Mid")):
            return (
                2 * facts[by_lane["Jungle"]].macro.objective_burn
                + 2 * facts[by_lane["Dragon_Lane"]].macro.objective_burn
                + facts[by_lane["Mid"]].macro.objective_burn
            ) / 5
        return sum(facts[hero].macro.objective_burn for hero in roster) / max(len(roster), 1)

    ally_burn = _team_burn(ally_by_lane, allies)
    enemy_burn = _team_burn(enemy_by_lane, enemies)
    mid_late_tempo = (margins[1] + margins[2]) / 2
    obj_status = _macro_status(0.6 * (ally_burn - enemy_burn) + 0.35 * mid_late_tempo, 0.65)
    obj_heroes = [ally_by_lane[lane] for lane in ("Jungle", "Dragon_Lane", "Roam") if lane in ally_by_lane] or sorted(
        allies
    )[:3]
    rules = _macro_knowledge().get("patch_rules", {})
    inf_min = rules.get("infinite_slayer_min", "8:00")
    god_min = rules.get("god_slayer_min", "15:00")
    if obj_status == "advantage":
        obj_detail = (
            f"มีดาเมจเบิร์นและคุมพื้นที่ช่วง {inf_min} (Infinite Slayer) ถึง {god_min} (God Slayer) ดันกลางกับข้างแล้วคุมพุ่มรอบดาร์กเพื่อซุ่มเปิดหรือเร่งปิด",
            f"You win {inf_min} Infinite Slayer / {god_min} God Slayer burn and setup. Shove mid and a side lane, hold pit vision, and ambush or melt it.",
        )
    elif obj_status == "caution":
        obj_detail = (
            f"อีกฝั่งปิดดาร์กช่วง {inf_min}/{god_min} ได้เร็วและสู้หน้าหลุมได้เปรียบ เช็กพุ่มจากระยะไกลหรือดันแลกป้อมอีกฝั่งแทนการฝืนแย่ง 50/50",
            f"They melt {inf_min}/{god_min} Slayer faster. Scout safely from range or trade cross-map towers instead of forcing a 50/50 pit fight.",
        )
    else:
        obj_detail = (
            f"ดันเวฟให้สูงก่อนรอบ {inf_min} (Infinite Slayer) และ {god_min} (God Slayer) เก็บสกิลใหญ่กับ Punish ไว้จังหวะปิดออปเจกต์",
            f"Shove waves before {inf_min} Infinite Slayer and {god_min} God Slayer, and save key ultimates plus Punish to secure the pit.",
        )
    add("objective_setup", obj_status, obj_detail, obj_heroes)

    # 3. Global & map pressure
    ally_global = sorted(hero for hero in allies if hero in GLOBAL_PRESSURE_HEROES)
    enemy_global = sorted(hero for hero in enemies if hero in GLOBAL_PRESSURE_HEROES)
    global_status = _macro_status(len(ally_global) - len(enemy_global), 1.0)
    if global_status == "advantage":
        if "Rouie" in ally_global:
            global_detail = (
                "ใช้คอมโบวาร์ปของ Rouie กดดัน 2 เลนสลับกัน เติมเลือดกลับบ่อแล้ววนเข้าไฟต์ต่อได้ทันที",
                "Use Rouie's portals to pressure two lanes, reset to base, and immediately rejoin fights at full HP.",
            )
        elif any(hero in GLOBAL_JOIN_HEROES for hero in ally_global):
            global_detail = (
                "เล่นแผน 1-4 ให้ตัวมีอัลติ Global ดันเลนไกลสุด แล้ววาร์ป/พุ่งเติมเมื่อเริ่มเปิดไฟต์อีกฝั่ง",
                "Run a 1-4 split with your global hero on the far lane, then collapse into fights when a skirmish starts.",
            )
        else:
            global_detail = (
                "เคลื่อนที่ข้ามเลนเร็วกว่าอีกฝั่ง กดดันเวฟข้างแล้วรีบมารวมตีไฟต์คนเยอะกว่า",
                "Your cross-map rotation is faster. Shove side waves and collapse first to force outnumbered fights.",
            )
        global_heroes = ally_global[:3]
    elif global_status == "caution":
        global_detail = (
            "อีกฝั่งเติมไฟต์ข้ามแมปได้เร็ว ระวังการดันเดี่ยวล้ำหน้าเมื่อไม่เห็นตัว Global หรือตัวเคลื่อนที่เร็วของอีกฝั่ง",
            "Enemy global and fast-roam threat is high. Avoid overextending solo in side lanes without tracking them on the map.",
        )
        global_heroes = enemy_global[:3]
    else:
        global_detail = (
            "เคลียร์เวฟกลางก่อนเดินเติมเลนข้างเพื่อชิงจังหวะคนเยอะกว่า ไม่ทิ้งป้อมกลางโล่งก่อนย้ายฝั่ง",
            "Clear mid wave before rotating to side lanes so you arrive with numbers without conceding mid tower.",
        )
        global_heroes = (ally_global[:2] + enemy_global[:2])[:3] or [
            ally_by_lane[lane] for lane in ("Mid", "Roam") if lane in ally_by_lane
        ]
    add("global_pressure", global_status, global_detail, global_heroes)
    return calls


def build_game_plan(
    request: GamePlanRequest, predictor: RoVDraftPredictor, heroes_path: Path, skills_path: Path
) -> GamePlanResponse:
    blue, red = (predictor.resolve_heroes(picks) for picks in (request.blue_picks, request.red_picks))
    if len(set(blue + red)) != 10:
        raise ValueError("A game plan requires ten distinct picked heroes")
    # Archived drafts may contain a pick also listed as a ban. Only the final lineups drive the plan.
    predictor.resolve_heroes(request.blue_bans + request.red_bans)
    facts = _hero_facts(heroes_path, skills_path)
    assignments = {}
    for name, lane in request.pick_lanes.items():
        resolved = predictor.resolve_heroes([name])[0]
        if resolved not in blue + red or (resolved in assignments and assignments[resolved] != lane):
            raise ValueError("Lane assignments must match picked heroes")
        assignments[resolved] = lane
    allies, enemies = (blue, red) if request.perspective == "blue" else (red, blue)
    ally_facts, enemy_facts = ([facts[name] for name in picks] for picks in (allies, enemies))
    ally_style, enemy_style = _archetype(ally_facts), _archetype(enemy_facts)
    knowledge = _macro_knowledge()
    curves = knowledge.get("hero_tempo_curves", {})
    duo_curves = knowledge.get("duo_tempo_curves", {})
    ally_struct, enemy_struct = _tempo(ally_facts), _tempo(enemy_facts)
    margins: list[float] = []
    for idx, wr_key in enumerate(("early_wr", "mid_wr", "late_wr")):
        ally_wr = sum(curves.get(name, {}).get(wr_key, 0.5) for name in allies) / 5
        enemy_wr = sum(curves.get(name, {}).get(wr_key, 0.5) for name in enemies) / 5
        ally_duo = _duo_tempo_delta(duo_curves, allies, wr_key)
        enemy_duo = _duo_tempo_delta(duo_curves, enemies, wr_key)
        margins.append(
            (ally_struct[idx] - enemy_struct[idx]) + (ally_wr - enemy_wr) * 28.0 + (ally_duo - enemy_duo) * 14.0
        )
    phases: tuple[Literal["early", "mid", "late"], ...] = ("early", "mid", "late")
    tempo = [
        GamePlanTempo(phase=phase, advantage="ally" if margin >= 2 else "enemy" if margin <= -2 else "even")
        for phase, margin in zip(phases, margins, strict=True)
    ]
    phase_index = margins.index(max(margins))
    timing = TIMING[phases[phase_index] if margins[phase_index] >= 2 else "even"]
    if margins[2] <= -2 and margins[phase_index] < 2:
        timing = (
            "อีกฝั่งน่าจะได้เปรียบเมื่อไอเทมครบ ใช้ครีปและพื้นที่รอบป้อมหาจังหวะก่อนถึงช่วงนั้น",
            "The enemy is better set up to scale. Use waves and tower pressure to create openings before their core items.",
        )

    lang = int(request.lang == "en")
    playbooks = {frozenset(entry["pair"]): entry for entry in knowledge.get("comp_playbooks", [])}
    combos: list[tuple[bool, float, GamePlanCombo]] = []
    for a, b in combinations(sorted(allies), 2):
        synergy, _ = predictor.draft_pair_edges(a, b)
        playbook = playbooks.get(frozenset((a, b)))
        if playbook is not None:
            combo = GamePlanCombo(
                heroes=(a, b),
                kind=playbook["kind"],
                note=playbook["en" if lang else "th"],
            )
            combos.append((True, synergy, combo))
        else:
            combo = _combo(a, b, facts)
            if synergy >= EDGE_THRESHOLD or combo.kind != "coordinate":
                combos.append((False, synergy, combo))
    combos.sort(
        key=lambda item: (item[0], item[1] >= EDGE_THRESHOLD, item[2].kind != "coordinate", item[1]),
        reverse=True,
    )

    lanes = []
    ally_lanes, enemy_lanes = (_lanes_for(picks, assignments, predictor) for picks in (allies, enemies))
    for lane in LANES:
        a, b = ally_lanes.get(lane), enemy_lanes.get(lane)
        edge: Literal["strong", "weak", "even", "unassigned"] = "unassigned"
        if a and b:
            _, graph_matchup = predictor.draft_pair_edges(a, b)
            lane_stats = _lookup_lane_matchup(knowledge, lane, a, b)
            matchup = 0.65 * lane_stats[0] + 0.35 * graph_matchup if lane_stats is not None else graph_matchup
            edge = "strong" if matchup >= EDGE_THRESHOLD else "weak" if matchup <= -EDGE_THRESHOLD else "even"
        lanes.append(GamePlanLane(lane=lane, ally=a, enemy=b, edge=edge))

    return GamePlanResponse(
        perspective=request.perspective,
        tempo=tempo,
        timing_advice=timing[lang],
        ally_archetype=ally_style,
        enemy_archetype=enemy_style,
        teamfight_plan=f"{TEAMFIGHT[ally_style][lang]} {AGAINST[enemy_style][lang]}",
        combos=[combo for _, _, combo in combos[:2]],
        lanes=lanes,
        alerts=_threats(enemies, facts),
        early_macro=_build_early_macro(lanes, facts, lang),
        mid_late_macro=_build_mid_late_macro(allies, enemies, lanes, facts, margins, lang),
    )


class CoachBriefFacts(GamePlanResponse):
    ally_heroes: list[str]
    enemy_heroes: list[str]
    counter_item_hints: dict[str, tuple[str, ...]]


def coach_brief_facts(
    request: GamePlanRequest, predictor: RoVDraftPredictor, heroes_path: Path, skills_path: Path, model: str
) -> tuple[str, CoachBriefFacts]:
    blue = sorted(predictor.resolve_heroes(request.blue_picks))
    red = sorted(predictor.resolve_heroes(request.red_picks))
    plan = build_game_plan(
        request.model_copy(update={"blue_picks": blue, "red_picks": red}),
        predictor,
        heroes_path,
        skills_path,
    )
    allies, enemies = (blue, red) if request.perspective == "blue" else (red, blue)
    facts = CoachBriefFacts(
        **plan.model_dump(),
        ally_heroes=allies,
        enemy_heroes=enemies,
        counter_item_hints={
            alert.kind: COUNTER_ITEM_HINTS[alert.kind] for alert in plan.alerts if alert.kind in COUNTER_ITEM_HINTS
        },
    )
    # The facts are included so a corrected lane or updated data cannot reuse an obsolete brief.
    identity = json.dumps([COACH_PROMPT_VERSION, model, request.lang, facts.model_dump()])
    return hashlib.sha256(identity.encode("utf-8")).hexdigest(), facts


class CoachProviderError(Exception):
    """The optional provider did not return a usable brief."""


def _trim_brief_text(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    prefix = text[: limit - 1]
    sentence_end = max((match.end() for match in re.finditer(r"[!?。！？]|[.]\s|\n", prefix)), default=0)
    if sentence_end >= limit // 2:
        return prefix[:sentence_end].rstrip()
    word_end = max((match.start() for match in re.finditer(r"\s+", prefix)), default=0)
    if word_end >= limit // 2:
        return prefix[:word_end].rstrip() + "…"
    # A line in Thai may have no explicit word breaks. Keep the final combining marks with their base.
    end = len(prefix)
    while end > 1 and category(text[end]).startswith("M"):
        end -= 1
    return prefix[:end].rstrip() + "…"


async def generate_coach_brief(
    facts: CoachBriefFacts, lang: Literal["th", "en"], model: str, api_key: str
) -> CoachBrief:
    language = "Thai" if lang == "th" else "English"
    instruction = (
        f"You are an Arena of Valor coach. Write a 30-second spoken brief in {language}. "
        "Keep the headline within 80 characters and each other field within 220 characters and one or two short sentences. "
        "Use only the provided fact JSON. Do not invent hero skills, patch notes, item names, timing, "
        "numbers or lane assignments that are absent from the facts. Use short, actionable sentences. "
        "Use the counter-item hints only for the matching alert. "
        "For early_game, use the early_macro calls to prioritize the first rotation, jungle defense or invade, "
        "and the opening objective. Keep their conditions and uncertainty. "
        "If a field has no supporting facts, say briefly that there is no specific advice for it. "
        "Return a JSON object matching the schema."
    )
    generation = {
        "candidateCount": 1,
        "maxOutputTokens": 1024,
        "responseMimeType": "application/json",
        "responseJsonSchema": CoachBrief.model_json_schema(),
    }
    if model.startswith("gemini-2.5-flash"):
        generation["thinkingConfig"] = {"thinkingBudget": 0}
    elif model == "gemini-3.5-flash-lite":
        generation["thinkingConfig"] = {"thinkingLevel": "minimal"}
    try:
        async with (
            asyncio.timeout(COACH_PROVIDER_TIMEOUT),
            httpx.AsyncClient(timeout=COACH_PROVIDER_TIMEOUT, follow_redirects=False) as client,
        ):
            response = await client.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                headers={"x-goog-api-key": api_key},
                json={
                    "systemInstruction": {"parts": [{"text": instruction}]},
                    "contents": [{"role": "user", "parts": [{"text": facts.model_dump_json()}]}],
                    "generationConfig": generation,
                },
            )
            response.raise_for_status()
            candidate = response.json()["candidates"][0]
            if candidate["finishReason"] not in {"STOP", "MAX_TOKENS"}:
                raise CoachProviderError("provider_unavailable")
            content = "".join(
                part["text"] for part in candidate["content"]["parts"] if "text" in part and not part.get("thought")
            )
            draft = CoachBriefDraft.model_validate_json(content)
            return CoachBrief.model_validate(
                {
                    field: _trim_brief_text(
                        text, COACH_BRIEF_HEADLINE_MAX if field == "headline" else COACH_BRIEF_FIELD_MAX
                    )
                    for field, text in draft.model_dump().items()
                }
            )
    except (TimeoutError, httpx.TimeoutException):
        raise CoachProviderError("provider_timeout") from None
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise CoachProviderError("provider_unavailable") from None
