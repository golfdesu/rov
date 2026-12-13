"""Rules-based draft coaching from the hero catalog and served draft graph."""

import asyncio
import hashlib
import json
import re
from itertools import combinations, permutations
from math import log
from pathlib import Path
from typing import Any, Literal
from unicodedata import category

import httpx

from src.backend.game_plan_facts import (  # noqa: F401
    ANTI_HEAL_HEROES,
    DAMAGE_TYPES,
    EARLY_AP_LV1_2,
    EARLY_SKILL_SLOTS,
    GLOBAL_JOIN_HEROES,
    GLOBAL_PRESSURE_HEROES,
    MACRO_CORE,
    MACRO_OVERRIDES,
    MID_CLEAR_TIER_BONUS,
    SPLIT_PUSH_HEROES,
    TEAM_HEALER_HEROES,
    HeroFacts,
    HeroMacroProfile,
    _hero_facts,
    _lookup_lane_matchup,
    _macro_knowledge,
    _score_hero_macro,
)
from src.backend.game_plan_macro import (  # noqa: F401
    LATE_MACRO_HEADLINES,
    MACRO_CHECK_LANES,
    MACRO_DETAILS,
    MACRO_HEADLINES,
    _build_early_macro,
    _build_mid_late_macro,
    _macro_status,
)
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
    GamePlanRequest,
    GamePlanResponse,
    GamePlanTempo,
    LaneKey,
)

LANES: tuple[LaneKey, ...] = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")
EDGE_THRESHOLD = 0.02
COACH_PROMPT_VERSION = 4
COACH_PROVIDER_TIMEOUT = 12.0
COUNTER_ITEM_HINTS = {
    "anti_heal": ("Curse of Death", "Soul Scroll"),
    "cleanse": ("Support Cleanse item (team cleanse)", "Purify (self cleanse)"),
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


def _duo_tempo_delta(duo_curves: dict[str, dict[str, Any]], picks: list[str], wr_key: str) -> float:
    deltas: list[float] = []
    for a, b in combinations(sorted(picks), 2):
        entry = duo_curves.get(f"{a}|{b}")
        if entry is not None and wr_key in entry:
            deltas.append(float(entry[wr_key]) - 0.5)
    return sum(deltas) / len(deltas) if deltas else 0.0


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
