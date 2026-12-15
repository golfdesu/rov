"""Duel simulator: hero skill effects and effects that follow a hit."""

from src.backend.combat_data import (
    DUEL_DT,
    HERO_SKILL_EFFECTS,
    SKILL_CAST_GAP,
    _pick_effect_val,
    lerp_by_level,
)
from src.backend.combat_sim_damage import (
    _apply_effect_heal_and_shield,
    _emit_damage,
)
from src.backend.combat_sim_setup import (
    _add_shield,
    _apply_heal,
)
from src.backend.combat_terrain import CombatScenario, resolve_skill_wall_interaction


def _apply_hero_skill_effect(me: dict, opp: dict, sk: dict, t: float, *, skill_did_hit: bool = True) -> None:
    """Apply secondary defensive/buff/sustain/debuff skill mechanics from HERO_SKILL_EFFECTS."""
    hero = me["hero"]
    sl = max(1, int(sk.get("skill_level") or 1))
    eff = HERO_SKILL_EFFECTS.get((hero, sk["slot"]))

    # Taara Fighting Spirit passive: casting any skill restores 9% lost HP over 3s
    if hero == "Taara" and sk["slot"] in ("Skill 1", "Skill 2", "Ultimate"):
        me["hero_hots"].append({"per_dt": 0.0, "lost_hp_pct_per_dt": 0.03 * DUEL_DT, "until": t + 3.0})
    # Baldum Hulking passive: hitting an enemy with skills inflicts +8% damage taken for 3s
    if hero == "Baldum" and skill_did_hit:
        opp["baldum_vuln_until"] = max(opp["baldum_vuln_until"], t + 3.0)

    scaling = sk.get("scaling") or {}
    if hero == "Zanis" and sk["slot"] == "Ultimate" and "on_hit_target_max_hp_pct" in scaling:
        me["zanis_ultimate_until"] = t + scaling["on_hit_duration"]
        me["zanis_on_hit_target_hp_pct"] = scaling["on_hit_target_max_hp_pct"]
    elif hero == "Butterfly" and sk["slot"] == "Skill 2" and "enhanced_magic_base" in scaling:
        me["butterfly_enhanced_attacks"] = 3
        me["butterfly_enhanced_magic_base"] = _pick_effect_val(scaling["enhanced_magic_base"], sl)
        me["butterfly_enhanced_magic_ad_pct"] = scaling["enhanced_magic_ad_pct"]
    elif hero == "Yan":
        if sk["slot"] == "Ultimate" and "empowered_duration" in scaling:
            me["yan_empowered_until"] = t + float(scaling["empowered_duration"])
            me["yan_armor_pierce_pct"] = _pick_effect_val(scaling["empowered_armor_pierce_pct"], sl)
            me["yan_empowered_rank"] = sl
            me["yan_ms_bonus_start"] = t
            me["yan_ms_bonus_peak"] = _pick_effect_val(scaling.get("empowered_move_speed", [100, 150, 200]), sl)
            me["yan_ms_bonus_duration"] = 1.0
            me["yan_recast_unlocked"] = True
            me["yan_recast_uses"] = 0
            me["yan_recast_ready"] = t + SKILL_CAST_GAP
        elif sk["slot"] in ("Skill 1", "Skill 2"):
            me["yan_energy"] = min(2, me["yan_energy"] + 1)
            if me["yan_energy"] == 2:
                me["yan_enhanced_attack"] = sk
    elif hero == "Skud" and sk["slot"] == "Skill 2":
        me["skud_s2_ms_start"] = t
        me["skud_s2_ms_until"] = t + 5.0
        me["skud_s2_ms_peak_pct"] = [20.0, 24.0, 28.0, 32.0, 36.0, 40.0][min(6, max(1, sl)) - 1]

    if not eff:
        return

    _apply_effect_heal_and_shield(me, eff, t, sl)
    dur = _pick_effect_val(eff.get("duration", 3.0), sl)

    if "dr_pct" in eff:
        cur_dr = me["hero_dr_pct"] if me["hero_dr_until"] > t else 0.0
        me["hero_dr_pct"] = max(cur_dr, _pick_effect_val(eff["dr_pct"], sl))
        me["hero_dr_until"] = max(me["hero_dr_until"], t + dur)
    if eff.get("reflect_ba"):
        me["omen_s2_reflect_ready"] = True
    if "opp_dmg_dealt_pct" in eff and skill_did_hit:
        opp["hero_opp_debuff_pct"] = _pick_effect_val(eff["opp_dmg_dealt_pct"], sl)
        opp["hero_opp_debuff_until"] = max(opp["hero_opp_debuff_until"], t + dur)
    if "opp_armor_shred" in eff and skill_did_hit:
        opp["opp_armor_shred"] = _pick_effect_val(eff["opp_armor_shred"], sl)
        opp["opp_armor_shred_until"] = max(opp["opp_armor_shred_until"], t + dur)
    if "opp_mdef_shred" in eff and skill_did_hit:
        opp["opp_mdef_shred"] = _pick_effect_val(eff["opp_mdef_shred"], sl)
        opp["opp_mdef_shred_until"] = max(opp["opp_mdef_shred_until"], t + dur)
    if "opp_def_shred_pct" in eff and skill_did_hit:
        opp["opp_def_shred_pct"] = _pick_effect_val(eff["opp_def_shred_pct"], sl)
        opp["opp_def_shred_until"] = max(opp["opp_def_shred_until"], t + dur)
    if "bonus_pierce_flat" in eff:
        me["hero_pierce_flat"] = _pick_effect_val(eff["bonus_pierce_flat"], sl)
        me["hero_pierce_until"] = max(me["hero_pierce_until"], t + dur)
    if "lifesteal_pct" in eff:
        me["hero_ls_pct"] = _pick_effect_val(eff["lifesteal_pct"], sl)
        me["hero_ls_until"] = max(me["hero_ls_until"], t + dur)
    if "dmg_dealt_pct" in eff:
        me["hero_dmg_dealt_pct"] = _pick_effect_val(eff["dmg_dealt_pct"], sl)
        me["hero_dmg_dealt_until"] = max(me["hero_dmg_dealt_until"], t + dur)
    if "phys_immune_duration" in eff:
        me["phys_immune_until"] = max(me["phys_immune_until"], t + float(eff["phys_immune_duration"]))
    if "invuln_duration" in eff:
        me["invuln_until"] = max(me["invuln_until"], t + float(eff["invuln_duration"]))
    if "bonus_def" in eff:
        me["hero_bonus_def"] = _pick_effect_val(eff["bonus_def"], sl)
        me["hero_bonus_def_until"] = max(me["hero_bonus_def_until"], t + dur)
    if "bonus_ad" in eff:
        me["hero_temp_ad"] = _pick_effect_val(eff["bonus_ad"], sl)
        me["hero_temp_ad_until"] = max(me["hero_temp_ad_until"], t + dur)
    if "as_pct" in eff:
        me["hero_as_pct"] = _pick_effect_val(eff["as_pct"], sl)
        me["hero_as_until"] = max(me["hero_as_until"], t + dur)
    if eff.get("lauriel_zone"):
        me["lauriel_zone_until"] = max(me["lauriel_zone_until"], t + dur)
    if eff.get("maloch_cleave") or eff.get("maloch_plunder"):
        me["maloch_plunder_until"] = max(me["maloch_plunder_until"], t + 8.0)
    if eff.get("yue_stack"):
        if me["yue_empowered"]:
            me["yue_empowered"] = False
        else:
            me["yue_stacks"] += 1
            if me["yue_stacks"] >= 2:
                me["yue_stacks"] = 0
                me["yue_empowered"] = True
                for other in me["skills"]:
                    if other["slot"] in ("Skill 1", "Skill 2"):
                        other["ready"] = t + 0.5
    if eff.get("oracle_stack"):
        if me["ilumia_empowered"]:
            me["ilumia_empowered"] = False
        else:
            me["ilumia_stacks"] += 1
            if me["ilumia_stacks"] >= 2:
                me["ilumia_stacks"] = 0
                me["ilumia_empowered"] = True
                for other in me["skills"]:
                    if other["slot"] == "Skill 1":
                        other["ready"] = t + 0.5
    if eff.get("reset_s2"):
        for other in me["skills"]:
            if other["slot"] == "Skill 2":
                other["ready"] = t + 0.5
    if eff.get("reset_longest_cd"):
        cand = [other for other in me["skills"] if other["slot"] != "Ultimate" and other["ready"] > t]
        if cand:
            longest = max(cand, key=lambda x: x["ready"])
            longest["ready"] = t + 0.5
    if eff.get("kilgroth_enrage"):
        me["kilgroth_enrage_until"] = max(me["kilgroth_enrage_until"], t + dur)
        me["kilgroth_on_hit_magic"] = (
            _pick_effect_val(eff["on_hit_magic"], sl) + 0.25 * me["raw_stats"]["bonus_attack_damage"]
        )
        me["kilgroth_on_hit_heal"] = _pick_effect_val(eff["on_hit_heal"], sl) + 0.25 * me["raw_stats"]["attack_damage"]
    if eff.get("fanatic_max"):
        me["kilgroth_fanatic"] = 5
        me["kilgroth_fanatic_until"] = max(me["kilgroth_fanatic_until"], t + dur)
    if eff.get("lubu_on_hit_heal") and "on_hit_heal_base" in scaling:
        me["lubu_on_hit_heal_until"] = max(me["lubu_on_hit_heal_until"], t + dur)
        me["lubu_on_hit_heal_base"] = _pick_effect_val(scaling["on_hit_heal_base"], sl)
        me["lubu_on_hit_heal_ad_pct"] = scaling["on_hit_heal_ad_pct"]
    if eff.get("lunge_heal"):
        pct = 0.02 + 0.005 * (me["raw_stats"]["bonus_attack_damage"] / 100.0)
        _apply_heal(me, pct * me["max_hp"], t)
    if eff.get("snare_duration") and skill_did_hit:
        sn_dur = float(eff["snare_duration"])
        me["stasis_until"] = max(me["stasis_until"], t + sn_dur)
        opp["stasis_until"] = max(opp["stasis_until"], t + sn_dur)
        opp["silence_until"] = max(opp["silence_until"], t + sn_dur)
    if eff.get("reset_s1_s2"):
        for other in me["skills"]:
            if other["slot"] in ("Skill 1", "Skill 2"):
                other["ready"] = t + 0.5
    if eff.get("marja_summon"):
        me["marja_spirits"] = min(6, me["marja_spirits"] + int(eff["marja_summon"]))
        me["marja_spirit_decay"] = t + 6.0


def _handle_post_hit_effects(
    me: dict,
    opp: dict,
    t: float,
    did_skill: bool,
    did_attack: bool,
    skill_used: dict | None,
    base_hit_count: int,
    *,
    skill_cast: dict | None = None,
) -> None:
    cast_ref = skill_cast or (skill_used if did_skill else None)
    hero = me["hero"]
    if cast_ref is not None:
        if hero == "Lu Bu":
            me["hero_as_pct"] = lerp_by_level([35, 70], me["level"])
            me["hero_as_until"] = max(me["hero_as_until"], t + 3.0)
        if "Shadow Blade" in me["enchs"] and cast_ref.get("is_mobility"):
            me["shadow_blade_stacks"] = min(3, me["shadow_blade_stacks"] + 1)
            me["shadow_blade_until"] = t + 2.0
        if (
            "Devil's Awakening" in me["enchs"]
            and cast_ref.get("level_slot") == "Ultimate"
            and t + 1e-9 >= me["devils_ready"]
        ):
            me["devils_ready"] = t + 30.0
            me["devils_until"] = t + 6.0
            for sk in me["skills"]:
                if sk["level_slot"] != "Ultimate" and sk["ready"] > t:
                    sk["ready"] = t + 0.70 * (sk["ready"] - t)

    if did_skill or did_attack:
        if hero == "Max":
            me["max_shock_until"] = t + 3.0
            if me["max_shock_next"] is None or me["max_shock_next"] < t:
                me["max_shock_next"] = round(t + 1.0, 4)
        elif hero == "Errol":
            me["errol_stacks"] = min(5, me["errol_stacks"] + 1)
            me["errol_until"] = t + 5.0
        elif hero == "Dextra":
            me["dextra_stacks"] = min(12, me["dextra_stacks"] + 2)
            me["dextra_until"] = t + 5.0
        elif hero == "Arduin" and me["arduin_bloodlust_until"] > t:
            _apply_heal(me, 180.0 + 13.0 * me["level"] + 0.05 * me["bonus_hp"], t)
        elif hero == "Stuart" and (did_attack or (skill_used and skill_used["slot"] in ("Skill 1", "Ultimate"))):
            me["stuart_stacks"] = min(4, me["stuart_stacks"] + 1)
            if me["stuart_stacks"] >= 4:
                me["stuart_stacks"] = 0
                me["stuart_empowered_until"] = max(me["stuart_empowered_until"], t + 6.0)
        elif hero == "Ignis" and did_skill:
            me["ignis_until"] = t + 3.0
        elif hero == "Tachi":
            me["tachi_hits"] += 1
            if me["tachi_hits"] >= 3:
                me["tachi_hits"] = 0
                _emit_damage(me, opp, "Spellbound (Passive True)", 0.04 * opp["max_hp"], "true", t, is_proc=True)
                _add_shield(me, 0.15 * me["max_hp"], t + 4.0)
        elif hero == "Rourke" and did_attack:
            opp["rourke_stacks"] = min(12, opp["rourke_stacks"] + 1)
            opp["rourke_until"] = t + 6.0
        elif hero == "Laville" and did_attack:
            me["laville_stacks"] = min(3, me["laville_stacks"] + 1)
            me["laville_until"] = t + 3.0
        elif hero == "Celica" and did_attack:
            me["celica_stacks"] = min(5, me["celica_stacks"] + 1)
            me["celica_until"] = t + 3.0
        if did_skill and hero == "Qi":
            me["qi_stacks"] = min(3, me["qi_stacks"] + 1)
            me["qi_until"] = t + 5.0
        if hero == "Lu Bu" and me["lubu_on_hit_heal_until"] > t:
            skill_hit = did_skill and skill_used and skill_used["slot"] != "Ultimate" and skill_used["raw_damage"] > 0
            hits = int(did_attack) + int(bool(skill_hit))
            ad = me["raw_stats"]["attack_damage"]
            if me["hero_temp_ad_until"] > t:
                ad += me["hero_temp_ad"]
            _apply_heal(me, hits * (me["lubu_on_hit_heal_base"] + ad * me["lubu_on_hit_heal_ad_pct"] / 100), t)
        if did_skill and skill_used and skill_used.get("is_cc") and opp["hero"] == "Zanis":
            opp["zanis_stacks"] = min(3, opp["zanis_stacks"] + 2)
            opp["zanis_until"] = t + 6.0

        # On-damage-dealt item triggers (Light Shield, Frost Hammer, Spear of Longinus, Soaring Aura)
        if "Light Shield" in me["items"] and t + 1e-9 >= me["light_shield_ready"]:
            me["light_shield_ready"] = t + (12.5 if me["is_ranged"] else 10.0)
            sh = (lerp_by_level([250, 500], me["level"]) + 0.04 * me["max_hp"]) * 1.5
            _add_shield(me, sh, t + 3.0)
        if "Frost Hammer" in me["items"] and t + 1e-9 >= me["frost_hammer_ready"]:
            me["frost_hammer_ready"] = t + 3.0
            raw = lerp_by_level([140, 280], me["level"]) + 0.45 * me["raw_stats"]["bonus_attack_damage"]
            _emit_damage(me, opp, "Frost Hammer (Scar)", raw, "physical", t, is_proc=True)
        if "Spear of Longinus" in me["items"] and t + 1e-9 >= me["longinus_ready"]:
            me["longinus_ready"] = t + 0.3
            me["longinus_stacks"] = min(4, me["longinus_stacks"] + 1)
            me["longinus_until"] = t + 5.0
        if "Soaring Aura" in me["items"]:
            me["soaring_stacks"] = min(10, me["soaring_stacks"] + 1)
            me["soaring_until"] = t + 3.0

        # Desperate Duel
        if "Desperate Duel" in me["enchs"]:
            me["desperate_stacks"] = min(10, me["desperate_stacks"] + (1 if me["is_ranged"] else 2))
            me["desperate_until"] = t + 3.0
            if me["desperate_stacks"] >= 10:
                me["desperate_active"] = True
                if not me["desperate_healed"]:
                    me["desperate_healed"] = True
                    _apply_heal(me, 0.10 * max(0.0, me["max_hp"] - me["hp"]), t)

        # Holy Thunder -1s CD reduction on subsequent attacks/skills
        for p in me["procs"]:
            if p.get("canonical_name") == "Holy Thunder" and p["ready"] > t:
                p["ready"] = max(t, p["ready"] - 1.0)

    if did_skill and skill_used is not None:
        if "Boomstick" in me["items"] and t + 1e-9 >= me["boomstick_ready"]:
            me["boomstick_ready"] = t + 5.0
            _emit_damage(
                me, opp, "Boomstick (Echo)", 120.0 + 0.40 * me["raw_stats"]["ability_power"], "magic", t, is_proc=True
            )
        elif "Orrery" in me["items"] and t + 1e-9 >= me["boomstick_ready"]:
            me["boomstick_ready"] = t + 5.0
            _emit_damage(me, opp, "Orrery (Echo)", 180.0, "magic", t, is_proc=True)
        if "Berith's Agony" in me["items"]:
            me["berith_until"] = t + 3.0
            if me["berith_next"] is None or me["berith_next"] < t:
                me["berith_next"] = round(t + 1.0, 4)
        if "Evil Secrets" in me["items"]:
            opp["evil_curse_until"] = max(opp["evil_curse_until"], t + 3.0)
        if "The Diminisher" in me["items"] and t + 1e-9 >= me["cripple_ready"]:
            me["cripple_ready"] = t + 8.0
            opp["cripple_until"] = max(opp["cripple_until"], t + 3.0)
        if "Nature's Rage" in me["enchs"] and skill_used.get("is_cc") and t + 1e-9 >= me["nature_rage_ready"]:
            me["nature_rage_ready"] = t + 20.0
            me["nature_rage_until"] = t + 3.0
            me["nature_rage_next"] = round(t + 0.5, 4)
            opp["nature_rage_until"] = max(opp["nature_rage_until"], t + 0.6)

    if did_attack:
        hero = me["hero"]
        if hero == "Omen":
            if me["omen_thirst_until"] > t:
                _emit_damage(me, opp, "Thirst (Passive True)", 60.0, "true", t, is_proc=True)
                for sk in me["skills"]:
                    if sk["slot"] in ("Skill 1", "Skill 2") and sk["ready"] > t:
                        sk["ready"] = max(t, sk["ready"] - 1.0)
            else:
                me["omen_thirst"] += 1
                if me["omen_thirst"] >= 5:
                    me["omen_thirst"] = 0
                    me["omen_thirst_until"] = t + 5.0
        elif hero == "Kil'Groth":
            me["kilgroth_fanatic"] = min(5, me["kilgroth_fanatic"] + 1)
            me["kilgroth_fanatic_until"] = t + 2.5
            if me["kilgroth_enrage_until"] > t:
                _emit_damage(me, opp, "Enraged Spear (On-Hit)", me["kilgroth_on_hit_magic"], "magic", t, is_proc=True)
                _apply_heal(me, me["kilgroth_on_hit_heal"], t)
        elif hero == "Mina":
            me["mina_stacks"] += 1
            me["mina_until"] = t + 5.0
        elif hero == "Keera":
            _emit_damage(
                me, opp, "Dark Tides (Basic Magic)", 0.35 * me["raw_stats"]["ability_power"], "magic", t, is_proc=True
            )
        elif hero == "Thorne" and me["thorne_s1_level"] > 0:
            sl_s1 = me["thorne_s1_level"]
            pct = [0.03, 0.045, 0.06][min(2, max(0, (sl_s1 - 1) // 2))]
            _emit_damage(me, opp, "Magic Bullet (Purple)", pct * opp["max_hp"], "magic", t, is_proc=True)
        elif hero == "Sinestrea":
            me["sinestrea_stacks"] = min(4, me["sinestrea_stacks"] + 1)
            me["sinestrea_until"] = t + 4.0
        elif hero == "Edras" and me["edras_normal_passive"]:
            me["edras_hits"] += 1
            if me["edras_hits"] >= 2:
                me["edras_hits"] = 0
                _emit_damage(
                    me,
                    opp,
                    "Edras Passive (+50% AD)",
                    0.50 * me["raw_stats"]["attack_damage"],
                    "physical",
                    t,
                    is_proc=True,
                )
        elif hero == "Allain":
            me["allain_stacks"] = min(16, me["allain_stacks"] + 1)
            me["allain_until"] = t + 1.5
            if me["allain_stacks"] == 16:
                _apply_heal(me, 0.03 * max(0.0, me["max_hp"] - me["hp"]), t)
            _emit_damage(
                me,
                opp,
                "Howling Sword (Passive True)",
                10.0 + 0.12 * me["raw_stats"]["attack_damage"],
                "true",
                t,
                is_proc=True,
            )
        elif hero == "Bright":
            if me["bright_marks_until"] <= t:
                me["bright_marks"] = 0
            me["bright_marks"] = min(5, me["bright_marks"] + 1)
            me["bright_marks_until"] = t + 5.0
            bright_mult = 1.0 if me["bright_marks"] >= 3 else 0.35
            _emit_damage(
                me,
                opp,
                "Holy Light (Passive True)",
                (12.0 + 0.50 * me["raw_stats"]["attack_damage"]) * bright_mult,
                "true",
                t,
                is_proc=True,
            )
        if hero in ("Butterfly", "Yan", "Zanis"):
            _apply_hero_enhanced_attack(me, opp, t)

        if "Fafnir's Talon" in me["items"] and t + 1e-9 >= me["fafnir_ready"]:
            me["fafnir_ready"] = t + 0.35
            _emit_damage(me, opp, "Fafnir's Talon", 0.08 * max(0.0, opp["hp"]), "physical", t, is_proc=True)
        if "Blitz Blade" in me["items"]:
            _emit_damage(me, opp, "Blitz Blade (Hit)", lerp_by_level([45, 87], me["level"]), "magic", t, is_proc=True)
            me["blitz_counter"] += 1
            if me["blitz_counter"] >= 3 and t + 1e-9 >= me["blitz_ready"]:
                me["blitz_counter"] = 0
                me["blitz_ready"] = t + 0.30
                _emit_damage(
                    me, opp, "Blitz Blade (Chain)", lerp_by_level([150, 430], me["level"]), "magic", t, is_proc=True
                )
        if "The Morning Star" in me["items"]:
            _emit_damage(me, opp, "Morning Star", 100.0 if me["is_ranged"] else 50.0, "physical", t, is_proc=True)
        if "Eclipsing Bow" in me["items"] and t + 1e-9 >= me["eclipsing_ready"]:
            me["eclipsing_ready"] = t + 0.35
            _emit_damage(me, opp, "Eclipsing Bow", 100.0 if me["is_ranged"] else 50.0, "physical", t, is_proc=True)
        if "Shuriken" in me["items"] and t + 1e-9 >= me["shuriken_ready"]:
            me["shuriken_ready"] = t + 0.30
            lo, hi = [42, 70] if me["is_ranged"] else [21, 35]
            _emit_damage(me, opp, "Shuriken (Heel)", lerp_by_level([lo, hi], me["level"]), "physical", t, is_proc=True)
        if "Zweihander" in me["items"]:
            if t + 1e-9 >= me["zweihander_ready"]:
                me["zweihander_ready"] = t + 0.35
                _emit_damage(
                    me,
                    opp,
                    "Zweihander (Scorching)",
                    40.0 + 0.20 * me["raw_stats"]["ability_power"],
                    "magic",
                    t,
                    is_proc=True,
                )
            if t + 1e-9 >= me["sudden_strike_ready"]:
                me["sudden_strike_stacks"] = min(2, me["sudden_strike_stacks"] + 1)
                me["sudden_strike_until"] = t + 4.0
                if me["sudden_strike_stacks"] >= 2:
                    me["sudden_strike_ready"] = t + 10.0
        if "Ifrit's Claw" in me["items"]:
            me["ifrit_stacks"] = min(5, me["ifrit_stacks"] + 1)
            me["ifrit_until"] = t + 2.0
        if "Firestorm Bow" in me["items"] and t + 1e-9 >= me["firestorm_ready"]:
            me["firestorm_ready"] = t + 0.30
            me["firestorm_stacks"] = min(6, me["firestorm_stacks"] + 1)
            _emit_damage(
                me, opp, "Firestorm Bow", me["firestorm_stacks"] * (15.0 + me["level"] // 3), "magic", t, is_proc=True
            )
        if "War Boots" in me["items"]:
            _apply_heal(me, 20.0, t)
        if "Shadow Blade" in me["enchs"] and me["shadow_blade_stacks"] > 0 and me["shadow_blade_until"] > t:
            raw_sb = me["shadow_blade_stacks"] * lerp_by_level([30, 100], me["level"])
            me["shadow_blade_stacks"] = 0
            _emit_damage(me, opp, "Shadow Blade", raw_sb, "physical", t, is_proc=True)
        if me["spellblade_armed"]:
            me["spellblade_armed"] = False
            ad, bad, ap = (
                me["raw_stats"]["attack_damage"],
                me["raw_stats"]["bonus_attack_damage"],
                me["raw_stats"]["ability_power"],
            )
            if "Apocalypse" in me["items"] and t + 1e-9 >= me["sb_apoc_ready"]:
                me["sb_apoc_ready"] = t + 2.0
                _emit_damage(me, opp, "Apocalypse (Spellblade)", 0.30 * ad + 0.80 * ap, "magic", t, is_proc=True)
            elif "Trick Blade" in me["items"] and t + 1e-9 >= me["sb_trick_ready"]:
                me["sb_trick_ready"] = t + 3.0
                _emit_damage(me, opp, "Trick Blade (Spellblade)", 0.30 * ad + 0.18 * ap, "magic", t, is_proc=True)
            if "Loki's Curse" in me["items"] and t + 1e-9 >= me["sb_loki_ready"]:
                me["sb_loki_ready"] = t + 2.0
                _emit_damage(me, opp, "Loki's Curse (Spellblade)", 0.35 * ad + 0.50 * ap, "magic", t, is_proc=True)
            if "Frost Cape" in me["items"] and t + 1e-9 >= me["sb_frost_ready"]:
                me["sb_frost_ready"] = t + 0.65
                _emit_damage(me, opp, "Frost Cape (Frost Power)", 100.0 + 0.30 * bad, "physical", t, is_proc=True)

    # Configured proc list (Enchantment procs + Hero stack passives)
    for p in me["procs"]:
        trig = p.get("trigger", "any")
        if trig == "damage_taken":
            continue
        if trig == "attack" and not did_attack:
            continue
        if trig == "skill" and not did_skill:
            continue
        inc = (
            1 if trig == "attack" else (skill_used.get("hits", 1) if trig == "skill" and skill_used else base_hit_count)
        )
        cname = p.get("canonical_name")
        if cname == "Holy Summoner" and t < p["ready"] - 1e-9:
            continue
        p["hits"] += inc
        if t + 1e-9 >= p["ready"] and p["hits"] >= p["hits_needed"]:
            p["ready"] = t + p["cooldown"]
            p["hits"] -= p["hits_needed"]
            if cname == "Holy Summoner":
                me["fairy_until"] = t + 5.0
                me["fairy_next"] = round(t + 1.0, 4)
            elif cname == "Curse of Death":
                me["curse_detonate_at"] = round(t + 1.0, 4)
                _emit_damage(
                    me, opp, p["name"], p["damage"], p["damage_type"], t, is_proc=True, precalculated=p["damage"]
                )
            else:
                _emit_damage(
                    me, opp, p["name"], p["damage"], p["damage_type"], t, is_proc=True, precalculated=p["damage"]
                )
            _apply_effect_heal_and_shield(me, p, t)


def _apply_hero_enhanced_attack(me: dict, opp: dict, t: float) -> None:
    hero = me["hero"]
    if hero == "Zanis" and me["zanis_ultimate_until"] > t:
        raw = opp["max_hp"] * me["zanis_on_hit_target_hp_pct"] / 100
        _emit_damage(me, opp, "Dragon's Wrath (On Hit)", raw, "true", t, is_proc=True)
    elif hero == "Butterfly" and me["butterfly_enhanced_attacks"] > 0:
        me["butterfly_enhanced_attacks"] -= 1
        stats = me["raw_stats"]
        bonus = (
            me["butterfly_enhanced_magic_base"] + stats["attack_damage"] * me["butterfly_enhanced_magic_ad_pct"] / 100
        )
        _emit_damage(
            me, opp, "Sword Propel (Enhanced Attack)", bonus * stats["critical_damage"] / 100, "magic", t, is_proc=True
        )
    elif hero == "Yan" and me["yan_enhanced_attack"] is not None:
        apply_yan_enhanced_attack(me, opp, t, target_type="hero")


def apply_yan_enhanced_attack(me: dict, opp: dict, t: float, *, target_type: str = "hero") -> None:
    """Resolve Yan's 2-stack enhanced basic attack, including rank-2 extension (+2.5s hero / +1.0s non-hero)."""
    skill = me["yan_enhanced_attack"]
    if skill is None:
        return
    scaling = skill.get("scaling") or {}
    empowered = me["yan_empowered_until"] > t
    me["yan_enhanced_attack"] = None
    # Rank 1+ passive returns 1 energy during empowered state
    me["yan_energy"] = 1 if empowered else 0
    if empowered and me["yan_empowered_rank"] >= 2:
        ext = 2.5 if target_type == "hero" else 1.0
        me["yan_empowered_until"] += ext
    if "normal_atk_base" in scaling:
        base = _pick_effect_val(scaling["normal_atk_base"], skill["skill_level"])
        raw = base + me["raw_stats"]["attack_damage"] * scaling["normal_atk_ad_pct"] / 100
        _emit_damage(me, opp, f"{skill['name']} (Enhanced Attack)", raw, "physical", t, is_proc=True)


def _try_cast_yan_recast(
    me: dict,
    opp: dict,
    t: float,
    *,
    scenario: CombatScenario | None = None,
    caster_pos: tuple[float, float] | None = None,
    target_pos: tuple[float, float] | None = None,
) -> dict | None:
    """Attempt Yan's Ultimate 2nd cast during empowered state without resetting main Ultimate CD."""
    if me["hero"] != "Yan" or not me["yan_recast_unlocked"]:
        return None
    if me["yan_empowered_until"] <= t or me["stasis_until"] > t:
        return None
    if t + 1e-9 < me["yan_recast_ready"] or t + 1e-9 < me["next_cast"]:
        return None
    rank = int(me["yan_empowered_rank"])
    if rank < 2 and me["yan_recast_uses"] >= 1:
        return None

    cfg = me.get("yan_recast_config") or {}
    wall_res = None
    if scenario is not None and caster_pos is not None and target_pos is not None:
        ov = {}
        if "dash_range" in cfg:
            ov["dash_range"] = float(cfg["dash_range"])
        if "max_wall_thickness" in cfg:
            ov["max_wall_thickness"] = float(cfg["max_wall_thickness"])
        wall_res = resolve_skill_wall_interaction(
            "Yan", "Ultimate Recast", caster_pos, target_pos, scenario, overrides=ov or None
        )

    knocks_up = rank >= 3
    grouped = rank >= 3
    did_hit = True if wall_res is None else bool(wall_res["hit_target"])
    raw_dmg = float(cfg.get("damage", 0.0) or 0.0)
    dmg_source = str(cfg.get("source") or ("synthetic_test_fixture" if raw_dmg > 0 else "unmeasured_default_zero"))

    if did_hit and raw_dmg > 0:
        _emit_damage(me, opp, "Crushing Mountain (Recast)", raw_dmg, "physical", t, is_skill=True)
    if did_hit and knocks_up:
        opp["silence_until"] = max(opp["silence_until"], t + 0.5)
        opp["next_attack"] = max(opp["next_attack"], t + 0.5)

    me["yan_recast_uses"] += 1
    me["next_cast"] = t + SKILL_CAST_GAP
    # Rank 2+ recast repeats on a fixed 8.0s cooldown unaffected by CDR; rank 1 allows one recast per window.
    if rank >= 2:
        me["yan_recast_ready"] = t + 8.0
    else:
        me["yan_recast_unlocked"] = False

    event = {
        "t": round(t, 2),
        "rank": rank,
        "did_hit": did_hit,
        "knocked_up": bool(did_hit and knocks_up),
        "grouped": bool(did_hit and grouped),
        "damage": raw_dmg,
        "damage_source": dmg_source,
        "wall_outcome": wall_res["outcome"] if wall_res else None,
        "crossed_wall": bool(wall_res["crossed_wall"]) if wall_res else False,
        "new_pos": wall_res["new_pos"] if wall_res else None,
    }
    me["yan_recast_events"].append(event)
    return event


def resolve_skud_s2_basic_attack(me: dict, opp: dict, t: float, *, attack_landed: bool) -> None:
    """Resolve Skud's S2-empowered basic attack: bonus magic damage, 50% slow, and rank-based CD refund."""
    me["skud_s2_empowered_until"] = -1.0
    bonus_raw = float(me["skud_s2_bonus_raw"])
    me["skud_s2_bonus_raw"] = 0.0
    if not attack_landed:
        me["skud_s2_misses"] += 1
        return

    if bonus_raw > 0:
        _emit_damage(me, opp, "Boiling Blood (Empowered Hit)", bonus_raw, "magic", t, is_proc=True)
    opp["slow_pct"] = max(float(opp["slow_pct"]), 50.0)
    opp["slow_until"] = max(float(opp["slow_until"]), t + 2.0)

    sl = max(1, min(6, int(me["skud_s2_skill_level"] or 1)))
    refund_pct = [0.40, 0.44, 0.48, 0.52, 0.56, 0.60][sl - 1]
    sk_ref = me.get("skud_s2_skill_ref")
    if sk_ref is not None:
        refund_sec = float(sk_ref["cooldown"]) * refund_pct
        sk_ref["ready"] = max(t + 0.5, float(sk_ref["ready"]) - refund_sec)
    me["skud_s2_hits"] += 1
    me["skud_s2_refunds"].append({"t": round(t, 2), "skill_level": sl, "refund_pct": refund_pct})
