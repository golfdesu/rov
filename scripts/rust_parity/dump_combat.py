"""Record combat engine results from the Python backend for the Rust parity test.

    python scripts/rust_parity/dump_combat.py

Writes tests/fixtures/rust_parity/combat_cases.json: random builds (items, arcana, enchantments, skill
overrides, combo slots, Yan recast configs) run through build_stats, skill damage, duels (every hero at
least once, some with summaries), terrain duels and rune recommendations. Invalid builds record the error.
Skill rows drop the text and table fields copied straight from data/hero_skills_full.json to keep the
fixture small; the Rust test drops the same keys.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from src.backend.combat_calculator import Build, get_engine
from src.backend.combat_data import ARCANA_ALIASES, VALID_LANES

OUT = ROOT / "tests" / "fixtures" / "rust_parity" / "combat_cases.json"
PASSTHROUGH = ("description", "desc_th", "icon_url", "base_damage", "scaling", "max_damage", "max_scaling")
SLOTS = ["Skill 1", "Skill 2", "Ultimate", "Passive", "Skill 3"]


def strip_rows(rows: list[dict]) -> list[dict]:
    return [{k: v for k, v in r.items() if k not in PASSTHROUGH} for r in rows]


def random_build(rng: random.Random, eng, hero: str | None = None) -> dict:
    hero = hero or rng.choice(sorted(eng.level_stats))
    b: dict = {"hero": hero, "level": rng.randint(1, 15)}
    names = sorted(eng.items) + sorted(eng.item_aliases)
    items = rng.sample(names, rng.choice([0, 2, 4, 6, 6]))
    if items and rng.random() < 0.15:
        items[-1] = items[0]
    b["items"] = items
    arcana: dict[str, int] = {}
    alias_of = {v: k for k, v in ARCANA_ALIASES.items()}
    for color in ("Red", "Purple", "Green"):
        pool = sorted(n for n, a in eng.arcana.items() if a["color"] == color)
        left = 10 if rng.random() < 0.97 else 11
        for name in rng.sample(pool, min(len(pool), rng.randint(0, 3))):
            count = rng.randint(1, max(1, left))
            left -= count
            key = alias_of.get(name, name) if rng.random() < 0.2 else name
            arcana[key] = arcana.get(key, 0) + count
            if left <= 0:
                break
    b["arcana"] = arcana
    if rng.random() < 0.6:
        fac = rng.choice(eng.factions)
        by_tier: dict[int, list[str]] = {}
        for e in eng.enchantments.values():
            if eng.normalize_faction(e["faction"]) == fac:
                by_tier.setdefault(e["tier"], []).append(e["name"])
        b["primary_faction"] = fac
        b["primary_enchantments"] = [rng.choice(v) for t, v in sorted(by_tier.items()) if rng.random() < 0.8]
        other = rng.choice([f for f in eng.factions if f != fac])
        sec: dict[int, list[str]] = {}
        for e in eng.enchantments.values():
            if eng.normalize_faction(e["faction"]) == other and (e["tier"] in (1, 2) or rng.random() < 0.05):
                sec.setdefault(e["tier"], []).append(e["name"])
        if sec and rng.random() < 0.7:
            b["secondary_faction"] = other
            tiers = rng.sample(sorted(sec), min(len(sec), rng.randint(1, 2)))
            b["secondary_enchantments"] = [rng.choice(sec[t]) for t in tiers]
    if rng.random() < 0.15:
        b["skill_levels"] = {rng.choice(SLOTS[:3]): rng.randint(0, 6)}
    if rng.random() < 0.1:
        b["skill_hits"] = {rng.choice(SLOTS[:3]): rng.randint(1, 6)}
    if rng.random() < 0.15:
        charge = [s["slot"] for s in eng.skills.get(hero, []) if "max_damage" in s or "max_scaling" in s]
        if charge:
            b["skill_charges"] = {rng.choice(charge): round(rng.random(), 3)}
    if rng.random() < 0.15:
        b["active_combo_slots"] = rng.sample(SLOTS, rng.randint(0, 4))
    b["enable_kiting"] = rng.random() < 0.85
    b["enable_actives"] = rng.random() < 0.85
    if hero == "Yan" and rng.random() < 0.6:
        b["yan_recast_config"] = rng.choice(
            [{"damage": 320.0, "source": "fixture"}, {"damage": 0}, {"dash_range": 4.0, "max_wall_thickness": 1.0}]
        )
    return b


def random_scenario(rng: random.Random) -> dict:
    walls = []
    for _ in range(rng.randint(0, 3)):
        x, y = rng.uniform(-3, 3), rng.uniform(-3, 3)
        walls.append(
            {
                "x_min": round(x, 2),
                "y_min": round(y, 2),
                "x_max": round(x + rng.uniform(0.5, 4), 2),
                "y_max": round(y + rng.uniform(0.5, 4), 2),
                "label": rng.choice(["abstract_wall", "river_wall"]),
            }
        )
    return {
        "terrain_type": rng.choice(["open", "wall", "jungle"]),
        "label": rng.choice(["open_terrain", "test_scenario"]),
        "pos_a": [round(rng.uniform(-8, 0), 2), round(rng.uniform(-3, 3), 2)],
        "pos_b": [round(rng.uniform(0, 8), 2), round(rng.uniform(-3, 3), 2)],
        "walls": walls,
        "detour_waypoints": [[round(rng.uniform(-5, 5), 2), round(rng.uniform(-5, 5), 2)]]
        if rng.random() < 0.3
        else [],
        "attack_range_a": rng.choice([None, None, 3.0, 8.0]),
        "attack_range_b": rng.choice([None, None, 2.5]),
        "normal_wall_thickness_limit": rng.choice([2.0, 1.0, 5.0]),
        "thick_wall_thickness_limit": 3.5,
        "dash_overrides": rng.choice([{}, {"Yan:Skill 2": {"dash_range": 8.0}}]),
    }


def run(fn):
    try:
        return fn()
    except (ValueError, KeyError, IndexError, ZeroDivisionError) as exc:
        return {"error": f"{type(exc).__name__}: {exc}"}


def duel_out(eng, a: dict, b: dict, summary: bool, scenario: dict | None) -> dict:
    res = eng.duel(Build(**a), Build(**b), include_summary=summary, scenario=scenario)
    if summary:
        for side in ("a", "b"):
            res[side]["skills"] = strip_rows(res[side]["skills"])
    return json.loads(json.dumps(res))


def main() -> None:
    eng = get_engine()
    rng = random.Random(1215)
    heroes = sorted(eng.level_stats)
    cases: list[dict] = []
    for _ in range(80):
        a, d = random_build(rng, eng), random_build(rng, eng)

        def stats(a=a, d=d):
            ba, bd = Build(**a), Build(**d)
            st, tg = eng.build_stats(ba), eng.build_stats(bd)
            ratio = rng.choice([1.0, 0.6, 0.2])
            rows = eng.skill_damage(st, tg, ba, target_hp_ratio=ratio)
            return {
                "stats": st,
                "ratio": ratio,
                "skills": strip_rows(rows),
                "basic_attack": eng.basic_attack(st, tg),
                "burst": eng.burst(Build(**a), tg),
            }

        cases.append({"kind": "stats", "a": a, "b": d, "out": json.loads(json.dumps(run(stats)))})
    for i, hero in enumerate(heroes + rng.sample(heroes, 40)):
        a, b = random_build(rng, eng, hero), random_build(rng, eng)
        summary = i % 5 == 0
        cases.append(
            {
                "kind": "duel",
                "a": a,
                "b": b,
                "summary": summary,
                "out": run(lambda a=a, b=b, s=summary: duel_out(eng, a, b, s, None)),
            }
        )
    for hero in ["Yan", "Yan", "Yan", "Baldum", "Skud", "Valhein", "Elsu", "Nakroth"] + rng.sample(heroes, 22):
        a, b, sc = random_build(rng, eng, hero), random_build(rng, eng), random_scenario(rng)
        a["enable_kiting"] = True
        cases.append(
            {
                "kind": "duel",
                "a": a,
                "b": b,
                "summary": False,
                "scenario": sc,
                "out": run(lambda a=a, b=b, sc=sc: duel_out(eng, a, b, False, sc)),
            }
        )
    for _ in range(30):
        me, en = rng.sample(heroes, 2)
        lane = rng.choice(list(VALID_LANES) + ["Top"])
        lv = rng.choice([1, 2, 4, 8, 15])
        out = run(lambda me=me, en=en, lane=lane, lv=lv: eng.recommend_matchup_runes(me, en, lane, lv))
        cases.append({"kind": "runes", "my_hero": me, "enemy_hero": en, "lane": lane, "level": lv, "out": out})
    OUT.write_text(json.dumps({"cases": cases}, ensure_ascii=False), encoding="utf-8")
    errors = sum(1 for c in cases if isinstance(c["out"], dict) and "error" in c["out"])
    print(f"wrote {len(cases)} cases ({errors} errors) to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
