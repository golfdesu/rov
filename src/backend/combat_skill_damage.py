"""Skill, basic attack, proc and burst damage of a hero build."""

from src.backend.combat_build import Build
from src.backend.combat_data import (
    ACTIVE_SLOTS,
    CDR_CAP,
    ENCHANTMENT_EFFECTS,
    HERO_STACK_PASSIVES,
    MAX_LEVEL,
    auto_skill_levels,
    default_skill_hits,
    lerp_by_level,
    mitigation_multiplier,
    normalize_ratio,
)


class SkillDamageMixin:
    """Skill, basic attack, proc and burst damage of a hero build."""

    # ---------- skills ----------
    def skill_levels_for(self, build: Build) -> dict[str, int]:
        levels = auto_skill_levels(build.level)
        hero_skills = self.skills.get(build.hero, [])
        for sk in hero_skills:
            slot = sk["slot"]
            if slot.startswith("Passive"):
                levels[slot] = 1
            elif "level_slot" in sk:
                levels[slot] = levels.get(sk["level_slot"], 0)
        skill_by_slot = {s["slot"]: s for s in hero_skills}
        for slot, val in build.skill_levels.items():
            sk = skill_by_slot.get(slot, {})
            lv_slot = sk.get("level_slot", slot)
            bd_len = len(sk.get("base_damage") or [])
            cap = 3 if (lv_slot == "Ultimate" or bd_len == 3) else 6
            levels[slot] = max(0, min(cap, int(val)))
        return levels

    @staticmethod
    def _pick(values: list, skill_level: int, hero_level: int):
        if not values:
            return 0
        if len(values) == MAX_LEVEL:
            return values[max(0, min(MAX_LEVEL - 1, hero_level - 1))]
        return values[max(0, min(len(values) - 1, skill_level - 1))]

    def skill_damage(self, attacker: dict, defender: dict, build: Build, target_hp_ratio: float = 1.0) -> list[dict]:
        a, d = attacker["stats"], defender["stats"]
        base_lv = attacker["sources"]["level"]
        bonus_hp = max(0.0, a["max_hp"] - base_lv.get("max_hp", 0.0))
        bonus_armor = max(0.0, a["armor"] - base_lv.get("armor", 0.0))
        levels = self.skill_levels_for(build)
        ratio = max(0.0, min(1.0, float(target_hp_ratio)))
        dealt_mult = (1 + a["damage_dealt_pct"] / 100) * (1 + d["damage_taken_pct"] / 100)
        phys_taken_mult = 1 + d.get("physical_damage_taken_pct", 0.0) / 100
        type_mult = {
            "physical": mitigation_multiplier(d["armor"], a["armor_pierce_flat"], a["armor_pierce_pct"]),
            "magic": mitigation_multiplier(d["magic_defense"], a["magic_pierce_flat"], a["magic_pierce_pct"]),
            "true": 1.0,
        }
        rows = []
        for skill in self.skills[build.hero]:
            slot = skill["slot"]
            dtype = skill["damage_type"]
            # Alternate-form skills (e.g. Yena combined blade, Liliana fox, Edras berserker) level with their in-game slot
            level_slot = slot if slot in build.skill_levels else skill.get("level_slot", slot)
            sl = 1 if slot.startswith("Passive") else levels.get(level_slot, 0)
            warnings = []

            # Charging / distance scaling
            has_charge = ("max_damage" in skill) or ("max_scaling" in skill)
            charge_ratio = min(1.0, max(0.0, float(build.skill_charges.get(slot, 0.0)))) if has_charge else 0.0

            bd = skill["base_damage"]
            if dtype != "none" and bd and (len(bd) not in (1, 3, 6, MAX_LEVEL) or max(bd) > 2000):
                warnings.append("ข้อมูล base damage ผิดปกติ ควรตรวจกับในเกม")

            min_base = float(self._pick(bd, sl, build.level))
            if "max_damage" in skill:
                max_base = float(self._pick(skill["max_damage"], sl, build.level))
                effective_base = (1.0 - charge_ratio) * min_base + charge_ratio * max_base
            else:
                effective_base = min_base

            sc = dict(skill["scaling"])
            if "max_scaling" in skill and charge_ratio > 0.0:
                for k, max_v in skill["max_scaling"].items():
                    min_v = sc.get(k, 0.0)
                    sc[k] = (1.0 - charge_ratio) * min_v + charge_ratio * max_v

            parts = {"base": effective_base}
            if "level_scaling" in sc:
                parts["base"] += sc["level_scaling"] * (build.level - 1)
            if "ad_pct" in sc:
                parts["ad"] = normalize_ratio(sc["ad_pct"]) / 100 * a["attack_damage"]
            if "bonus_ad_pct" in sc:
                parts["bonus_ad"] = normalize_ratio(sc["bonus_ad_pct"]) / 100 * a["bonus_attack_damage"]
            if "as_to_ad" in sc:
                bonus_as = max(0.0, a["attack_speed"] - base_lv.get("attack_speed", 0.0))
                parts["as_to_ad"] = sc["as_to_ad"] * bonus_as
            ap_pct_total = normalize_ratio(sc.get("ap_pct", 0.0)) + normalize_ratio(sc.get("bonus_ap_pct", 0.0))
            if ap_pct_total:
                parts["ap"] = ap_pct_total / 100 * a["ability_power"]

            if (build.hero, slot) not in self._NON_DAMAGE_OWN_HP_SKILLS:
                if "bonus_dmg_hp_pct" in sc:
                    own_hp = float(self._pick(sc["bonus_dmg_hp_pct"], sl, build.level))
                else:
                    own_hp = sc.get("own_hp_pct", 0.0) or sc.get("hp_pct", 0.0) or sc.get("max_hp_pct", 0.0)
                bonus_hp_pct = sc.get("bonus_hp_pct", 0.0) + sc.get("bonus_max_hp_pct", 0.0)
                if own_hp or bonus_hp_pct:
                    parts["own_hp"] = (own_hp / 100 * a["max_hp"]) + (bonus_hp_pct / 100 * bonus_hp)
                    if "hp_pct" in sc:
                        warnings.append("hp_pct ตีความเป็น % HP สูงสุดของตัวเอง")

            if "bonus_armor_pct" in sc:
                parts["armor"] = sc["bonus_armor_pct"] / 100 * bonus_armor

            target_hp_pct = (
                sc.get("target_hp_pct", 0.0)
                + sc.get("target_max_hp_pct", 0.0)
                + sc.get("target_hp_ap_pct", 0.0) * (a["ability_power"] / 100.0)
                + sc.get("target_hp_per_100_ad_pct", 0.0) * (a["attack_damage"] / 100.0)
                + sc.get("target_hp_per_100_bonus_ad_pct", 0.0) * (a["bonus_attack_damage"] / 100.0)
                + sc.get("target_hp_per_100_ap_pct", 0.0) * (a["ability_power"] / 100.0)
            )
            if target_hp_pct:
                parts["target_hp"] = target_hp_pct / 100 * d["max_hp"]

            cur_hp_pct = sc.get("target_current_hp_pct", 0.0)
            if cur_hp_pct:
                parts["target_current_hp"] = cur_hp_pct / 100 * d["max_hp"] * ratio

            lost_hp_pct = sc.get("target_lost_hp_pct", 0.0)
            if (build.hero, slot) != ("Bijan", "Passive"):
                lost_hp_pct += sc.get("lost_hp_pct", 0.0)
            if (build.hero, slot) in (("Veres", "Ultimate"), ("Moren", "Ultimate")) and sl > 1:
                lost_hp_pct += 3.0 * (sl - 1)
            lost_hp_pct += sc.get("lost_hp_ap_pct", 0.0) * (a["ability_power"] / 100.0)
            lost_hp_pct += sc.get("lost_hp_bonus_ad_pct", 0.0) * (a["bonus_attack_damage"] / 100.0)
            if lost_hp_pct and ratio < 1.0:
                parts["target_lost_hp"] = lost_hp_pct / 100 * d["max_hp"] * (1.0 - ratio)

            # Skill-specific total cast fixes & guaranteed same-cast sub-components
            extra_cast = 0.0
            if build.hero == "Mortos" and slot == "Ultimate":
                # Landing deals 14% target Max HP once; holy swords tick 1/s for 5s
                parts["base"] *= 5.0
                if "ad" in parts:
                    parts["ad"] *= 5.0
            elif build.hero == "Riktor" and slot == "Ultimate" and sl > 0:
                # 10 ticks over 5s (50/75/100 + 20% AD each) + 5-hit detonation (300/450/600 + 120% AD)
                det_base = [300.0, 450.0, 600.0][max(0, min(2, sl - 1))]
                det_ad_pct = sc.get("bonus_ad_pct", 120.0) / 100.0
                parts["base"] = parts["base"] * 10.0 + det_base
                parts["ad"] = (sc.get("ad_pct", 20.0) / 100.0 * 10.0 + det_ad_pct) * a["attack_damage"]
                parts.pop("bonus_ad", None)

            if "explosion_damage" in sc or "explosion_ap_pct" in sc:
                extra_cast += float(self._pick(sc.get("explosion_damage") or [], sl, build.level))
                extra_cast += normalize_ratio(sc.get("explosion_ap_pct", 0.0)) / 100 * a["ability_power"]
            if "detonation_base" in sc or "detonation_ap_pct" in sc:
                extra_cast += float(self._pick(sc.get("detonation_base") or [], sl, build.level))
                extra_cast += normalize_ratio(sc.get("detonation_ap_pct", 0.0)) / 100 * a["ability_power"]
            if "touch_base" in sc or "touch_ap_pct" in sc or "touch_ad_pct" in sc:
                extra_cast += float(self._pick(sc.get("touch_base") or [], sl, build.level))
                extra_cast += normalize_ratio(sc.get("touch_ap_pct", 0.0)) / 100 * a["ability_power"]
                extra_cast += normalize_ratio(sc.get("touch_ad_pct", 0.0)) / 100 * a["attack_damage"]
            if "initial_damage_base" in sc or "initial_damage_ap_pct" in sc:
                extra_cast += float(self._pick(sc.get("initial_damage_base") or [], sl, build.level))
                extra_cast += normalize_ratio(sc.get("initial_damage_ap_pct", 0.0)) / 100 * a["ability_power"]
            if "first_beams_damage" in sc or "first_beams_ap_pct" in sc:
                beam_dmg = float(self._pick(sc.get("first_beams_damage") or [], sl, build.level))
                beam_dmg += normalize_ratio(sc.get("first_beams_ap_pct", 0.0)) / 100 * a["ability_power"]
                extra_cast += 2.0 * beam_dmg
            if build.hero == "Flowborn (Mage)" and slot == "Skill 2":
                tick_dmg = float(self._pick(sc.get("dot_base") or [], sl, build.level))
                tick_dmg += normalize_ratio(sc.get("dot_ap_pct", 0.0)) / 100 * a["ability_power"]
                extra_cast += 3.0 * tick_dmg
            if build.hero == "Keera" and slot == "Skill 2":
                clone_dmg = float(self._pick(sc.get("clone_base") or [], sl, build.level))
                clone_dmg += normalize_ratio(sc.get("clone_ap_pct", 0.0)) / 100 * a["ability_power"]
                extra_cast += 2.0 * clone_dmg
            if "sustained_damage" in sc:
                extra_cast += float(self._pick(sc.get("sustained_damage") or [], sl, build.level))
            if "burn_max_hp_pct" in sc:
                extra_cast += 5.0 * (sc["burn_max_hp_pct"] / 100 * a["max_hp"])

            if sl == 0 or dtype == "none":
                parts = dict.fromkeys(parts, 0.0)
                extra_cast = 0.0
                cur_hp_pct = 0.0
                lost_hp_pct = 0.0
            raw = sum(parts.values())
            lost_hp_dmg = parts.get("target_lost_hp", 0.0)
            mult = type_mult.get(dtype, 0.0)
            default_hits = default_skill_hits(build.hero, slot, skill, a["attack_speed"])
            hits = max(1, min(50, int(build.skill_hits.get(slot, default_hits))))
            if extra_cast > 0:
                parts["extra"] = extra_cast
            raw_total = (raw - lost_hp_dmg) * hits + lost_hp_dmg + extra_cast
            eff_dealt_mult = dealt_mult * (phys_taken_mult if dtype == "physical" else 1.0)
            final = raw_total * mult * eff_dealt_mult
            cd = float(self._pick(skill["cooldown"], max(sl, 1), build.level) or 0)
            cdr = a["cooldown_reduction"]
            eff_level_slot = skill.get("level_slot", slot)
            if eff_level_slot == "Ultimate":
                cdr = min(CDR_CAP, a["cooldown_reduction"] + a.get("ultimate_cdr_bonus", 0.0))
            recharge_cd = (
                round(float(self._pick(sc["recharge_cooldown"], max(sl, 1), build.level)) * (1 - cdr / 100), 2)
                if "recharge_cooldown" in sc
                else None
            )
            rows.append(
                {
                    "name": skill["name"],
                    "slot": slot,
                    "level_slot": eff_level_slot,
                    "type": skill.get("type"),
                    "damage_type": dtype,
                    "skill_level": sl,
                    "hits": hits,
                    "has_charge": has_charge,
                    "charge_ratio": round(charge_ratio, 2) if has_charge else None,
                    "max_damage": skill.get("max_damage"),
                    "max_scaling": skill.get("max_scaling"),
                    "components": {k: round(v, 1) for k, v in parts.items()},
                    "raw_damage": round(raw_total, 1),
                    "mitigation_multiplier": round(mult, 4),
                    "final_damage": round(final, 1),
                    "pct_target_hp": round(100 * final / d["max_hp"], 1) if d["max_hp"] else 0.0,
                    "cooldown": round(cd * (1 - cdr / 100), 2),
                    "recharge_cooldown": recharge_cd,
                    "target_current_hp_pct": round(cur_hp_pct, 3),
                    "target_lost_hp_pct": round(lost_hp_pct, 3),
                    "mana_cost": self._pick(skill["mana_cost"], max(sl, 1), build.level),
                    "description": skill["description"],
                    "desc_th": skill.get("desc_th"),
                    "icon_url": skill.get("icon_url"),
                    "base_damage": skill.get("base_damage"),
                    "scaling": skill.get("scaling"),
                    "base_cooldown": round(cd, 2),
                    "warnings": warnings,
                }
            )
        return rows

    @staticmethod
    def basic_attack(attacker: dict, defender: dict) -> dict:
        a, d = attacker["stats"], defender["stats"]
        crit = a["critical_chance"] / 100
        expected = a["attack_damage"] * (1 + crit * (a["critical_damage"] / 100 - 1))
        mult = mitigation_multiplier(d["armor"], a["armor_pierce_flat"], a["armor_pierce_pct"])
        mult *= (1 + a["damage_dealt_pct"] / 100) * (1 + d["damage_taken_pct"] / 100)
        mult *= 1 + d.get("physical_damage_taken_pct", 0.0) / 100
        per_hit = expected * mult
        return {
            "raw_per_hit": round(expected, 1),
            "final_per_hit": round(per_hit, 1),
            "attacks_per_sec": a["attacks_per_sec"],
            "dps": round(per_hit * a["attacks_per_sec"], 1),
        }

    def _procs(self, attacker: dict, build: Build, defender: dict, skills: list[dict] | None = None) -> list[dict]:
        a, d = attacker["stats"], defender["stats"]
        dealt_mult = (1 + a["damage_dealt_pct"] / 100.0) * (1 + d["damage_taken_pct"] / 100.0)
        phys_taken_mult = 1 + d.get("physical_damage_taken_pct", 0.0) / 100.0
        out = []
        for raw_name in list(build.primary_enchantments) + list(build.secondary_enchantments):
            name = self.canonical_enchantment(raw_name)
            proc = ENCHANTMENT_EFFECTS.get(name, {}).get("proc")
            if not proc:
                continue
            raw = lerp_by_level(proc["base"], build.level) if proc.get("base") else 0.0
            raw += proc.get("ap", 0) * a["ability_power"] + proc.get("bonus_ad", 0) * a["bonus_attack_damage"]
            if proc.get("target_hp_pct"):
                raw += proc["target_hp_pct"] * d["max_hp"] / 100.0
            if proc.get("own_hp_pct"):
                raw += proc["own_hp_pct"] * a["max_hp"] / 100.0
            dtype = proc.get("type", "magic")
            if dtype == "magic":
                mult = mitigation_multiplier(d["magic_defense"], a["magic_pierce_flat"], a["magic_pierce_pct"])
                eff_mult = dealt_mult
            elif dtype == "physical":
                mult = mitigation_multiplier(d["armor"], a["armor_pierce_flat"], a["armor_pierce_pct"])
                eff_mult = dealt_mult * phys_taken_mult
            else:
                mult = 1.0
                eff_mult = dealt_mult
            out.append(
                {
                    "name": raw_name,
                    "canonical_name": name,
                    "damage": raw * mult * eff_mult,
                    "damage_type": dtype,
                    "cooldown": proc["cooldown"],
                    "hits_needed": proc.get("hits_needed", 1),
                    "trigger": "damage_taken" if name == "Explosive Shield" else "any",
                }
            )

        # Hero-specific stack passives that trigger bonus damage/effects on hitting enemies
        if skills and build.hero in HERO_STACK_PASSIVES:
            p_info = HERO_STACK_PASSIVES[build.hero]
            p_slot = p_info["slot"]
            if build.active_combo_slots is None or p_slot in build.active_combo_slots:
                for sk in skills:
                    has_heal = any(
                        p_info.get(k, 0) > 0
                        for k in (
                            "heal_base",
                            "heal_ad",
                            "heal_ap",
                            "heal_bonus_hp_pct",
                            "heal_lost_hp_pct",
                            "heal_max_hp_pct",
                            "shield_own_hp_pct",
                        )
                    )
                    if sk["slot"] == p_slot and (sk["final_damage"] > 0 or has_heal):
                        mult_trigger = p_info.get("procs_per_trigger", 1)
                        dmg = (
                            (sk["final_damage"] / max(1, sk["hits"])) * mult_trigger if sk["final_damage"] > 0 else 0.0
                        )
                        entry = {
                            "name": f"{sk['name']} (Passive)",
                            "damage": dmg,
                            "damage_type": sk["damage_type"],
                            "cooldown": p_info.get("cooldown", 0.0),
                            "hits_needed": p_info["hits_needed"],
                            "trigger": p_info.get("trigger", "any"),
                        }
                        for extra_k in (
                            "heal_base",
                            "heal_ad",
                            "heal_ap",
                            "heal_bonus_hp_pct",
                            "heal_lost_hp_pct",
                            "heal_max_hp_pct",
                            "shield_own_hp_pct",
                        ):
                            if extra_k in p_info:
                                entry[extra_k] = p_info[extra_k]
                        out.append(entry)
                        break
        return out

    # ---------- duel ----------
    def burst(self, build: Build, enemy: dict) -> float:
        stats = self.build_stats(build)
        combo_slots = set(build.active_combo_slots) if build.active_combo_slots is not None else set(ACTIVE_SLOTS)
        return sum(s["final_damage"] for s in self.skill_damage(stats, enemy, build) if s["slot"] in combo_slots)
