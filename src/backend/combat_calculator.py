"""Hero stat builder, skill damage calculator and 1v1 duel simulator.

Stats = level base stats + items + Tier 3 arcana + enchantments.
Mitigation: effective_def = max(0, (def - flat_pierce) * (1 - pct_pierce)); damage *= 600 / (600 + effective_def).
"""

import json
import re

from src.backend.combat_build import Build
from src.backend.combat_data import (
    ACTIVE_SLOTS,
    ARCANA_ALIASES,
    ARCANA_KEY_MAP,
    ARCANA_SLOTS_PER_COLOR,
    ATTACK_SPEED_CAP,
    BASE_ATTACKS_PER_SEC,
    BASE_CRIT_DAMAGE,
    CDR_CAP,
    DEFAULT_ITEM_ALIASES,
    ENCHANTMENT_ALIASES,
    ENCHANTMENT_EFFECTS,
    FACTION_ALIASES,
    HERO_ALIASES,
    HERO_SKILL_EFFECTS,
    HERO_STACK_PASSIVES,
    MAX_LEVEL,
    SKILL_CAST_GAP,
    STAT_KEYS,
    STATEFUL_PASSIVE_HEROES,
    compute_kite_params,
    is_enchantment_modeled,
    lerp_by_level,
    mitigation_multiplier,
    parse_item_pierce,
)
from src.backend.combat_data import (  # re-exported for existing importers
    DUEL_MAX_SECONDS as DUEL_MAX_SECONDS,
)
from src.backend.combat_data import (
    VALID_LANES as VALID_LANES,
)
from src.backend.combat_data import (
    auto_skill_levels as auto_skill_levels,
)
from src.backend.combat_data import (
    default_skill_hits as default_skill_hits,
)
from src.backend.combat_data import (
    normalize_ratio as normalize_ratio,
)
from src.backend.combat_runes import RuneRecommendationMixin
from src.backend.combat_sim import (  # re-exported for existing importers
    _emit_damage as _emit_damage,
)
from src.backend.combat_sim import (
    _take_damage as _take_damage,
)
from src.backend.combat_sim import (
    simulate_duel,
)
from src.backend.combat_sim_setup import (  # re-exported for existing importers
    _calc_live_damage as _calc_live_damage,
)
from src.backend.combat_sim_setup import (
    _init_sim_side as _init_sim_side,
)
from src.backend.combat_skill_damage import SkillDamageMixin
from src.backend.config import config
from src.backend.skill_mechanics import (
    extract_all_hero_skill_mechanics,
)


class CombatEngine(SkillDamageMixin, RuneRecommendationMixin):
    def __init__(self, paths=config.paths):
        self.level_stats = json.loads(paths.hero_level_stats_json_path.read_text(encoding="utf-8"))["heroes"]
        self.skills = json.loads(paths.hero_skills_json_path.read_text(encoding="utf-8"))["heroes"]
        items = json.loads(paths.items_json_path.read_text(encoding="utf-8"))["items"]
        self.items = {i["name"]: i for i in items}
        self.item_aliases = dict(DEFAULT_ITEM_ALIASES)
        for i in items:
            for old in i.get("alias") or []:
                self.item_aliases[old] = i["name"]
        arcana = json.loads(paths.arcana_json_path.read_text(encoding="utf-8"))["arcana"]
        self.arcana = {a["name"]: a for a in arcana if a["tier"] == 3}
        ench = json.loads(paths.enchantments_json_path.read_text(encoding="utf-8"))
        self.factions = [f for f in ench["factions"] if f != "League of Humans"]
        self.enchantments = {e["name"]: e for e in ench["enchantments"]}
        self.enchantment_aliases = dict(ENCHANTMENT_ALIASES)
        for e in ench["enchantments"]:
            if "alias" in e:
                self.enchantment_aliases[e["alias"]] = e["name"]
        heroes = json.loads(paths.heroes_json_path.read_text(encoding="utf-8"))
        # Auto-extract & merge all 130 heroes' skill/passive mechanics from hero_skills_full.json
        for k, eff in extract_all_hero_skill_mechanics(self.skills).items():
            if k in HERO_SKILL_EFFECTS:
                HERO_SKILL_EFFECTS[k] = {**eff, **HERO_SKILL_EFFECTS[k]}
            else:
                HERO_SKILL_EFFECTS[k] = eff
        self.hero_meta = {}
        for h in heroes:
            feat = h.get("features", {})
            has_mag = bool(h.get("has_magic_damage") or feat.get("has_magic_damage"))
            has_phys = bool(h.get("has_physical_damage") or feat.get("has_physical_damage"))
            h_skills = self.skills.get(h["name"], [])
            ap_sc = sum(
                float((sk.get("scaling") or {}).get(k) or 0)
                for sk in h_skills
                for k in ("ap_pct", "bonus_ap_pct")
                if not isinstance((sk.get("scaling") or {}).get(k), list)
            )
            ad_sc = sum(
                float((sk.get("scaling") or {}).get(k) or 0)
                for sk in h_skills
                for k in ("ad_pct", "bonus_ad_pct")
                if not isinstance((sk.get("scaling") or {}).get(k), list)
            )
            is_magic_dom = has_mag and (not has_phys or (ap_sc > ad_sc and ap_sc >= 100.0))
            self.hero_meta[h["name"]] = {
                "role": h.get("primary_role"),
                "primary_role": h.get("primary_role"),
                "secondary_role": h.get("secondary_role"),
                "ranged": "rang" in (h.get("attack_range") or "").lower(),
                "damage_type": "Magic" if is_magic_dom else "Physical",
                "has_true_damage": bool(h.get("has_true_damage") or feat.get("has_true_damage")),
                "has_hard_cc": bool(h.get("has_hard_cc") or feat.get("has_hard_cc")),
                "has_mobility": bool(h.get("has_mobility") or feat.get("has_mobility")),
                "has_heal_sustain": bool(h.get("has_heal_sustain") or feat.get("has_heal_sustain")),
                "has_shield": bool(h.get("has_shield") or feat.get("has_shield")),
            }

    def canonical_enchantment(self, name: str) -> str:
        return self.enchantment_aliases.get(name, name)

    @staticmethod
    def normalize_faction(faction: str | None) -> str | None:
        if not faction:
            return None
        return FACTION_ALIASES.get(faction, faction)

    # ---------- catalog ----------
    def catalog(self) -> dict:
        return {
            "heroes": [
                {"name": name, **self.hero_meta.get(name, {"role": None, "ranged": False})}
                for name in sorted(self.level_stats)
            ],
            "max_level": MAX_LEVEL,
            "skills": self.skills,
            "items": [
                {
                    k: i.get(k)
                    for k in ("name", "category", "tier", "price", "stats", "passives", "icon_url", "alias", "desc_th")
                }
                | {"pierce": dict(parse_item_pierce(i.get("passives") or [], MAX_LEVEL))}
                for i in self.items.values()
            ],
            "arcana": [
                {k: a.get(k) for k in ("name", "name_th", "color", "stats", "icon")} for a in self.arcana.values()
            ],
            "arcana_slots_per_color": ARCANA_SLOTS_PER_COLOR,
            "factions": self.factions,
            "enchantments": [
                {
                    "name": e["name"],
                    "alias": e.get("alias"),
                    "faction": e["faction"],
                    "tier": e["tier"],
                    "category": e.get("category_th"),
                    "description": e["description"],
                    "icon_url": e.get("icon_url"),
                    "modeled": is_enchantment_modeled(ENCHANTMENT_EFFECTS.get(self.canonical_enchantment(e["name"]))),
                    "note": ENCHANTMENT_EFFECTS.get(self.canonical_enchantment(e["name"]), {}).get("note"),
                }
                for e in self.enchantments.values()
            ],
        }

    # ---------- validation ----------
    def validate(self, build: Build) -> None:
        build.hero = HERO_ALIASES.get(build.hero, build.hero)
        if build.hero not in self.level_stats:
            raise ValueError(f"Unknown hero: {build.hero}")
        if isinstance(build.level, bool) or not isinstance(build.level, int) or not 1 <= build.level <= MAX_LEVEL:
            raise ValueError(f"Level must be 1-{MAX_LEVEL}")
        if len(build.items) > 6:
            raise ValueError("At most 6 items")
        build.items = [self.item_aliases.get(name, name) for name in build.items]
        for name in build.items:
            if name not in self.items:
                raise ValueError(f"Unknown item: {name}")
        per_color: dict[str, int] = {}
        norm_arcana: dict[str, int] = {}
        for name, count in build.arcana.items():
            if isinstance(count, bool) or not isinstance(count, int):
                raise ValueError(f"Invalid arcana count for {name}: {count}")
            canonical_name = ARCANA_ALIASES.get(name, name)
            norm_arcana[canonical_name] = norm_arcana.get(canonical_name, 0) + count
        build.arcana = norm_arcana
        for name, count in build.arcana.items():
            if name not in self.arcana:
                raise ValueError(f"Unknown Tier 3 arcana: {name}")
            if count < 0:
                raise ValueError(f"Negative arcana count: {name}")
            color = self.arcana[name]["color"]
            per_color[color] = per_color.get(color, 0) + count
        for color, total in per_color.items():
            if total > ARCANA_SLOTS_PER_COLOR:
                raise ValueError(f"{color} arcana exceeds {ARCANA_SLOTS_PER_COLOR} slots ({total})")
        for slot, val in build.skill_levels.items():
            if isinstance(val, bool) or not isinstance(val, int) or val < 0:
                raise ValueError(f"Invalid skill level for {slot}: {val}")
        for slot, val in build.skill_hits.items():
            if isinstance(val, bool) or not isinstance(val, int) or val < 1:
                raise ValueError(f"Invalid skill hits for {slot}: {val}")
        for slot, val in build.skill_charges.items():
            if isinstance(val, bool) or not isinstance(val, (int, float)) or not 0.0 <= float(val) <= 1.0:
                raise ValueError(f"Invalid skill charge for {slot}: {val}")
        self._validate_enchantments(build)

    def _validate_enchantments(self, build: Build) -> None:
        prim_f = self.normalize_faction(build.primary_faction)
        canonical_factions = set(self.factions)

        if prim_f and prim_f not in canonical_factions:
            raise ValueError(f"Unknown primary faction: {build.primary_faction}")

        # 1. Primary Faction validation
        if build.primary_enchantments:
            if not prim_f or prim_f not in canonical_factions:
                raise ValueError(f"primary faction required (one of {self.factions})")
            seen_tiers = set()
            for raw_name in build.primary_enchantments:
                name = self.canonical_enchantment(raw_name)
                ench = self.enchantments.get(name)
                if ench is None:
                    raise ValueError(f"Unknown enchantment: {raw_name}")
                ench_f = self.normalize_faction(ench["faction"])
                if ench_f != prim_f:
                    raise ValueError(f"{raw_name} is not a {prim_f} enchantment")
                if ench["tier"] not in (1, 2, 3):
                    raise ValueError(f"primary faction cannot take tier {ench['tier']} enchantment {raw_name}")
                if ench["tier"] in seen_tiers:
                    raise ValueError(f"Only one tier {ench['tier']} enchantment allowed in primary faction")
                seen_tiers.add(ench["tier"])

        # 2. Secondary Faction validation (supports 1+2 of same faction OR two Tier 1s of different factions)
        sec_factions: set[str] = set()
        if build.secondary_faction:
            for sf in build.secondary_faction.split(","):
                norm_sf = self.normalize_faction(sf.strip())
                if not norm_sf:
                    continue
                if norm_sf not in canonical_factions:
                    raise ValueError(f"Unknown secondary faction: {sf.strip()}")
                if prim_f and norm_sf == prim_f:
                    raise ValueError("Primary and secondary factions must differ")
                sec_factions.add(norm_sf)

        if build.secondary_enchantments:
            if len(build.secondary_enchantments) > 2:
                raise ValueError("secondary faction cannot have more than 2 enchantments")
            sec_items = []
            for raw_name in build.secondary_enchantments:
                name = self.canonical_enchantment(raw_name)
                ench = self.enchantments.get(name)
                if ench is None:
                    raise ValueError(f"Unknown enchantment: {raw_name}")
                ench_f = self.normalize_faction(ench["faction"])
                if ench["tier"] not in (1, 2):
                    raise ValueError(f"secondary faction cannot take tier {ench['tier']} enchantment {raw_name}")
                if prim_f and ench_f == prim_f:
                    raise ValueError("Primary and secondary factions must differ")
                if sec_factions and ench_f not in sec_factions:
                    raise ValueError(f"{raw_name} ({ench_f}) does not match secondary faction {sorted(sec_factions)}")
                sec_items.append((ench_f, ench["tier"], raw_name))

            if len(sec_items) == 2:
                (f1, t1, _n1), (f2, t2, _n2) = sec_items
                if f1 == f2:
                    if t1 == t2:
                        raise ValueError(f"Only one tier {t1} enchantment allowed in secondary faction")
                else:
                    if t1 != 1 or t2 != 1:
                        raise ValueError(
                            "When choosing secondary enchantments from different factions, both must be tier 1"
                        )

    @staticmethod
    def _passive_group_name(text: str) -> str | None:
        m = re.match(r"^(?:Unique\s+)?Passive\s*-\s*([^:]+):", text, re.I)
        if m:
            return m.group(1).strip()
        if re.match(r"^(?:Unique\s+)?Passive:\s*Armor Pierce\s*\+\s*60\b", text, re.I):
            return "Armor Break"
        return None

    # ---------- stats ----------
    def build_stats(self, build: Build) -> dict:
        self.validate(build)
        lv = self.level_stats[build.hero]["levels"][str(build.level)]
        lv15 = self.level_stats[build.hero]["levels"][str(MAX_LEVEL)]
        is_mana_hero = (lv15.get("max_resource") or 0) >= 350
        base = {
            "max_hp": lv["hp"],
            "max_mana": (lv.get("max_resource", 0) or 0) if is_mana_hero else 0,
            "armor": lv["armor"],
            "magic_defense": lv["magic_defense"],
            "attack_damage": lv["attack_damage"],
            "movement_speed": lv["movement_speed"],
            "attack_speed": lv.get("attack_speed", 0) or 0,
            "critical_chance": lv.get("critical_chance", 0) or 0,
            "critical_damage": lv.get("critical_damage", BASE_CRIT_DAMAGE) or BASE_CRIT_DAMAGE,
            "hp_regen_5s": lv.get("hp_regen_5s", 0) or 0,
            "mana_regen_5s": max(0, lv.get("resource_regen_5s", 0) or 0) if is_mana_hero else 0,
        }

        item_stats: dict[str, float] = {}
        item_warnings: list[str] = []
        seen_items: set[str] = set()
        seen_unique: set[str] = set()
        seen_passive_groups: set[str] = set()
        pierce_texts_by_group: dict[str, list[str]] = {}
        pierce_texts_ungrouped: list[str] = []
        boots_ms = 0.0
        boots_count = 0
        hero_dmg_type = self.hero_meta.get(build.hero, {}).get("damage_type", "Physical")
        is_ranged = self.hero_meta.get(build.hero, {}).get("ranged", False)

        for name in build.items:
            item = self.items[name]
            is_dup = name in seen_items
            seen_items.add(name)
            is_boots = item.get("category") == "movement"
            if is_boots:
                boots_count += 1
                boots_ms = max(boots_ms, float(item["stats"].get("movement_speed", 0.0)))
            for k, v in item["stats"].items():
                if is_boots and k == "movement_speed":
                    continue
                if is_boots and is_dup:
                    continue
                # Unique passives baked into static stats do not stack on duplicates
                if is_dup and name == "Claves Sancti" and k in ("critical_chance", "critical_damage"):
                    continue
                if is_dup and name == "Magic Ring" and k == "cooldown_reduction":
                    continue
                item_stats[k] = item_stats.get(k, 0.0) + v
            for text in item.get("passives") or []:
                group = self._passive_group_name(text)
                if group:
                    if group in ("Stab",):
                        pierce_texts_by_group.setdefault(group, []).append(text)
                    if group in seen_passive_groups:
                        continue
                    seen_passive_groups.add(group)
                    if group != "Stab":
                        pierce_texts_ungrouped.append(text)
                else:
                    if (text.startswith(("Unique", "Passive"))) and text in seen_unique:
                        continue
                    seen_unique.add(text)
                    pierce_texts_ungrouped.append(text)

            # Static stat passives from Tier 2/3 items
            if name == "Medallion of Troy" and "Harmony_applied" not in seen_passive_groups:
                seen_passive_groups.add("Harmony_applied")
                item_stats["magic_defense"] = item_stats.get("magic_defense", 0.0) + lerp_by_level(
                    [8, 112], build.level
                )
            if name == "Gilded Greaves" and "GildedRes_applied" not in seen_passive_groups:
                seen_passive_groups.add("GildedRes_applied")
                item_stats["resistance"] = item_stats.get("resistance", 0.0) + 35.0
            if name == "Sonic Boots" and "SonicDR_applied" not in seen_passive_groups:
                seen_passive_groups.add("SonicDR_applied")
                item_stats["physical_damage_taken_pct"] = item_stats.get("physical_damage_taken_pct", 0.0) - 10.0
            if name == "Blade of Eternity" and "WarRage_applied" not in seen_passive_groups:
                seen_passive_groups.add("WarRage_applied")
                item_stats["damage_dealt_pct"] = item_stats.get("damage_dealt_pct", 0.0) + 10.0
            if (
                item.get("category") == "support"
                and item.get("tier", 0) >= 2
                and "Reward_applied" not in seen_passive_groups
            ):
                seen_passive_groups.add("Reward_applied")
                if item.get("tier") == 3:
                    prim_val = lerp_by_level([32, 60], build.level)
                    hp_val = lerp_by_level([400, 820], build.level)
                else:
                    prim_val = lerp_by_level([16, 30], build.level)
                    hp_val = lerp_by_level([200, 410], build.level)
                item_stats["max_hp"] = item_stats.get("max_hp", 0.0) + hp_val
                if hero_dmg_type == "Magic":
                    item_stats["ability_power"] = item_stats.get("ability_power", 0.0) + prim_val * 2
                else:
                    item_stats["attack_damage"] = item_stats.get("attack_damage", 0.0) + prim_val
            if (
                any("Genesis:" in p for p in item.get("passives") or [])
                and "Genesis_applied" not in seen_passive_groups
            ):
                seen_passive_groups.add("Genesis_applied")
                gen_def = lerp_by_level([32, 60], build.level)
                item_stats["armor"] = item_stats.get("armor", 0.0) + gen_def
                item_stats["magic_defense"] = item_stats.get("magic_defense", 0.0) + gen_def
            if (
                any("Magical Shadow" in p for p in item.get("passives") or [])
                and "MagicalShadow_applied" not in seen_passive_groups
            ):
                seen_passive_groups.add("MagicalShadow_applied")
                item_stats["cooldown_reduction"] = item_stats.get("cooldown_reduction", 0.0) + 5.0
                item_stats["attack_speed"] = item_stats.get("attack_speed", 0.0) + 5.0
            if name == "Hecate's Diadem" and "Kich_applied" not in seen_passive_groups:
                seen_passive_groups.add("Kich_applied")
                item_stats["ability_power_pct"] = item_stats.get("ability_power_pct", 0.0) + 35.0
            if name == "Omni Arms" and "OmniArms_warned" not in seen_passive_groups:
                seen_passive_groups.add("OmniArms_warned")
                item_warnings.append(
                    "Omni Arms (Five Forces): รูป item_card.jpg ไม่ระบุตัวเลข %AD โบนัส จึงคำนวณเฉพาะค่าสถานะพื้นฐานและ Speed Up (+10% MS)"
                )

        if boots_ms > 0:
            item_stats["movement_speed"] = item_stats.get("movement_speed", 0.0) + boots_ms
        if boots_count > 1:
            item_warnings.append("รองเท้าหลายคู่: โบนัสความเร็วเคลื่อนที่ไม่ทับซ้อน (คิดเฉพาะคู่ที่เร็วที่สุด)")

        arcana_stats: dict[str, float] = {}
        for name, count in build.arcana.items():
            for k, v in self.arcana[name]["stats"].items():
                key = ARCANA_KEY_MAP.get(k, k)
                arcana_stats[key] = arcana_stats.get(key, 0.0) + v * count

        ench_stats: dict[str, float] = {}
        modeled, unmodeled = [], []
        for raw_name in list(build.primary_enchantments) + list(build.secondary_enchantments):
            name = self.canonical_enchantment(raw_name)
            effect = ENCHANTMENT_EFFECTS.get(name)
            if not is_enchantment_modeled(effect):
                unmodeled.append(raw_name)
                continue
            modeled.append(raw_name)
            for group in (effect.get("stats", {}), effect.get("ranged_stats" if is_ranged else "melee_stats", {})):
                for k, v in group.items():
                    ench_stats[k] = ench_stats.get(k, 0.0) + lerp_by_level(v, build.level)
            for k, mult in effect.get("item_multipliers", {}).items():
                ench_stats[k] = ench_stats.get(k, 0.0) + item_stats.get(k, 0.0) * (mult - 1)

        def total(key: str) -> float:
            return base.get(key, 0.0) + item_stats.get(key, 0.0) + arcana_stats.get(key, 0.0) + ench_stats.get(key, 0.0)

        stats = {k: total(k) for k in STAT_KEYS}
        if item_stats.get("max_hp_pct", 0.0):
            hp_mult_gain = stats["max_hp"] * (item_stats["max_hp_pct"] / 100.0)
            stats["max_hp"] += hp_mult_gain
            item_stats["max_hp"] = item_stats.get("max_hp", 0.0) + hp_mult_gain

        # Pierce is parsed after HP is final: some items scale pierce with bonus HP.
        bonus_hp = stats["max_hp"] - base["max_hp"]
        for key, val in parse_item_pierce(pierce_texts_ungrouped, build.level, is_ranged, bonus_hp):
            item_stats[key] = item_stats.get(key, 0.0) + val
            stats[key] += val
        for gtexts in pierce_texts_by_group.values():
            best_by_key: dict[str, float] = {}
            for key, val in parse_item_pierce(gtexts, build.level, is_ranged, bonus_hp):
                best_by_key[key] = max(best_by_key.get(key, 0.0), val)
            for key, val in best_by_key.items():
                item_stats[key] = item_stats.get(key, 0.0) + val
                stats[key] += val

        # Post-HP AP passive (Mage Robe Replenishment: 26-40 + 2% bonus HP, max 100)
        if "Mage Robe" in seen_items:
            repl_ap = min(100.0, lerp_by_level([26, 40], build.level) + 0.02 * bonus_hp)
            item_stats["ability_power"] = item_stats.get("ability_power", 0.0) + repl_ap
            stats["ability_power"] += repl_ap

        # AP % multiplier (Hecate's Diadem Kich: +35%)
        if item_stats.get("ability_power_pct", 0.0):
            ap_mult_gain = stats["ability_power"] * (item_stats["ability_power_pct"] / 100.0)
            stats["ability_power"] += ap_mult_gain
            item_stats["ability_power"] = item_stats.get("ability_power", 0.0) + ap_mult_gain

        # Post-AP item passives (Frostguard Ice Armor & Holy of Holies Enlightenment)
        if "Frostguard" in seen_items:
            ice_def = min(230.0, 0.5 * stats["ability_power"])
            item_stats["armor"] = item_stats.get("armor", 0.0) + ice_def
            item_stats["magic_defense"] = item_stats.get("magic_defense", 0.0) + ice_def
            stats["armor"] += ice_def
            stats["magic_defense"] += ice_def
        if "Holy of Holies" in seen_items:
            holy_pct = 0.5 * (stats["ability_power"] / 100.0)
            item_stats["damage_dealt_pct"] = item_stats.get("damage_dealt_pct", 0.0) + holy_pct
            item_stats["damage_taken_pct"] = item_stats.get("damage_taken_pct", 0.0) - holy_pct
            stats["damage_dealt_pct"] += holy_pct
            stats["damage_taken_pct"] -= holy_pct

        # Rhea's Blessing: every 2% magic life steal reduces CD by 1%
        if "Rhea's Blessing" in seen_items and stats["magic_life_steal"] > 0:
            rhea_cdr = 0.5 * stats["magic_life_steal"]
            item_stats["cooldown_reduction"] = item_stats.get("cooldown_reduction", 0.0) + rhea_cdr
            stats["cooldown_reduction"] += rhea_cdr

        stats["movement_speed"] *= 1 + total("movement_speed_pct") / 100
        stats["base_attack_damage"] = float(base["attack_damage"])
        stats["bonus_attack_damage"] = stats["attack_damage"] - base["attack_damage"]
        stats["critical_chance"] = min(100.0, stats["critical_chance"])
        stats["attack_speed"] = min(ATTACK_SPEED_CAP, stats["attack_speed"])
        stats["cooldown_reduction_uncapped"] = stats["cooldown_reduction"]
        stats["cooldown_reduction"] = min(CDR_CAP, stats["cooldown_reduction"])
        stats["armor_pierce_pct"] = min(100.0, stats["armor_pierce_pct"])
        stats["magic_pierce_pct"] = min(100.0, stats["magic_pierce_pct"])
        stats["resistance"] = min(100.0, stats["resistance"])
        stats["attacks_per_sec"] = BASE_ATTACKS_PER_SEC * (1 + stats["attack_speed"] / 100)
        stats = {k: round(v, 2) for k, v in stats.items()}

        prices = [self.items[n].get("price") for n in build.items]
        return {
            "hero": build.hero,
            "level": build.level,
            "is_ranged": is_ranged,
            "stats": stats,
            "sources": {
                "level": base,
                "items": {k: round(v, 2) for k, v in item_stats.items()},
                "arcana": {k: round(v, 2) for k, v in arcana_stats.items()},
                "enchantments": {k: round(v, 2) for k, v in ench_stats.items()},
            },
            "build_cost": sum(p for p in prices if p),
            "items_missing_price": [n for n, p in zip(build.items, prices, strict=True) if not p],
            "item_warnings": item_warnings,
            "enchantments_modeled": modeled,
            "enchantments_unmodeled": unmodeled,
        }

    _NON_DAMAGE_OWN_HP_SKILLS = {
        ("Charlotte", "Skill 2"),
        ("Edras", "Skill 2"),
        ("Edras", "Skill 2 (Berserker Mode)"),
        ("Ming", "Passive"),
        ("Omega", "Skill 1"),
        ("Roxie", "Skill 2"),
        ("Tachi", "Passive"),
        ("Volkath", "Passive"),
    }

    @staticmethod
    def _sim_skills_for(skills: list[dict], slots: set[str], hero: str) -> list[dict]:
        """Filter skill_damage rows for duel simulation (exclude stack/stateful passives handled by procs/states)."""
        proc_slot = HERO_STACK_PASSIVES.get(hero, {}).get("slot")
        return [
            sk
            for sk in skills
            if sk["slot"] in slots
            and sk["slot"] != proc_slot
            and not (sk["slot"].startswith("Passive") and hero in STATEFUL_PASSIVE_HEROES)
        ]

    def duel(
        self,
        build_a: Build,
        build_b: Build,
        *,
        include_summary: bool = True,
        scenario=None,
    ) -> dict:
        stats_a, stats_b = self.build_stats(build_a), self.build_stats(build_b)
        skills_a = self.skill_damage(stats_a, stats_b, build_a)
        skills_b = self.skill_damage(stats_b, stats_a, build_b)

        def _sim_skills_with_default_charge(
            b_self: Build, st_self: dict, st_opp: dict, base_rows: list[dict]
        ) -> list[dict]:
            if b_self.skill_charges:
                return base_rows
            charge_slots = {
                sk["slot"]: 0.65 for sk in self.skills[b_self.hero] if "max_damage" in sk or "max_scaling" in sk
            }
            if not charge_slots:
                return base_rows
            charged_build = Build(**{**b_self.__dict__, "skill_charges": charge_slots})
            return self.skill_damage(st_self, st_opp, charged_build)

        sim_skills_a = _sim_skills_with_default_charge(build_a, stats_a, stats_b, skills_a)
        sim_skills_b = _sim_skills_with_default_charge(build_b, stats_b, stats_a, skills_b)
        slots_a = set(build_a.active_combo_slots) if build_a.active_combo_slots is not None else set(ACTIVE_SLOTS)
        slots_b = set(build_b.active_combo_slots) if build_b.active_combo_slots is not None else set(ACTIVE_SLOTS)
        meta_a = self.hero_meta.get(build_a.hero, {})
        meta_b = self.hero_meta.get(build_b.hero, {})
        # Side A's kiting penalty applies when B is ranged and B enables kiting (and vice versa).
        kite_a = compute_kite_params(stats_a, stats_b, meta_a, meta_b, bool(build_b.enable_kiting))
        kite_b = compute_kite_params(stats_b, stats_a, meta_b, meta_a, bool(build_a.enable_kiting))
        sim_meta_a = {
            "hero": build_a.hero,
            "level": build_a.level,
            "items": list(build_a.items),
            "enchantments": [
                self.canonical_enchantment(e)
                for e in list(build_a.primary_enchantments) + list(build_a.secondary_enchantments)
            ],
            "enable_actives": bool(build_a.enable_actives),
            "has_hard_cc": bool(meta_a.get("has_hard_cc")),
            "has_mobility": bool(meta_a.get("has_mobility")),
            "dual_form": build_a.active_combo_slots is None,
            "yan_recast_config": dict(getattr(build_a, "yan_recast_config", None) or {}),
        }
        sim_meta_b = {
            "hero": build_b.hero,
            "level": build_b.level,
            "items": list(build_b.items),
            "enchantments": [
                self.canonical_enchantment(e)
                for e in list(build_b.primary_enchantments) + list(build_b.secondary_enchantments)
            ],
            "enable_actives": bool(build_b.enable_actives),
            "has_hard_cc": bool(meta_b.get("has_hard_cc")),
            "has_mobility": bool(meta_b.get("has_mobility")),
            "dual_form": build_b.active_combo_slots is None,
            "yan_recast_config": dict(getattr(build_b, "yan_recast_config", None) or {}),
        }
        sim = simulate_duel(
            (
                stats_a,
                self._sim_skills_for(sim_skills_a, slots_a, build_a.hero),
                self.basic_attack(stats_a, stats_b),
                self._procs(stats_a, build_a, stats_b, sim_skills_a),
            ),
            (
                stats_b,
                self._sim_skills_for(sim_skills_b, slots_b, build_b.hero),
                self.basic_attack(stats_b, stats_a),
                self._procs(stats_b, build_b, stats_a, sim_skills_b),
            ),
            kite_a=kite_a,
            kite_b=kite_b,
            sim_meta_a=sim_meta_a,
            sim_meta_b=sim_meta_b,
            scenario=scenario,
        )

        if not include_summary:
            return {"simulation": sim}

        def summary(stats, skills, enemy, build):
            s, e = stats["stats"], enemy["stats"]
            active_slots_list = (
                list(build.active_combo_slots) if build.active_combo_slots is not None else list(ACTIVE_SLOTS)
            )
            combo_slots = set(active_slots_list)
            burst = sum(sk["final_damage"] for sk in skills if sk["slot"] in combo_slots)
            phys = mitigation_multiplier(s["armor"], e["armor_pierce_flat"], e["armor_pierce_pct"])
            mag = mitigation_multiplier(s["magic_defense"], e["magic_pierce_flat"], e["magic_pierce_pct"])
            sweep = []
            for lv in range(1, MAX_LEVEL + 1):
                b = Build(**{**build.__dict__, "level": lv, "skill_levels": {}})
                dmg = self.burst(b, enemy)
                sweep.append({"level": lv, "burst": round(dmg, 1), "pct_enemy_hp": round(100 * dmg / e["max_hp"], 1)})
            return {
                "build": stats,
                "skills": skills,
                "basic_attack": self.basic_attack(stats, enemy),
                "burst_combo": round(burst, 1),
                "burst_pct_enemy_hp": round(100 * burst / e["max_hp"], 1),
                "combo_kills": burst >= e["max_hp"],
                "active_combo_slots": active_slots_list,
                "effective_hp_physical": round(s["max_hp"] / phys, 1),
                "effective_hp_magic": round(s["max_hp"] / mag, 1),
                "burst_per_1000_gold": round(1000 * burst / stats["build_cost"], 1) if stats["build_cost"] else None,
                "level_sweep": sweep,
            }

        kiting_active = kite_a != (0.0, 1.0) or kite_b != (0.0, 1.0)
        actives_note = (
            "คำนวณพาสซีฟไอเทม Tier 3 + สกิลกดใช้ + พลังแฝง + ฟื้นฟู HP/5 วิ"
            if (build_a.enable_actives or build_b.enable_actives)
            else "คำนวณพาสซีฟไอเทม Tier 3 + พลังแฝง + ฟื้นฟู HP/5 วิ (ปิดสกิลกดใช้ของไอเทม)"
        )
        return {
            "a": summary(stats_a, skills_a, stats_b, build_a),
            "b": summary(stats_b, skills_b, stats_a, build_b),
            "simulation": sim,
            "assumptions": [
                (
                    f"คำนวณระยะยิงตอดและจังหวะ Kiting ของฮีโร่ตีไกลเทียบความเร็วเคลื่อนที่/สายอาชีพกับตัวประชิด; {actives_note} (ไม่คิดการหลบสกิลและมานา)"
                    if kiting_active
                    else f"ยืนตีกันตรงๆ ไม่คิดระยะ การหลบและมานา; {actives_note}"
                ),
                f"ความเร็วโจมตีพื้นฐาน {BASE_ATTACKS_PER_SEC:g} ครั้ง/วินาที รวมค่าเติบโตตามเลเวลและไอเทม (แคป 200%)",
                f"ใช้สกิลทันทีที่คูลดาวน์หมด (เว้น {SKILL_CAST_GAP:g} วินาทีระหว่างสกิล) และตีปกติไปพร้อมกัน",
                "คริติคอลคิดเป็นค่าเฉลี่ย, สกิล Passive ไม่ถูกนับในคอมโบเว้นแต่ระบุไว้",
            ],
        }


_engine: CombatEngine | None = None


def get_engine() -> CombatEngine:
    global _engine
    if _engine is None:
        _engine = CombatEngine()
    return _engine
