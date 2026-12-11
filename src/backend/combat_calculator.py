"""Hero stat builder, skill damage calculator and 1v1 duel simulator.

Stats = level base stats + items + Tier 3 arcana + enchantments.
Mitigation: effective_def = max(0, (def - flat_pierce) * (1 - pct_pierce)); damage *= 600 / (600 + effective_def).
"""

import json
import re
from dataclasses import dataclass, field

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
    VALID_LANES,
    auto_skill_levels,
    compute_kite_params,
    default_skill_hits,
    is_enchantment_modeled,
    lerp_by_level,
    mitigation_multiplier,
    normalize_ratio,
    parse_item_pierce,
)
from src.backend.combat_data import (  # re-exported for existing importers
    DUEL_MAX_SECONDS as DUEL_MAX_SECONDS,
)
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
from src.backend.config import config
from src.backend.skill_mechanics import (
    extract_all_hero_skill_mechanics,
)


@dataclass
class Build:
    hero: str
    level: int = 12
    items: list[str] = field(default_factory=list)
    arcana: dict[str, int] = field(default_factory=dict)
    primary_faction: str | None = None
    primary_enchantments: list[str] = field(default_factory=list)
    secondary_faction: str | None = None
    secondary_enchantments: list[str] = field(default_factory=list)
    skill_levels: dict[str, int] = field(default_factory=dict)
    skill_hits: dict[str, int] = field(default_factory=dict)
    skill_charges: dict[str, float] = field(default_factory=dict)
    active_combo_slots: list[str] | None = None
    enable_kiting: bool = True
    enable_actives: bool = True


class CombatEngine:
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
                    if (text.startswith("Unique") or text.startswith("Passive")) and text in seen_unique:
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
        for _gname, gtexts in pierce_texts_by_group.items():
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
                parts = {k: 0.0 for k in parts}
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

    def duel(self, build_a: Build, build_b: Build, *, include_summary: bool = True) -> dict:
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

    def recommend_matchup_runes(
        self,
        my_hero: str,
        enemy_hero: str,
        lane: str = "DS_Lane",
        level: int = 2,
    ) -> dict:
        """Recommends an optimal 30-rune Tier 3 counter setup against an enemy in lane,
        simulating early-game trades against standard cookie-cutter runes.
        """
        if lane not in VALID_LANES:
            raise ValueError(f"Unknown lane: {lane}. Expected one of {VALID_LANES}")
        my_h = HERO_ALIASES.get(my_hero, my_hero)
        enemy_h = HERO_ALIASES.get(enemy_hero, enemy_hero)

        if my_h not in self.hero_meta:
            raise ValueError(f"Unknown hero: {my_hero}")
        if enemy_h not in self.hero_meta:
            raise ValueError(f"Unknown hero: {enemy_hero}")
        if isinstance(level, bool) or not isinstance(level, int) or not 1 <= level <= MAX_LEVEL:
            raise ValueError(f"Level must be 1-{MAX_LEVEL}")

        my_meta = self.hero_meta[my_h]
        enemy_meta = self.hero_meta[enemy_h]
        my_role = my_meta.get("primary_role", "Fighter")
        enemy_role = enemy_meta.get("primary_role", "Fighter")

        def get_standard_rune(hero_name: str, meta: dict) -> tuple[str, dict[str, int]]:
            role = meta.get("primary_role", "Fighter")
            dmg_type = meta.get("damage_type", "Physical")
            if role == "Carry":
                return "Rampage Crit (มาตรฐานแครี่)", {"Rampage": 10, "Spirit": 10, "Dragon's Claw": 10}
            if role in ("Tank", "Support"):
                return "Bulky Frontline (มาตรฐานแทงค์/ซัพพอร์ต)", {"Golden Body": 10, "Colossus": 10, "Prowess": 10}
            if role == "Mage" or dmg_type == "Magic":
                return "Magic Pierce 88 (มาตรฐานเมจ)", {"Desolate": 10, "Spirit": 10, "Stain": 10}
            return "Armor Pierce 100 (มาตรฐานไฟต์เตอร์/แอสซาซิน)", {"Onslaught": 10, "Spirit": 10, "Dragon's Claw": 10}

        std_my_name, std_my_runes = get_standard_rune(my_h, my_meta)
        std_enemy_name, std_enemy_runes = get_standard_rune(enemy_h, enemy_meta)

        candidates: list[tuple[str, dict[str, int], str]] = []

        my_is_magic = my_role == "Mage" or (
            my_meta.get("damage_type") == "Magic" and my_role not in ("Tank", "Support")
        )
        has_true = enemy_meta.get("has_true_damage") or enemy_h in (
            "Florentino",
            "Airi",
            "Riktor",
            "Hayate",
            "Maloch",
            "Lauriel",
            "Thorne",
            "Allain",
        )
        if has_true:
            if my_role in ("Fighter", "Tank", "Support") or (my_role == "Assassin" and not my_is_magic):
                candidates.append(
                    (
                        "Anti-True Damage Bulk (เลือดต้านทรูดาเมจ)",
                        {"Golden Body": 10, "Colossus": 10, "Prowess": 10},
                        "ศัตรูมีทรูดาเมจทะลุเกราะ 100% การเสริม Max HP (+1,462 HP) ช่วยให้รอดพ้นคอมโบชุดแรกแล้วเทรดสวนกลับชนะ",
                    )
                )
            elif my_role == "Carry":
                candidates.append(
                    (
                        "Sustain & Spacing (ดูดเลือดเว้นระยะ)",
                        {"Awake": 10, "Essence Reaver": 6, "Spirit": 4, "Dragon's Claw": 10},
                        "เสริมดูดเลือด 9.6% และความเร็วโจมตีเพื่อยิงตอดและรีเจนเลือด ป้องกันการโดนเข้าประชิด",
                    )
                )
            elif my_is_magic:
                candidates.append(
                    (
                        "Max HP Kite (เสริมเลือดเว้นระยะ)",
                        {"Desolate": 10, "Colossus": 10, "Stain": 10},
                        "เสริมเลือด +750 HP ป้องกันการโดนล้วงเบิร์สต์ในจังหวะเดียว",
                    )
                )

        is_enemy_magic = (
            enemy_meta.get("primary_role") == "Mage"
            or enemy_meta.get("damage_type") == "Magic"
            or enemy_h
            in (
                "Marja",
                "Mganga",
                "Zata",
                "Liliana",
                "Tulen",
                "Krixi",
                "Iggy",
                "Yue",
                "Veera",
                "Diao Chan",
                "Paine",
                "Keera",
                "Sephera",
            )
        )
        if is_enemy_magic:
            if my_role in ("Fighter", "Tank", "Support"):
                candidates.append(
                    (
                        "Anti-Magic Bulwark (ต้านทานเวทยืนเลน)",
                        {"Golden Body": 10, "Protect": 10, "Authority": 10},
                        "ศัตรูเน้นการตอดดาเมจเวท เสริมเกราะเวท (+90) และเลือด (+787) ลดทอนดาเมจเวทลงกว่า 25%",
                    )
                )
            elif my_is_magic:
                candidates.append(
                    (
                        "Magic Life Steal Sustain (ดูดเลือดเวทชิงจังหวะ)",
                        {"Desolate": 10, "Pray": 10, "Stain": 10},
                        "เพิ่มดูดเลือดเวท 16% ทำให้ยืนเทรดแลกสกิลในเลนกลางได้ต่อเนื่องโดยไม่ต้องกลับบ้าน",
                    )
                )
            elif my_role == "Carry":
                candidates.append(
                    (
                        "Magic Guard Carry (กันเวท & ดูดเลือด)",
                        {"Rampage": 10, "Feast": 10, "Dragon's Claw": 10},
                        "เพิ่มเกราะเวท +41 และดูดเลือด +10% ต้านทานเวทตอดช่วงต้นเกม",
                    )
                )

        is_enemy_phys_burst = (
            enemy_role in ("Assassin", "Fighter")
            and enemy_meta.get("damage_type") != "Magic"
            and not has_true
            or enemy_h in ("Biron", "Qi", "Kriknak", "Nakroth", "Ryoma", "Kaine", "Skud", "Wukong", "Zuka", "Aoi")
        )
        if is_enemy_phys_burst:
            if my_role in ("Fighter", "Tank"):
                candidates.append(
                    (
                        "Anti-Burst Fortification (เสริมเกราะและฟื้นฟู)",
                        {"Golden Body": 10, "Protect": 10, "Dragon's Claw": 10},
                        "ศัตรูมีเบิร์สต์กายภาพรุนแรง เสริมเกราะ +23 และเลือด +937 ฟื้นฟู +45 ช่วยทนรับสกิลชุดแรกแล้วเทรดชนะ",
                    )
                )
            elif my_role == "Carry":
                candidates.append(
                    (
                        "Early Armor Shred & Sustain (เจาะเกราะ & ดูดเลือด)",
                        {"Onslaught": 10, "Essence Reaver": 6, "Spirit": 4, "Dragon's Claw": 10},
                        "เสริมดูดเลือด 9.6% และเจาะเกราะ 100 สำหรับเทรดระยะประชิด",
                    )
                )

        if my_h in ("Omen", "Kil'Groth", "Allain", "Stuart", "Tel'Annas", "Slimz", "Hayate", "Valhein"):
            candidates.append(
                (
                    "Hyper Attack Speed (ตีเร็วเปิด Passive)",
                    {"Awake": 10, "Spirit": 10, "Dragon's Claw": 10},
                    "เร่งความเร็วโจมตี +26% ทำให้เปิดติด Passive หรือยิงสกิลได้เร็วกว่าอีกฝ่าย",
                )
            )

        if my_role in ("Fighter", "Assassin", "Carry"):
            candidates.append(
                (
                    "Max Armor Shred 100 (เจาะเกราะเต็มพิกัด)",
                    {"Onslaught": 10, "Spirit": 10, "Dragon's Claw": 10},
                    "เจาะเกราะ 100 หักล้างเกราะเลเวลต้นของศัตรูเกือบหมด",
                )
            )

        build_enemy = Build(hero=enemy_h, level=level, arcana=std_enemy_runes)
        build_my_std = Build(hero=my_h, level=level, arcana=std_my_runes)

        duel_std = self.duel(build_my_std, build_enemy, include_summary=False)
        std_sim = duel_std["simulation"]
        std_my_rem = std_sim["a"]["remaining_hp"]
        std_my_pct = std_sim["a"]["remaining_hp_pct"]
        std_en_rem = std_sim["b"]["remaining_hp"]
        std_winner = std_sim["winner"]

        best_preset = {
            "name": std_my_name,
            "runes": std_my_runes,
            "reason": "เซ็ตมาตรฐานตามสายอาชีพ",
            "winner": std_winner,
            "my_rem_hp": std_my_rem,
            "my_rem_pct": std_my_pct,
            "enemy_rem_hp": std_en_rem,
            "score": std_my_rem - std_en_rem,
        }

        for name, runes, reason in candidates:
            b_cand = Build(hero=my_h, level=level, arcana=runes)
            d_cand = self.duel(b_cand, build_enemy, include_summary=False)
            sim = d_cand["simulation"]
            cand_rem = sim["a"]["remaining_hp"]
            cand_pct = sim["a"]["remaining_hp_pct"]
            en_rem = sim["b"]["remaining_hp"]
            winner = sim["winner"]
            score = cand_rem - en_rem

            if (
                (winner == "a" and best_preset["winner"] != "a")
                or (winner == "a" and best_preset["winner"] == "a" and cand_rem > best_preset["my_rem_hp"])
                or (winner != "a" and best_preset["winner"] != "a" and score > best_preset["score"])
            ):
                best_preset = {
                    "name": name,
                    "runes": runes,
                    "reason": reason,
                    "winner": winner,
                    "my_rem_hp": cand_rem,
                    "my_rem_pct": cand_pct,
                    "enemy_rem_hp": en_rem,
                    "score": score,
                }

        std_score = std_my_rem - std_en_rem
        hp_advantage = round(best_preset["score"] - std_score, 1)

        detailed_runes = []
        for rname, count in best_preset["runes"].items():
            arc_info = self.arcana.get(rname, {})
            detailed_runes.append(
                {
                    "name": rname,
                    "name_th": arc_info.get("name_th", rname),
                    "color": arc_info.get("color", "Red"),
                    "count": count,
                    "stats": arc_info.get("stats", {}),
                    "icon": arc_info.get("icon", ""),
                }
            )

        if best_preset["winner"] == "a" and std_winner != "a":
            verdict = f"พลิกสถานการณ์จาก {std_winner.upper()} เป็นชนะเลน! (HP ได้เปรียบขึ้น +{hp_advantage} HP)"
        elif best_preset["winner"] == "a":
            verdict = f"ชนะเลนเด็ดขาด (เหลือเลือด {best_preset['my_rem_pct']}%, ได้เปรียบขึ้น +{hp_advantage} HP)"
        elif hp_advantage > 0:
            verdict = f"เทรดได้เปรียบเลือดขึ้น +{hp_advantage} HP (เสียเลือดน้อยลง)"
        else:
            verdict = "รักษาความได้เปรียบด้วยเซ็ตมาตรฐาน"

        return {
            "my_hero": my_h,
            "enemy_hero": enemy_h,
            "lane": lane,
            "level": level,
            "standard_preset": {
                "name": std_my_name,
                "runes": std_my_runes,
                "winner": std_winner,
                "remaining_hp": std_my_rem,
                "remaining_hp_pct": std_my_pct,
            },
            "recommended_preset": {
                "name": best_preset["name"],
                "runes": best_preset["runes"],
                "winner": best_preset["winner"],
                "remaining_hp": best_preset["my_rem_hp"],
                "remaining_hp_pct": best_preset["my_rem_pct"],
                "tactical_reason": best_preset["reason"],
            },
            "hp_advantage": hp_advantage,
            "trade_verdict": verdict,
            "detailed_runes": detailed_runes,
        }


_engine: CombatEngine | None = None


def get_engine() -> CombatEngine:
    global _engine
    if _engine is None:
        _engine = CombatEngine()
    return _engine
