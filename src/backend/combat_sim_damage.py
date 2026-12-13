"""Duel simulator: damage dealt, damage taken and the heals and shields that damage triggers."""

from src.backend.combat_data import (
    DUEL_DT,
    _pick_effect_val,
    lerp_by_level,
)
from src.backend.combat_sim_setup import (
    _add_shield,
    _apply_heal,
    _calc_live_damage,
    _current_ba_raw,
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
