//! Combat rules on hand-made fixtures (moved from the old tests/test_combat_rework_mechanics.py): build presets and
//! stage budgets, wall traversal, Yan Ultimate recast ranks, and Skud S2 speed, refunds and misses.
//! Simulator internals moved from the old tests/test_combat_calculator.py (item survival effects, hero passives, the effect
//! table) follow the December patch tests.
//! The December patch numbers and effects (moved from tests/test_combat_december_patch.py) are at the end.
//! combat_parity.rs checks whole duels against the Python engine.

use std::sync::LazyLock;

use rov_core::combat::duel::sim_skills_for;
use rov_core::combat::presets::{
    STAGE_GOLD_BUDGETS, derive_stage_items, load_hero_meta_builds, preset_to_build, select_hero_preset,
};
use rov_core::combat::side::{Side, SimMeta, calc_live_damage, current_ba_raw, init_sim_side, live_move_speed};
use rov_core::combat::sim_damage::{Hit, emit_damage, take_damage};
use rov_core::combat::sim_effects::{
    apply_hero_skill_effect, apply_yan_enhanced_attack, handle_post_hit_effects, resolve_skud_s2_basic_attack,
    try_cast_yan_recast,
};
use rov_core::combat::terrain::{
    WallSegment, coerce_scenario, resolve_dash_across_walls, resolve_skill_wall_interaction,
    step_toward_target_with_detour,
};
use rov_core::combat::{Build, CombatEngine};
use serde_json::{Map, Value, json};

fn repo() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

static ENG: LazyLock<CombatEngine> = LazyLock::new(|| CombatEngine::load(&repo()).unwrap());

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-6 * b.abs().max(1e-12)
}

fn budget(stage: &str) -> i64 {
    STAGE_GOLD_BUDGETS.iter().find(|(s, _)| *s == stage).unwrap().1
}

/// One hero against a bare Toro, with the given combo slots in the simulator.
fn sides(hero: &str, level: i64, items: &[&str], combo: &[&str]) -> (Side, Side) {
    sides_vs(hero, "Toro", level, items, combo)
}

/// One hero against a bare `opponent` (which has no simulator skills).
fn sides_vs(hero: &str, opponent: &str, level: i64, items: &[&str], combo: &[&str]) -> (Side, Side) {
    let mut own = Build::new(hero, level);
    own.items = strs(items);
    let mut enemy = Build::new(opponent, level);
    let own_st = ENG.build_stats(&mut own).unwrap();
    let en_st = ENG.build_stats(&mut enemy).unwrap();
    let rows = ENG.skill_damage(&own_st, &en_st, &own, 1.0);
    let mut combo_build = own.clone();
    combo_build.active_combo_slots = Some(strs(combo));
    let meta = |hero: &str, items: &[String]| SimMeta {
        hero: hero.into(),
        level,
        items: items.to_vec(),
        enable_actives: true,
        ..Default::default()
    };
    let own_side = init_sim_side(
        &ENG,
        &own_st,
        &sim_skills_for(&rows, &combo_build),
        &CombatEngine::basic_attack(&own_st, &en_st),
        &[],
        (0.0, 1.0),
        &meta(hero, &own.items),
    );
    let en_side = init_sim_side(
        &ENG,
        &en_st,
        &[],
        &CombatEngine::basic_attack(&en_st, &own_st),
        &[],
        (0.0, 1.0),
        &meta(opponent, &[]),
    );
    (own_side, en_side)
}

fn slot(side: &Side, name: &str) -> usize {
    side.skills.iter().position(|s| s.row.slot == name).unwrap()
}

fn duel(a: Build, b: Build, scenario: Option<Value>) -> Value {
    let (mut a, mut b) = (a, b);
    ENG.duel(&mut a, &mut b, false, scenario.as_ref()).unwrap()["simulation"].clone()
}

#[test]
fn preset_selection_complete_vs_composed() {
    let catalog = json!({"schema_version": 1, "heroes": {"Airi": {"sets": [
        {
            "id": "set_jgl", "name": "Jungle Full", "lane": "Jungle", "is_default": true,
            "items": ["Flashy Boots", "Fenrir's Tooth", "Omni Arms", "The Diminisher", "Curse of Death", "Blade of Eternity"],
            "arcana": {"Sword": 10}, "primary_faction": "Lokheim",
            "primary_enchantments": ["Shadow Blade", "Deadly Claw", "Curse of Death"],
            "secondary_enchantments": ["Recovery+", "Minion Kill"],
        },
        {
            "id": "aic_ds", "name": "AIC 2026 #1 · DS Lane", "lane": "DS Lane", "is_default": false, "items": [],
            "arcana": {"Assassinate": 10, "Purity": 10}, "primary_faction": "Lokheim",
            "primary_enchantments": ["Shadow Blade", "Bone Cutter", "Devil's Awakening"],
            "secondary_enchantments": ["Recovery+", "Minion Kill"],
        },
    ]}}});
    let dir = std::env::temp_dir().join(format!("rov-presets-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("meta.json");
    std::fs::write(&path, catalog.to_string()).unwrap();
    let loaded = load_hero_meta_builds(&path);
    let _ = std::fs::remove_dir_all(&dir);

    let jgl = select_hero_preset("Airi", "Jungle", &loaded).unwrap();
    assert_eq!((jgl["build_source"].as_str(), jgl["item_source_id"].as_str()), (Some("complete"), Some("set_jgl")));
    assert_eq!(jgl["rune_source_id"], "set_jgl");

    // AIC DS Lane runes + the Jungle 6-item build.
    let ds = select_hero_preset("Airi", "DS_Lane", &loaded).unwrap();
    assert_eq!(ds["build_source"], "composed");
    assert_eq!((ds["rune_source_id"].as_str(), ds["item_source_id"].as_str()), (Some("aic_ds"), Some("set_jgl")));
    assert_eq!(ds["arcana"], json!({"Assassinate": 10, "Purity": 10}));
    assert_eq!(ds["items"].as_array().unwrap().len(), 6);
}

#[test]
fn stage_items_observed_vs_estimated_budget() {
    let preset: Map<String, Value> = serde_json::from_value(json!({
        "build_source": "complete",
        "items": ["War Boots", "Fafnir's Talon", "Blitz Blade", "Claves Sancti", "Muramasa", "Blade of Eternity"],
    }))
    .unwrap();
    let (lv4, src4, cost4) = derive_stage_items(&preset, "lv4", &ENG.items);
    assert_eq!(src4, "estimated_budget");
    assert!(cost4 <= budget("lv4") && lv4.contains(&"War Boots".to_string()));
    let (lv10, src10, cost10) = derive_stage_items(&preset, "lv10", &ENG.items);
    assert_eq!(src10, "estimated_budget");
    assert!(cost10 <= budget("lv10") && lv10.contains(&"War Boots".to_string()) && lv10.len() >= 2);
    let (lv15, src15, _) = derive_stage_items(&preset, "lv15", &ENG.items);
    assert_eq!((src15.as_str(), lv15), ("full_preset", serde_json::from_value(preset["items"].clone()).unwrap()));

    // An observed list wins over the budget estimate.
    let mut observed = preset.clone();
    observed.insert("items_lv4".into(), json!(["Sonic Boots", "Short Sword"]));
    let (items, src, _) = derive_stage_items(&observed, "lv4", &ENG.items);
    assert_eq!((src.as_str(), items), ("observed", strs(&["Sonic Boots", "Short Sword"])));
}

#[test]
fn real_build_changes_duel_outcome_and_custom_items_keep_runes() {
    let mut tank = Build::new("Toro", 15);
    tank.items = strs(&["Sonic Boots", "Shield of the Lost", "Mail of Pain", "Medallion of Troy"]);
    let bare = duel(Build::new("Airi", 15), tank.clone(), None);

    let mut real = Build::new("Airi", 15);
    real.items =
        strs(&["Flashy Boots", "Fenrir's Tooth", "Omni Arms", "The Diminisher", "Curse of Death", "Blade of Eternity"]);
    real.arcana =
        [("Sword", 10), ("Spirit", 10), ("Dragon's Claw", 10)].iter().map(|(k, v)| (k.to_string(), *v)).collect();
    real.primary_faction = Some("Lokheim".into());
    real.primary_enchantments = strs(&["Shadow Blade", "Deadly Claw", "Curse of Death"]);
    let with_build = duel(real.clone(), tank, None);
    let f = |sim: &Value, k: &str| sim["a"][k].as_f64().unwrap();
    assert!(f(&with_build, "damage_dealt") > f(&bare, "damage_dealt"));
    assert!(f(&with_build, "remaining_hp_pct") > f(&bare, "remaining_hp_pct"));

    let preset: Map<String, Value> = serde_json::from_value(json!({
        "build_source": "complete", "items": real.items, "arcana": real.arcana, "primary_faction": "Lokheim",
        "primary_enchantments": real.primary_enchantments, "lane": "DS_Lane",
    }))
    .unwrap();
    let mut custom = real.items[..5].to_vec();
    custom.push("Medallion of Troy".into());
    let (build, provenance) = preset_to_build("Airi", &preset, "lv15", &ENG.items, Some(&custom));
    assert_eq!(build.items.last().unwrap(), "Medallion of Troy");
    assert_eq!(build.arcana, real.arcana);
    assert_eq!(provenance["stage_items_source"], "custom_override");
}

#[test]
fn wall_traversal_crossing_blocked_detour_and_baldum_hit_across() {
    let wall =
        |x_max: f64, label: &str| json!({"x_min": 3.0, "y_min": -5.0, "x_max": x_max, "y_max": 5.0, "label": label});
    let scenario = |walls: Value| {
        coerce_scenario(Some(&json!({
            "terrain_type": "wall_test", "label": "fixture", "pos_a": [2.0, 0.0], "pos_b": [7.5, 0.0], "walls": walls,
        })))
        .unwrap()
    };
    let thick = scenario(json!([wall(6.2, "abstract_thick_wall_3.2")]));
    // A normal dash (limit 2.0) is blocked by a 3.2-unit wall; Yan S2 (thick-wall limit 3.5) crosses it.
    let blocked = resolve_skill_wall_interaction("Nakroth", "Skill 1", (2.0, 0.0), (7.5, 0.0), &thick, None);
    assert!(!blocked.crossed_wall && blocked.outcome == "blocked_landing");
    let crossed = resolve_skill_wall_interaction("Yan", "Skill 2", (2.0, 0.0), (7.5, 0.0), &thick, None);
    assert!(crossed.crossed_wall && crossed.outcome == "crossed_wall" && crossed.new_pos.0 > 6.2);

    // Yan's Ultimate recast cannot cross a wall thicker than its limit.
    let too_thick = scenario(json!([wall(8.0, "too_thick_wall_5.0")]));
    let recast = resolve_skill_wall_interaction("Yan", "Ultimate Recast", (2.0, 0.0), (9.5, 0.0), &too_thick, None);
    assert!(!recast.crossed_wall && recast.outcome == "blocked_landing");

    // Baldum S1 hits across a thin wall without crossing it.
    let thin = scenario(json!([wall(4.0, "abstract_thin_wall_1.0")]));
    let baldum = resolve_skill_wall_interaction("Baldum", "Skill 1", (2.0, 0.0), (4.8, 0.0), &thin, None);
    assert!(baldum.hit_target && baldum.hit_across_wall && !baldum.crossed_wall);
    assert_eq!(baldum.outcome, "hit_across_wall_no_crossing");
    assert!(baldum.new_pos.0 < 3.0);

    // Movement routes around a blocking wall.
    let walls = [WallSegment::new(3.0, -5.0, 6.2, 5.0, "thick".into())];
    let (next, detour) = step_toward_target_with_detour((2.0, 0.0), (7.5, 0.0), 4.0, 0.05, &walls, &[]);
    assert!(detour && next != (2.0, 0.0));
}

#[test]
fn open_terrain_default_unchanged() {
    let mut a = Build::new("Florentino", 15);
    a.items = strs(&["Broken Spears", "Omni Arms"]);
    let mut b = Build::new("Omen", 15);
    b.items = strs(&["Shield of the Lost", "Mail of Pain"]);
    let default = duel(a.clone(), b.clone(), None);
    let open = duel(a, b, Some(json!({"terrain_type": "open"})));
    assert_eq!((&default["winner"], &default["time_to_kill"]), (&open["winner"], &open["time_to_kill"]));
}

#[test]
fn yan_rank_rules_speed_decay_extension_and_fixed_8s_recast_cd() {
    let combo = ["Skill 1", "Skill 2", "Ultimate"];
    // Rank 1 (Lv.4): +100 MS fading over 1s, 1 energy back, 1 recast, no knock-up, no extension.
    let (mut yan, mut opp) = sides("Yan", 4, &[], &combo);
    let ult = slot(&yan, "Ultimate");
    apply_hero_skill_effect(&ENG, &mut yan, &mut opp, ult, 0.0, true);
    let base = yan.rs("movement_speed");
    assert!(close(live_move_speed(&yan, 0.0), base + 100.0));
    assert!(close(live_move_speed(&yan, 0.5), base + 50.0));
    assert!(close(live_move_speed(&yan, 1.0), base));
    yan.yan_enhanced_attack = Some(slot(&yan, "Skill 1"));
    apply_yan_enhanced_attack(&mut yan, &mut opp, 1.0, "hero");
    assert_eq!(yan.n("yan_energy"), 1.0);
    assert!(close(yan.n("yan_empowered_until"), 8.0)); // no extension at Rank 1
    let ev = try_cast_yan_recast(&mut yan, &mut opp, 1.5, None, None, None).unwrap();
    assert!(!ev.knocked_up && ev.damage == 0.0);
    assert!(try_cast_yan_recast(&mut yan, &mut opp, 9.5, None, None, None).is_none()); // once per window

    // Rank 2 (Lv.8, ~40% CDR): +150 MS, +2.5s vs hero / +1.0s vs monster, a fixed 8.0s recast cooldown.
    let items = ["Flashy Boots", "Spear of Longinus", "Omni Arms", "Frost Cape"];
    let (mut yan, mut opp) = sides("Yan", 8, &items, &combo);
    assert!(yan.rs("cooldown_reduction") >= 35.0);
    let ult = slot(&yan, "Ultimate");
    apply_hero_skill_effect(&ENG, &mut yan, &mut opp, ult, 0.0, true);
    assert!(close(live_move_speed(&yan, 0.0), yan.rs("movement_speed") + 150.0));
    let first = try_cast_yan_recast(&mut yan, &mut opp, 0.5, None, None, None).unwrap();
    assert!(!first.knocked_up && first.event["grouped"] == false);
    let s1 = slot(&yan, "Skill 1");
    yan.yan_enhanced_attack = Some(s1);
    apply_yan_enhanced_attack(&mut yan, &mut opp, 1.0, "hero");
    assert!(close(yan.n("yan_empowered_until"), 10.5));
    yan.yan_enhanced_attack = Some(s1);
    apply_yan_enhanced_attack(&mut yan, &mut opp, 2.0, "monster");
    assert!(close(yan.n("yan_empowered_until"), 11.5));
    assert!(try_cast_yan_recast(&mut yan, &mut opp, 7.5, None, None, None).is_none());
    assert!(try_cast_yan_recast(&mut yan, &mut opp, 8.5, None, None, None).is_some());
    assert_eq!(yan.yan_recast_events.len(), 2);

    // Rank 3 (Lv.15): +200 MS, knock-up and grouping on recast, with a synthetic damage fixture.
    let (mut yan, mut opp) = sides("Yan", 15, &[], &combo);
    yan.yan_recast_config =
        serde_json::from_value(json!({"damage": 350.0, "source": "synthetic_test_fixture"})).unwrap();
    let ult = slot(&yan, "Ultimate");
    apply_hero_skill_effect(&ENG, &mut yan, &mut opp, ult, 0.0, true);
    assert!(close(live_move_speed(&yan, 0.0), yan.rs("movement_speed") + 200.0));
    let ev = try_cast_yan_recast(&mut yan, &mut opp, 0.5, None, None, None).unwrap();
    assert!(ev.knocked_up && ev.event["grouped"] == true);
    assert_eq!(ev.event["damage_source"], "synthetic_test_fixture");
    let expected = calc_live_damage(&yan, &opp, 350.0, "physical", 0.5);
    assert!(close(yan.breakdown["Crushing Mountain (Recast)"], expected));
}

#[test]
fn skud_s2_speed_curve_closing_and_no_crit_empowered_hit() {
    // Rank 1 (+20%) vs rank 6 (+40%): flat for 0..3s, linear decay 3..5s, none after 5s.
    let (mut skud, mut opp) = sides("Skud", 2, &[], &["Skill 1", "Skill 2", "Ultimate"]);
    let s2 = slot(&skud, "Skill 2");
    apply_hero_skill_effect(&ENG, &mut skud, &mut opp, s2, 0.0, true);
    let base = skud.rs("movement_speed");
    for (t, mult) in [(0.0, 1.20), (3.0, 1.20), (4.0, 1.10), (5.0, 1.0)] {
        assert!(close(live_move_speed(&skud, t), base * mult), "t={t}");
    }
    let (mut skud15, mut opp15) =
        sides("Skud", 15, &["Claves Sancti", "Slikk's Sting"], &["Skill 1", "Skill 2", "Ultimate"]);
    let s2 = slot(&skud15, "Skill 2");
    apply_hero_skill_effect(&ENG, &mut skud15, &mut opp15, s2, 0.0, true);
    assert!(close(live_move_speed(&skud15, 2.0), skud15.rs("movement_speed") * 1.40));

    // A duel with S2 only: the magic damage shows once, as the empowered hit, with the rank-6 60% refund.
    let mut s2_only = Build::new("Skud", 15);
    s2_only.items = strs(&["Claves Sancti", "Slikk's Sting", "Slikk's Sting"]);
    s2_only.active_combo_slots = Some(strs(&["Skill 2"]));
    let stats = ENG.build_stats(&mut s2_only.clone()).unwrap();
    assert!(stats.s("critical_chance") >= 60.0);
    let sim = duel(s2_only, Build::new("Toro", 15), None);
    let breakdown = sim["a"]["damage_breakdown"].as_object().unwrap();
    assert!(!breakdown.contains_key("Boiling Blood") && breakdown.contains_key("Boiling Blood (Empowered Hit)"));
    assert!(sim["a"]["skud_s2_stats"]["hits"].as_i64().unwrap() >= 1);
    assert!(close(sim["a"]["skud_s2_stats"]["refunds"][0]["refund_pct"].as_f64().unwrap(), 0.60));

    // The empowered basic attack never crits.
    let crit = current_ba_raw(&skud15, 0.5, true);
    let no_crit = current_ba_raw(&skud15, 0.5, false);
    assert!(close(no_crit, skud15.rs("attack_damage")) && no_crit < crit * 0.7);

    // S2 reaches a distant enemy sooner than basic attacks alone.
    let gap =
        json!({"terrain_type": "open_gap", "label": "abstract_gap_closing", "pos_a": [0.0, 0.0], "pos_b": [12.0, 0.0]});
    let with_combo = |slots: &[&str]| {
        let mut b = Build::new("Skud", 15);
        b.active_combo_slots = Some(strs(slots));
        duel(b, Build::new("Toro", 15), Some(gap.clone()))["terrain"]["first_contact_t"]["a"].as_f64().unwrap()
    };
    assert!(with_combo(&["Skill 2"]) < with_combo(&[]));
}

#[test]
fn skud_s2_expiration_and_miss_do_not_refund_or_deal_damage() {
    // The enemy starts out of reach (600 units): S2 expires without a hit.
    let mut skud = Build::new("Skud", 15);
    skud.active_combo_slots = Some(strs(&["Skill 2"]));
    let far = json!({"terrain_type": "open_gap", "label": "abstract_out_of_range", "pos_a": [0.0, 0.0], "pos_b": [600.0, 0.0]});
    let sim = duel(skud, Build::new("Toro", 15), Some(far));
    let s2 = &sim["a"]["skud_s2_stats"];
    assert!(s2["expirations"].as_i64().unwrap() >= 1 && s2["hits"] == 0 && s2["refunds"] == json!([]));
    assert!(!sim["a"]["damage_breakdown"].as_object().unwrap().contains_key("Boiling Blood (Empowered Hit)"));

    // A miss (an invulnerable target): no bonus damage and no cooldown refund.
    let (mut side, mut target) = sides("Skud", 15, &[], &["Skill 2"]);
    side.set("skud_s2_empowered_until", 5.0);
    side.set("skud_s2_bonus_raw", 800.0);
    side.set("skud_s2_skill_level", 6.0);
    side.skud_s2_skill_ref = Some(0);
    side.skills[0].ready = 10.0;
    resolve_skud_s2_basic_attack(&mut side, &mut target, 1.0, false);
    assert_eq!(side.n("skud_s2_misses"), 1.0);
    assert!(close(side.skills[0].ready, 10.0));
    assert!(!side.breakdown.contains_key("Boiling Blood (Empowered Hit)"));
}

#[test]
fn real_meta_builds_catalog_loads_if_present() {
    let path = repo().join("data/hero_meta_builds.json");
    if !path.is_file() {
        return; // optional, gitignored
    }
    let catalog = load_hero_meta_builds(&path);
    assert_eq!(catalog.len(), 130);
    let mut heroes: Vec<&String> = ENG.hero_meta.keys().collect();
    heroes.sort();
    for hero in heroes {
        let lane = if catalog.contains_key(hero) { "DS_Lane" } else { "Mid" };
        let preset = select_hero_preset(hero, lane, &catalog).unwrap_or_else(|| panic!("{hero}"));
        let (mut build, _) = preset_to_build(hero, &preset, "lv15", &ENG.items, None);
        ENG.validate(&mut build).unwrap();
    }
}

/// Arum's ultimate puts her in stasis at t=0. A Skill 1 cast during her own stasis would deal nothing and burn its
/// 99 s cooldown, so it must wait and still land.
#[test]
fn self_stasis_holds_skill_casts_and_matchup_runes_are_recommended() {
    use rov_core::combat::sim::{SimInput, simulate_duel};
    let mut arum = Build::new("Arum", 4);
    let mut toro = Build::new("Toro", 15);
    let st_a = ENG.build_stats(&mut arum).unwrap();
    let st_b = ENG.build_stats(&mut toro).unwrap();
    let mut skills_a = Vec::new();
    for mut sk in ENG.skill_damage(&st_a, &st_b, &arum, 1.0) {
        match sk.slot.as_str() {
            "Ultimate" => sk.cooldown = 99.0,
            "Skill 1" => {
                sk.cooldown = 99.0;
                sk.raw_damage = 500.0;
            }
            _ => continue,
        }
        skills_a.push(sk);
    }
    let skill1 = skills_a.iter().find(|s| s.slot == "Skill 1").unwrap().name.as_str().unwrap().to_string();
    let a = SimInput { stats: &st_a, skills: skills_a, ba: CombatEngine::basic_attack(&st_a, &st_b), procs: vec![] };
    let b = SimInput {
        stats: &st_b,
        skills: ENG.skill_damage(&st_b, &st_a, &toro, 1.0),
        ba: CombatEngine::basic_attack(&st_b, &st_a),
        procs: vec![],
    };
    let (ma, mb) = (ENG.sim_meta(&arum), ENG.sim_meta(&toro));
    let sim = simulate_duel(&ENG, a, b, (0.0, 1.0), (0.0, 1.0), &ma, &mb, None);
    assert!(sim["a"]["damage_breakdown"][&skill1].as_f64().unwrap_or(0.0) > 0.0, "{}", sim["a"]["damage_breakdown"]);

    let rec = ENG.recommend_matchup_runes("Florentino", "Omen", "DS_Lane", 1).unwrap();
    let preset = &rec["recommended_preset"];
    assert!(!preset["name"].as_str().unwrap().is_empty());
    assert!(!preset["runes"].as_object().unwrap().is_empty());
}

/// A reversed wall is normalized, and a dash ending a hair past its edge resolves without a panic.
#[test]
fn reversed_wall_and_edge_dash_resolve() {
    let wall = WallSegment::new(5.0, -2.0, 3.0, 2.0, "rev".into());
    assert!(wall.x_min <= wall.x_max);
    let out = resolve_dash_across_walls((0.0, 0.0), (5.0, 0.0), 3.00001, 2.0, &[wall], false);
    assert!(["blocked_landing", "crossed_wall", "open_move"].contains(&out.outcome));
}

// ---- December patch (from tests/test_combat_december_patch.py) ----

const ALL_SLOTS: [&str; 4] = ["Passive", "Skill 1", "Skill 2", "Ultimate"];

/// The hero's skill rows against a bare Toro, by slot.
fn skill_rows(hero: &str, level: i64) -> std::collections::HashMap<String, rov_core::combat::skill_damage::SkillRow> {
    let mut own = Build::new(hero, level);
    let mut enemy = Build::new("Toro", level);
    let own_st = ENG.build_stats(&mut own).unwrap();
    let en_st = ENG.build_stats(&mut enemy).unwrap();
    ENG.skill_damage(&own_st, &en_st, &own, 1.0).into_iter().map(|r| (r.slot.clone(), r)).collect()
}

/// A JSON number or list of numbers as f64 (Python compares 85 and 85.0 as equal).
fn nums(v: &Value) -> Vec<f64> {
    match v {
        Value::Array(items) => items.iter().map(|x| x.as_f64().unwrap()).collect(),
        other => vec![other.as_f64().unwrap()],
    }
}

/// One basic attack's post-hit effects at time `t`.
fn attack(me: &mut Side, opp: &mut Side, t: f64) {
    handle_post_hit_effects(me, opp, t, false, true, None, 1, None);
}

#[test]
fn december_patch_skill_scaling() {
    let nakroth = skill_rows("Nakroth", 15);
    assert_eq!(nums(&nakroth["Ultimate"].base_damage), [200.0, 250.0, 300.0]);
    assert_eq!(nums(&nakroth["Ultimate"].scaling["bonus_ad_pct"]), [85.0]);
    let skud = skill_rows("Skud", 15);
    assert_eq!(nums(&skud["Skill 2"].base_damage), [210.0, 252.0, 294.0, 336.0, 378.0, 420.0]);
    assert_eq!(nums(&skud["Skill 2"].scaling["own_hp_pct"]), [7.5]);
    let baldum = skill_rows("Baldum", 15);
    assert_eq!(baldum["Skill 2"].hits, 6);
    assert_eq!(nums(&baldum["Skill 2"].base_damage).last(), Some(&120.0));
    assert_eq!(nums(&baldum["Skill 2"].scaling["bonus_armor_pct"]), [15.0]);
    let mganga = skill_rows("Mganga", 15);
    assert_eq!(mganga["Passive"].components["base"], 56.0);
    assert_eq!(nums(&mganga["Passive"].scaling["ap_pct"]), [5.0]);
}

#[test]
fn zanis_ultimate_bonus_is_applied_to_attacks() {
    assert!(!skill_rows("Zanis", 15)["Ultimate"].components.contains_key("target_hp"));
    let (mut zanis, mut enemy) = sides("Zanis", 15, &[], &ALL_SLOTS);
    let ult = slot(&zanis, "Ultimate");
    apply_hero_skill_effect(&ENG, &mut zanis, &mut enemy, ult, 0.0, true);
    attack(&mut zanis, &mut enemy, 1.0);
    let bonus = zanis.breakdown["Dragon's Wrath (On Hit)"];
    assert!(close(bonus, enemy.max_hp * 0.025), "{bonus}");
    attack(&mut zanis, &mut enemy, 5.0);
    assert_eq!(zanis.breakdown["Dragon's Wrath (On Hit)"], bonus, "the bonus lasts only its window");
}

#[test]
fn lu_bu_heal_scales_with_ultimate_rank() {
    let rows = skill_rows("Lu Bu", 15);
    assert_eq!((rows["Skill 1"].base_cooldown, rows["Ultimate"].base_cooldown), (8.0, 30.0));
    let (mut lu_bu, mut enemy) = sides("Lu Bu", 15, &[], &ALL_SLOTS);
    let ult = slot(&lu_bu, "Ultimate");
    apply_hero_skill_effect(&ENG, &mut lu_bu, &mut enemy, ult, 0.0, true);
    lu_bu.hp = 0.5 * lu_bu.max_hp;
    let before = lu_bu.hp;
    let ad = lu_bu.raw["attack_damage"] + lu_bu.n("hero_temp_ad");
    attack(&mut lu_bu, &mut enemy, 1.0);
    assert!(close(lu_bu.hp - before, 300.0 + 0.45 * ad), "{}", lu_bu.hp - before);
}

#[test]
fn butterfly_skill_two_empowers_three_attacks() {
    assert_eq!(nums(&skill_rows("Butterfly", 15)["Ultimate"].base_damage), [320.0, 480.0, 640.0]);
    let (mut butterfly, mut enemy) = sides("Butterfly", 15, &[], &ALL_SLOTS);
    let s2 = slot(&butterfly, "Skill 2");
    apply_hero_skill_effect(&ENG, &mut butterfly, &mut enemy, s2, 0.0, true);
    for t in [1.0, 2.0, 3.0, 4.0] {
        attack(&mut butterfly, &mut enemy, t);
    }
    let raw = (30.0 + 0.15 * butterfly.raw["attack_damage"]) * butterfly.raw["critical_damage"] / 100.0;
    let expected = 3.0 * calc_live_damage(&butterfly, &enemy, raw, "magic", 4.0);
    let got = butterfly.breakdown["Sword Propel (Enhanced Attack)"];
    assert!(close(got, expected), "{got} != {expected}");
}

#[test]
fn yan_armor_pierce_unlocks_at_ultimate_rank_three() {
    for (level, pierce) in [(4, 0.0), (8, 0.0), (15, 30.0)] {
        assert_eq!(nums(&skill_rows("Yan", level)["Skill 1"].base_damage)[0], 275.0);
        let (mut yan, mut enemy) = sides("Yan", level, &[], &ALL_SLOTS);
        let ult = slot(&yan, "Ultimate");
        apply_hero_skill_effect(&ENG, &mut yan, &mut enemy, ult, 0.0, true);
        assert_eq!(yan.n("yan_armor_pierce_pct"), pierce, "level {level}");
    }
}

// ---- Simulator internals (from the old tests/test_combat_calculator.py) ----

/// Python's `ACTIVE_SLOTS`.
const ACTIVE_SLOTS: [&str; 10] = [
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
];

/// An item holder against a bare Toro, each knowing the other's items.
fn holder(hero: &str, item: &str) -> (Side, Side) {
    let (mut own, mut toro) = sides(hero, 15, &[item], &[]);
    own.opp_items = toro.items.clone();
    toro.opp_items = own.items.clone();
    (own, toro)
}

#[test]
fn death_sickle_arctic_orb_and_blade_of_eternity() {
    let t = 1.0;
    // Death Sickle: invulnerable without stasis, so the holder can still attack.
    let (mut ds, mut target) = holder("Hayate", "Death Sickle");
    target.hp = 5000.0;
    ds.hp = 100.0;
    assert!(emit_damage(&mut target, &mut ds, "Skill 1", 5000.0, "physical", t, Hit::SKILL));
    assert!(close(ds.hp, 1.0), "{}", ds.hp);
    assert!(ds.n("invuln_until") > t);
    assert!(ds.n("stasis_until") <= t);
    assert!(emit_damage(&mut ds, &mut target, "Basic Attack", 300.0, "physical", t + 0.2, Hit::ATTACK));

    // Arctic Orb: stasis blocks hits both ways.
    let (mut ao, mut ao_target) = holder("Tulen", "Arctic Orb");
    ao.hp = ao.max_hp * 0.20;
    assert!(emit_damage(&mut ao_target, &mut ao, "Basic Attack", 50.0, "physical", t, Hit::ATTACK));
    assert!(ao.n("stasis_until") > t);
    assert!(!emit_damage(&mut ao, &mut ao_target, "Skill 1", 500.0, "magic", t + 0.5, Hit::SKILL));
    let dealt_before = ao_target.dealt;
    assert!(!emit_damage(&mut ao_target, &mut ao, "Basic Attack", 500.0, "physical", t + 0.5, Hit::ATTACK));
    assert_eq!(ao_target.dealt, dealt_before);

    // Blade of Eternity: a pending revive blocks damage both ways.
    let (mut boe, mut boe_target) = holder("Valhein", "Blade of Eternity");
    boe.hp = 50.0;
    assert!(emit_damage(&mut boe_target, &mut boe, "Basic Attack", 5000.0, "physical", t, Hit::ATTACK));
    assert!(boe.o("revive_pending_until").is_some());
    assert!(!emit_damage(&mut boe, &mut boe_target, "Basic Attack", 500.0, "physical", t + 0.5, Hit::ATTACK));
    assert!(!emit_damage(&mut boe_target, &mut boe, "Skill 1", 500.0, "magic", t + 0.5, Hit::SKILL));
}

#[test]
fn hero_passives_in_the_simulator() {
    // Thane Royal Power below 30% HP: 40% damage reduction for 4 s and a heal over time.
    let (mut thane, mut maloch) = sides_vs("Thane", "Maloch", 15, &[], &ACTIVE_SLOTS);
    thane.hp = 0.25 * thane.max_hp;
    take_damage(&mut thane, &mut maloch, 100.0, "physical", 1.0, false, false);
    assert!(close(thane.n("hero_dr_pct"), 40.0));
    assert!(close(thane.n("hero_dr_until"), 5.0));
    assert!(!thane.hots.is_empty());

    // Zephys takes less damage when wounded.
    let (mut zephys, maloch) = sides_vs("Zephys", "Maloch", 15, &[], &ACTIVE_SLOTS);
    let full = calc_live_damage(&maloch, &zephys, 1000.0, "physical", 1.0);
    zephys.hp = 0.10 * zephys.max_hp;
    let low = calc_live_damage(&maloch, &zephys, 1000.0, "physical", 1.0);
    assert!(low < full * 0.72, "{low} vs {full}");

    // Dirak Arcane Body spends mana (1.5 damage per mana) to survive lethal overflow.
    let (mut dirak, mut maloch) = sides_vs("Dirak", "Maloch", 15, &[], &ACTIVE_SLOTS);
    let start_mana = dirak.n("dirak_mana");
    assert!(start_mana > 500.0);
    dirak.hp = 100.0;
    take_damage(&mut dirak, &mut maloch, 400.0, "true", 1.0, false, false);
    assert!(close(dirak.hp, 1.0), "{}", dirak.hp);
    assert!(close(dirak.n("dirak_mana"), start_mana - 200.0));

    // Thorne's Skill 1 is not an active nuke in the simulator.
    let (thorne, _) = sides_vs("Thorne", "Maloch", 15, &[], &ACTIVE_SLOTS);
    assert!(thorne.skills.iter().all(|s| s.row.slot != "Skill 1"));
    assert_eq!(thorne.n("thorne_s1_level"), 6.0);

    // Mina's passive stacks on hits, not on item or enchantment procs.
    let (mut mina, mut maloch) = sides_vs("Mina", "Maloch", 15, &[], &[]);
    take_damage(&mut mina, &mut maloch, 50.0, "magic", 1.0, false, true);
    assert_eq!(mina.n("mina_stacks"), 0.0);
    take_damage(&mut mina, &mut maloch, 50.0, "physical", 1.1, false, false);
    assert_eq!(mina.n("mina_stacks"), 1.0);

    // Elsu's Skill 2 uses ammo: 3 charges, starting with 2.
    let (elsu, _) =
        sides_vs("Elsu", "Maloch", 15, &["War Boots", "Claves Sancti"], &["Skill 1", "Skill 2", "Ultimate"]);
    let snipe = &elsu.skills[slot(&elsu, "Skill 2")];
    assert_eq!((snipe.max_charges, snipe.charges), (3, Some(2)));
}

#[test]
fn hero_skill_effect_table() {
    assert!(ENG.skill_effects.len() >= 120);
    let effect = |hero: &str, slot: &str| ENG.skill_effect(hero, slot).unwrap();
    // No double ultimate multiplier on Murad or Natalya.
    assert!(!effect("Murad", "Ultimate").contains_key("sim_mult"));
    assert!(!effect("Natalya", "Ultimate").contains_key("sim_mult"));
    assert!(close(effect("Alice", "Skill 2")["shield_ap"].as_f64().unwrap(), 0.95));
    assert!(effect("Amily", "Skill 1").contains_key("heal_max_hp_per_100_bad"));
}
