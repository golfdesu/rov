"""1v1 duel simulator loop: damage emission, damage taken, timers, skill effects, on-hit effects and simulate_duel."""

from src.backend.combat_data import (
    DUEL_DT,
    DUEL_MAX_SECONDS,
    HERO_SKILL_EFFECTS,
    SKILL_CAST_GAP,
    _pick_effect_val,
    lerp_by_level,
)
from src.backend.combat_sim_setup import (
    _add_shield,
    _apply_heal,
    _attack_interval_for,
    _calc_live_damage,
    _current_ba_raw,
    _init_sim_side,
)


def _emit_damage(
    attacker: dict,
    defender: dict,
    name: str,
    raw: float,
    dtype: str,
    t: float,
    is_skill: bool = False,
    is_attack: bool = False,
    is_proc: bool = False,
    precalculated: float | None = None,
    is_reflect: bool = False,
) -> bool:
    if attacker["revive_pending_until"] is not None or (attacker["stasis_until"] > t and (is_attack or is_skill)):
        return False
    if defender["revive_pending_until"] is not None or defender["invuln_until"] > t:
        return False
    if dtype == "physical" and defender["phys_immune_until"] > t:
        return False
    dmg = precalculated if precalculated is not None else _calc_live_damage(attacker, defender, raw, dtype, t)
    if dmg <= 0:
        return False

    attacker["dealt"] += dmg
    attacker["breakdown"][name] = attacker["breakdown"].get(name, 0.0) + dmg

    # Soul Prison & Max Static Shock anti-heal (40% healing reduction)
    if attacker["hero"] == "Max" or any(
        it in attacker["items"] for it in ("Curse of Death", "Soul Scroll", "Mantle of Ra")
    ):
        defender["anti_heal_until"] = max(defender["anti_heal_until"], t + 3.0)

    # Life steal / magic life steal
    if is_attack:
        ls = attacker["steal"]["physical"]
        if attacker["hercules_ls_until"] > t:
            ls += 0.20
        if attacker["bow_ls_until"] > t:
            ls += 0.60
        if attacker["errol_until"] > t:
            ls += 0.05 * attacker["errol_stacks"]
        if attacker["hero_ls_until"] > t:
            ls += attacker["hero_ls_pct"] / 100.0
        _apply_heal(attacker, dmg * ls, t)
    elif is_skill and dtype == "magic" and not is_proc:
        mls = attacker["steal"]["magic"]
        if attacker["sacred_prot_ls_until"] > t:
            mls += 0.20
        _apply_heal(attacker, dmg * mls, t)

    # Omen S2 (Untouchable) reflects first normal attack taken while active
    if is_attack and not is_reflect and defender.get("omen_s2_reflect_ready") and defender["hero_dr_until"] > t:
        defender["omen_s2_reflect_ready"] = False
        ref_raw = _current_ba_raw(attacker, t)
        _emit_damage(defender, attacker, "Untouchable (Reflect)", ref_raw, "physical", t, is_reflect=True)

    # Trigger incoming damage & reactive defenses
    _take_damage(defender, attacker, dmg, dtype, t, is_reflect=is_reflect, is_proc=is_proc)
    return True


def _take_damage(
    defender: dict,
    attacker: dict,
    dmg: float,
    dtype: str,
    t: float,
    is_reflect: bool = False,
    is_proc: bool = False,
) -> None:
    if dmg <= 0 or defender["revive_pending_until"] is not None:
        return
    if defender["invuln_until"] > t:
        return

    # Proactive / damage-triggered actives before shield absorb
    if defender["enable_actives"] and not is_reflect:
        if "Mail of Pain" in defender["items"] and t + 1e-9 >= defender["counter_stab_ready"]:
            defender["counter_stab_ready"] = t + 75.0
            defender["counter_stab_until"] = t + 3.0
        if (
            "The Diminisher" in defender["items"]
            and t + 1e-9 >= defender["diminisher_sturdy_ready"]
            and defender["hp"] < 0.65 * defender["max_hp"]
        ):
            defender["diminisher_sturdy_ready"] = t + 90.0
            defender["sturdy_until"] = t + 2.0

    # Absorb via shields (magic shields first on magic damage, then general shields)
    defender["shields"] = [sh for sh in defender["shields"] if sh["expires_at"] > t and sh["amount"] > 0]
    remaining = dmg
    for kind in ("magic", "all") if dtype == "magic" else ("all",):
        for sh in defender["shields"]:
            if sh["kind"] == kind and remaining > 0:
                absorbed = min(sh["amount"], remaining)
                sh["amount"] -= absorbed
                remaining -= absorbed

    if remaining > 0:
        # Dirak (Arcane Body): each 1 Mana blocks 1.5 lethal overflow damage while Mana > 0
        if defender["hero"] == "Dirak" and defender["dirak_mana"] > 0 and defender["hp"] - remaining <= 0:
            if defender["hp"] <= 1.0:
                mana_block_cap = defender["dirak_mana"] * 1.5
                blocked = min(remaining, mana_block_cap)
                defender["dirak_mana"] -= blocked / 1.5
                remaining -= blocked
                if remaining <= 0:
                    defender["dmg_history"].append((t, blocked))
            else:
                overflow = remaining - max(0.0, defender["hp"])
                mana_block_cap = defender["dirak_mana"] * 1.5
                blocked = min(overflow, mana_block_cap)
                defender["dirak_mana"] -= blocked / 1.5
                remaining -= blocked
                if blocked >= overflow - 1e-6:
                    defender["hp"] = 1.0
                    defender["dmg_history"].append((t, remaining))
                    remaining = 0.0
        if remaining > 0:
            defender["hp"] -= remaining
            defender["dmg_history"].append((t, remaining))

    # Sacred Protection: >30% Max HP taken within 3s -> shield 400-820 + 20% magic life steal for 6s
    defender["dmg_history"] = [(ts, amt) for ts, amt in defender["dmg_history"] if t - ts <= 3.0]
    if "Sacred Protection" in defender["enchs"] and t + 1e-9 >= defender["sacred_prot_ready"]:
        if sum(amt for _, amt in defender["dmg_history"]) > 0.30 * defender["max_hp"]:
            defender["sacred_prot_ready"] = t + 30.0
            defender["sacred_prot_ls_until"] = t + 6.0
            _add_shield(defender, lerp_by_level([400, 820], defender["level"]), t + 6.0)

    # Low HP item thresholds & actives
    hp_ratio = defender["hp"] / defender["max_hp"] if defender["max_hp"] > 0 else 0.0
    if "Hercules's Madness" in defender["items"] and t + 1e-9 >= defender["hercules_ready"] and 0 < hp_ratio < 0.40:
        defender["hercules_ready"] = t + 60.0
        defender["hercules_ls_until"] = t + 8.0
        _add_shield(defender, 800.0 + defender["level"] * 80.0, t + 8.0)
    if "Uriel's Brand" in defender["items"] and t + 1e-9 >= defender["uriel_ready"] and 0 < hp_ratio < 0.40:
        defender["uriel_ready"] = t + 75.0
        _add_shield(defender, lerp_by_level([600, 2000], defender["level"]), t + 5.0, kind="magic")
    if "Carano's Pledge" in defender["items"] and t + 1e-9 >= defender["carano_ready"] and 0 < hp_ratio < 0.30:
        defender["carano_ready"] = t + 75.0
        sh_amt = (
            lerp_by_level([510, 1000], defender["level"])
            + defender["raw_stats"]["ability_power"]
            + 0.08 * defender["bonus_hp"]
        )
        _add_shield(defender, sh_amt, t + 4.0)
    if "The Beast" in defender["items"] and t + 1e-9 >= defender["beast_ready"] and 0 < hp_ratio < 0.30:
        defender["beast_ready"] = t + 20.0
        heal_total = lerp_by_level([400, 610], defender["level"])
        defender["hots"].append({"per_dt": heal_total / (5.0 / DUEL_DT), "until": t + 5.0})

    if defender["enable_actives"] and defender["hp"] > 0:
        if "Rock Shield" in defender["items"] and t + 1e-9 >= defender["rock_shield_ready"] and hp_ratio < 0.60:
            defender["rock_shield_ready"] = t + 60.0
            defender["rock_shield_ad_until"] = t + 3.0
            sh_amt = 0.30 * defender["max_hp"] + 0.10 * max(0.0, defender["max_hp"] - defender["hp"])
            _add_shield(defender, sh_amt, t + 3.0)
        if (
            any(it in defender["items"] for it in ("Wildfire - Barrier", "Mother Earth - Barrier"))
            and t + 1e-9 >= defender["barrier_ready"]
            and hp_ratio < 0.70
        ):
            defender["barrier_ready"] = t + 60.0
            _add_shield(defender, lerp_by_level([680, 1800], defender["level"]), t + 3.0)
        if (
            any(
                it in defender["items"]
                for it in ("Wildfire - Rejuvenate", "Mother Earth - Rejuvenate", "Aquaflame - Rejuvenate")
            )
            and t + 1e-9 >= defender["rejuv_ready"]
            and hp_ratio < 0.75
        ):
            defender["rejuv_ready"] = t + 50.0
            # Rejuvenate reduces to 20% while in combat with enemy heroes
            heal_total = 0.20 * (lerp_by_level([500, 1000], defender["level"]) + 0.20 * defender["max_hp"])
            defender["hots"].append({"per_dt": heal_total / (5.0 / DUEL_DT), "until": t + 5.0})
        if (
            "Bow of Slaughter" in defender["items"]
            and defender["is_ranged"]
            and t + 1e-9 >= defender["bow_ready"]
            and hp_ratio < 0.75
        ):
            defender["bow_ready"] = t + 60.0
            defender["bow_ls_until"] = t + 3.0
        if "Arctic Orb" in defender["items"] and t + 1e-9 >= defender["arctic_ready"] and hp_ratio < 0.35:
            defender["arctic_ready"] = t + 75.0
            defender["invuln_until"] = max(defender["invuln_until"], t + 2.0)
            defender["stasis_until"] = max(defender["stasis_until"], t + 2.0)
            defender["silence_until"] = max(defender["silence_until"], t + 2.0)
            defender["arctic_shield_at"] = round(t + 2.0, 4)

    # Hero-specific defensive / reactive passives on taking damage
    if not is_reflect and defender["hp"] > 0:
        if defender["hero"] == "Mina" and not is_proc and t + 1e-9 >= defender.get("mina_spin_ready", 0.0):
            defender["mina_stacks"] += 1
            defender["mina_until"] = t + 5.0
            if defender["mina_stacks"] >= 10:
                defender["mina_stacks"] -= 10
                defender["mina_spin_ready"] = t + 2.5
                spin_raw = 350.0 + 0.60 * defender["raw_stats"]["attack_damage"] + 0.09 * defender["max_hp"]
                _emit_damage(defender, attacker, "Sweet Revenge (True Spin)", spin_raw, "true", t, is_reflect=True)
                _apply_heal(defender, 140.0 + 0.08 * max(0.0, defender["max_hp"] - defender["hp"]), t)
        if defender["hero"] == "Arduin" and defender["hp"] < 0.5 * defender["max_hp"]:
            if t + 1e-9 >= defender["arduin_bloodlust_ready"]:
                defender["arduin_bloodlust_ready"] = t + 25.0
                defender["arduin_bloodlust_until"] = t + 8.0
        if defender["hero"] == "Thane" and 0 < defender["hp"] < 0.30 * defender["max_hp"]:
            if t + 1e-9 >= defender["thane_passive_ready"]:
                defender["thane_passive_ready"] = t + 75.0
                cur_dr = defender["hero_dr_pct"] if defender["hero_dr_until"] > t else 0.0
                defender["hero_dr_pct"] = max(cur_dr, 40.0)
                defender["hero_dr_until"] = max(defender["hero_dr_until"], t + 4.0)
                heal_total = 0.24 * defender["max_hp"]
                defender["hots"].append({"per_dt": heal_total / (4.0 / DUEL_DT), "until": t + 4.0})

    # Reactive passives on taking non-reflected damage
    if not is_reflect:
        if "Mail of Pain" in defender["items"]:
            pct = 0.25 if defender["counter_stab_until"] > t else 0.05
            if attacker["is_ranged"]:
                pct *= 0.50
            _emit_damage(
                defender,
                attacker,
                "Mail of Pain (Reflect)",
                dmg * pct,
                "true",
                t,
                precalculated=dmg * pct,
                is_reflect=True,
            )
        if "Shield of the Lost" in defender["items"]:
            attacker["sentinel_until"] = max(attacker["sentinel_until"], t + 2.0)
        if "Odin's Will" in defender["items"]:
            defender["odin_stacks"] = min(5, defender["odin_stacks"] + 1)
        if "Gaia's Standard" in defender["items"] and t + 1e-9 >= defender["gaia_ready"]:
            defender["gaia_ready"] = t + 10.0
            defender["hots"].append({"per_dt": (0.04 * defender["max_hp"]) / (2.0 / DUEL_DT), "until": t + 2.0})
        for p in defender["procs"]:
            if p.get("trigger") != "damage_taken":
                continue
            is_exp_shield = p.get("canonical_name") == "Explosive Shield"
            if is_exp_shield and t + 1e-9 < defender["exp_shield_icd_until"]:
                continue
            if is_exp_shield:
                defender["exp_shield_icd_until"] = t + 1.0
            p["hits"] += 1
            if t + 1e-9 >= p["ready"] and p["hits"] >= p["hits_needed"]:
                p["ready"] = t + p["cooldown"]
                p["hits"] -= p["hits_needed"]
                if p["damage"] > 0:
                    _emit_damage(
                        defender,
                        attacker,
                        p["name"],
                        p["damage"],
                        p["damage_type"],
                        t,
                        precalculated=p["damage"],
                        is_reflect=True,
                    )
                if is_exp_shield:
                    _apply_heal(defender, 0.07 * defender["max_hp"], t)
                else:
                    _apply_effect_heal_and_shield(defender, p, t)

    # Death prevention / Resurrection checks
    if defender["hp"] <= 0:
        if "Death Sickle" in defender["items"] and t + 1e-9 >= defender["death_sickle_ready"]:
            defender["death_sickle_ready"] = t + 120.0
            defender["hp"] = 1.0
            defender["invuln_until"] = max(defender["invuln_until"], t + 0.75)
            defender["death_sickle_as_until"] = max(defender["death_sickle_as_until"], t + 0.75)
        elif "Blade of Eternity" in defender["items"] and not defender["boE_used"]:
            defender["boE_used"] = True
            defender["hp"] = 0.0
            defender["revive_pending_until"] = round(t + 2.0, 4)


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


def _apply_effect_heal_and_shield(me: dict, eff: dict, t: float, sl: int = 1) -> None:
    """Shared helper to resolve instant heals, HoTs, and shields from skill/passive effect dicts."""
    ad = me["raw_stats"]["attack_damage"]
    bad = me["raw_stats"]["bonus_attack_damage"]
    ap = me["raw_stats"]["ability_power"]
    lost_hp = max(0.0, me["max_hp"] - me["hp"])

    heal = 0.0
    if "heal_base" in eff:
        heal += _pick_effect_val(eff["heal_base"], sl)
    if "heal_ad" in eff:
        heal += float(eff["heal_ad"]) * ad
    if "heal_bonus_ad" in eff:
        heal += float(eff["heal_bonus_ad"]) * bad
    if "heal_ap" in eff:
        heal += float(eff["heal_ap"]) * ap
    if "heal_bonus_hp_pct" in eff:
        heal += _pick_effect_val(eff["heal_bonus_hp_pct"], sl) / 100.0 * me["bonus_hp"]
    if "heal_lost_hp_pct" in eff:
        heal += _pick_effect_val(eff["heal_lost_hp_pct"], sl) / 100.0 * lost_hp
    if "heal_max_hp_pct" in eff:
        heal += _pick_effect_val(eff["heal_max_hp_pct"], sl) / 100.0 * me["max_hp"]
    if "heal_max_hp_per_100_bad" in eff:
        heal += (_pick_effect_val(eff["heal_max_hp_per_100_bad"], sl) / 100.0) * (bad / 100.0) * me["max_hp"]
    if heal > 0:
        _apply_heal(me, heal, t)

    dur = _pick_effect_val(eff.get("duration", 3.0), sl)
    hot_per_dt = 0.0
    if "hot_base_sec" in eff:
        hot_per_dt += _pick_effect_val(eff["hot_base_sec"], sl) * DUEL_DT
    if "hot_bonus_ad_sec" in eff:
        hot_per_dt += float(eff["hot_bonus_ad_sec"]) * bad * DUEL_DT
    if "hot_ap_sec" in eff:
        hot_per_dt += float(eff["hot_ap_sec"]) * ap * DUEL_DT
    if "hot_max_hp_pct_sec" in eff:
        hot_per_dt += (_pick_effect_val(eff["hot_max_hp_pct_sec"], sl) / 100.0 * me["max_hp"]) * DUEL_DT
    lost_pct_dt = (float(eff.get("hot_lost_hp_pct_sec", 0.0)) / 100.0) * DUEL_DT
    if hot_per_dt > 0 or lost_pct_dt > 0:
        me["hero_hots"].append({"per_dt": hot_per_dt, "lost_hp_pct_per_dt": lost_pct_dt, "until": t + dur})

    shield = 0.0
    if "shield_base" in eff:
        shield += _pick_effect_val(eff["shield_base"], sl)
    if "shield_ad" in eff:
        shield += float(eff["shield_ad"]) * ad
    if "shield_bonus_ad" in eff:
        shield += float(eff["shield_bonus_ad"]) * bad
    if "shield_ap" in eff:
        shield += float(eff["shield_ap"]) * ap
    if "shield_bonus_hp_pct" in eff:
        shield += float(eff["shield_bonus_hp_pct"]) / 100.0 * me["bonus_hp"]
    if "shield_own_hp_pct" in eff:
        shield += _pick_effect_val(eff["shield_own_hp_pct"], sl) / 100.0 * me["max_hp"]
    if "shield_max_hp_pct" in eff:
        shield += _pick_effect_val(eff["shield_max_hp_pct"], sl) / 100.0 * me["max_hp"]
    if shield > 0:
        _add_shield(me, shield, t + dur)


def _apply_hero_skill_effect(me: dict, opp: dict, sk: dict, t: float) -> None:
    """Apply secondary defensive/buff/sustain/debuff skill mechanics from HERO_SKILL_EFFECTS."""
    hero = me["hero"]
    sl = max(1, int(sk.get("skill_level") or 1))
    eff = HERO_SKILL_EFFECTS.get((hero, sk["slot"]))

    # Taara Fighting Spirit passive: casting any skill restores 9% lost HP over 3s
    if hero == "Taara" and sk["slot"] in ("Skill 1", "Skill 2", "Ultimate"):
        me["hero_hots"].append({"per_dt": 0.0, "lost_hp_pct_per_dt": 0.03 * DUEL_DT, "until": t + 3.0})
    # Baldum Hulking passive: skills inflict +8% damage taken for 3s
    if hero == "Baldum":
        opp["baldum_vuln_until"] = max(opp["baldum_vuln_until"], t + 3.0)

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
    if "opp_dmg_dealt_pct" in eff:
        opp["hero_opp_debuff_pct"] = _pick_effect_val(eff["opp_dmg_dealt_pct"], sl)
        opp["hero_opp_debuff_until"] = max(opp["hero_opp_debuff_until"], t + dur)
    if "opp_armor_shred" in eff:
        opp["opp_armor_shred"] = _pick_effect_val(eff["opp_armor_shred"], sl)
        opp["opp_armor_shred_until"] = max(opp["opp_armor_shred_until"], t + dur)
    if "opp_mdef_shred" in eff:
        opp["opp_mdef_shred"] = _pick_effect_val(eff["opp_mdef_shred"], sl)
        opp["opp_mdef_shred_until"] = max(opp["opp_mdef_shred_until"], t + dur)
    if "opp_def_shred_pct" in eff:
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
    if eff.get("lubu_on_hit_heal"):
        me["lubu_on_hit_heal_until"] = max(me["lubu_on_hit_heal_until"], t + dur)
    if eff.get("lunge_heal"):
        pct = 0.02 + 0.005 * (me["raw_stats"]["bonus_attack_damage"] / 100.0)
        _apply_heal(me, pct * me["max_hp"], t)
    if eff.get("snare_duration"):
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
    me: dict, opp: dict, t: float, did_skill: bool, did_attack: bool, skill_used: dict | None, base_hit_count: int
) -> None:
    if did_skill or did_attack:
        hero = me["hero"]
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
        if did_skill and hero == "Lu Bu":
            me["hero_as_pct"] = lerp_by_level([35, 70], me["level"])
            me["hero_as_until"] = max(me["hero_as_until"], t + 3.0)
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
        if "Shadow Blade" in me["enchs"] and skill_used.get("is_mobility"):
            me["shadow_blade_stacks"] = min(3, me["shadow_blade_stacks"] + 1)
            me["shadow_blade_until"] = t + 2.0
        if (
            "Devil's Awakening" in me["enchs"]
            and skill_used.get("level_slot") == "Ultimate"
            and t + 1e-9 >= me["devils_ready"]
        ):
            me["devils_ready"] = t + 30.0
            me["devils_until"] = t + 6.0
            for sk in me["skills"]:
                if sk["level_slot"] != "Ultimate" and sk["ready"] > t:
                    sk["ready"] = t + 0.70 * (sk["ready"] - t)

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
        if hero == "Lu Bu" and me["lubu_on_hit_heal_until"] > t:
            _apply_heal(me, 60.0 + 0.20 * me["raw_stats"]["attack_damage"], t)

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
