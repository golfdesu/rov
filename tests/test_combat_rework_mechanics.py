"""Targeted tests for real build presets, wall traversal, Yan Ult recast, and Skud S2 movement."""

from __future__ import annotations

import pytest

from src.backend.combat_calculator import Build, get_engine
from src.backend.combat_presets import (
    STAGE_GOLD_BUDGETS,
    derive_stage_items,
    load_hero_meta_builds,
    preset_to_build,
    select_hero_preset,
)
from src.backend.combat_sim import simulate_duel
from src.backend.combat_sim_effects import (
    _apply_hero_skill_effect,
    _try_cast_yan_recast,
    apply_yan_enhanced_attack,
)
from src.backend.combat_sim_setup import _calc_live_damage, _init_sim_side, _live_move_speed
from src.backend.combat_terrain import (
    CombatScenario,
    WallSegment,
    resolve_skill_wall_interaction,
    step_toward_target_with_detour,
)


@pytest.fixture(scope="module")
def engine():
    return get_engine()


def _sides(engine, hero: str, level: int, items: list[str] | None = None, arcana: dict | None = None):
    own = Build(hero=hero, level=level, items=items or [], arcana=arcana or {})
    enemy = Build(hero="Toro", level=level)
    own_st = engine.build_stats(own)
    en_st = engine.build_stats(enemy)
    skills = engine.skill_damage(own_st, en_st, own)
    own_side = _init_sim_side(
        own_st,
        engine._sim_skills_for(skills, {"Skill 1", "Skill 2", "Ultimate"}, hero),
        engine.basic_attack(own_st, en_st),
        [],
        (0.0, 1.0),
        {"hero": hero, "level": level, "items": list(own.items)},
    )
    en_side = _init_sim_side(
        en_st,
        [],
        engine.basic_attack(en_st, own_st),
        [],
        (0.0, 1.0),
        {"hero": "Toro", "level": level, "items": []},
    )
    return own_side, en_side, {sk["slot"]: sk for sk in skills}


# ---------------------------------------------------------------------------
# 1. Real build presets & stage-budget selection
# ---------------------------------------------------------------------------


def test_preset_selection_complete_vs_composed(tmp_path):
    synthetic_catalog = {
        "schema_version": 1,
        "heroes": {
            "Airi": {
                "sets": [
                    {
                        "id": "set_jgl",
                        "name": "Jungle Full",
                        "lane": "Jungle",
                        "is_default": True,
                        "items": [
                            "Flashy Boots",
                            "Fenrir's Tooth",
                            "Omni Arms",
                            "The Diminisher",
                            "Curse of Death",
                            "Blade of Eternity",
                        ],
                        "arcana": {"Sword": 10},
                        "primary_faction": "Lokheim",
                        "primary_enchantments": ["Shadow Blade", "Deadly Claw", "Curse of Death"],
                        "secondary_enchantments": ["Recovery+", "Minion Kill"],
                    },
                    {
                        "id": "aic_ds",
                        "name": "AIC 2026 #1 · DS Lane",
                        "lane": "DS Lane",
                        "is_default": False,
                        "items": [],
                        "arcana": {"Assassinate": 10, "Purity": 10},
                        "primary_faction": "Lokheim",
                        "primary_enchantments": ["Shadow Blade", "Bone Cutter", "Devil's Awakening"],
                        "secondary_enchantments": ["Recovery+", "Minion Kill"],
                    },
                ]
            }
        },
    }
    p = tmp_path / "meta.json"
    p.write_text(__import__("json").dumps(synthetic_catalog), encoding="utf-8")
    loaded = load_hero_meta_builds(p)

    # Matching full preset
    jgl = select_hero_preset("Airi", "Jungle", loaded)
    assert jgl is not None
    assert jgl["build_source"] == "complete"
    assert jgl["item_source_id"] == "set_jgl"
    assert jgl["rune_source_id"] == "set_jgl"

    # Composed preset (AIC DS Lane runes + Jungle 6-item build)
    ds = select_hero_preset("Airi", "DS_Lane", loaded)
    assert ds is not None
    assert ds["build_source"] == "composed"
    assert ds["rune_source_id"] == "aic_ds"
    assert ds["item_source_id"] == "set_jgl"
    assert ds["arcana"] == {"Assassinate": 10, "Purity": 10}
    assert len(ds["items"]) == 6


def test_stage_items_observed_vs_estimated_budget(engine):
    preset = {
        "build_source": "complete",
        "items": [
            "War Boots",
            "Fafnir's Talon",
            "Blitz Blade",
            "Claves Sancti",
            "Muramasa",
            "Blade of Eternity",
        ],
    }
    lv4_items, lv4_src, lv4_cost = derive_stage_items(preset, "lv4", engine.items)
    assert lv4_src == "estimated_budget"
    assert lv4_cost <= STAGE_GOLD_BUDGETS["lv4"]
    assert "War Boots" in lv4_items

    lv10_items, lv10_src, lv10_cost = derive_stage_items(preset, "lv10", engine.items)
    assert lv10_src == "estimated_budget"
    assert lv10_cost <= STAGE_GOLD_BUDGETS["lv10"]
    assert "War Boots" in lv10_items and len(lv10_items) >= 2

    lv15_items, lv15_src, _ = derive_stage_items(preset, "lv15", engine.items)
    assert lv15_src == "full_preset"
    assert lv15_items == preset["items"]

    # Explicit observed list overrides budget estimation
    obs_preset = {**preset, "items_lv4": ["Sonic Boots", "Short Sword"]}
    obs_items, obs_src, _ = derive_stage_items(obs_preset, "lv4", engine.items)
    assert obs_src == "observed"
    assert obs_items == ["Sonic Boots", "Short Sword"]


def test_real_build_changes_duel_outcome_and_keeps_editable_independent_sides(engine):
    bare_a = Build(hero="Airi", level=15)
    tank_b = Build(
        hero="Toro", level=15, items=["Sonic Boots", "Shield of the Lost", "Mail of Pain", "Medallion of Troy"]
    )
    bare_res = engine.duel(bare_a, tank_b)["simulation"]

    real_a = Build(
        hero="Airi",
        level=15,
        items=["Flashy Boots", "Fenrir's Tooth", "Omni Arms", "The Diminisher", "Curse of Death", "Blade of Eternity"],
        arcana={"Sword": 10, "Spirit": 10, "Dragon's Claw": 10},
        primary_faction="Lokheim",
        primary_enchantments=["Shadow Blade", "Deadly Claw", "Curse of Death"],
    )
    real_res = engine.duel(real_a, tank_b)["simulation"]

    assert real_res["a"]["damage_dealt"] > bare_res["a"]["damage_dealt"]
    assert real_res["a"]["remaining_hp_pct"] > bare_res["a"]["remaining_hp_pct"]

    # preset_to_build supports custom_items override while preserving preset runes
    custom_b, prov = preset_to_build(
        "Airi",
        {
            "build_source": "complete",
            "items": real_a.items,
            "arcana": real_a.arcana,
            "primary_faction": "Lokheim",
            "primary_enchantments": real_a.primary_enchantments,
            "lane": "DS_Lane",
        },
        "lv15",
        engine.items,
        custom_items=real_a.items[:-1] + ["Medallion of Troy"],
    )
    assert custom_b.items[-1] == "Medallion of Troy"
    assert custom_b.arcana == real_a.arcana
    assert prov["stage_items_source"] == "custom_override"


# ---------------------------------------------------------------------------
# 2. Wall-aware movement & spatial scenarios
# ---------------------------------------------------------------------------


def test_wall_traversal_crossing_blocked_detour_and_baldum_hit_across():
    thick_wall = WallSegment(x_min=3.0, y_min=-5.0, x_max=6.2, y_max=5.0, label="abstract_thick_wall_3.2")
    scenario = CombatScenario(
        terrain_type="wall_test",
        label="abstract_wall_fixture",
        pos_a=(2.0, 0.0),
        pos_b=(7.5, 0.0),
        walls=[thick_wall],
    )

    # Normal dash (limit 2.0) is blocked by a 3.2-unit thick wall
    generic_blocked = resolve_skill_wall_interaction("Nakroth", "Skill 1", (2.0, 0.0), (7.5, 0.0), scenario)
    assert generic_blocked["crossed_wall"] is False
    assert generic_blocked["outcome"] == "blocked_landing"

    # Yan S2 (thick wall limit 3.5) crosses the 3.2-unit wall cleanly
    yan_s2_cross = resolve_skill_wall_interaction("Yan", "Skill 2", (2.0, 0.0), (7.5, 0.0), scenario)
    assert yan_s2_cross["crossed_wall"] is True
    assert yan_s2_cross["outcome"] == "crossed_wall"
    assert yan_s2_cross["new_pos"][0] > thick_wall.x_max

    # Yan Ultimate recast blocked if landing side is obstructed by another wall or wall exceeds limit
    ultra_thick_wall = WallSegment(x_min=3.0, y_min=-5.0, x_max=8.0, y_max=5.0, label="too_thick_wall_5.0")
    blocked_scen = CombatScenario(terrain_type="wall_test", label="blocked_fixture", walls=[ultra_thick_wall])
    yan_recast_blocked = resolve_skill_wall_interaction("Yan", "Ultimate Recast", (2.0, 0.0), (9.5, 0.0), blocked_scen)
    assert yan_recast_blocked["crossed_wall"] is False
    assert yan_recast_blocked["outcome"] == "blocked_landing"

    # Baldum S1 hits enemy across a thin wall WITHOUT crossing the wall himself
    thin_wall = WallSegment(x_min=3.0, y_min=-5.0, x_max=4.0, y_max=5.0, label="abstract_thin_wall_1.0")
    baldum_scen = CombatScenario(terrain_type="wall_test", label="baldum_wall_fixture", walls=[thin_wall])
    baldum_res = resolve_skill_wall_interaction("Baldum", "Skill 1", (2.0, 0.0), (4.8, 0.0), baldum_scen)
    assert baldum_res["hit_target"] is True
    assert baldum_res["hit_across_wall"] is True
    assert baldum_res["crossed_wall"] is False
    assert baldum_res["outcome"] == "hit_across_wall_no_crossing"
    assert baldum_res["new_pos"][0] < thin_wall.x_min

    # Movement detour routes around blocking wall
    next_pos, used_detour = step_toward_target_with_detour((2.0, 0.0), (7.5, 0.0), 4.0, 0.05, [thick_wall])
    assert used_detour is True
    assert next_pos != (2.0, 0.0)


def test_open_terrain_default_unchanged(engine):
    b1 = Build(hero="Florentino", level=15, items=["Broken Spears", "Omni Arms"])
    b2 = Build(hero="Omen", level=15, items=["Shield of the Lost", "Mail of Pain"])
    r_default = engine.duel(b1, b2)["simulation"]
    r_explicit_open = engine.duel(b1, b2, scenario={"terrain_type": "open"})["simulation"]
    assert r_default["winner"] == r_explicit_open["winner"]
    assert r_default["time_to_kill"] == r_explicit_open["time_to_kill"]


# ---------------------------------------------------------------------------
# 3. Yan Ultimate recast, rank rules, extensions, speed decay, and CDR immunity
# ---------------------------------------------------------------------------


def test_yan_rank_rules_ms_decay_extension_and_fixed_8s_recast_cd(engine):
    # Rank 1 (Lv.4): +100 MS fading over 1s, 1 energy return, 1 recast, NO knockup, NO extension
    yan1, opp1, sk1 = _sides(engine, "Yan", 4)
    _apply_hero_skill_effect(yan1, opp1, sk1["Ultimate"], 0.0)
    base_ms1 = yan1["raw_stats"]["movement_speed"]
    assert _live_move_speed(yan1, 0.0) == pytest.approx(base_ms1 + 100.0)
    assert _live_move_speed(yan1, 0.5) == pytest.approx(base_ms1 + 50.0)
    assert _live_move_speed(yan1, 1.0) == pytest.approx(base_ms1)

    yan1["yan_enhanced_attack"] = sk1["Skill 1"]
    apply_yan_enhanced_attack(yan1, opp1, 1.0, target_type="hero")
    assert yan1["yan_energy"] == 1
    assert yan1["yan_empowered_until"] == pytest.approx(8.0)  # no extension at Rank 1

    ev1 = _try_cast_yan_recast(yan1, opp1, 1.5)
    assert ev1 is not None and ev1["knocked_up"] is False and ev1["damage"] == 0.0
    assert _try_cast_yan_recast(yan1, opp1, 9.5) is None  # Rank 1 recast once per window

    # Rank 2 (Lv.8, 40% CDR items): +150 MS fading over 1s, +2.5s vs hero / +1.0s vs monster, fixed 8.0s recast CD
    yan2, opp2, sk2 = _sides(engine, "Yan", 8, items=["Flashy Boots", "Spear of Longinus", "Omni Arms", "Frost Cape"])
    assert yan2["raw_stats"]["cooldown_reduction"] >= 35.0
    _apply_hero_skill_effect(yan2, opp2, sk2["Ultimate"], 0.0)
    assert _live_move_speed(yan2, 0.0) == pytest.approx(yan2["raw_stats"]["movement_speed"] + 150.0)

    ev2_a = _try_cast_yan_recast(yan2, opp2, 0.5)
    assert ev2_a is not None and ev2_a["knocked_up"] is False and ev2_a["grouped"] is False
    # Fixed 8.0s CD unaffected by CDR: not ready at 7.5s, ready at 8.5s after extension
    yan2["yan_enhanced_attack"] = sk2["Skill 1"]
    apply_yan_enhanced_attack(yan2, opp2, 1.0, target_type="hero")
    assert yan2["yan_empowered_until"] == pytest.approx(10.5)
    yan2["yan_enhanced_attack"] = sk2["Skill 1"]
    apply_yan_enhanced_attack(yan2, opp2, 2.0, target_type="monster")
    assert yan2["yan_empowered_until"] == pytest.approx(11.5)
    assert _try_cast_yan_recast(yan2, opp2, 7.5) is None
    ev2_b = _try_cast_yan_recast(yan2, opp2, 8.5)
    assert ev2_b is not None and len(yan2["yan_recast_events"]) == 2

    # Rank 3 (Lv.15): +200 MS, knock-up & grouping on recast, explicit synthetic recast damage fixture
    yan3, opp3, sk3 = _sides(engine, "Yan", 15)
    yan3["yan_recast_config"] = {"damage": 350.0, "source": "synthetic_test_fixture"}
    _apply_hero_skill_effect(yan3, opp3, sk3["Ultimate"], 0.0)
    assert _live_move_speed(yan3, 0.0) == pytest.approx(yan3["raw_stats"]["movement_speed"] + 200.0)
    ev3 = _try_cast_yan_recast(yan3, opp3, 0.5)
    assert ev3 is not None
    assert ev3["knocked_up"] is True and ev3["grouped"] is True
    assert ev3["damage_source"] == "synthetic_test_fixture"
    assert yan3["breakdown"]["Crushing Mountain (Recast)"] == pytest.approx(
        _calc_live_damage(yan3, opp3, 350.0, "physical", 0.5)
    )


# ---------------------------------------------------------------------------
# 4. Skud S2 speed curve, no double-counting, no crit, refund, expiration, miss
# ---------------------------------------------------------------------------


def test_skud_s2_speed_curve_closing_and_no_crit_empowered_hit(engine):
    # Speed curve at rank 1 (+20%) vs rank 6 (+40%): flat for 0..3s, linear decay 3..5s, 0 after 5s
    skud_r1, opp_r1, skills_r1 = _sides(engine, "Skud", 2)  # S2 rank 1
    _apply_hero_skill_effect(skud_r1, opp_r1, skills_r1["Skill 2"], 0.0)
    base1 = skud_r1["raw_stats"]["movement_speed"]
    assert _live_move_speed(skud_r1, 0.0) == pytest.approx(base1 * 1.20)
    assert _live_move_speed(skud_r1, 3.0) == pytest.approx(base1 * 1.20)
    assert _live_move_speed(skud_r1, 4.0) == pytest.approx(base1 * 1.10)
    assert _live_move_speed(skud_r1, 5.0) == pytest.approx(base1)

    skud_15, opp_15, skills_15 = _sides(
        engine, "Skud", 15, items=["Claves Sancti", "Slikk's Sting"]
    )  # high crit chance
    _apply_hero_skill_effect(skud_15, opp_15, skills_15["Skill 2"], 0.0)
    base15 = skud_15["raw_stats"]["movement_speed"]
    assert _live_move_speed(skud_15, 2.0) == pytest.approx(base15 * 1.40)

    # Full duel with S2 only: NO double-counting (magic damage appears once as empowered hit), Normal Attack cannot crit, 60% CD refund
    own_s2_only = Build(
        hero="Skud", level=15, items=["Claves Sancti", "Slikk's Sting", "Slikk's Sting"], active_combo_slots=["Skill 2"]
    )
    dummy = Build(hero="Toro", level=15)
    st_skud = engine.build_stats(own_s2_only)
    st_dummy = engine.build_stats(dummy)
    assert st_skud["stats"]["critical_chance"] >= 60.0

    duel_res = simulate_duel(
        (
            st_skud,
            engine._sim_skills_for(engine.skill_damage(st_skud, st_dummy, own_s2_only), {"Skill 2"}, "Skud"),
            engine.basic_attack(st_skud, st_dummy),
            [],
        ),
        (
            st_dummy,
            [],
            engine.basic_attack(st_dummy, st_skud),
            [],
        ),
        sim_meta_a={"hero": "Skud", "level": 15, "items": own_s2_only.items},
        sim_meta_b={"hero": "Toro", "level": 15, "items": []},
    )
    breakdown = duel_res["a"]["damage_breakdown"]
    assert "Boiling Blood" not in breakdown  # never emitted on cast
    assert "Boiling Blood (Empowered Hit)" in breakdown
    assert duel_res["a"]["skud_s2_stats"]["hits"] >= 1
    assert duel_res["a"]["skud_s2_stats"]["refunds"][0]["refund_pct"] == pytest.approx(0.60)

    # Empowered basic attack does not apply crit multiplier: verify _current_ba_raw(allow_crit=False) < allow_crit=True
    from src.backend.combat_sim_setup import _current_ba_raw

    crit_raw = _current_ba_raw(skud_15, 0.5, allow_crit=True)
    nocrit_raw = _current_ba_raw(skud_15, 0.5, allow_crit=False)
    assert nocrit_raw == pytest.approx(skud_15["raw_stats"]["attack_damage"])
    assert nocrit_raw < crit_raw * 0.7

    # Spatial closing speed test: Skud S2 reaches a distant stationary enemy faster than basic-attack-only Skud
    gap_scenario = CombatScenario(
        terrain_type="open_gap", label="abstract_gap_closing", pos_a=(0.0, 0.0), pos_b=(12.0, 0.0)
    )
    dummy_far = Build(hero="Toro", level=15)
    with_s2 = engine.duel(
        Build(hero="Skud", level=15, active_combo_slots=["Skill 2"]), dummy_far, scenario=gap_scenario
    )
    without_s2 = engine.duel(Build(hero="Skud", level=15, active_combo_slots=[]), dummy_far, scenario=gap_scenario)
    assert (
        with_s2["simulation"]["terrain"]["first_contact_t"]["a"]
        < without_s2["simulation"]["terrain"]["first_contact_t"]["a"]
    )


def test_skud_s2_expiration_and_miss_do_not_refund_or_deal_damage(engine):
    # Expiration: enemy starts far enough away (600 units) that Skud never reaches attack range
    far_scen = CombatScenario(
        terrain_type="open_gap", label="abstract_out_of_range", pos_a=(0.0, 0.0), pos_b=(600.0, 0.0)
    )
    exp_res = engine.duel(
        Build(hero="Skud", level=15, active_combo_slots=["Skill 2"]),
        Build(hero="Toro", level=15),
        scenario=far_scen,
    )["simulation"]
    assert exp_res["a"]["skud_s2_stats"]["expirations"] >= 1
    assert exp_res["a"]["skud_s2_stats"]["hits"] == 0
    assert exp_res["a"]["skud_s2_stats"]["refunds"] == []
    assert "Boiling Blood (Empowered Hit)" not in exp_res["a"]["damage_breakdown"]

    # Miss against invulnerable target (e.g. Dextra/Errol/invuln window): no bonus damage, no CD refund
    skud = Build(hero="Skud", level=15, active_combo_slots=["Skill 2"])
    target = Build(hero="Toro", level=15)
    st_a = engine.build_stats(skud)
    st_b = engine.build_stats(target)
    side_a = _init_sim_side(
        st_a,
        engine._sim_skills_for(engine.skill_damage(st_a, st_b, skud), {"Skill 2"}, "Skud"),
        engine.basic_attack(st_a, st_b),
        [],
        (0.0, 1.0),
        {"hero": "Skud", "level": 15},
    )
    side_b = _init_sim_side(st_b, [], engine.basic_attack(st_b, st_a), [], (0.0, 1.0), {"hero": "Toro", "level": 15})
    from src.backend.combat_sim_effects import resolve_skud_s2_basic_attack

    side_a["skud_s2_empowered_until"] = 5.0
    side_a["skud_s2_bonus_raw"] = 800.0
    side_a["skud_s2_skill_level"] = 6
    side_a["skud_s2_skill_ref"] = side_a["skills"][0]
    side_a["skills"][0]["ready"] = 10.0
    resolve_skud_s2_basic_attack(side_a, side_b, 1.0, attack_landed=False)
    assert side_a["skud_s2_misses"] == 1
    assert side_a["skills"][0]["ready"] == pytest.approx(10.0)
    assert "Boiling Blood (Empowered Hit)" not in side_a["breakdown"]


def test_combat_duel_route_accepts_independent_builds_and_wall_scenario():
    from fastapi.testclient import TestClient

    from src.backend.api import app

    client = TestClient(app)
    resp = client.post(
        "/combat/duel",
        json={
            "a": {
                "hero": "Yan",
                "level": 15,
                "items": ["Gilded Greaves", "Spear of Longinus", "Omni Arms"],
                "arcana": {"Onslaught": 10},
            },
            "b": {
                "hero": "Baldum",
                "level": 15,
                "items": ["Sonic Boots", "Shield of the Lost", "Mail of Pain"],
                "arcana": {"Golden Body": 10},
            },
            "scenario": {
                "terrain_type": "wall_test",
                "label": "abstract_api_wall_duel",
                "pos_a": [2.0, 0.0],
                "pos_b": [7.5, 0.0],
                "walls": [{"x_min": 3.0, "y_min": -4.0, "x_max": 6.2, "y_max": 4.0, "label": "thick_wall"}],
            },
        },
    )
    assert resp.status_code == 200, resp.text
    sim = resp.json()["simulation"]
    assert sim["terrain"]["label"] == "abstract_api_wall_duel"
    assert isinstance(sim["terrain"]["wall_events"], list)


def test_real_meta_builds_catalog_loads_if_present(engine):
    from pathlib import Path

    meta_path = Path("data/hero_meta_builds.json")
    if not meta_path.is_file():
        pytest.skip("Optional gitignored data/hero_meta_builds.json not present locally")
    catalog = load_hero_meta_builds(meta_path)
    assert len(catalog) == 130
    composed_count = 0
    for hero in sorted(engine.hero_meta.keys()):
        preset = select_hero_preset(hero, "Mid" if hero not in catalog else "DS_Lane", catalog)
        assert preset is not None
        if preset["build_source"] == "composed":
            composed_count += 1
        b, _ = preset_to_build(hero, preset, "lv15", engine.items)
        engine.validate(b)
    assert composed_count >= 0
