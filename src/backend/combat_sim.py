"""1v1 duel simulator loop: per-tick timers and simulate_duel. Damage and skill effects live in sibling modules."""

from src.backend.combat_data import (
    DUEL_DT,
    DUEL_MAX_SECONDS,
    HERO_SKILL_EFFECTS,
    SKILL_CAST_GAP,
    _pick_effect_val,
    lerp_by_level,
)
from src.backend.combat_sim_damage import (  # noqa: F401
    _apply_effect_heal_and_shield,
    _emit_damage,
    _take_damage,
)
from src.backend.combat_sim_effects import (
    _apply_hero_skill_effect,
    _handle_post_hit_effects,
)
from src.backend.combat_sim_setup import (
    _add_shield,
    _apply_heal,
    _attack_interval_for,
    _current_ba_raw,
    _init_sim_side,
)


def _tick_side_timers(me: dict, opp: dict, t: float) -> None:
    if me["revive_pending_until"] is not None:
        if t + 1e-9 >= me["revive_pending_until"]:
            me["revive_pending_until"] = None
            me["hp"] = min(me["max_hp"], 2000.0 + me["level"] * 100.0)
        return

    # Devil's Awakening & Lauriel Smite Zone accelerate non-Ultimate skill CDs while active
    accel = 0.0
    if me["devils_until"] > t:
        accel += 0.20
    if me["lauriel_zone_until"] > t:
        accel += 1.0
    if accel > 0:
        bonus_dt = DUEL_DT * accel
        for sk in me["skills"]:
            if sk["level_slot"] != "Ultimate" and sk["ready"] > t:
                sk["ready"] -= bonus_dt

    # Bonnie Skill 1 ammo recharge
    for sk in me["skills"]:
        if sk.get("recharge_at") is not None and t + 1e-9 >= sk["recharge_at"]:
            sk["charges"] = min(sk["max_charges"], sk["charges"] + 1)
            sk["recharge_at"] = round(t + sk["recharge_cd"], 4) if sk["charges"] < sk["max_charges"] else None

    # Expiring timers
    if me["arctic_shield_at"] is not None and t + 1e-9 >= me["arctic_shield_at"]:
        me["arctic_shield_at"] = None
        _add_shield(me, 500.0 + me["level"] * 40.0 + 0.5 * me["raw_stats"]["ability_power"], t + 1.0)
    if me["desperate_until"] <= t:
        me["desperate_stacks"] = 0
        me["desperate_active"] = False
    if me["longinus_until"] <= t:
        me["longinus_stacks"] = 0
    if me["soaring_until"] <= t:
        me["soaring_stacks"] = 0
    if me["ifrit_until"] <= t:
        me["ifrit_stacks"] = 0
    if me["sudden_strike_until"] <= t:
        me["sudden_strike_stacks"] = 0
    if me["shadow_blade_until"] <= t:
        me["shadow_blade_stacks"] = 0

    # Passive HP regeneration (/5s) & HoT ticks
    if me["hp"] < me["max_hp"] and me["raw_stats"].get("hp_regen_5s", 0.0) > 0:
        _apply_heal(me, (me["raw_stats"]["hp_regen_5s"] / 5.0) * DUEL_DT, t)
    active_hots = []
    for h in me["hots"]:
        if h["until"] > t - 1e-9:
            _apply_heal(me, h["per_dt"], t)
            active_hots.append(h)
    me["hots"] = active_hots

    # Vital Aid heal pack every 15s
    if me["vital_aid_ready"] is not None and t + 1e-9 >= me["vital_aid_ready"]:
        me["vital_aid_ready"] = round(t + 15.0, 4)
        _apply_heal(me, 210.0 + me["level"] * 15.0, t)

    # Ongoing DoT & Aura ticks (Berith's Agony, Burn Auras, Holy Summoner fairy, Nature's Rage, Curse of Death delayed, Magic Eye)
    if (
        me["berith_next"] is not None
        and me["berith_until"] + 1e-9 >= me["berith_next"]
        and t + 1e-9 >= me["berith_next"]
    ):
        me["berith_next"] = round(me["berith_next"] + 1.0, 4)
        _emit_damage(me, opp, "Berith's Agony (Torture)", 80.0 + 0.02 * opp["max_hp"], "magic", t, is_proc=True)
    if me["aura_next"] is not None and t + 1e-9 >= me["aura_next"]:
        me["aura_next"] = round(t + 1.0, 4)
        if "Mantle of Ra" in me["items"] or "Leviathan" in me["items"]:
            _emit_damage(me, opp, "Incantation Burn", 0.02 * me["max_hp"], "magic", t, is_proc=True)
        elif "Heart of Incubus" in me["items"]:
            _emit_damage(me, opp, "Incantation Burn", lerp_by_level([50, 78], me["level"]), "magic", t, is_proc=True)
    if me["fairy_next"] is not None and t + 1e-9 >= me["fairy_next"]:
        if t <= me["fairy_until"] + 1e-9:
            me["fairy_next"] = round(t + 1.0, 4)
            _emit_damage(me, opp, "Holy Summoner (Fairy)", 0.02 * opp["max_hp"], "true", t, is_proc=True)
        else:
            me["fairy_next"] = None
    if me["nature_rage_next"] is not None and t + 1e-9 >= me["nature_rage_next"]:
        if t <= me["nature_rage_until"] + 1e-9:
            me["nature_rage_next"] = round(t + 0.5, 4)
            opp["nature_rage_until"] = max(opp["nature_rage_until"], t + 0.6)
            _emit_damage(me, opp, "Nature's Rage Burn", 0.02 * opp["max_hp"], "magic", t, is_proc=True)
        else:
            me["nature_rage_next"] = None
    if me["curse_detonate_at"] is not None and t + 1e-9 >= me["curse_detonate_at"]:
        me["curse_detonate_at"] = None
        lost_hp = max(0.0, opp["max_hp"] - opp["hp"])
        bonus_ad = me["raw_stats"]["bonus_attack_damage"]
        ap = me["raw_stats"]["ability_power"]
        pct = 6.0 + bonus_ad / 100.0 + ap / 200.0
        _emit_damage(me, opp, "Curse of Death (Detonation)", pct / 100.0 * lost_hp, "magic", t, is_proc=True)
    if me["magic_eye_next_tick"] is not None and t + 1e-9 >= me["magic_eye_next_tick"]:
        _emit_damage(me, opp, "Magic Eye (Active)", 0.08 * max(0.0, opp["hp"]), "magic", t, is_proc=True)
        me["magic_eye_ticks_left"] -= 1
        me["magic_eye_next_tick"] = round(t + 1.0, 4) if me["magic_eye_ticks_left"] > 0 else None

    # Hero-specific periodic HoTs & DoTs (Taara Ult/Passive, Quillen Ult, Bright S2, Max Static Shock)
    active_hero_hots = []
    for hh in me["hero_hots"]:
        if hh["until"] > t - 1e-9:
            amt = hh.get("per_dt", 0.0)
            if hh.get("lost_hp_pct_per_dt", 0.0) > 0:
                amt += hh["lost_hp_pct_per_dt"] * max(0.0, me["max_hp"] - me["hp"])
            _apply_heal(me, amt, t)
            active_hero_hots.append(hh)
    me["hero_hots"] = active_hero_hots

    if me["max_shock_next"] is not None:
        if t <= me["max_shock_until"] + 1e-9 and t + 1e-9 >= me["max_shock_next"]:
            me["max_shock_next"] = round(t + 1.0, 4)
            shock_raw = 70.0 + 7.0 * (me["level"] - 1) + 0.35 * me["raw_stats"]["bonus_attack_damage"]
            _emit_damage(me, opp, "Static Shock (Passive)", shock_raw, "true", t, is_proc=True)
        elif t > me["max_shock_until"] + 1e-9:
            me["max_shock_next"] = None

    if me["hero"] == "Marja" and me["marja_spirits"] > 0 and me["marja_spirit_next"] is not None:
        if t + 1e-9 >= me["marja_spirit_next"]:
            me["marja_spirit_next"] = round(t + 1.0, 4)
            spirits = me["marja_spirits"]
            ap = me["raw_stats"]["ability_power"]
            spirit_raw = 50.0 + 0.07 * ap
            spirit_heal = (20.0 + 0.04 * ap) * (1.10 if spirits >= 3 else 1.0)
            _emit_damage(me, opp, "Soul Devourer (Passive)", spirits * spirit_raw, "magic", t, is_proc=True)
            _apply_heal(me, spirits * spirit_heal, t)
            if t > me["marja_spirit_decay"]:
                me["marja_spirits"] = max(1, spirits - 1)
                me["marja_spirit_decay"] = t + 4.0


def simulate_duel(
    side_a,
    side_b,
    kite_a: tuple[float, float] = (0.0, 1.0),
    kite_b: tuple[float, float] = (0.0, 1.0),
    sim_meta_a: dict | None = None,
    sim_meta_b: dict | None = None,
) -> dict:
    """Fixed-step 50ms combat simulation with passives, actives, enchantments, kiting, and mitigation."""
    sides = [
        _init_sim_side(*side_a, kite_a, sim_meta_a),
        _init_sim_side(*side_b, kite_b, sim_meta_b),
    ]
    sides[0]["opp_items"] = sides[1]["items"]
    sides[1]["opp_items"] = sides[0]["items"]

    # Immediate opener actives (e.g., Magic Eye reveals & hits, Eclipsing Bow Reach)
    for me in sides:
        if me["enable_actives"] and any("Magic Eye" in it for it in me["items"]):
            me["magic_eye_ready"] = 45.0
            me["magic_eye_next_tick"] = 0.0
            me["magic_eye_ticks_left"] = 2

    timeline = []
    t = 0.0
    winner = None
    step = 0
    while t <= DUEL_MAX_SECONDS:
        for i in (0, 1):
            _tick_side_timers(sides[i], sides[1 - i], t)

        for i, me in enumerate(sides):
            opp = sides[1 - i]
            if me["revive_pending_until"] is not None or me["silence_until"] > t:
                continue

            did_skill = False
            did_attack = False
            skill_used = None
            base_hit_count = 0

            if t + 1e-9 >= me["next_cast"] and me["stasis_until"] <= t:
                for sk in me["skills"]:
                    has_charge = sk.get("charges", 1) > 0
                    if has_charge and t + 1e-9 >= sk["ready"]:
                        # Adjust skill raw damage dynamically for Rock Shield -70% AD & live target HP ratios; live shreds/buffs run in _calc_live_damage
                        eff = HERO_SKILL_EFFECTS.get((me["hero"], sk["slot"]))
                        raw_dmg = sk["raw_damage"]
                        sk_dtype = sk["damage_type"]
                        if eff:
                            if "sim_mult" in eff:
                                raw_dmg *= float(eff["sim_mult"])
                            ex = eff.get("extra_sim")
                            if ex:
                                ex_sl = sk.get("skill_level", 1)
                                raw_dmg += _pick_effect_val(ex.get("base", 0.0), ex_sl)
                                raw_dmg += _pick_effect_val(ex.get("ap", 0.0), ex_sl) * me["raw_stats"]["ability_power"]
                                raw_dmg += _pick_effect_val(ex.get("ad", 0.0), ex_sl) * me["raw_stats"]["attack_damage"]
                                if ex.get("true_base"):
                                    _emit_damage(
                                        me, opp, f"{sk['name']} (True)", ex["true_base"], "true", t, is_proc=True
                                    )
                        if me["hero"] == "Yue" and me["yue_empowered"] and sk["slot"] in ("Skill 1", "Skill 2"):
                            raw_dmg *= 1.35
                        elif me["hero"] == "Ilumia" and me["ilumia_empowered"] and sk["slot"] == "Skill 1":
                            raw_dmg *= 1.25
                        elif me["hero"] == "Maloch" and me["maloch_plunder_until"] > t and sk["slot"] == "Skill 1":
                            sk_dtype = "true"
                            _apply_heal(me, 0.06 * max(0.0, me["max_hp"] - me["hp"]), t)
                        if sk_dtype == "physical" and me["rock_shield_ad_until"] > t:
                            raw_dmg *= 0.30
                        opp_ratio = max(0.0, opp["hp"]) / opp["max_hp"] if opp["max_hp"] > 0 else 1.0
                        cur_pct = sk.get("target_current_hp_pct", 0.0)
                        lost_pct = sk.get("target_lost_hp_pct", 0.0)
                        if cur_pct:
                            raw_dmg -= (1.0 - opp_ratio) * (cur_pct / 100.0) * opp["max_hp"]
                        if lost_pct:
                            raw_dmg += (1.0 - opp_ratio) * (lost_pct / 100.0) * opp["max_hp"]

                        if raw_dmg > 0:
                            if _emit_damage(me, opp, sk["name"], max(0.0, raw_dmg), sk_dtype, t, is_skill=True):
                                did_skill = True
                                skill_used = sk
                                base_hit_count += (
                                    int(eff["sim_hit_marks"])
                                    if (eff and eff.get("sim_hit_marks"))
                                    else sk.get("hits", 1)
                                )
                        else:
                            did_skill = True
                            skill_used = sk
                        _apply_hero_skill_effect(me, opp, sk, t)
                        me["spellblade_armed"] = True
                        if me["hero"] == "Elsu" and sk["slot"] == "Skill 2":
                            me["next_attack"] = max(me["next_attack"], t + 1.2)

                        if "charges" in sk:
                            sk["charges"] -= 1
                            if sk["recharge_at"] is None:
                                sk["recharge_at"] = round(t + sk["recharge_cd"], 4)
                            sk["ready"] = t + 0.5
                        else:
                            eff_cd = sk["cooldown"] - float(eff.get("cd_refund_sec", 0.0) if eff else 0.0)
                            cd_ready = t + max(eff_cd, 0.5)
                            if sk["ready"] <= t + 1e-9:
                                sk["ready"] = cd_ready
                            if me["dual_form"]:
                                grp = sk.get("level_slot", sk["slot"])
                                for other in me["skills"]:
                                    if other.get("level_slot", other["slot"]) == grp:
                                        other["ready"] = max(other["ready"], cd_ready)
                        me["next_cast"] = t + SKILL_CAST_GAP
                        break

            if t + 1e-9 >= me["next_attack"] and me["stasis_until"] <= t:
                raw_atk = _current_ba_raw(me, t)
                if me["hero"] == "Bolt Baron":
                    atk_dtype = "magic"
                    raw_atk += 0.25 * me["raw_stats"]["ability_power"]
                elif me["hero"] == "Maloch" and me["maloch_plunder_until"] > t:
                    atk_dtype = "true"
                else:
                    atk_dtype = "physical"
                if _emit_damage(me, opp, "Normal Attack", raw_atk, atk_dtype, t, is_attack=True):
                    did_attack = True
                    base_hit_count += 1
                    if me["hero"] == "Bolt Baron":
                        me["bolt_baron_hits"] += 1
                        if me["bolt_baron_hits"] >= 2:
                            me["bolt_baron_hits"] = 0
                            proc_raw = 60.0 + 10.0 * me["level"] + 0.35 * me["raw_stats"]["ability_power"]
                            _emit_damage(me, opp, "Thunder Conductor (Passive)", proc_raw, "magic", t, is_proc=True)
                me["next_attack"] = t + _attack_interval_for(me, t)

            if did_skill or did_attack:
                _handle_post_hit_effects(me, opp, t, did_skill, did_attack, skill_used, base_hit_count)

        dead = [s["hp"] <= 0 and s["revive_pending_until"] is None for s in sides]
        if step % 5 == 0 or any(dead):
            timeline.append(
                {
                    "t": round(t, 2),
                    "hp_a": round(max(0.0, sides[0]["hp"]), 1),
                    "hp_b": round(max(0.0, sides[1]["hp"]), 1),
                }
            )
        if any(dead):
            winner = "draw" if all(dead) else ("b" if dead[0] else "a")
            break
        step += 1
        t = round(step * DUEL_DT, 4)

    def side_out(s):
        return {
            "remaining_hp": round(max(0.0, s["hp"]), 1),
            "remaining_hp_pct": round(100 * max(0.0, s["hp"]) / s["max_hp"], 1),
            "damage_dealt": round(s["dealt"], 1),
            "damage_breakdown": {k: round(v, 1) for k, v in sorted(s["breakdown"].items(), key=lambda kv: -kv[1])},
            "kiting": s["kiting"],
        }

    return {
        "winner": winner or "timeout",
        "time_to_kill": round(t, 2) if winner else None,
        "a": side_out(sides[0]),
        "b": side_out(sides[1]),
        "timeline": timeline,
    }
