"""1v1 duel simulator setup: skill keyword checks, live damage, heals, shields, side state and attack timing."""

from src.backend.combat_data import (
    ATTACK_SPEED_CAP,
    BASE_ATTACKS_PER_SEC,
    BASE_CRIT_DAMAGE,
    DUEL_MAX_SECONDS,
    HERO_SKILL_EFFECTS,
    MAX_LEVEL,
    STATEFUL_PASSIVE_HEROES,
    lerp_by_level,
    mitigation_multiplier,
)

_CC_KEYWORDS = (
    "stun",
    "knock",
    "slow",
    "root",
    "pull",
    "freeze",
    "taunt",
    "silence",
    "petrif",
    "สตั๊น",
    "ลอย",
    "ผลัก",
    "ลดความเร็ว",
    "วิ่งช้า",
    "ล็อก",
    "ดึง",
    "ยั่วยุ",
    "ใบ้",
    "หิน",
)
_MOBILITY_KEYWORDS = (
    "dash",
    "blink",
    "leap",
    "lunge",
    "teleport",
    "charge",
    "roll",
    "พุ่ง",
    "กระโดด",
    "เทเลพอร์ต",
    "กลิ้ง",
    "ถอยหลัง",
)


def _skill_has_keyword(sk: dict, keywords: tuple[str, ...]) -> bool:
    text = f"{sk.get('description') or ''} {sk.get('desc_th') or ''}".lower()
    return any(kw in text for kw in keywords)


def _calc_live_damage(attacker: dict, defender: dict, raw: float, dtype: str, t: float) -> float:
    """Compute final damage with live shreds, buffs, and mitigation."""
    if raw <= 0:
        return 0.0
    a_st, d_st = attacker["raw_stats"], defender["raw_stats"]
    dealt_pct = a_st["damage_dealt_pct"] + attacker["odin_stacks"] * 2.0
    if attacker["hero_dmg_dealt_until"] > t:
        dealt_pct += attacker["hero_dmg_dealt_pct"]
    if attacker["hero"] == "Amily":
        dealt_pct += 50.0  # Duel passive (+50% 1v1 single-target damage)
    elif attacker["hero"] == "Enzo":
        dealt_pct += 15.0  # Average ranged tether bonus
    elif attacker["hero"] == "Billow" and defender["hp"] < 0.30 * defender["max_hp"]:
        dealt_pct += 15.0
    if "Fenrir's Tooth" in attacker["items"] and defender["hp"] < 0.5 * defender["max_hp"]:
        dealt_pct += 30.0
    if attacker["cripple_until"] > t:
        dealt_pct -= 20.0
    if attacker["hero_opp_debuff_until"] > t:
        dealt_pct += attacker["hero_opp_debuff_pct"]
    taken_pct = d_st["damage_taken_pct"]
    if defender["baldum_vuln_until"] > t:
        taken_pct += 8.0
    if defender["sturdy_until"] > t:
        taken_pct -= 40.0
    if defender["hero_dr_until"] > t:
        taken_pct -= defender["hero_dr_pct"]
    if defender["hero"] == "Allain" and defender["allain_until"] > t:
        taken_pct -= defender["allain_stacks"] * 2.0
    if defender["hero"] == "Zephys" and defender["max_hp"] > 0:
        missing_pct = 100.0 * max(0.0, 1.0 - defender["hp"] / defender["max_hp"])
        taken_pct -= min(33.3, missing_pct / 3.0)
    dealt_mult = max(0.0, (1.0 + dealt_pct / 100.0) * (1.0 + taken_pct / 100.0))

    if dtype == "true":
        return raw * dealt_mult
    bonus_def = defender["hero_bonus_def"] if defender["hero_bonus_def_until"] > t else 0.0
    if defender["qi_stacks"] > 0 and defender["qi_until"] > t:
        bonus_def += defender["qi_stacks"] * (30.0 + 5.0 * defender["level"])
    pct_shred = defender["opp_def_shred_pct"] if defender["opp_def_shred_until"] > t else 0.0
    allain_pierce = (
        attacker["allain_stacks"] * 3.0 if attacker["hero"] == "Allain" and attacker["allain_until"] > t else 0.0
    )
    if dtype == "physical":
        shred = min(24.0, attacker["longinus_stacks"] * 6.0)
        armor_flat_shred = (defender["opp_armor_shred"] if defender["opp_armor_shred_until"] > t else 0.0) + (
            defender["rourke_stacks"] * 10.0 if defender["rourke_until"] > t else 0.0
        )
        eff_armor = max(
            0.0, (d_st["armor"] + bonus_def - armor_flat_shred) * (1.0 - shred / 100.0) * (1.0 - pct_shred / 100.0)
        )
        flat_p = a_st["armor_pierce_flat"] + (
            attacker["hero_pierce_flat"] if attacker["hero_pierce_until"] > t else 0.0
        )
        pierce_pct = min(
            100.0,
            a_st["armor_pierce_pct"]
            + allain_pierce
            + (15.0 if attacker["desperate_active"] else 0.0)
            + (attacker["yan_armor_pierce_pct"] if attacker["yan_empowered_until"] > t else 0.0),
        )
        mit = mitigation_multiplier(eff_armor, flat_p, pierce_pct)
        phys_taken = 1.0 + d_st.get("physical_damage_taken_pct", 0.0) / 100.0
        return raw * mit * dealt_mult * phys_taken

    # magic
    mdef = max(0.0, (d_st["magic_defense"] + bonus_def) * (1.0 - pct_shred / 100.0))
    if defender["evil_curse_until"] > t:
        mdef = max(0.0, mdef - 100.0)
    if defender["nature_rage_until"] > t:
        mdef = max(0.0, mdef - attacker["nature_rage_mdef_shred"])
    if defender["opp_mdef_shred_until"] > t:
        mdef = max(0.0, mdef - defender["opp_mdef_shred"])
    m_flat = a_st["magic_pierce_flat"] + attacker["soaring_stacks"] * attacker["soaring_per_stack"]
    m_pct = min(100.0, a_st["magic_pierce_pct"] + allain_pierce + (15.0 if attacker["desperate_active"] else 0.0))
    mit = mitigation_multiplier(mdef, m_flat, m_pct)
    return raw * mit * dealt_mult


def _heal_multiplier(side: dict, t: float) -> float:
    mult = 1.0
    if "Regrowth" in side["enchs"]:
        mult += 0.20 if side["hp"] < 0.5 * side["max_hp"] else 0.10
    if "Gaia's Standard" in side["items"] and side["max_hp"] > 0:
        missing_ratio = max(0.0, 1.0 - side["hp"] / side["max_hp"])
        mult += 0.50 * missing_ratio
    if side["anti_heal_until"] > t:
        mult *= 0.60
    return mult


def _apply_heal(side: dict, amount: float, t: float) -> None:
    if amount <= 0 or side["revive_pending_until"] is not None or side["hp"] <= 0:
        return
    gained = amount * _heal_multiplier(side, t)
    side["hp"] = min(side["max_hp"], side["hp"] + gained)


def _add_shield(side: dict, amount: float, expires_at: float, kind: str = "all") -> None:
    if amount <= 0:
        return
    mult = 1.0
    if "Regrowth" in side["enchs"]:
        mult += 0.20 if side["hp"] < 0.5 * side["max_hp"] else 0.10
    side["shields"].append({"amount": amount * mult, "expires_at": expires_at, "kind": kind})


def _init_sim_side(
    stats: dict,
    skills: list[dict],
    ba: dict,
    procs: list[dict],
    kite: tuple[float, float],
    meta: dict | None,
) -> dict:
    s = stats["stats"]
    k_delay, k_mult = kite
    m = meta or {}
    items = set(m.get("items") or [])
    enchs = set(m.get("enchantments") or [])
    lv = int(m.get("level") or stats.get("level", 12))
    bonus_hp = max(0.0, s["max_hp"] - stats.get("sources", {}).get("level", {}).get("max_hp", 0.0))
    hero = m.get("hero", stats.get("hero", ""))
    edras_normal_passive = any(sk["slot"] == "Passive" for sk in skills)
    thorne_s1_level = 0
    sim_skills = []
    for sk in skills:
        if sk.get("skill_level", 1) <= 0:
            continue
        if hero == "Thorne" and sk["slot"] == "Skill 1":
            thorne_s1_level = int(sk.get("skill_level", 1))
            continue
        if sk["slot"].startswith("Passive") and hero in STATEFUL_PASSIVE_HEROES:
            continue
        has_hero_effect = (hero, sk["slot"]) in HERO_SKILL_EFFECTS
        if sk["final_damage"] <= 0 and not has_hero_effect:
            continue
        cd = sk["cooldown"] if sk["cooldown"] > 0 else (5.0 if sk["slot"].startswith("Passive") else 0.5)
        entry = {
            **sk,
            "cooldown": cd,
            "ready": k_delay,
            "is_cc": bool(m.get("has_hard_cc") and _skill_has_keyword(sk, _CC_KEYWORDS)),
            "is_mobility": bool(
                m.get("has_mobility")
                and _skill_has_keyword(sk, _MOBILITY_KEYWORDS)
                and not sk["slot"].startswith("Passive")
            ),
        }
        if sk.get("recharge_cooldown"):
            entry["charges"] = 2
            entry["max_charges"] = 2
            entry["recharge_cd"] = max(0.5, float(sk["recharge_cooldown"]))
            entry["recharge_at"] = None
        elif hero == "Elsu" and sk["slot"] == "Skill 2":
            cdr = s.get("cooldown_reduction", 0.0)
            entry["charges"] = 2
            entry["max_charges"] = 3
            entry["recharge_cd"] = max(7.0, 14.0 * (1.0 - cdr / 100.0))
            entry["recharge_at"] = round(entry["recharge_cd"], 4)
        sim_skills.append(entry)

    # Sort so defensive/setup Ultimates or buffs trigger naturally alongside damage skills
    shields: list[dict] = []
    if "Medallion of Troy" in items:
        shields.append({"amount": 400.0 + lv * 60.0, "expires_at": DUEL_MAX_SECONDS + 10.0, "kind": "magic"})
    if hero == "Diao Chan":
        shields.append(
            {"amount": 400.0 + 0.50 * s["ability_power"], "expires_at": DUEL_MAX_SECONDS + 10.0, "kind": "all"}
        )

    # Hero-level passive basic-attack & static combat adjustments inside duel simulation
    eff_ba = dict(ba)
    eff_steal = {"physical": s["life_steal"] / 100.0, "magic": s["magic_life_steal"] / 100.0}
    hero_as_interval_mult = 1.0
    hero_static_bonus_ad = 0.0
    hero_static_as_pct = 0.0
    crit_dmg_mult = s["critical_damage"] / 100.0
    crit_ratio = s["critical_chance"] / 100.0
    if hero == "Keera":
        eff_steal["magic"] += 0.20
    elif hero == "Flowborn (Marksman)":
        hero_static_as_pct = 10.0 + 9.9 * (lv - 1) / (MAX_LEVEL - 1)
    elif hero == "Flowborn (Mage)":
        hero_static_as_pct = 5.0
    elif hero == "Wukong":
        w_crit = min(1.0, (s["critical_chance"] + 22.0) / 100.0)
        w_cdmg = max(1.75, crit_dmg_mult - 0.25 if s["critical_damage"] == BASE_CRIT_DAMAGE else crit_dmg_mult)
        eff_ba["raw_per_hit"] = s["attack_damage"] * (1.0 + w_crit * (w_cdmg - 1.0))
        eff_ba["crit_mult"] = 1.0 + w_crit * (w_cdmg - 1.0)
    elif hero == "Elsu":
        # Elsu converts crit chance -> +3 AD/1%, attacks deal 180% AD without critting, slower attack cadence
        extra_ad = 3.0 * s["critical_chance"]
        hero_static_bonus_ad = extra_ad
        eff_ba["raw_per_hit"] = 1.80 * (s["attack_damage"] + extra_ad)
        eff_ba["crit_mult"] = 1.80
        hero_as_interval_mult = 1.40
    elif hero == "Allain":
        # Allain converts 1% bonus attack speed into +2 AD (attacks use fixed cadence)
        hero_static_bonus_ad = 2.0 * max(0.0, s["attack_speed"])
        eff_ba["crit_mult"] = 1.0 + crit_ratio * (crit_dmg_mult - 1.0)
    elif hero == "Thorne":
        # Thorne converts 1% CDR -> +4 AD, basic attacks deal 85% AD physical (+ magic bullets in loop)
        extra_ad = 4.0 * s["cooldown_reduction"]
        hero_static_bonus_ad = extra_ad
        eff_ba["raw_per_hit"] = 0.85 * (s["attack_damage"] + extra_ad) * (1.0 + crit_ratio * (crit_dmg_mult - 1.0))
        eff_ba["crit_mult"] = 0.85 * (1.0 + crit_ratio * (crit_dmg_mult - 1.0))
    else:
        eff_ba["crit_mult"] = 1.0 + crit_ratio * (crit_dmg_mult - 1.0)

    return {
        "hero": hero,
        "level": lv,
        "is_ranged": bool(stats.get("is_ranged", False)),
        "raw_stats": s,
        "bonus_hp": bonus_hp,
        "items": items,
        "enchs": enchs,
        "enable_actives": bool(m.get("enable_actives", True)),
        "dual_form": bool(m.get("dual_form", False)),
        "hp": float(s["max_hp"]),
        "max_hp": float(s["max_hp"]),
        "steal": eff_steal,
        "skills": sim_skills,
        "ba": eff_ba,
        "k_delay": k_delay,
        "k_mult": k_mult * hero_as_interval_mult,
        "next_attack": k_delay,
        "next_cast": k_delay,
        "kiting": {"initial_delay": k_delay, "interval_multiplier": k_mult},
        "procs": [{**p, "ready": 0.0, "hits": 0} for p in procs],
        "dealt": 0.0,
        "breakdown": {},
        "shields": shields,
        # Hero skill & passive dynamic combat states
        "phys_immune_until": -1.0,
        "hero_dr_pct": 0.0,
        "hero_dr_until": -1.0,
        "hero_opp_debuff_pct": 0.0,
        "hero_opp_debuff_until": -1.0,
        "hero_dmg_dealt_pct": 0.0,
        "hero_dmg_dealt_until": -1.0,
        "hero_bonus_def": 0.0,
        "hero_bonus_def_until": -1.0,
        "hero_bonus_ad": hero_static_bonus_ad,
        "hero_temp_ad": 0.0,
        "hero_temp_ad_until": -1.0,
        "hero_as_pct": hero_static_as_pct,
        "hero_as_until": DUEL_MAX_SECONDS + 10.0 if hero_static_as_pct > 0 else -1.0,
        "hero_ls_pct": 0.0,
        "hero_ls_until": -1.0,
        "hero_pierce_flat": 0.0,
        "hero_pierce_until": -1.0,
        "opp_armor_shred": 0.0,
        "opp_armor_shred_until": -1.0,
        "opp_mdef_shred": 0.0,
        "opp_mdef_shred_until": -1.0,
        "opp_def_shred_pct": 0.0,
        "opp_def_shred_until": -1.0,
        "baldum_vuln_until": -1.0,
        "rourke_stacks": 0,
        "rourke_until": -1.0,
        "thane_passive_ready": 0.0,
        "dirak_mana": float(s.get("max_mana", 0.0)) if hero == "Dirak" else 0.0,
        "maloch_plunder_until": -1.0,
        "lauriel_zone_until": -1.0,
        "yue_stacks": 0,
        "yue_empowered": False,
        "ilumia_stacks": 0,
        "ilumia_empowered": False,
        "tachi_hits": 0,
        "ignis_until": -1.0,
        "laville_stacks": 0,
        "laville_until": -1.0,
        "celica_stacks": 0,
        "celica_until": -1.0,
        "thorne_s1_level": thorne_s1_level,
        "sinestrea_stacks": 0,
        "sinestrea_until": -1.0,
        "edras_hits": 0,
        "edras_normal_passive": edras_normal_passive,
        "allain_stacks": 0,
        "allain_until": -1.0,
        "zanis_stacks": 0,
        "zanis_until": -1.0,
        "omen_thirst": 0,
        "omen_thirst_until": -1.0,
        "omen_s2_reflect_ready": False,
        "kilgroth_fanatic": 0,
        "kilgroth_fanatic_until": -1.0,
        "kilgroth_enrage_until": -1.0,
        "kilgroth_on_hit_magic": 0.0,
        "kilgroth_on_hit_heal": 0.0,
        "stuart_stacks": 0,
        "stuart_empowered_until": -1.0,
        "errol_stacks": 0,
        "errol_until": -1.0,
        "dextra_stacks": 0,
        "dextra_until": -1.0,
        "mina_stacks": 0,
        "mina_until": -1.0,
        "mina_spin_ready": 0.0,
        "marja_spirits": 2 if hero == "Marja" else 0,
        "marja_spirit_next": 1.0 if hero == "Marja" else None,
        "marja_spirit_decay": 6.0 if hero == "Marja" else -1.0,
        "bolt_baron_hits": 0,
        "bright_marks": 0,
        "bright_marks_until": -1.0,
        "qi_stacks": 0,
        "qi_until": -1.0,
        "arduin_bloodlust_ready": 0.0,
        "arduin_bloodlust_until": -1.0,
        "lubu_on_hit_heal_until": -1.0,
        "lubu_on_hit_heal_base": 0.0,
        "lubu_on_hit_heal_ad_pct": 0.0,
        "zanis_ultimate_until": -1.0,
        "zanis_on_hit_target_hp_pct": 0.0,
        "butterfly_enhanced_attacks": 0,
        "butterfly_enhanced_magic_base": 0.0,
        "butterfly_enhanced_magic_ad_pct": 0.0,
        "yan_empowered_until": -1.0,
        "yan_armor_pierce_pct": 0.0,
        "yan_energy": 0,
        "yan_enhanced_attack": None,
        "yan_empowered_rank": 0,
        "yan_ms_bonus_start": -1.0,
        "yan_ms_bonus_peak": 0.0,
        "yan_ms_bonus_duration": 1.0,
        "yan_recast_unlocked": False,
        "yan_recast_ready": 0.0,
        "yan_recast_uses": 0,
        "yan_recast_events": [],
        "yan_recast_config": dict(m.get("yan_recast_config") or {}),
        "skud_s2_ms_start": -1.0,
        "skud_s2_ms_until": -1.0,
        "skud_s2_ms_peak_pct": 0.0,
        "skud_s2_empowered_until": -1.0,
        "skud_s2_bonus_raw": 0.0,
        "skud_s2_skill_level": 0,
        "skud_s2_skill_ref": None,
        "skud_s2_hits": 0,
        "skud_s2_expirations": 0,
        "skud_s2_misses": 0,
        "skud_s2_refunds": [],
        "slow_pct": 0.0,
        "slow_until": -1.0,
        "max_shock_until": -1.0,
        "max_shock_next": None,
        "hero_hots": [],  # list of {"per_dt": float, "lost_hp_pct_per_dt": float, "until": float}
        # Dynamic combat states
        "anti_heal_until": -1.0,
        "invuln_until": -1.0,
        "stasis_until": -1.0,
        "silence_until": -1.0,
        "revive_pending_until": None,
        "boE_used": False,
        "death_sickle_ready": 0.0,
        "death_sickle_as_until": -1.0,
        "hercules_ready": 0.0,
        "hercules_ls_until": -1.0,
        "uriel_ready": 0.0,
        "carano_ready": 0.0,
        "beast_ready": 0.0,
        "light_shield_ready": 0.0,
        "rock_shield_ready": 0.0,
        "rock_shield_ad_until": -1.0,
        "barrier_ready": 0.0,
        "rejuv_ready": 0.0,
        "magic_eye_ready": 0.0,
        "magic_eye_next_tick": None,
        "magic_eye_ticks_left": 0,
        "arctic_ready": 0.0,
        "arctic_shield_at": None,
        "bow_ready": 0.0,
        "bow_ls_until": -1.0,
        "diminisher_sturdy_ready": 0.0,
        "sturdy_until": -1.0,
        "counter_stab_ready": 0.0,
        "counter_stab_until": -1.0,
        "odin_stacks": 0,
        "gaia_ready": 0.0,
        "hots": [],  # list of {"per_dt": float, "until": float}
        # Offensive & debuff states
        "spellblade_armed": False,
        "sb_apoc_ready": 0.0,
        "sb_loki_ready": 0.0,
        "sb_trick_ready": 0.0,
        "sb_frost_ready": 0.0,
        "fafnir_ready": 0.0,
        "blitz_ready": 0.0,
        "blitz_counter": 0,
        "eclipsing_ready": 0.0,
        "eclipsing_active_until": -1.0,
        "shuriken_ready": 0.0,
        "zweihander_ready": 0.0,
        "sudden_strike_ready": 0.0,
        "sudden_strike_stacks": 0,
        "sudden_strike_until": -1.0,
        "ifrit_stacks": 0,
        "ifrit_until": -1.0,
        "boomstick_ready": 0.0,
        "frost_hammer_ready": 0.0,
        "firestorm_ready": 0.0,
        "firestorm_stacks": 0,
        "berith_next": None,
        "berith_until": -1.0,
        "aura_next": 1.0 if ("Mantle of Ra" in items or "Leviathan" in items or "Heart of Incubus" in items) else None,
        "cripple_ready": 0.0,
        "cripple_armed": False,
        "cripple_until": -1.0,
        "longinus_ready": 0.0,
        "longinus_stacks": 0,
        "longinus_until": -1.0,
        "soaring_stacks": 0,
        "soaring_until": -1.0,
        "soaring_per_stack": lerp_by_level([10, 24], lv),
        "evil_curse_until": -1.0,
        "sentinel_until": -1.0,
        # Enchantment duel states
        "dmg_history": [],
        "sacred_prot_ready": 0.0,
        "sacred_prot_ls_until": -1.0,
        "desperate_stacks": 0,
        "desperate_until": -1.0,
        "desperate_active": False,
        "desperate_healed": False,
        "devils_ready": 0.0,
        "devils_until": -1.0,
        "shadow_blade_stacks": 0,
        "shadow_blade_until": -1.0,
        "vital_aid_ready": 15.0 if "Vital Aid" in enchs else None,
        "nature_rage_ready": 0.0,
        "nature_rage_until": -1.0,
        "nature_rage_next": None,
        "nature_rage_mdef_shred": lerp_by_level([30, 72], lv),
        "fairy_next": None,
        "fairy_until": -1.0,
        "curse_detonate_at": None,
        "curse_detonate_source": None,
        "exp_shield_icd_until": -1.0,
    }


def _live_move_speed(side: dict, t: float) -> float:
    """Compute live movement speed including flat/percent bursts, decay curves, and slows."""
    base_ms = float(side["raw_stats"].get("movement_speed", 360.0))
    flat_bonus = 0.0
    if side.get("yan_ms_bonus_start", -1.0) >= 0.0:
        elapsed = t - float(side["yan_ms_bonus_start"])
        dur = max(0.05, float(side.get("yan_ms_bonus_duration", 1.0)))
        if 0.0 <= elapsed < dur:
            flat_bonus += float(side.get("yan_ms_bonus_peak", 0.0)) * (1.0 - elapsed / dur)

    pct_bonus = 0.0
    if side.get("skud_s2_ms_start", -1.0) >= 0.0 and t < float(side.get("skud_s2_ms_until", -1.0)) - 1e-9:
        elapsed = max(0.0, t - float(side["skud_s2_ms_start"]))
        peak = float(side.get("skud_s2_ms_peak_pct", 0.0))
        if elapsed <= 3.0 + 1e-9:
            pct_bonus += peak
        elif elapsed < 5.0 - 1e-9:
            # Linear decay from peak -> 0 between t=3s and t=5s (patch text does not specify curve shape)
            pct_bonus += peak * (5.0 - elapsed) / 2.0

    slow_mult = 1.0 - (float(side["slow_pct"]) / 100.0) if side.get("slow_until", -1.0) > t else 1.0
    return max(120.0, (base_ms + flat_bonus) * (1.0 + pct_bonus / 100.0) * slow_mult)


def _attack_interval_for(side: dict, t: float) -> float:
    base_as = side["raw_stats"]["attack_speed"]
    bonus = 0.0
    if side["ifrit_until"] > t:
        bonus += side["ifrit_stacks"] * 10.0
    if side["sudden_strike_until"] > t:
        bonus += side["sudden_strike_stacks"] * 15.0
    if side["death_sickle_as_until"] > t:
        bonus += 25.0
    if side["hero_as_until"] > t:
        bonus += side["hero_as_pct"]
    if side["omen_thirst_until"] > t:
        bonus += 25.0 + 2.0 * side["level"]
    if side["kilgroth_fanatic_until"] > t:
        bonus += side["kilgroth_fanatic"] * lerp_by_level([8, 14], side["level"])
    if side["stuart_empowered_until"] > t:
        bonus += lerp_by_level([50, 80], side["level"])
    if side["errol_until"] > t:
        bonus += side["errol_stacks"] * lerp_by_level([7, 14], side["level"])
    if side["dextra_until"] > t:
        bonus += side["dextra_stacks"] * lerp_by_level([4, 5], side["level"])
    if side["ignis_until"] > t:
        bonus += 20.0
    if side["laville_until"] > t:
        bonus += side["laville_stacks"] * 10.0
    if side["sinestrea_until"] > t:
        bonus += side["sinestrea_stacks"] * lerp_by_level([7, 14], side["level"])
    if side["sentinel_until"] > t or "The Aegis" in side["opp_items"]:
        bonus -= 30.0
    eff_as = max(-50.0, min(ATTACK_SPEED_CAP, base_as + bonus))
    aps = BASE_ATTACKS_PER_SEC * (1.0 + eff_as / 100.0)
    k_mult = float(side["k_mult"])
    if side["hero"] == "Skud" and k_mult > 1.0:
        base_ms = max(1.0, float(side["raw_stats"].get("movement_speed", 360.0)))
        live_ms = _live_move_speed(side, t)
        if live_ms > base_ms:
            ms_ratio = min(0.6, (live_ms - base_ms) / base_ms)
            k_mult = 1.0 + (k_mult - 1.0) * (1.0 - ms_ratio)
    return (1.0 / max(0.2, aps)) * k_mult


def _current_ba_raw(me: dict, t: float, *, allow_crit: bool = True) -> float:
    """Return live normal-attack raw physical damage before defender mitigation."""
    extra_ad = me["hero_bonus_ad"] + (me["hero_temp_ad"] if me["hero_temp_ad_until"] > t else 0.0)
    if me["hero"] == "Celica" and me["celica_until"] > t:
        extra_ad += me["celica_stacks"] * 8.0
    if me["hero"] == "Zanis" and me["zanis_until"] > t:
        extra_ad += me["zanis_stacks"] * lerp_by_level([15, 29], me["level"])
    if me["hero"] == "Taara" and me["max_hp"] > 0:
        missing_pct = max(0.0, 100.0 * (1.0 - me["hp"] / me["max_hp"]))
        extra_ad += missing_pct * lerp_by_level([3, 7], me["level"])
    if allow_crit:
        base_raw = me["ba"]["raw_per_hit"] + extra_ad * me["ba"].get("crit_mult", 1.0)
    else:
        base_raw = float(me["raw_stats"]["attack_damage"]) + extra_ad
    if me["hero"] == "Omen" and me["omen_thirst_until"] > t:
        base_raw *= 1.25
    if me["hero"] == "Laville" and me["laville_stacks"] >= 3 and me["laville_until"] > t:
        base_raw *= 1.20
    if me["rock_shield_ad_until"] > t:
        base_raw *= 0.30
    return base_raw
