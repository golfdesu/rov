"""Build configs/macro_knowledge.json from pro match durations, patch map rules, and meta macro profiles."""

from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
HEROES_PATH = REPO_ROOT / "data" / "heroes_130_full.json"
MATCHES_PATH = REPO_ROOT / "data" / "matches_training.json"
OUTPUT_PATH = REPO_ROOT / "configs" / "macro_knowledge.json"

PRIOR_N = 12
EARLY_MAX_SEC = 780  # < 13:00
MID_MAX_SEC = 1080  # 13:00 - 17:59

PATCH_RULES: dict[str, str] = {
    "first_objective_min": "2:00",
    "tower_shield_end_min": "3:00",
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
        for partner in ("Heino", "Biron", "Aoi", "Y'bneth", "Lorion")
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
        for partner in ("Capheny", "Violet", "Hayate", "Stuart")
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


def build_macro_knowledge() -> dict[str, Any]:
    catalog = json.loads(HEROES_PATH.read_text(encoding="utf-8"))
    canonical_names = sorted(h["name"] for h in catalog)
    canonical_set = set(canonical_names)

    for hero_name in HERO_MACRO_PROFILES:
        if hero_name not in canonical_set:
            raise ValueError(f"Unknown hero in HERO_MACRO_PROFILES: {hero_name!r}")
    for entry in COMP_PLAYBOOKS:
        for hero_name in entry["pair"]:
            if hero_name not in canonical_set:
                raise ValueError(f"Unknown hero in COMP_PLAYBOOKS: {hero_name!r}")

    matches = json.loads(MATCHES_PATH.read_text(encoding="utf-8"))
    stats: dict[str, dict[str, list[int]]] = defaultdict(lambda: {"early": [0, 0], "mid": [0, 0], "late": [0, 0]})
    total_games = 0
    for game in matches:
        seconds = _parse_seconds(game.get("length"))
        if seconds is None:
            continue
        bucket = "early" if seconds < EARLY_MAX_SEC else "mid" if seconds < MID_MAX_SEC else "late"
        blue_win = bool(game.get("blue_win"))
        total_games += 1
        for hero in game.get("blue_picks", []):
            if hero in canonical_set:
                stats[hero][bucket][1] += 1
                if blue_win:
                    stats[hero][bucket][0] += 1
        for hero in game.get("red_picks", []):
            if hero in canonical_set:
                stats[hero][bucket][1] += 1
                if not blue_win:
                    stats[hero][bucket][0] += 1

    hero_tempo_curves: dict[str, dict[str, Any]] = {}
    for hero in canonical_names:
        buckets = stats[hero]
        games_count = sum(b[1] for b in buckets.values())
        hero_tempo_curves[hero] = {
            "games": games_count,
            "early_wr": _smooth_wr(*buckets["early"]),
            "mid_wr": _smooth_wr(*buckets["mid"]),
            "late_wr": _smooth_wr(*buckets["late"]),
        }

    return {
        "meta": {
            "source_games": total_games,
            "early_max_min": EARLY_MAX_SEC // 60,
            "mid_max_min": MID_MAX_SEC // 60,
            "prior_n": PRIOR_N,
            "heroes_covered": len(hero_tempo_curves),
            "profiled_heroes": len(HERO_MACRO_PROFILES),
            "playbooks_count": len(COMP_PLAYBOOKS),
        },
        "patch_rules": PATCH_RULES,
        "hero_tempo_curves": hero_tempo_curves,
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
        f"{meta['playbooks_count']} playbooks."
    )


if __name__ == "__main__":
    main()
