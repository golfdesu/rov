"""Build configs/macro_knowledge.json from pro match durations, patch map rules, and meta macro profiles."""

from __future__ import annotations

import json
from collections import defaultdict
from itertools import combinations
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
HEROES_PATH = REPO_ROOT / "data" / "heroes_130_full.json"
MATCHES_PATH = REPO_ROOT / "data" / "matches_training.json"
FULL_MATCHES_PATH = REPO_ROOT / "data" / "matches_draft_full.json"
LEVEL_STATS_PATH = REPO_ROOT / "data" / "hero_level_stats.json"
SKILLS_PATH = REPO_ROOT / "data" / "hero_skills_full.json"
OUTPUT_PATH = REPO_ROOT / "configs" / "macro_knowledge.json"

PRIOR_N = 12
EARLY_MAX_SEC = 780  # < 13:00
MID_MAX_SEC = 1080  # 13:00 - 17:59
MIN_YEAR = 2025
LANES = ("DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam")
LANE_MIN_GAMES = 5
DUO_MIN_GAMES = 12
LV4_SLOTS = {"Passive", "Skill 1", "Skill 2", "Ultimate"}
EARLY_AP_LV4 = 95.0

PATCH_RULES: dict[str, str] = {
    "first_objective_min": "2:00",
    "tower_shield_end_min": "4:00",
    "objective_respawn_min": "3:00",
    "infinite_slayer_min": "8:00",
    "god_slayer_min": "15:00",
}

HERO_MACRO_PROFILES: dict[str, dict[str, str]] = {
    # Blue-reliant / fast blue-clear junglers
    "Aoi": {"start_buff": "blue", "power_spike": "lv4"},
    "Nakroth": {"start_buff": "blue", "power_spike": "1_item"},
    "Murad": {"start_buff": "blue", "power_spike": "1_item"},
    "Keera": {"start_buff": "blue", "power_spike": "lv4"},
    "Paine": {"start_buff": "blue", "power_spike": "lv4"},
    "Zill": {"start_buff": "blue", "power_spike": "lv4"},
    "Zephys": {"start_buff": "blue", "power_spike": "lv4"},
    "Enzo": {"start_buff": "blue", "power_spike": "lv4"},
    "Eland'orr": {"start_buff": "blue", "power_spike": "1_item"},
    "Billow": {"start_buff": "blue", "power_spike": "lv4"},
    "Kriknak": {"start_buff": "blue", "power_spike": "lv4"},
    "Sinestrea": {"start_buff": "blue", "power_spike": "1_item"},
    "Fennik": {"start_buff": "blue", "power_spike": "1_item"},
    "Bright": {"start_buff": "blue", "power_spike": "2_items"},
    "Airi": {"start_buff": "blue", "power_spike": "2_items"},
    "Yan": {"start_buff": "blue", "power_spike": "2_items"},
    "Bolt Baron": {"start_buff": "blue", "power_spike": "1_item"},
    # Red-open / early-skirmish junglers
    "Ryoma": {"start_buff": "red", "power_spike": "lv2"},
    "Skud": {"start_buff": "red", "power_spike": "lv4"},
    "Taara": {"start_buff": "red", "power_spike": "lv4"},
    "Butterfly": {"start_buff": "red", "power_spike": "lv4"},
    "Wukong": {"start_buff": "red", "power_spike": "2_items"},
    "Zuka": {"start_buff": "red", "power_spike": "lv4"},
    "Quillen": {"start_buff": "red", "power_spike": "1_item"},
    "Kaine": {"start_buff": "red", "power_spike": "lv4"},
    "Stuart": {"start_buff": "red", "power_spike": "1_item"},
    "Lindis": {"start_buff": "red", "power_spike": "2_items"},
    "Rourke": {"start_buff": "red", "power_spike": "lv4"},
    "Wisp": {"start_buff": "red", "power_spike": "2_items"},
    # Flex start junglers / fighters
    "Tachi": {"start_buff": "flex", "power_spike": "lv4"},
    "Biron": {"start_buff": "flex", "power_spike": "lv4"},
    "Astrid": {"start_buff": "flex", "power_spike": "1_item"},
    "Errol": {"start_buff": "flex", "power_spike": "lv4"},
    "Dextra": {"start_buff": "flex", "power_spike": "lv4"},
    "Wonder Woman": {"start_buff": "flex", "power_spike": "lv4"},
    "Veres": {"start_buff": "flex", "power_spike": "lv4"},
    "Florentino": {"start_buff": "flex", "power_spike": "lv4"},
    "Edras": {"start_buff": "flex", "power_spike": "lv4"},
    "Tamyn": {"start_buff": "flex", "power_spike": "1_item"},
    # Mid lane clear tiers + spikes
    "Dirak": {"mid_clear_tier": "S", "power_spike": "lv4"},
    "Natalya": {"mid_clear_tier": "S", "power_spike": "lv2"},
    "Iggy": {"mid_clear_tier": "S", "power_spike": "1_item"},
    "Ignis": {"mid_clear_tier": "S", "power_spike": "1_item"},
    "Krixi": {"mid_clear_tier": "S", "power_spike": "lv4"},
    "Lorion": {"mid_clear_tier": "S", "power_spike": "lv4"},
    "Liliana": {"mid_clear_tier": "S", "power_spike": "1_item"},
    "Yue": {"mid_clear_tier": "S", "power_spike": "1_item"},
    "Mganga": {"mid_clear_tier": "S", "power_spike": "lv2"},
    "Tulen": {"start_buff": "blue", "mid_clear_tier": "S", "power_spike": "lv4"},
    "Zata": {"mid_clear_tier": "S", "power_spike": "lv4"},
    "Preyta": {"mid_clear_tier": "S", "power_spike": "1_item"},
    "Kahlii": {"mid_clear_tier": "S", "power_spike": "2_items"},
    "Raz": {"mid_clear_tier": "S", "power_spike": "lv4"},
    "Veera": {"mid_clear_tier": "A", "power_spike": "lv4"},
    "Ilumia": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Aleister": {"mid_clear_tier": "A", "power_spike": "lv4"},
    "Diao Chan": {"mid_clear_tier": "A", "power_spike": "lv4"},
    "Sephera": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Heino": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Marja": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Lauriel": {"mid_clear_tier": "A", "power_spike": "2_items"},
    "Azzen'Ka": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Bonnie": {"mid_clear_tier": "A", "power_spike": "lv4"},
    "D'Arcy": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Flowborn (Mage)": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Goverra": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Evita": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Alice": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Gildur": {"mid_clear_tier": "B", "power_spike": "1_item"},
    "Maloch": {"mid_clear_tier": "B", "power_spike": "1_item"},
    "Aya": {"mid_clear_tier": "C", "power_spike": "lv4"},
    "Jinnar": {"mid_clear_tier": "A", "power_spike": "lv4"},
    "Ishar": {"mid_clear_tier": "A", "power_spike": "lv4"},
    "The Flash": {"mid_clear_tier": "A", "power_spike": "1_item"},
    "Dyadia": {"mid_clear_tier": "B", "power_spike": "lv4"},
    "Erin": {"mid_clear_tier": "A", "power_spike": "2_items"},
    # Additional Jungle-capable & flex profiles
    "Volkath": {"start_buff": "red", "power_spike": "lv4"},
    "Ata": {"start_buff": "flex", "power_spike": "lv4"},
    "Arduin": {"start_buff": "flex", "power_spike": "lv4"},
    "Kil'Groth": {"start_buff": "red", "power_spike": "2_items"},
    "Lu Bu": {"start_buff": "flex", "power_spike": "lv4"},
    "Amily": {"start_buff": "flex", "power_spike": "1_item"},
    "Zanis": {"start_buff": "blue", "power_spike": "1_item"},
    "Max": {"start_buff": "flex", "power_spike": "lv4"},
    # Key Roam / Side spikes
    "Rouie": {"power_spike": "lv4"},
    "Dolia": {"power_spike": "lv4"},
    "TeeMee": {"power_spike": "lv4"},
    "Zip": {"power_spike": "lv2"},
    "Y'bneth": {"power_spike": "lv4"},
    "Toro": {"power_spike": "lv4"},
    "Thane": {"power_spike": "lv2"},
    "Helen": {"power_spike": "lv4"},
    "Annette": {"power_spike": "lv4"},
    "Ormarr": {"power_spike": "lv2"},
    "Valhein": {"power_spike": "lv2"},
    "Elsu": {"power_spike": "lv2"},
    "Hayate": {"power_spike": "2_items"},
    "Capheny": {"power_spike": "2_items"},
    "Violet": {"power_spike": "2_items"},
    "Flowborn (Marksman)": {"power_spike": "2_items"},
    # Remaining DS Lane, Dragon Lane, and Roam profiles (130/130 coverage)
    "Allain": {"power_spike": "2_items"},
    "Arum": {"power_spike": "lv4"},
    "Baldum": {"power_spike": "lv2"},
    "Bijan": {"power_spike": "lv4"},
    "Celica": {"power_spike": "2_items"},
    "Charlotte": {"power_spike": "lv4"},
    "Chaugnar": {"power_spike": "lv4"},
    "Cresht": {"power_spike": "lv4"},
    "Grakk": {"power_spike": "lv2"},
    "Krizzix": {"power_spike": "lv2"},
    "Laville": {"power_spike": "2_items"},
    "Lumburr": {"power_spike": "lv2"},
    "Mina": {"power_spike": "lv2"},
    "Ming": {"power_spike": "lv2"},
    "Moren": {"power_spike": "2_items"},
    "Mortos": {"power_spike": "lv4"},
    "Omega": {"power_spike": "lv2"},
    "Omen": {"power_spike": "1_item"},
    "Qi": {"power_spike": "lv4"},
    "Riktor": {"power_spike": "lv2"},
    "Roxie": {"power_spike": "lv4"},
    "Slimz": {"power_spike": "2_items"},
    "Superman": {"power_spike": "lv2"},
    "Teeri": {"power_spike": "2_items"},
    "Tel'Annas": {"power_spike": "2_items"},
    "Thorne": {"power_spike": "2_items"},
    "Wiro": {"power_spike": "lv4"},
    "Xeniel": {"power_spike": "lv4"},
    "Yena": {"power_spike": "lv4"},
    "Yorn": {"power_spike": "2_items"},
}

COMP_PLAYBOOKS: list[dict[str, Any]] = [
    *[
        {
            "pair": ["Rouie", partner],
            "kind": "coordinate",
            "th": "วาร์ปกดดัน 2 เลนสลับกัน เติมเลือดกลับบ่อแล้ววนเข้าตีป้อม/มังกรต่อทันที",
            "en": "Use Rouie portals to pressure two lanes, reset to base, and immediately re-hit towers or objectives.",
        }
        for partner in ("Valhein", "Elsu", "Fennik", "Eland'orr")
    ],
    *[
        {
            "pair": ["Rouie", tank],
            "kind": "coordinate",
            "th": "แนวหน้ายืนค้ำพื้นที่ให้ Rouie วางวงวาร์ปเรียกเพื่อนรุมไฟต์หรือถอยรีเซ็ต",
            "en": "Frontline holds space so Rouie can drop portals to collapse numbers or disengage cleanly.",
        }
        for tank in ("Toro", "Thane", "Y'bneth")
    ],
    *[
        {
            "pair": ["Dolia", partner],
            "kind": "coordinate",
            "th": "เก็บสกิล 3 ของ Dolia รีเฟรชอัลติหลักในไฟต์สำคัญช่วงชิง Infinite Slayer (8:00)",
            "en": "Save Dolia's Ultimate to double-cast your key Ultimate around 8:00 Infinite Slayer fights.",
        }
        for partner in ("Heino", "Biron", "Aoi", "Y'bneth", "Lorion", "Tachi", "Zata")
    ],
    *[
        {
            "pair": ["Aya", partner],
            "kind": "follow_up",
            "th": "เกาะตัวบุกเปิดจังหวะเวดป่าหรือล้วงแนวหลังตั้งแต่เลเวล 1–4 และไฟต์มังกร",
            "en": "Pair Aya shield with early buff invades (Lv 1–4) and backline dives around objectives.",
        }
        for partner in ("Taara", "Aoi", "Nakroth", "Florentino", "Billow")
    ],
    *[
        {
            "pair": ["Zip", partner],
            "kind": "protect_carry",
            "th": "ใช้ Zip กักครีปดึงเวฟหรือดูดเซฟแครี่ตอนอีกฝั่งพุ่งเข้าใส่ระหว่างขึ้นป้อม",
            "en": "Hold waves with Zip or swallow your carry when dive threats commit during sieges.",
        }
        for partner in ("Elsu", "Fennik", "Capheny", "Violet")
    ],
    *[
        {
            "pair": ["TeeMee", partner],
            "kind": "protect_carry",
            "th": "เดินติดตัวแบกฟาร์มเงินโบนัสให้ไวขึ้น แล้วเก็บอัลติชุบชีวิตยืนไฟต์หน้าดาร์ก",
            "en": "Shadow your carry to accelerate item gold via Passive and hold revive Ultimate for pit fights.",
        }
        for partner in ("Capheny", "Violet", "Hayate", "Stuart", "Wisp")
    ],
    *[
        {
            "pair": ["Helen", partner],
            "kind": "protect_carry",
            "th": "เล่นไฟต์ยืดเยื้อรับดาเมจชุดแรกแล้วฮีลสวน ให้ฝ่ายตรงข้ามหมดคูลดาวน์ก่อนตีโต้",
            "en": "Play extended skirmishes: absorb the first burst, heal back up, and counter-engage.",
        }
        for partner in ("Taara", "Lu Bu", "Florentino", "Veres")
    ],
    *[
        {
            "pair": ["Xeniel", partner],
            "kind": "follow_up",
            "th": "เล่นแผน 1-4 แยกดันเลนไกล แล้วให้ Xeniel ใช้อัลติวาร์ปลงช่วยเปิดหรือกันไฟต์",
            "en": "Run a 1-4 split push and drop Xeniel's global Ultimate onto your diver or besieged flank.",
        }
        for partner in ("Airi", "Omen", "Nakroth", "Yena")
    ],
    *[
        {
            "pair": ["Hayate", tank],
            "kind": "protect_carry",
            "th": "แนวหน้ายืนค้ำวงเปิดพื้นที่ให้ Hayate เก็บสแต็กแล้วไถอัลติเข้ากลางไฟต์ได้ปลอดภัย",
            "en": "Frontline holds space and locks threats so Hayate can stack true damage and safely channel Ultimate.",
        }
        for tank in ("Toro", "Y'bneth", "Mina")
    ],
    *[
        {
            "pair": ["Lorion", tank],
            "kind": "chain_control",
            "th": "แนวหน้าเปิดล็อกจังหวะแรกให้ Lorion ยกคลื่นอัลติซ้อนคอมโบไฟต์หมู่",
            "en": "Frontline lands the first lockdown so Lorion can layer his shockwave Ultimate onto clumped targets.",
        }
        for tank in ("Y'bneth", "Toro")
    ],
    *[
        {
            "pair": ["Ming", carry],
            "kind": "protect_carry",
            "th": "เชื่อมสาย Ming ติดตัวแบกเพื่อกดเทรดเลน Dragon และเร่งสปีดตีป้อม/มังกร",
            "en": "Tether Ming onto your carry to win Dragon Lane trades and accelerate tower or Dragon burn.",
        }
        for carry in ("Capheny", "Hayate", "Stuart", "Eland'orr")
    ],
    *[
        {
            "pair": ["Eland'orr", partner],
            "kind": "follow_up",
            "th": "ดันจังหวะ Eland'orr (หัวร้อน) เทรดเลน Dragon ต้นเกมแล้วคุมมังกร 2:00 ก่อนอีกฝั่ง",
            "en": "Back Eland'orr's aggressive early Dragon Lane Roar trades to secure 2:00 Dragon priority.",
        }
        for partner in ("Aya", "Dolia")
    ],
]


def _parse_seconds(length: Any) -> int | None:
    text = str(length or "").strip()
    if ":" not in text:
        return None
    parts = text.split(":", 1)
    try:
        minutes = int(parts[0])
        seconds = int(parts[1])
    except ValueError:
        return None
    total = minutes * 60 + seconds
    return total if total > 180 else None


def _smooth_wr(wins: int, games: int) -> float:
    return round((wins + 0.5 * PRIOR_N) / (games + PRIOR_N), 4)


def _compute_lv4_power(
    hero: dict[str, Any],
    level_entry: dict[str, Any],
    skills: list[dict[str, Any]],
) -> float:
    base = level_entry.get("base_stats") or hero.get("base_stats") or {}
    growth = level_entry.get("growth_rates") or {}
    hp = float(base.get("max_hp") or 3500) + 3.0 * float(growth.get("hp_growth") or 0.0)
    armor = float(base.get("armor") or 135) + 3.0 * float(growth.get("armor_growth") or 0.0)
    mdef = float(base.get("magic_defense") or 80) + 3.0 * float(growth.get("mdef_growth") or 0.0)
    ad = float(base.get("attack_damage") or 170) + 3.0 * float(growth.get("ad_growth") or 0.0)
    as_pct = float(base.get("attack_speed") or 0) + 3.0 * float(growth.get("as_growth") or 0.0)

    bulk = (hp / 4300.0 + armor / 200.0 + mdef / 120.0) / 3.0
    role = hero.get("primary_role")
    secondary_role = hero.get("secondary_role")
    ap = (
        EARLY_AP_LV4
        if (role == "Mage" or secondary_role == "Mage" or (role == "Support" and hero.get("attack_range") == "Ranged"))
        else 0.0
    )
    skill_rates: list[float] = []
    passive_rate = 0.0
    true_bonus = 0.0
    control_bonus = 0.0
    sustain_bonus = 0.0

    for skill in skills:
        slot = str(skill.get("slot") or "")
        if slot not in LV4_SLOTS:
            continue
        kind = str(skill.get("type") or "").lower()
        scaling = skill.get("scaling") or {}
        if any(
            tag in kind
            for tag in (
                "cc",
                "stun",
                "knock",
                "airborne",
                "control",
                "immobilize",
                "freeze",
                "silence",
                "suppress",
                "taunt",
            )
        ):
            control_bonus = 0.9 if slot == "Ultimate" else max(control_bonus, 0.55)
        if "heal" in kind or "shield" in kind or "damage reduction" in kind:
            sustain_bonus = max(sustain_bonus, 0.7 if slot == "Ultimate" else 0.45)

        if skill.get("damage_type") not in {"physical", "magic", "true", "mixed"}:
            continue
        base_dmg_list = skill.get("base_damage") or [0]
        rank_idx = min(1, len(base_dmg_list) - 1) if slot in {"Skill 1", "Skill 2"} else 0
        raw_base = float(base_dmg_list[rank_idx] if base_dmg_list else 0.0)
        total_dmg = (
            raw_base
            + ad * float(scaling.get("ad_pct") or 0.0) / 100.0
            + ap * float(scaling.get("ap_pct") or 0.0) / 100.0
        )
        cd_list = skill.get("cooldown") or [8]
        cd_idx = min(rank_idx, len(cd_list) - 1)
        cd = max(float(cd_list[cd_idx] if cd_list else 8.0), 3.0)
        # Rank-weighted burst rate; Ultimates get modest cooldown leniency for all-in Dragon fights.
        cd_factor = (16.0 / cd) ** 0.35 if slot == "Ultimate" else (8.0 / cd) ** 0.5
        rate = min(total_dmg / 420.0 * cd_factor, 2.4)
        if skill.get("damage_type") == "true":
            true_bonus = max(true_bonus, min(rate * 0.5, 0.8))
        if slot == "Passive":
            passive_rate = max(passive_rate, rate)
        else:
            skill_rates.append(rate)

    skill_sum = sum(sorted(skill_rates, reverse=True)[:3])
    aa_dps = (ad / 210.0) * (1.0 + as_pct / 100.0)
    raw_score = (
        1.65 * bulk
        + 1.15 * aa_dps
        + 1.15 * skill_sum
        + 0.45 * passive_rate
        + control_bonus
        + sustain_bonus
        + true_bonus
    )
    return round(min(10.0, max(0.0, raw_score)), 3)


def build_macro_knowledge() -> dict[str, Any]:
    catalog = json.loads(HEROES_PATH.read_text(encoding="utf-8"))
    canonical_names = sorted(h["name"] for h in catalog)
    canonical_set = set(canonical_names)
    catalog_by_name = {h["name"]: h for h in catalog}
    level_stats = json.loads(LEVEL_STATS_PATH.read_text(encoding="utf-8")).get("heroes", {})
    skills_by_hero = json.loads(SKILLS_PATH.read_text(encoding="utf-8")).get("heroes", {})

    for hero_name in HERO_MACRO_PROFILES:
        if hero_name not in canonical_set:
            raise ValueError(f"Unknown hero in HERO_MACRO_PROFILES: {hero_name!r}")
    for entry in COMP_PLAYBOOKS:
        for hero_name in entry["pair"]:
            if hero_name not in canonical_set:
                raise ValueError(f"Unknown hero in COMP_PLAYBOOKS: {hero_name!r}")

    matches = json.loads(MATCHES_PATH.read_text(encoding="utf-8"))
    stats: dict[str, dict[str, list[int]]] = defaultdict(lambda: {"early": [0, 0], "mid": [0, 0], "late": [0, 0]})
    duo_stats: dict[tuple[str, str], dict[str, list[int]]] = defaultdict(
        lambda: {"early": [0, 0], "mid": [0, 0], "late": [0, 0]}
    )
    total_games = 0
    for game in matches:
        if int(game.get("year") or 0) < MIN_YEAR:
            continue
        seconds = _parse_seconds(game.get("length"))
        if seconds is None:
            continue
        bucket = "early" if seconds < EARLY_MAX_SEC else "mid" if seconds < MID_MAX_SEC else "late"
        blue_win = bool(game.get("blue_win"))
        total_games += 1
        for picks, team_win in ((game.get("blue_picks", []), blue_win), (game.get("red_picks", []), not blue_win)):
            valid = sorted(hero for hero in picks if hero in canonical_set)
            for hero in valid:
                stats[hero][bucket][1] += 1
                if team_win:
                    stats[hero][bucket][0] += 1
            for h1, h2 in combinations(valid, 2):
                duo_stats[(h1, h2)][bucket][1] += 1
                if team_win:
                    duo_stats[(h1, h2)][bucket][0] += 1

    full_matches = json.loads(FULL_MATCHES_PATH.read_text(encoding="utf-8"))
    lane_counts: dict[str, dict[tuple[str, str], list[int]]] = {lane: defaultdict(lambda: [0, 0]) for lane in LANES}
    for game in full_matches:
        if int(game.get("year") or 0) < MIN_YEAR:
            continue
        bp = game.get("blue_picks", [])
        rp = game.get("red_picks", [])
        if len(bp) != 5 or len(rp) != 5:
            continue
        blue_win = bool(game.get("blue_win"))
        for idx, lane in enumerate(LANES):
            a, b = bp[idx], rp[idx]
            if a == b or a not in canonical_set or b not in canonical_set:
                continue
            if a < b:
                key, a_won = (a, b), blue_win
            else:
                key, a_won = (b, a), not blue_win
            lane_counts[lane][key][1] += 1
            if a_won:
                lane_counts[lane][key][0] += 1

    lane_matchups: dict[str, dict[str, dict[str, Any]]] = {}
    lane_matchups_count = 0
    for lane in LANES:
        entries: dict[str, dict[str, Any]] = {}
        for (h1, h2), (wins, games) in sorted(lane_counts[lane].items()):
            if games >= LANE_MIN_GAMES:
                entries[f"{h1}|{h2}"] = {"games": games, "wr": _smooth_wr(wins, games)}
        lane_matchups[lane] = entries
        lane_matchups_count += len(entries)

    duo_tempo_curves: dict[str, dict[str, Any]] = {}
    for (h1, h2), buckets in sorted(duo_stats.items()):
        total_pair = sum(b[1] for b in buckets.values())
        if total_pair >= DUO_MIN_GAMES:
            duo_tempo_curves[f"{h1}|{h2}"] = {
                "games": total_pair,
                "early_wr": _smooth_wr(*buckets["early"]),
                "mid_wr": _smooth_wr(*buckets["mid"]),
                "late_wr": _smooth_wr(*buckets["late"]),
            }

    hero_tempo_curves: dict[str, dict[str, Any]] = {}
    hero_lv4_power: dict[str, float] = {}
    for hero in canonical_names:
        buckets = stats[hero]
        games_count = sum(b[1] for b in buckets.values())
        hero_tempo_curves[hero] = {
            "games": games_count,
            "early_wr": _smooth_wr(*buckets["early"]),
            "mid_wr": _smooth_wr(*buckets["mid"]),
            "late_wr": _smooth_wr(*buckets["late"]),
        }
        hero_lv4_power[hero] = _compute_lv4_power(
            catalog_by_name[hero],
            level_stats.get(hero, {}),
            skills_by_hero.get(hero, []),
        )

    return {
        "meta": {
            "source_games": total_games,
            "early_max_min": EARLY_MAX_SEC // 60,
            "mid_max_min": MID_MAX_SEC // 60,
            "prior_n": PRIOR_N,
            "heroes_covered": len(hero_tempo_curves),
            "profiled_heroes": len(HERO_MACRO_PROFILES),
            "playbooks_count": len(COMP_PLAYBOOKS),
            "lane_matchups_count": lane_matchups_count,
            "duo_tempo_pairs_count": len(duo_tempo_curves),
            "lv4_power_heroes": len(hero_lv4_power),
        },
        "patch_rules": PATCH_RULES,
        "hero_tempo_curves": hero_tempo_curves,
        "hero_lv4_power": hero_lv4_power,
        "lane_matchups": lane_matchups,
        "duo_tempo_curves": duo_tempo_curves,
        "hero_macro_profiles": {k: HERO_MACRO_PROFILES[k] for k in sorted(HERO_MACRO_PROFILES)},
        "comp_playbooks": COMP_PLAYBOOKS,
    }


def main() -> None:
    payload = build_macro_knowledge()
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    meta = payload["meta"]
    print(
        f"Wrote {OUTPUT_PATH} from {meta['source_games']} games: "
        f"{meta['heroes_covered']} curves, {meta['profiled_heroes']} profiles, "
        f"{meta['playbooks_count']} playbooks, {meta['lane_matchups_count']} lane matchups, "
        f"{meta['duo_tempo_pairs_count']} duo curves, {meta['lv4_power_heroes']} lv4 scores."
    )


if __name__ == "__main__":
    main()
