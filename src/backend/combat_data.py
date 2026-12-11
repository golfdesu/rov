"""Combat constants, stat/arcana/enchantment tables and pure helpers (mitigation, pierce, kiting).

Mitigation: effective_def = max(0, (def - flat_pierce) * (1 - pct_pierce)); damage *= 600 / (600 + effective_def).
Only ENCHANTMENT_EFFECTS entries change stats. Re-exported by src.backend.combat_calculator.
"""

import re

from src.backend.skill_mechanics import (
    EXTENDED_STACK_PASSIVES,
    EXTENDED_STATEFUL_PASSIVES,
    LONG_RANGE_POKE_HEROES,
    SHORT_IMMOBILE_RANGED_HEROES,
)

MAX_LEVEL = 15
CDR_CAP = 40.0
ATTACK_SPEED_CAP = 200.0
BASE_CRIT_DAMAGE = 200.0
# Base attack rate at 0% attack speed (1.0/s) before Lv.1-15 growth & item bonuses.
BASE_ATTACKS_PER_SEC = 1.0
ARCANA_SLOTS_PER_COLOR = 10
DEFENSE_CONSTANT = 600.0
SKILL_CAST_GAP = 0.3
DUEL_DT = 0.05
DUEL_MAX_SECONDS = 60.0
VALID_LANES = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam", "Support")

HERO_ALIASES: dict[str, str] = {
    "Arthur": "Mortos",
    "Brunhilda": "Celica",
    "Richter": "Riktor",
    "Batman": "Kaine",
    "Joker": "Stuart",
    "The Joker": "Stuart",
    "Payna": "Helen",
    "Peura": "Helen",
    "Diaochan": "Diao Chan",
    "Kil'Grooth": "Kil'Groth",
    "Flowborn": "Flowborn (Marksman)",
}

DEFAULT_ITEM_ALIASES: dict[str, str] = {
    "Troy's Medallion": "Medallion of Troy",
    "Hyoga's Edge": "Frost Hammer",
    "Hyoga": "Frost Hammer",
    "Fafnir": "Fafnir's Talon",
    "Gaia": "Gaia's Standard",
    "Longinus": "Spear of Longinus",
    "Claves": "Claves Sancti",
    "Fenrir": "Fenrir's Tooth",
    "Hecate": "Hecate's Diadem",
    "Berith": "Berith's Agony",
    "Amulet": "Amulet of Longevity",
    "SoL": "Shield of the Lost",
    "MoP": "Mail of Pain",
}

ACTIVE_SLOTS = (
    "Skill 1",
    "Skill 2",
    "Ultimate",
    "Skill 3",
    "Skill 4",
    "Skill 5",
    "Skill 1 (Berserker Mode)",
    "Skill 2 (Berserker Mode)",
    "Ultimate (Berserker Mode)",
    "Skill 4 (Berserker Mode)",
)

ARCANA_KEY_MAP = {
    "attack_speed_pct": "attack_speed",
    "critical_chance_pct": "critical_chance",
    "critical_damage_pct": "critical_damage",
    "cooldown_reduction_pct": "cooldown_reduction",
    "life_steal_pct": "life_steal",
    "magic_life_steal_pct": "magic_life_steal",
    "armor_pierce": "armor_pierce_flat",
    "magic_pierce": "magic_pierce_flat",
}

ARCANA_ALIASES: dict[str, str] = {
    # Red aliases
    "Excalibur": "Sword",
    "Violate": "Desolate",
    "Atrocity": "Rage",
    "Indomitable": "Golden Body",
    "Obliterate": "Onslaught",
    # Purple aliases
    "Guerrilla": "Spirit",
    "Prowl": "Assassinate",
    "Devour": "Pray",
    "Sap": "Pray",
    "Bloodlust (Magic)": "Pray",
    "Benevolence": "Protect",
    "Greed": "Essence Reaver",
    "Reave": "Essence Reaver",
    "Undying": "Immortal",
    "Prosperity": "Feast",
    "Blood Fiend": "Blood Magic",
    # Green aliases
    "Skewer": "Dragon's Claw",
    "Furious": "Stain",
    "Flurry": "Stain",
    "Valiance": "Prowess",
    "Hex": "Purity",
    "Bastion": "Great Wall",
    "Hercules": "Herculean Power",
    "Diamond": "Herculean Power",
    "Mythril": "Authority",
    "Focus": "Secret Incantation",
    "Crusader": "Holy Light",
}

STAT_KEYS = (
    "max_hp",
    "max_mana",
    "attack_damage",
    "ability_power",
    "armor",
    "magic_defense",
    "attack_speed",
    "critical_chance",
    "critical_damage",
    "cooldown_reduction",
    "movement_speed",
    "life_steal",
    "magic_life_steal",
    "hp_regen_5s",
    "mana_regen_5s",
    "armor_pierce_flat",
    "armor_pierce_pct",
    "magic_pierce_flat",
    "magic_pierce_pct",
    "damage_dealt_pct",
    "damage_taken_pct",
    "physical_damage_taken_pct",
    "resistance",
    "ultimate_cdr_bonus",
)

ENCHANTMENT_ALIASES = {
    "Turf Dominance": "Street Serpent",
    "Enhanced Restore": "Recovery+",
    "River Trader": "River Treader",
    "Desperate duel": "Desperate Duel",
}

FACTION_ALIASES = {
    "League of Humans": "Origin Alliance",
}

# Hero stack/proc passives that trigger bonus damage/effects on hitting enemies
HERO_STACK_PASSIVES: dict[str, dict] = {
    "Yena": {"slot": "Passive", "hits_needed": 5, "cooldown": 0.0, "trigger": "any"},
    "Airi": {"slot": "Passive", "hits_needed": 4, "cooldown": 0.0, "trigger": "attack"},
    "Hayate": {"slot": "Passive", "hits_needed": 6, "cooldown": 0.0, "trigger": "any"},
    "Lauriel": {"slot": "Passive", "hits_needed": 4, "cooldown": 0.0, "trigger": "skill"},
    "Aleister": {"slot": "Passive", "hits_needed": 3, "cooldown": 0.0, "trigger": "skill"},
    "Tulen": {"slot": "Passive", "hits_needed": 5, "cooldown": 0.0, "procs_per_trigger": 5, "trigger": "skill"},
    "Bijan": {
        "slot": "Passive",
        "hits_needed": 1,
        "cooldown": 6.0,
        "trigger": "attack",
        "heal_base": 55.0,
        "heal_ad": 0.30,
        "heal_lost_hp_pct": 3.0,
    },
    "Volkath": {"slot": "Passive", "hits_needed": 4, "cooldown": 0.0, "trigger": "any", "shield_own_hp_pct": 15.0},
    "Eland'orr": {"slot": "Passive", "hits_needed": 3, "cooldown": 0.0, "trigger": "attack"},
    "Nakroth": {"slot": "Passive", "hits_needed": 4, "cooldown": 0.0, "trigger": "attack"},
    "Slimz": {"slot": "Passive", "hits_needed": 3, "cooldown": 0.0, "trigger": "attack"},
    "Zill": {"slot": "Passive", "hits_needed": 3, "cooldown": 0.0, "trigger": "skill"},
    "Azzen'Ka": {"slot": "Passive", "hits_needed": 3, "cooldown": 0.0, "trigger": "skill"},
    "Gildur": {"slot": "Passive", "hits_needed": 4, "cooldown": 0.0, "trigger": "attack"},
    "Jinnar": {"slot": "Passive", "hits_needed": 4, "cooldown": 0.0, "trigger": "any"},
    "Veres": {"slot": "Passive", "hits_needed": 4, "cooldown": 0.0, "trigger": "any", "heal_lost_hp_pct": 12.0},
    "Charlotte": {"slot": "Passive", "hits_needed": 3, "cooldown": 0.0, "trigger": "skill", "procs_per_trigger": 7},
    "Kriknak": {"slot": "Passive", "hits_needed": 2, "cooldown": 0.0, "trigger": "attack"},
    "Wukong": {"slot": "Passive", "hits_needed": 1, "cooldown": 2.5, "trigger": "attack"},
    "Paine": {"slot": "Passive", "hits_needed": 2, "cooldown": 0.0, "trigger": "attack"},
    "Tamyn": {"slot": "Passive", "hits_needed": 2, "cooldown": 0.0, "trigger": "attack", "heal_bonus_hp_pct": 2.0},
    **EXTENDED_STACK_PASSIVES,
}

# Passives handled by dedicated combat-state machines in simulate_duel (excluded from naive 5s skill loop)
STATEFUL_PASSIVE_HEROES = {
    "Omen",
    "Max",
    "Mina",
    "Errol",
    "Dextra",
    "Kil'Groth",
    "Stuart",
    "Taara",
    "Lu Bu",
    "Elsu",
    "Thorne",
    "Keera",
    "Arduin",
    "Allain",
    "Bright",
    "Qi",
    "Zanis",
} | EXTENDED_STATEFUL_PASSIVES

# Active & secondary defensive/buff/sustain effects triggered when a skill is cast in simulate_duel.
# Lists scale by skill_level (1..3 for Ultimate, 1..6 for basic skills).
HERO_SKILL_EFFECTS: dict[tuple[str, str], dict] = {
    ("Omen", "Skill 2"): {
        "dr_pct": [40.0, 44.0, 48.0, 52.0, 56.0, 60.0],
        "duration": 2.0,
        "reflect_ba": True,
    },
    ("Omen", "Ultimate"): {"opp_dmg_dealt_pct": -20.0, "duration": 5.0},
    ("Stuart", "Skill 2"): {"phys_immune_duration": 2.0},
    ("Taara", "Ultimate"): {
        "hot_max_hp_pct_sec": 6.0,
        "hot_lost_hp_pct_sec": 6.0,
        "duration": [5.0, 6.0, 7.0],
    },
    ("Quillen", "Skill 2"): {"opp_dmg_dealt_pct": -30.0, "duration": 3.0},
    ("Quillen", "Ultimate"): {
        "hot_base_sec": [360.0, 540.0, 720.0],
        "hot_bonus_ad_sec": 0.60,
        "bonus_ad": [120.0, 140.0, 160.0],
        "duration": 3.0,
    },
    ("Kil'Groth", "Skill 2"): {
        "kilgroth_enrage": True,
        "on_hit_magic": [75.0, 110.0, 145.0, 180.0, 215.0, 250.0],
        "on_hit_heal": [70.0, 84.0, 98.0, 112.0, 126.0, 140.0],
        "duration": 4.0,
    },
    ("Kil'Groth", "Ultimate"): {"as_pct": [40.0, 55.0, 70.0], "fanatic_max": True, "duration": 6.0},
    ("Florentino", "Ultimate"): {
        "dmg_dealt_pct": 10.0,
        "dr_pct": [10.0, 15.0, 20.0],
        "lunge_heal": True,
        "duration": 5.0,
    },
    ("Wukong", "Skill 1"): {"invuln_duration": 0.4},
    ("Wukong", "Skill 2"): {"bonus_def": [100.0, 120.0, 140.0, 160.0, 180.0, 200.0], "duration": 3.0},
    ("Biron", "Skill 1"): {"sim_mult": 2.0, "heal_base": 120.0, "heal_bonus_ad": 0.64, "heal_lost_hp_pct": 8.0},
    ("Biron", "Ultimate"): {"shield_base": 1200.0, "duration": 6.0},
    ("Arum", "Ultimate"): {"snare_duration": 2.5},
    ("Dextra", "Ultimate"): {"invuln_duration": 2.5},
    ("Errol", "Skill 1"): {"heal_lost_hp_pct": 4.0, "heal_bonus_ad": 0.40},
    ("Errol", "Skill 2"): {"heal_lost_hp_pct": 8.0, "heal_bonus_ad": 0.80},
    ("Errol", "Ultimate"): {"invuln_duration": 1.5, "heal_lost_hp_pct": 12.0},
    ("Max", "Skill 2"): {"dr_pct": [15.0, 16.0, 17.0, 18.0, 19.0, 20.0], "duration": 3.0},
    ("Allain", "Ultimate"): {"invuln_duration": 1.5, "shield_own_hp_pct": 15.0, "duration": 3.0},
    ("Lu Bu", "Skill 2"): {"heal_base": 120.0, "heal_ad": 0.30},
    ("Lu Bu", "Ultimate"): {
        "heal_lost_hp_pct": 20.0,
        "bonus_ad": 80.0,
        "lubu_on_hit_heal": True,
        "duration": 8.0,
    },
    ("Keera", "Ultimate"): {"reset_s1_s2": True},
    ("Heino", "Skill 2"): {"heal_lost_hp_pct": 10.0},
    ("Riktor", "Skill 2"): {"invuln_duration": 0.75},
    ("Murad", "Skill 2"): {"invuln_duration": 0.5},
    ("Marja", "Ultimate"): {"invuln_duration": 2.0, "sim_mult": 2.0, "marja_summon": 2},
    ("Lauriel", "Skill 2"): {"invuln_duration": 0.3, "sim_mult": 3.0, "sim_hit_marks": 3, "cd_refund_sec": 4.0},
    ("Zanis", "Skill 2"): {"as_pct": 50.0, "duration": 3.0},
    ("Bright", "Skill 2"): {"as_pct": 75.0, "hot_base_sec": 125.0, "duration": 3.0},
    ("Bright", "Ultimate"): {"dr_pct": 15.0, "duration": 6.0},
    ("Charlotte", "Skill 2"): {"heal_base": 420.0, "heal_bonus_hp_pct": 6.0},
    ("Mina", "Skill 1"): {"heal_max_hp_pct": 4.0},
    ("Kriknak", "Skill 2"): {"heal_base": [250.0, 300.0, 350.0, 400.0, 450.0, 500.0], "heal_bonus_ad": 1.0},
    ("Slimz", "Skill 2"): {"bonus_ad": [50.0, 60.0, 70.0, 80.0, 90.0, 100.0], "duration": 5.0},
    ("Arduin", "Skill 2"): {"shield_own_hp_pct": 15.0, "duration": 5.0},
    ("Zill", "Skill 2"): {
        "shield_base": [350.0, 410.0, 470.0, 530.0, 590.0, 650.0],
        "shield_ap": 0.60,
        "duration": 4.0,
    },
    ("Veres", "Passive"): {"heal_lost_hp_pct": 12.0},
    ("Hayate", "Skill 2"): {"dmg_dealt_pct": [10.0, 11.0, 12.0, 13.0, 14.0, 15.0], "duration": 6.0},
}


def _pick_effect_val(val, skill_level: int):
    if isinstance(val, (list, tuple)):
        return float(val[max(0, min(len(val) - 1, skill_level - 1))])
    return float(val)


# Numeric effects of enchantments verified against in-game screenshots.
# [lo, hi] ranges scale linearly from hero level 1 to 15.
ENCHANTMENT_EFFECTS: dict[str, dict] = {
    # Veda
    "Axe of Sacrifice": {
        "stats": {"damage_dealt_pct": 3},
        "melee_stats": {"damage_taken_pct": 1},
        "ranged_stats": {"damage_taken_pct": 2},
        "note": "ดาเมจเพิ่ม 3% โดนแรงขึ้น 2% (ฮีโร่ระยะใกล้ 1%)",
    },
    "Mana Refill": {
        "note": "ฟื้นฟู 8% ของมานาสูงสุด เมื่อใช้สกิล/โจมตีปกติ (CD: 5 วิ)",
    },
    "Sacred Bead": {
        "stats": {"ultimate_cdr_bonus": 10},
        "note": "ลดคูลดาวน์อัลติเมต 10% (ไม่เกินขีดจำกัด CDR 40%)",
    },
    "Blessing": {
        "item_multipliers": {"critical_chance": 1.12, "ability_power": 1.08},
        "note": "คริติคอลจากไอเทม +12%, พลังเวทจากไอเทม +8%",
    },
    "Holy Verdict": {
        "stats": {"armor_pierce_flat": [18, 60], "magic_pierce_flat": [18, 60]},
        "note": "เจาะเกราะ/เจาะเวท 18-60 ตามเลเวล",
    },
    "Holy Summoner": {
        "proc": {"base": 0, "target_hp_pct": 2.0, "type": "true", "cooldown": 10, "hits_needed": 3},
        "note": "โจมตีครบ 3 ครั้ง แฟรี่ช่วยตี 5 วิ (ทุก 1 วิ) ดาเมจจริง 2% Max HP เป้าหมาย (CD: 10 วิ)",
    },
    "Holy Thunder": {
        "proc": {"base": [80, 192], "ap": 0.3, "type": "magic", "cooldown": 12, "hits_needed": 1},
        "note": "สายฟ้าเวท 80-192 (+0.3 AP) ลด CD 1 วิ/การโจมตีหรือสกิล (CD: 12 วิ)",
    },
    "Sacred Protection": {
        "duel_effect": True,
        "note": "โดนดาเมจเกิน 30% HP ใน 3 วิ ได้รับเกราะ 400-820 และเวทแวมไพร์ 20% นาน 6 วิ (CD: 30 วิ)",
    },
    # Lokheim
    "Devourer": {
        "note": "ฟื้นฟู 9% HP และ 15% MP หลัง Kill หรือ Assist",
    },
    "Shadow Blade": {
        "duel_effect": True,
        "note": "ใช้สกิลเคลื่อนที่ โจมตีถัดไปทำโบนัสกายภาพ 30-100 ต่อสแต็ก (สูงสุด 3 สแต็ก)",
    },
    "Raging Inferno": {
        "proc": {"base": [50, 120], "ap": 0.15, "type": "magic", "cooldown": 8, "hits_needed": 1},
        "note": "ความเสียหายเวท 50-120 (+0.15 AP) (CD: 8 วิ)",
    },
    "Deadly Claw": {
        "stats": {"attack_damage": [10, 38], "ability_power": [15, 57]},
        "note": "พลังโจมตี 10-38 และพลังเวท 15-57 ตามเลเวล",
    },
    "Bone Cutter": {
        "stats": {"resistance": 12.5},
        "note": "ต้านทานสถานะ +12.5%",
    },
    "Street Serpent": {
        "note": "ความเร็วเคลื่อนที่ 3% และความเสียหายแรงขึ้น 3% ในพื้นที่ฝ่ายตัวเอง",
    },
    "Desperate Duel": {
        "duel_effect": True,
        "note": "สะสมครบ 10 ครั้ง (ใกล้ +2/ไกล +1) ฟื้น 10% HP ที่เสียไป และเจาะเกราะ/เจาะเวท +15%",
    },
    "Curse of Death": {
        "proc": {"base": [40, 96], "bonus_ad": 0.25, "ap": 0.15, "type": "magic", "cooldown": 15, "hits_needed": 3},
        "note": "ระเบิดเวท 40-96 (+0.25 Bonus AD) (+0.15 AP) และ 1 วิถัดมา +6% (+Bonus AD/100 + AP/200)% HP ที่เสียไป (CD: 15 วิ)",
    },
    "Devil's Awakening": {
        "duel_effect": True,
        "note": "ใช้อัลติ ลดคูลดาวน์สกิลธรรมดา 30% และเร่งนับ CD 20% (CD: 30 วิ, ไม่มีลดดาเมจ 10% ในแพตช์นี้)",
    },
    # Afata
    "River Treader": {
        "note": "ความเร็วเคลื่อนที่ +10 ในแม่น้ำ และฟื้นฟู 20 HP / 10 MP ทุก 5 วิ",
    },
    "Backstabbing": {
        "note": "ออกจากพุ่มไม้ โจมตีถัดไปทำดาเมจจริง 4% ของ HP ที่เหลืออยู่ (CD: 20 วิ)",
    },
    "Tower Blessing": {
        "note": "ในระยะป้อม ต้านสถานะ +15% และลดดาเมจที่ได้รับ 10%",
    },
    "Regrowth": {
        "duel_effect": True,
        "note": "ฟื้นฟูและโล่เพิ่ม 10% (HP น้อยกว่า 50% เพิ่มอีก 10%)",
    },
    "Nature's Gift": {
        "stats": {"max_hp": 800},
        "note": "คิดเต็ม 100 สแต็ก (+800 Max HP)",
    },
    "Vital Aid": {
        "duel_effect": True,
        "note": "แพ็คฮีลฟื้นฟู 225-435 HP ทุก 15 วิ (210 + Lv*15)",
    },
    "Nature's Rage": {
        "duel_effect": True,
        "note": "สกิล CC เผาเวท 2% Max HP ทุก 0.5 วิ นาน 3 วิ และลดเกราะเวท 30-72 (CD: 20 วิ)",
    },
    "Explosive Shield": {
        "proc": {"base": 0, "own_hp_pct": 2.0, "type": "magic", "cooldown": 10, "hits_needed": 4},
        "note": "รับดาเมจครบ 4 ครั้ง (ทุก 1 วิ) สายฟ้าเวท 2% Max HP ตัวเอง และฟื้นฟู 5% HP (+2%/ฮีโร่ที่โดน) (CD: 10 วิ)",
    },
    "Forest Wanderer": {
        "note": "โจมตีเปิดนอกต่อสู้ ระเบิดเวท 8% Max HP เป้าหมาย",
    },
    # Origin Alliance
    "Mark of Frost": {
        "note": "ได้รับไอเทมกดใช้ Freeze อมตะชั่วคราว (ใช้ได้ครั้งเดียว)",
    },
    "Recovery+": {
        "note": "เปลี่ยน Recovery เป็นฟื้นฟู 660 HP และ 210 MP ทันที",
    },
    "Arcane Whisper": {
        "note": "ลดคูลดาวน์สกิล Challenger 15%",
    },
    "Minion Kill": {
        "note": "สังหารครีปทันทีทุก 25 วิ สะสมครบ 10 ครั้งได้ 200 โกลด์",
    },
    "Gunslinger": {
        "stats": {"attack_damage": 8, "ability_power": 12},
        "note": "คิด 1 สแต็ก (ตอนเกิด) พลังโจมตี +8 พลังเวท +12",
    },
    "Endless Cycle": {
        "note": "เกิดที่บ่อน้ำพุได้ทันทีหลังตาย (สูงสุด 2 ครั้ง)",
    },
    "Alchemy": {
        "note": "โจมตีโดนป้อม/ฮีโร่ ได้รับโกลด์ 16 ต่อสแต็ก (สูงสุด 800 โกลด์)",
    },
}

# Pierce is only described in item passives; parse it from text.
# Flat patterns use (?![\d%]|\.\d) so "+40%" is never also read as 40 flat pierce.
_NUM = r"(\d+(?:\.\d+)?)"
_FLAT = r"(\d+(?:\.\d+)?)(?![\d%]|\.\d)"
_ARMOR = r"(?:Armor Pierce|armor penetration)"
PIERCE_PATTERNS = (
    (re.compile(rf"{_ARMOR} \+{_NUM}%", re.I), "armor_pierce_pct"),
    (re.compile(rf"\+{_NUM}% {_ARMOR}", re.I), "armor_pierce_pct"),
    (re.compile(rf"{_ARMOR} by {_NUM}%", re.I), "armor_pierce_pct"),
    (re.compile(rf"{_ARMOR} by (\d+)\s*-\s*(\d+)", re.I), "armor_pierce_flat_range"),
    (re.compile(rf"Gains? (\d+)\s*-\s*(\d+) {_ARMOR}", re.I), "armor_pierce_flat_range"),
    (re.compile(rf"{_ARMOR} \+{_FLAT}", re.I), "armor_pierce_flat"),
    (re.compile(rf"\+{_FLAT} {_ARMOR}", re.I), "armor_pierce_flat"),
    (re.compile(rf"\+{_NUM}% Magic Pierce"), "magic_pierce_pct"),
    (re.compile(rf"Magic Pierce \+{_NUM}%"), "magic_pierce_pct"),
    (re.compile(rf"Magic Pierce \+{_FLAT}"), "magic_pierce_flat"),
    (re.compile(rf"\+{_FLAT} Magic Pierce"), "magic_pierce_flat"),
    (re.compile(r"Magic Pierce by (\d+)\s*-\s*(\d+)", re.I), "magic_pierce_flat_range"),
    (
        re.compile(r"Gain (\d+)\s*-\s*(\d+) (?:\(\+(\d+)% bonus HP\) )?Magic Pierce(?:, up to a maximum of (\d+))?"),
        "magic_pierce_flat_range",
    ),
)
RANGED_DOUBLED = re.compile(r"doubled for ranged heroes", re.I)


def is_enchantment_modeled(effect: dict | None) -> bool:
    if not effect:
        return False
    return any(k in effect for k in ("stats", "ranged_stats", "melee_stats", "item_multipliers", "proc", "duel_effect"))


def lerp_by_level(value, level: int) -> float:
    if isinstance(value, list):
        lo, hi = value
        return lo + (hi - lo) * (level - 1) / (MAX_LEVEL - 1)
    return float(value)


def mitigation_multiplier(defense: float, flat_pierce: float, pct_pierce: float) -> float:
    effective = max(0.0, max(0.0, defense - max(0.0, flat_pierce)) * max(0.0, 1.0 - pct_pierce / 100.0))
    return DEFENSE_CONSTANT / (DEFENSE_CONSTANT + effective)


def normalize_ratio(value: float) -> float:
    """Skill catalog mixes ratios (1.45) and percents (145.0); return percent."""
    return value * 100.0 if 0 < value < 2.0 else value


def parse_item_pierce(
    passives: list[str], level: int, is_ranged: bool = False, bonus_hp: float = 0.0
) -> list[tuple[str, float]]:
    found = []
    for text in passives:
        # Conditional stacking pierce passives (e.g., Soaring Aura 10-24 up to 10 stacks) are modeled dynamically in duel
        if re.search(r"\bup to\s+\d+\s+stacks?\b", text, re.I):
            continue
        mult = 2.0 if is_ranged and RANGED_DOUBLED.search(text) else 1.0
        for pattern, key in PIERCE_PATTERNS:
            m = pattern.search(text)
            if not m:
                continue
            if key.endswith("_range"):
                lo, hi = float(m.group(1)), float(m.group(2))
                value = lo + (hi - lo) * (level - 1) / (MAX_LEVEL - 1)
                groups = m.groups()
                if len(groups) == 4:
                    if groups[2]:
                        value += bonus_hp * float(groups[2]) / 100
                    if groups[3]:
                        value = min(value, float(groups[3]))
                found.append((key.removesuffix("_range"), value * mult))
            else:
                found.append((key, float(m.group(1)) * mult))
    return found


def auto_skill_levels(level: int) -> dict[str, int]:
    """Auto skill-point allocation: Ultimate at 4/8/12, alternating S1 and S2."""
    s1, s2, ult = 0, 0, 0
    for lv in range(1, level + 1):
        if lv in (4, 8, 12) and ult < 3:
            ult += 1
        elif (s1 <= s2 and s1 < 6) or s2 >= 6:
            s1 = min(6, s1 + 1)
        elif s2 < 6:
            s2 = min(6, s2 + 1)
    return {
        "Skill 1": s1,
        "Skill 2": s2,
        "Ultimate": ult,
        "Skill 3": s1,
        "Skill 4": ult,
        "Skill 5": ult,
        "Skill 1 (Berserker Mode)": s1,
        "Skill 2 (Berserker Mode)": s2,
        "Ultimate (Berserker Mode)": ult,
        "Skill 4 (Berserker Mode)": ult,
    }


def default_skill_hits(hero: str, slot: str, skill: dict, attack_speed: float) -> int:
    """Return default hits per cast, accounting for hero-specific attack speed breakpoints."""
    if hero == "Hayate":
        if slot == "Skill 1":
            return 9 if attack_speed >= 150.0 else (7 if attack_speed >= 75.0 else 5)
        if slot == "Ultimate":
            return 16 if attack_speed >= 150.0 else (13 if attack_speed >= 75.0 else 10)
    return int(skill.get("hits", 1))


def compute_kite_params(
    me_stats: dict,
    enemy_stats: dict,
    me_meta: dict,
    enemy_meta: dict,
    enable_kiting: bool = True,
) -> tuple[float, float]:
    """Return (initial_gap_close_delay_sec, attack_interval_mult) for melee-vs-ranged & artillery-vs-immobile."""
    if not enable_kiting:
        return 0.0, 1.0
    me_ranged = bool(me_stats.get("is_ranged", False))
    en_ranged = bool(enemy_stats.get("is_ranged", False))
    me_hero = me_stats.get("hero", "")
    en_hero = enemy_stats.get("hero", "")
    if me_ranged and en_ranged:
        # Long-range poke / mobile artillery champions poke shorter-range immobile ranged heroes first
        if en_hero in LONG_RANGE_POKE_HEROES and me_hero in SHORT_IMMOBILE_RANGED_HEROES:
            return 1.2, 1.18
        return 0.0, 1.0
    if me_ranged or not en_ranged:
        return 0.0, 1.0
    me_ms = me_stats["stats"]["movement_speed"]
    en_ms = enemy_stats["stats"]["movement_speed"]
    ms_diff = en_ms - me_ms
    me_role = me_meta.get("primary_role", "Fighter")
    en_mob = bool(enemy_meta.get("has_mobility"))
    if me_role == "Assassin":
        base_delay = 0.6
        base_mult = 1.15
    elif me_role in ("Tank", "Support"):
        base_delay = 1.6
        base_mult = 1.45
    else:
        base_delay = 1.1
        base_mult = 1.28
    if en_mob:
        base_delay += 0.25
        base_mult += 0.10
    delay = max(0.3, min(2.5, base_delay + ms_diff * 0.005))
    mult = max(1.05, min(1.85, base_mult + ms_diff * 0.002))
    return round(delay, 2), round(mult, 3)
