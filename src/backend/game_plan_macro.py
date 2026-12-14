"""Macro calls of the game plan: early objectives and lanes, then mid and late game."""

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
from src.backend.schemas import (
    GamePlanLane,
    GamePlanLateMacroCall,
    GamePlanLateMacroKind,
    GamePlanMacroCall,
    GamePlanMacroKind,
    GamePlanMacroStatus,
    LaneKey,
)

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

LATE_MACRO_HEADLINES: dict[GamePlanLateMacroKind, tuple[str, str]] = {
    "split_push": ("แยกดัน / 1-3-1", "Split push / 1-3-1"),
    "objective_setup": ("คุมดาร์ก / มังกรใหญ่", "Dark Slayer / Dragon setup"),
    "global_pressure": ("เดินเกมข้ามแผนที่ / Global", "Global & map pressure"),
}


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
    if split_status == "advantage" and not ally_split or split_status == "caution" and not enemy_split:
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
