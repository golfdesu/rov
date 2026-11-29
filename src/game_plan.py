"""Rules-based draft coaching from the hero catalog and served draft graph."""

import asyncio
import hashlib
import json
from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations
from pathlib import Path
from typing import Literal

import httpx

from src.predictor import RoVDraftPredictor
from src.schemas import (
    CoachBrief,
    GamePlanAlert,
    GamePlanArchetype,
    GamePlanCombo,
    GamePlanLane,
    GamePlanRequest,
    GamePlanResponse,
    GamePlanTempo,
    LaneKey,
)
from src.skill_mechanics import extract_all_hero_skill_mechanics

LANES: tuple[LaneKey, ...] = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")
DAMAGE_TYPES = ("physical", "magic", "true")
EDGE_THRESHOLD = 0.02
COACH_PROMPT_VERSION = 1
COACH_PROVIDER_TIMEOUT = 12.0

TEAMFIGHT = {
    "wombo_combo": (
        "คุมทางแคบใกล้วัตถุประสงค์ ให้คนเปิดเริ่มก่อน แล้วค่อยลงสกิลวงกว้างตาม",
        "Control a choke point near the objective. Let your initiator go first, then layer your area skills.",
    ),
    "dive_mobility": (
        "เข้าจากสองมุมพร้อมกัน รอให้แนวหลังใช้สกิลหนีแล้วค่อยตาม เก็บสกิลหนึ่งไว้ถอย",
        "Attack from two angles together. Wait for the backline to use its escape and keep one skill to get out.",
    ),
    "poke_siege": (
        "ดันครีปแล้วค่อยตอดเลือดจากระยะไกล คุมทางอ้อมก่อนเดินตีป้อม",
        "Push the wave and chip away from range. Cover the flanks before stepping up to the tower.",
    ),
    "hyper_sustain": (
        "ยืนในระยะช่วยกันได้ ค่อย ๆ แลกเลือดแล้วถอยมาฟื้นก่อนกลับเข้าไฟต์",
        "Stay in range to help each other. Trade in bursts, recover, then re-enter together.",
    ),
    "balanced": (
        "ดันครีปและคุมพุ่มก่อนเริ่มไฟต์ ให้แนวหน้ายืนบังและเก็บสกิลหยุดคนที่เข้าหาแครี่",
        "Push a wave and secure vision before fighting. Let the frontline screen and save control for threats to your carry.",
    ),
}
AGAINST = {
    "wombo_combo": (
        "เว้นระยะกัน และรอให้ฝั่งตรงข้ามใช้สกิลเปิดก่อนเข้า",
        "Spread out and wait for the enemy to spend its engage before committing.",
    ),
    "dive_mobility": (
        "คุมทางอ้อมและเก็บสกิลหยุดไว้ให้คนที่พุ่งเข้าหาแนวหลัง",
        "Watch the flanks and hold a control skill for the hero diving your backline.",
    ),
    "poke_siege": (
        "เข้าผ่านพุ่มหรือเข้าจากด้านข้าง ลดเวลาที่ต้องเดินรับสกิลตรง ๆ",
        "Approach through brush or from the side to avoid taking poke on the way in.",
    ),
    "hyper_sustain": (
        "โฟกัสเป้าหมายเดียว และลงดาเมจพร้อมกันตอนสกิลฟื้นเลือดของอีกฝั่งติดคูลดาวน์",
        "Focus one target and burst together while the enemy's recovery skills are on cooldown.",
    ),
    "balanced": ("เห็นแนวหลังก่อนค่อยใช้สกิลเปิด", "Locate their backline before using your engage."),
}
TIMING = {
    "early": (
        "ใช้จังหวะต้นเกมช่วยเลนที่ได้เปรียบ ดันครีปก่อนเข้าแม่น้ำ แล้วเปลี่ยนพื้นที่ที่ได้เป็นป้อมหรือวัตถุประสงค์",
        "Play around a favorable lane early. Push the wave before moving into river, then turn that space into a tower or objective.",
    ),
    "mid": (
        "นัดรวมทีมเมื่ออัลติพร้อม ดันครีปก่อน แล้วค่อยตั้งไฟต์รอบวัตถุประสงค์ช่วงกลางเกม",
        "Group when ultimates are ready. Push waves first, then set up fights around mid-game objectives.",
    ),
    "late": (
        "รักษาป้อมและฟาร์มให้ตัวทำดาเมจได้ไอเทมหลัก เลี่ยงไฟต์ยาวก่อนถึงจังหวะนั้น",
        "Protect towers and farm toward your damage dealers' core items. Avoid forcing extended fights before then.",
    ),
    "even": (
        "เลือกไฟต์ตอนครีปดันและสกิลหลักพร้อม ถ้าพื้นที่เสียเปรียบให้แลกวัตถุประสงค์อีกฝั่งของแผนที่",
        "Fight with pushed waves and key abilities ready. If you lose setup, trade for an objective across the map.",
    ),
}


@dataclass(frozen=True)
class HeroFacts:
    carry: bool
    engage: bool
    diver: bool
    poke: bool
    heal: bool
    shield: bool
    control: bool
    suppress: bool
    mobile: bool
    damage: tuple[float, ...]


@lru_cache(maxsize=2)
def _hero_facts(heroes_path: Path, skills_path: Path) -> dict[str, HeroFacts]:
    catalog = json.loads(heroes_path.read_text(encoding="utf-8"))
    skills_by_hero = json.loads(skills_path.read_text(encoding="utf-8"))["heroes"]
    mechanics = extract_all_hero_skill_mechanics(skills_by_hero)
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
            heal=features["has_heal_sustain"]
            or any(any(key.startswith("heal_") or key == "lifesteal_pct" for key in effect) for effect in effects),
            shield=features["has_shield"] or any("shield_base" in effect for effect in effects),
            control=control,
            suppress=features["has_suppress"],
            mobile=mobile,
            damage=tuple(sources[d] / total for d in DAMAGE_TYPES),
        )
    return facts


def _archetype(team: list[HeroFacts]) -> GamePlanArchetype:
    scores: dict[GamePlanArchetype, int] = {
        "wombo_combo": sum(h.engage for h in team) + sum(h.control and not h.suppress for h in team),
        "dive_mobility": 2 * sum(h.diver for h in team),
        "poke_siege": 2 * sum(h.poke for h in team),
        "hyper_sustain": 2 * sum(h.heal for h in team) + sum(h.shield for h in team),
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
    lanes = {}
    for lane in LANES:
        explicit = [hero for hero in picks if assignments.get(hero) == lane]
        candidates = explicit or [
            hero for hero in picks if hero not in assignments and predictor.draft_primary_lane(hero) == lane
        ]
        if len(candidates) == 1:
            lanes[lane] = candidates[0]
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
    margins = [a - b for a, b in zip(_tempo(ally_facts), _tempo(enemy_facts), strict=True)]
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

    combos = []
    for a, b in combinations(sorted(allies), 2):
        synergy, _ = predictor.draft_pair_edges(a, b)
        combo = _combo(a, b, facts)
        if synergy >= EDGE_THRESHOLD or combo.kind != "coordinate":
            combos.append((synergy, combo))
    combos.sort(key=lambda pair: (pair[0] >= EDGE_THRESHOLD, pair[1].kind != "coordinate", pair[0]), reverse=True)

    lanes = []
    ally_lanes, enemy_lanes = (_lanes_for(picks, assignments, predictor) for picks in (allies, enemies))
    for lane in LANES:
        a, b = ally_lanes.get(lane), enemy_lanes.get(lane)
        edge: Literal["strong", "weak", "even", "unassigned"] = "unassigned"
        if a and b:
            _, matchup = predictor.draft_pair_edges(a, b)
            edge = "strong" if matchup >= EDGE_THRESHOLD else "weak" if matchup <= -EDGE_THRESHOLD else "even"
        lanes.append(GamePlanLane(lane=lane, ally=a, enemy=b, edge=edge))

    lang = int(request.lang == "en")
    return GamePlanResponse(
        perspective=request.perspective,
        tempo=tempo,
        timing_advice=timing[lang],
        ally_archetype=ally_style,
        enemy_archetype=enemy_style,
        teamfight_plan=f"{TEAMFIGHT[ally_style][lang]} {AGAINST[enemy_style][lang]}",
        combos=[combo for _, combo in combos[:2]],
        lanes=lanes,
        alerts=_threats(enemies, facts),
    )


def coach_brief_facts(
    request: GamePlanRequest, predictor: RoVDraftPredictor, heroes_path: Path, skills_path: Path, model: str
) -> tuple[str, GamePlanResponse]:
    blue = sorted(predictor.resolve_heroes(request.blue_picks))
    red = sorted(predictor.resolve_heroes(request.red_picks))
    facts = build_game_plan(
        request.model_copy(update={"blue_picks": blue, "red_picks": red}),
        predictor,
        heroes_path,
        skills_path,
    )
    # The facts are included so a corrected lane or updated data cannot reuse an obsolete brief.
    identity = json.dumps(
        [COACH_PROMPT_VERSION, model, blue, red, request.perspective, request.lang, facts.model_dump()]
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest(), facts


class CoachProviderError(Exception):
    """The optional provider did not return a usable brief."""


async def generate_coach_brief(
    facts: GamePlanResponse, lang: Literal["th", "en"], model: str, api_key: str
) -> CoachBrief:
    language = "Thai" if lang == "th" else "English"
    instruction = (
        f"You are an Arena of Valor coach. Write a 30-second spoken brief in {language}. "
        "Use only the provided fact JSON. Do not invent hero skills, patch notes, item names, timing, "
        "numbers or lane assignments that are absent from the facts. Use short, actionable sentences. "
        "If a field has no supporting facts, say briefly that there is no specific advice for it. "
        "Return a JSON object matching the schema."
    )
    generation = {
        "candidateCount": 1,
        "maxOutputTokens": 650,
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
            if candidate["finishReason"] != "STOP":
                raise CoachProviderError("provider_unavailable")
            content = "".join(
                part["text"] for part in candidate["content"]["parts"] if "text" in part and not part.get("thought")
            )
            return CoachBrief.model_validate_json(content)
    except (TimeoutError, httpx.TimeoutException):
        raise CoachProviderError("provider_timeout") from None
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise CoachProviderError("provider_unavailable") from None
