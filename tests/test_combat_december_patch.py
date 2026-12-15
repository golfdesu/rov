import pytest

from src.backend.combat_calculator import Build, get_engine
from src.backend.combat_sim_effects import _apply_hero_skill_effect, _handle_post_hit_effects
from src.backend.combat_sim_setup import _calc_live_damage, _init_sim_side


@pytest.fixture(scope="module")
def engine():
    return get_engine()


def _sides(engine, hero, level):
    own = Build(hero=hero, level=level)
    enemy = Build(hero="Toro", level=level)
    own_stats = engine.build_stats(own)
    enemy_stats = engine.build_stats(enemy)
    skills = engine.skill_damage(own_stats, enemy_stats, own)
    own_side = _init_sim_side(own_stats, skills, engine.basic_attack(own_stats, enemy_stats), [], (0.0, 1.0), None)
    enemy_side = _init_sim_side(enemy_stats, [], engine.basic_attack(enemy_stats, own_stats), [], (0.0, 1.0), None)
    return own_side, enemy_side, {skill["slot"]: skill for skill in skills}


def test_patch_skill_scaling(engine):
    _, _, nakroth = _sides(engine, "Nakroth", 15)
    assert nakroth["Ultimate"]["base_damage"] == [200, 250, 300]
    assert nakroth["Ultimate"]["scaling"]["bonus_ad_pct"] == 85
    _, _, skud = _sides(engine, "Skud", 15)
    assert skud["Skill 2"]["base_damage"] == [210, 252, 294, 336, 378, 420]
    assert skud["Skill 2"]["scaling"]["own_hp_pct"] == 7.5
    _, _, baldum = _sides(engine, "Baldum", 15)
    assert baldum["Skill 2"]["hits"] == 6
    assert baldum["Skill 2"]["base_damage"][-1] == 120
    assert baldum["Skill 2"]["scaling"]["bonus_armor_pct"] == 15
    _, _, mganga = _sides(engine, "Mganga", 15)
    assert mganga["Passive"]["components"]["base"] == 56
    assert mganga["Passive"]["scaling"]["ap_pct"] == 5


def test_zanis_ultimate_bonus_is_applied_to_attacks(engine):
    zanis, enemy, skills = _sides(engine, "Zanis", 15)
    ultimate = skills["Ultimate"]
    assert "target_hp" not in ultimate["components"]
    _apply_hero_skill_effect(zanis, enemy, ultimate, 0.0)
    _handle_post_hit_effects(zanis, enemy, 1.0, False, True, None, 1)
    bonus = zanis["breakdown"]["Dragon's Wrath (On Hit)"]
    assert bonus == pytest.approx(enemy["max_hp"] * 0.025)
    _handle_post_hit_effects(zanis, enemy, 5.0, False, True, None, 1)
    assert zanis["breakdown"]["Dragon's Wrath (On Hit)"] == bonus


def test_lu_bu_heal_scales_with_ultimate_rank(engine):
    lu_bu, enemy, skills = _sides(engine, "Lu Bu", 15)
    ultimate = skills["Ultimate"]
    assert skills["Skill 1"]["base_cooldown"] == 8
    assert ultimate["base_cooldown"] == 30
    _apply_hero_skill_effect(lu_bu, enemy, ultimate, 0.0)
    lu_bu["hp"] = 0.5 * lu_bu["max_hp"]
    before = lu_bu["hp"]
    ad = lu_bu["raw_stats"]["attack_damage"] + lu_bu["hero_temp_ad"]
    _handle_post_hit_effects(lu_bu, enemy, 1.0, False, True, None, 1)
    assert lu_bu["hp"] - before == pytest.approx(300 + 0.45 * ad)


def test_butterfly_skill_two_empowers_three_attacks(engine):
    butterfly, enemy, skills = _sides(engine, "Butterfly", 15)
    skill = skills["Skill 2"]
    _apply_hero_skill_effect(butterfly, enemy, skill, 0.0)
    for t in (1.0, 2.0, 3.0, 4.0):
        _handle_post_hit_effects(butterfly, enemy, t, False, True, None, 1)
    stat = butterfly["raw_stats"]
    raw = (30 + 0.15 * stat["attack_damage"]) * stat["critical_damage"] / 100
    expected = 3 * _calc_live_damage(butterfly, enemy, raw, "magic", 4.0)
    assert butterfly["breakdown"]["Sword Propel (Enhanced Attack)"] == pytest.approx(expected)
    assert skills["Ultimate"]["base_damage"] == [320, 480, 640]


@pytest.mark.parametrize(("level", "pierce"), [(4, 0), (8, 0), (15, 30)])
def test_yan_armor_pierce_unlocks_at_ultimate_rank_three(engine, level, pierce):
    yan, enemy, skills = _sides(engine, "Yan", level)
    _apply_hero_skill_effect(yan, enemy, skills["Ultimate"], 0.0)
    assert yan["yan_armor_pierce_pct"] == pierce
    assert skills["Skill 1"]["base_damage"][0] == 275
