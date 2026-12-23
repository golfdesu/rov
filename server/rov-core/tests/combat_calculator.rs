//! Combat engine behaviour through its public calls: stats, pierce and item rules, arcana and enchantment
//! validation, skill damage, procs, burst, duels and rune presets.
//! Simulator internals are in combat_rules.rs; whole-duel numbers are in combat_parity.rs.

use std::sync::LazyLock;

use rov_core::combat::data::{CDR_CAP, auto_skill_levels, mitigation_multiplier, normalize_ratio};
use rov_core::combat::{Build, CombatEngine};
use serde_json::{Map, Value, json};

fn repo() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

static ENG: LazyLock<CombatEngine> = LazyLock::new(|| CombatEngine::load(&repo()).unwrap());

// ---- helpers: the JSON shapes `/combat/stats` and `/combat/duel` return

/// A build from its `/combat/stats` JSON (`{"hero": ..}` plus any field; level defaults to 12).
fn b(v: Value) -> Build {
    serde_json::from_value(v).unwrap()
}

fn lv(hero: &str, level: i64) -> Build {
    b(json!({"hero": hero, "level": level}))
}

fn try_stats(build: &mut Build) -> Result<Value, String> {
    ENG.build_stats(build).map(|s| serde_json::to_value(s).unwrap()).map_err(|e| e.to_string())
}

fn stats(build: &mut Build) -> Value {
    try_stats(build).unwrap()
}

fn stat(build: &mut Build, key: &str) -> f64 {
    num(&stats(build)["stats"][key])
}

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("not a number: {v}"))
}

fn rows_at(build: &mut Build, target: &mut Build, target_hp_ratio: f64) -> Vec<Value> {
    let (atk, tgt) = (ENG.build_stats(build).unwrap(), ENG.build_stats(target).unwrap());
    ENG.skill_damage(&atk, &tgt, build, target_hp_ratio).iter().map(|r| serde_json::to_value(r).unwrap()).collect()
}

fn rows(build: &mut Build, target: &mut Build) -> Vec<Value> {
    rows_at(build, target, 1.0)
}

fn by_slot(rows: Vec<Value>) -> Map<String, Value> {
    rows.into_iter().map(|r| (r["slot"].as_str().unwrap().to_string(), r)).collect()
}

fn burst(build: &mut Build, target: &mut Build) -> f64 {
    let tgt = ENG.build_stats(target).unwrap();
    ENG.burst(build, &tgt).unwrap().value
}

fn procs(build: &mut Build, target: &mut Build, with_skills: bool) -> Vec<Value> {
    let (atk, tgt) = (ENG.build_stats(build).unwrap(), ENG.build_stats(target).unwrap());
    let skills = if with_skills { ENG.skill_damage(&atk, &tgt, build, 1.0) } else { vec![] };
    ENG.procs(&atk, build, &tgt, &skills).iter().map(|p| p.to_json(&build.hero)).collect()
}

fn duel(mut a: Build, mut b: Build) -> Value {
    ENG.duel(&mut a, &mut b, true, None).unwrap()
}

fn runes(my: &str, enemy: &str, lane: &str, level: i64) -> Result<Value, String> {
    ENG.recommend_matchup_runes(my, enemy, lane, level).map_err(|e| e.to_string())
}

fn breakdown(res: &Value, side: &str) -> Map<String, Value> {
    res["simulation"][side]["damage_breakdown"].as_object().unwrap().clone()
}

fn dealt(res: &Value, side: &str, name: &str) -> f64 {
    breakdown(res, side).get(name).and_then(Value::as_f64).unwrap_or(0.0)
}

fn strs(v: &Value) -> Vec<&str> {
    v.as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect()
}

/// pytest.approx: relative 1e-6 by default, or the given tolerances.
fn approx(a: f64, b: f64) -> bool {
    within(a, b, 1e-6, 1e-12)
}

fn within(a: f64, b: f64, rel: f64, abs: f64) -> bool {
    (a - b).abs() <= (rel * b.abs()).max(abs)
}

macro_rules! assert_approx {
    ($a:expr, $b:expr) => {{
        let (a, b) = ($a, $b);
        assert!(approx(a, b), "{a} != approx {b}");
    }};
    ($a:expr, $b:expr, rel = $rel:expr) => {{
        let (a, b) = ($a, $b);
        assert!(within(a, b, $rel, 1e-12), "{a} != {b} (rel {})", $rel);
    }};
    ($a:expr, $b:expr, abs = $abs:expr) => {{
        let (a, b) = ($a, $b);
        assert!(within(a, b, 1e-6, $abs), "{a} != {b} (abs {})", $abs);
    }};
}

fn err_contains(res: Result<Value, String>, needle: &str) {
    match res {
        Err(e) => assert!(e.contains(needle), "error {e:?} lacks {needle:?}"),
        Ok(v) => panic!("expected an error with {needle:?}, got {v}"),
    }
}

fn level_row(hero: &str, level: &str) -> Value {
    ENG.level_stats[hero]["levels"][level].clone()
}

fn item_stat(item: &str, key: &str) -> f64 {
    num(&ENG.items[item]["stats"][key])
}

fn toro15() -> Build {
    lv("Toro", 15)
}

// ---- tests

#[test]
fn test_mitigation_formula() {
    assert_eq!(mitigation_multiplier(0.0, 0.0, 0.0), 1.0);
    assert_approx!(mitigation_multiplier(600.0, 0.0, 0.0), 0.5);
    // Flat pierce first, then percent: (400 - 100) * (1 - 0.5) = 150 -> 600 / 750
    assert_approx!(mitigation_multiplier(400.0, 100.0, 50.0), 0.8);
    // Pierce cannot push defense below zero
    assert_eq!(mitigation_multiplier(100.0, 500.0, 0.0), 1.0);
}

#[test]
fn test_normalize_ratio() {
    assert_approx!(normalize_ratio(1.45), 145.0);
    assert_eq!(normalize_ratio(80.0), 80.0);
}

#[test]
fn test_auto_skill_levels() {
    let lv1 = auto_skill_levels(1);
    assert_eq!((lv1["Skill 1"], lv1["Skill 2"], lv1["Ultimate"]), (1, 0, 0));
    let lv15 = auto_skill_levels(15);
    assert_eq!((lv15["Skill 1"], lv15["Skill 2"], lv15["Ultimate"]), (6, 6, 3));
}

#[test]
fn test_level_stats_only() {
    let res = stats(&mut lv("Valhein", 1));
    let lv1 = level_row("Valhein", "1");
    assert_eq!(res["stats"]["max_hp"].as_f64(), lv1["hp"].as_f64());
    assert_eq!(res["stats"]["armor"].as_f64(), lv1["armor"].as_f64());
    assert_eq!(num(&res["stats"]["bonus_attack_damage"]), 0.0);
}

#[test]
fn test_items_and_pierce() {
    let res = stats(&mut b(json!({"hero": "Valhein", "level": 15, "items": ["Fenrir's Tooth", "Muramasa"]})));
    let lv15 = level_row("Valhein", "15");
    let expected = num(&lv15["attack_damage"])
        + item_stat("Fenrir's Tooth", "attack_damage")
        + item_stat("Muramasa", "attack_damage");
    assert_approx!(num(&res["stats"]["attack_damage"]), expected);
    assert_eq!(num(&res["stats"]["armor_pierce_pct"]), 40.0);
}

#[test]
fn test_unique_passive_does_not_stack() {
    let nuul = b(json!({"hero": "Krixi", "level": 15, "items": ["Staff of Nuul", "Staff of Nuul"]}));
    assert_eq!(stat(&mut nuul.clone(), "magic_pierce_pct"), 40.0);
    let spears = b(json!({"hero": "Valhein", "level": 15, "items": ["Broken Spears", "Broken Spears"]}));
    assert_eq!(stat(&mut spears.clone(), "armor_pierce_flat"), 180.0);
    let mura = b(json!({"hero": "Valhein", "level": 15, "items": ["Muramasa", "Muramasa"]}));
    assert_eq!(stat(&mut mura.clone(), "armor_pierce_pct"), 40.0);
}

#[test]
fn test_percent_pierce_not_counted_as_flat() {
    let mut build = b(json!({"hero": "Valhein", "level": 15, "items": ["Muramasa"]}));
    assert_eq!(stat(&mut build, "armor_pierce_flat"), 0.0);
}

#[test]
fn test_item_pierce_text_variants() {
    let item =
        |hero: &str, name: &str, key: &str| stat(&mut b(json!({"hero": hero, "level": 15, "items": [name]})), key);
    // Valhein is ranged: Chaos Bow 10% and The Morning Star 20% are doubled
    assert_eq!(item("Valhein", "Chaos Bow", "armor_pierce_pct"), 20.0);
    assert_eq!(item("Toro", "The Morning Star", "armor_pierce_pct"), 20.0);
    assert_eq!(item("Valhein", "Broken Spears", "armor_pierce_flat"), 180.0);
    assert_eq!(item("Valhein", "Spooky Mask", "magic_pierce_flat"), 75.0);
    // Mage Robe: 60 at Lv15 + 3% bonus HP, capped at 150
    let res = stats(&mut b(json!({"hero": "Toro", "level": 15, "items": ["Mage Robe"]})));
    let bonus_hp = num(&res["stats"]["max_hp"]) - num(&res["sources"]["level"]["max_hp"]);
    assert_approx!(num(&res["stats"]["magic_pierce_flat"]), 150f64.min(60.0 + 0.03 * bonus_hp), abs = 0.01);
}

#[test]
fn test_item_alias_resolves() {
    let res = stats(&mut b(json!({"hero": "Valhein", "level": 15, "items": ["Rankbreaker", "Spoopy Mask"]})));
    assert_eq!(num(&res["stats"]["armor_pierce_flat"]), 180.0);
    assert_eq!(num(&res["stats"]["magic_pierce_flat"]), 75.0);

    // Shorthand and colloquial aliases
    let mut short =
        b(json!({"hero": "Valhein", "level": 15, "items": ["Fafnir", "Troy's Medallion", "Hyoga", "Gaia"]}));
    let res_short = stats(&mut short);
    assert_eq!(short.items, ["Fafnir's Talon", "Medallion of Troy", "Frost Hammer", "Gaia's Standard"]);
    assert!(num(&res_short["stats"]["magic_defense"]) > 400.0);
}

#[test]
fn test_alternate_form_skills_use_ingame_slot_level() {
    let mut build = lv("Yena", 15);
    let rows = by_slot(rows(&mut build.clone(), &mut build.clone()));
    ENG.build_stats(&mut build).unwrap();
    let levels = ENG.skill_levels_for(&build);
    assert!(levels["Skill 3"] == levels["Skill 1"] && levels["Skill 1"] == 6);
    assert!(levels["Skill 4"] == levels["Skill 2"] && levels["Skill 2"] == 6);
    assert!(levels["Skill 5"] == levels["Ultimate"] && levels["Ultimate"] == 3);
    assert_eq!(rows["Skill 3"]["skill_level"], json!(levels["Skill 1"]));
    assert_eq!(rows["Skill 4"]["skill_level"], json!(levels["Skill 2"]));
    assert_eq!(rows["Skill 5"]["skill_level"], json!(levels["Ultimate"]));
    assert_eq!(rows["Skill 4"]["hits"], json!(4));
    assert_eq!(rows["Passive 2"]["skill_level"], json!(1));
}

#[test]
fn test_active_combo_slots_filters_burst_and_duel() {
    let combo = |slots: Value| b(json!({"hero": "Yena", "level": 15, "active_combo_slots": slots}));
    // Default Yena burst counts all 5 active skills across both forms
    let all_burst = burst(&mut lv("Yena", 15), &mut toro15());
    // Dual-blade form only: Skill 1, Skill 2, Ultimate
    let dual = combo(json!(["Skill 1", "Skill 2", "Ultimate"]));
    let dual_burst = burst(&mut dual.clone(), &mut toro15());
    assert!(0.0 < dual_burst && dual_burst < all_burst);
    // Combined-blade form only: Skill 3, Skill 4, Skill 5
    let combined_burst = burst(&mut combo(json!(["Skill 3", "Skill 4", "Skill 5"])), &mut toro15());
    assert!(0.0 < combined_burst && combined_burst < all_burst);
    // Combined + Dual equals total burst
    assert_approx!(dual_burst + combined_burst, all_burst);
    // Duel result reflects active combo slots
    let res = duel(dual, toro15());
    assert_approx!(num(&res["a"]["burst_combo"]), dual_burst);
    assert_eq!(res["a"]["active_combo_slots"], json!(["Skill 1", "Skill 2", "Ultimate"]));
}

#[test]
fn test_cdr_cap() {
    let cdr_items: Vec<&String> = ENG
        .items
        .iter()
        .filter(|(_, i)| i["stats"].get("cooldown_reduction").and_then(Value::as_f64).unwrap_or(0.0) >= 10.0)
        .map(|(n, _)| n)
        .take(6)
        .collect();
    let res = stats(&mut b(json!({"hero": "Valhein", "level": 15, "items": cdr_items, "arcana": {"Hex": 10}})));
    assert!(num(&res["stats"]["cooldown_reduction"]) <= CDR_CAP);
    assert!(num(&res["stats"]["cooldown_reduction_uncapped"]) > CDR_CAP);
}

#[test]
fn test_arcana_tier3_and_slot_limit() {
    let res = stats(&mut b(json!({"hero": "Valhein", "level": 1, "arcana": {"Excalibur": 10}})));
    assert_approx!(num(&res["sources"]["arcana"]["attack_damage"]), 32.0);
    err_contains(try_stats(&mut b(json!({"hero": "Valhein", "arcana": {"Excalibur": 6, "Sage": 5}}))), "exceeds");
}

#[test]
fn test_enchantment_rules() {
    let res = stats(&mut b(json!({
        "hero": "Valhein", "level": 15,
        "primary_faction": "Veda", "primary_enchantments": ["Axe of Sacrifice", "Holy Verdict", "Sacred Protection"],
        "secondary_faction": "Lokheim", "secondary_enchantments": ["Devourer", "Deadly Claw"],
    })));
    assert_approx!(num(&res["stats"]["armor_pierce_flat"]), 60.0);
    assert_approx!(num(&res["sources"]["enchantments"]["attack_damage"]), 38.0);
    let modeled = strs(&res["enchantments_modeled"]);
    assert!(
        modeled.contains(&"Sacred Protection") && modeled.contains(&"Holy Verdict") && modeled.contains(&"Deadly Claw")
    );
    assert!(strs(&res["enchantments_unmodeled"]).contains(&"Devourer"));

    let bad = |v: Value, needle: &str| err_contains(try_stats(&mut b(v)), needle);
    bad(
        json!({"hero": "Valhein", "primary_faction": "Veda", "primary_enchantments": ["Holy Verdict"],
               "secondary_faction": "Veda", "secondary_enchantments": ["Blessing"]}),
        "must differ",
    );
    bad(
        json!({"hero": "Valhein", "secondary_faction": "Lokheim", "secondary_enchantments": ["Curse of Death"]}),
        "cannot take tier 3",
    );
    bad(
        json!({"hero": "Valhein", "primary_faction": "Veda", "primary_enchantments": ["Axe of Sacrifice", "Sacred Bead"]}),
        "Only one tier 1",
    );

    // Dual-faction secondary Tier 1 (e.g. Veda Tier 1 + Afata Tier 1 when primary is Lokheim)
    let dual = stats(&mut b(json!({
        "hero": "Valhein", "level": 15,
        "primary_faction": "Lokheim", "primary_enchantments": ["Devourer", "Deadly Claw", "Desperate Duel"],
        "secondary_enchantments": ["Axe of Sacrifice", "River Treader"],
    })));
    assert!(strs(&dual["enchantments_modeled"]).contains(&"Axe of Sacrifice"));
    assert!(strs(&dual["enchantments_unmodeled"]).contains(&"River Treader"));

    // Reject dual factions when one of them is tier 2
    bad(
        json!({"hero": "Valhein", "primary_faction": "Lokheim", "secondary_enchantments": ["Axe of Sacrifice", "Regrowth"]}),
        "both must be tier 1",
    );
    // Reject same secondary faction with two tier 1s
    bad(
        json!({"hero": "Valhein", "primary_faction": "Lokheim", "secondary_enchantments": ["Axe of Sacrifice", "Mana Refill"]}),
        "Only one tier 1",
    );
}

#[test]
fn test_skill_damage_mitigation() {
    let mut atk = b(json!({"hero": "Valhein", "level": 15, "items": ["Fenrir's Tooth"]}));
    let mut tgt = b(json!({"hero": "Toro", "level": 15, "items": ["Mail of Pain"]}));
    let (atk_stats, tgt_stats) = (stats(&mut atk.clone()), stats(&mut tgt.clone()));
    let rows = by_slot(rows(&mut atk, &mut tgt));
    let s1 = &rows["Skill 1"];
    let expected_mult = 600.0 / (600.0 + num(&tgt_stats["stats"]["armor"]));
    assert_approx!(num(&s1["mitigation_multiplier"]), expected_mult, abs = 1e-4);
    assert_approx!(num(&s1["final_damage"]), num(&s1["raw_damage"]) * expected_mult, rel = 1e-3);
    // Bloody Hunt Lv6: 600 + 145% AD
    assert_approx!(num(&s1["raw_damage"]), 600.0 + 1.45 * num(&atk_stats["stats"]["attack_damage"]), rel = 1e-3);
}

#[test]
fn test_true_damage_ignores_defense() {
    let mut tgt = b(json!({"hero": "Toro", "level": 15, "items": ["Mail of Pain"]}));
    let true_rows: Vec<Value> =
        rows(&mut lv("Florentino", 15), &mut tgt).into_iter().filter(|r| r["damage_type"] == "true").collect();
    assert!(!true_rows.is_empty() && true_rows.iter().all(|r| num(&r["mitigation_multiplier"]) == 1.0));
}

#[test]
fn test_duel_outcome() {
    let strong = b(
        json!({"hero": "Valhein", "level": 15, "items": ["Fenrir's Tooth", "Muramasa"], "arcana": {"Excalibur": 10}}),
    );
    let res = duel(strong, lv("Valhein", 1));
    assert_eq!(res["simulation"]["winner"], "a");
    assert!(num(&res["simulation"]["time_to_kill"]) > 0.0);
    assert!(num(&res["a"]["effective_hp_physical"]) > num(&res["a"]["build"]["stats"]["max_hp"]));
    assert_eq!(res["a"]["level_sweep"].as_array().unwrap().len(), 15);
}

#[test]
fn test_legacy_hero_alias_resolution() {
    for (legacy, canonical) in [("Arthur", "Mortos"), ("Brunhilda", "Celica"), ("Richter", "Riktor")] {
        assert_eq!(stats(&mut lv(legacy, 15))["hero"], canonical);
    }
}

#[test]
fn test_enchantment_procs() {
    let mut atk =
        b(json!({"hero": "Valhein", "level": 15, "primary_faction": "Veda", "primary_enchantments": ["Holy Thunder"]}));
    let procs = procs(&mut atk, &mut toro15(), false);
    assert_eq!(procs.len(), 1);
    assert_eq!(procs[0]["name"], "Holy Thunder");
    assert!(num(&procs[0]["damage"]) > 0.0);
}

#[test]
fn test_skill_charging_interpolation() {
    let s3 = |charge: f64| {
        let mut build = b(json!({"hero": "Yena", "level": 15, "skill_charges": {"Skill 3": charge}}));
        by_slot(rows(&mut build, &mut toro15()))["Skill 3"].clone()
    };
    let (dmg_min, dmg_mid, dmg_max) = (s3(0.0), s3(0.5), s3(1.0));
    assert_eq!(dmg_min["has_charge"], json!(true));
    assert_eq!(num(&dmg_min["charge_ratio"]), 0.0);
    assert_eq!(num(&dmg_mid["charge_ratio"]), 0.5);
    assert_eq!(num(&dmg_max["charge_ratio"]), 1.0);
    let (lo, mid, hi) = (num(&dmg_min["final_damage"]), num(&dmg_mid["final_damage"]), num(&dmg_max["final_damage"]));
    assert!(lo < mid && mid < hi);
    // Check linear midpoint
    assert!((mid - (lo + hi) / 2.0).abs() <= 1.0);
}

#[test]
fn test_hero_stack_passive_proc() {
    let procs = procs(&mut lv("Yena", 15), &mut toro15(), true);
    let passive = procs.iter().find(|p| p["name"].as_str().unwrap().contains("Lunar Phase")).expect("Lunar Phase proc");
    assert_eq!(passive["hits_needed"], json!(5));
    assert!(num(&passive["damage"]) > 0.0);
    // In a full duel, Yena should accumulate hits and proc her passive
    assert!(dealt(&duel(lv("Yena", 15), toro15()), "a", "Lunar Phase (Passive)") > 0.0);
}

#[test]
fn test_burst_with_passive() {
    let combo = |slots: Value| b(json!({"hero": "Yena", "level": 15, "active_combo_slots": slots}));
    let no_passive = combo(json!(["Skill 1", "Skill 2", "Ultimate"]));
    let burst_no = burst(&mut no_passive.clone(), &mut lv("Yena", 15));
    let burst_pass = burst(&mut combo(json!(["Skill 1", "Skill 2", "Ultimate", "Passive"])), &mut lv("Yena", 15));
    assert!(burst_pass > burst_no);
    // Check difference is exactly the passive damage
    let passive = num(&by_slot(rows(&mut no_passive.clone(), &mut lv("Yena", 15)))["Passive"]["final_damage"]);
    assert!(((burst_pass - burst_no) - passive).abs() < 0.01);
}

#[test]
fn test_liliana_and_edras_alternate_form_levels() {
    let lil = by_slot(rows(&mut lv("Liliana", 15), &mut lv("Liliana", 15)));
    assert_eq!(lil["Skill 3"]["skill_level"], json!(3));
    assert_eq!(lil["Skill 4"]["skill_level"], json!(6));
    assert_eq!(lil["Skill 5"]["skill_level"], json!(6));
    assert_approx!(num(&lil["Skill 4"]["raw_damage"]), 450.0);
    assert_approx!(num(&lil["Skill 5"]["raw_damage"]), 700.0);

    let edras = by_slot(rows(&mut lv("Edras", 15), &mut lv("Edras", 15)));
    assert_eq!(edras["Skill 2 (Berserker Mode)"]["skill_level"], json!(6));
    assert!(num(&edras["Skill 2 (Berserker Mode)"]["final_damage"]) > 0.0);
    assert_eq!(edras["Ultimate (Berserker Mode)"]["skill_level"], json!(3));
    assert!(num(&edras["Ultimate (Berserker Mode)"]["final_damage"]) > 0.0);
    assert_eq!(edras["Skill 1"]["has_charge"], json!(true));
    assert_eq!(edras["Ultimate"]["has_charge"], json!(true));
}

#[test]
fn test_small_pct_and_extended_scalings() {
    let self_rows = |v: Value| {
        let build = b(v);
        (stats(&mut build.clone()), by_slot(rows(&mut build.clone(), &mut build.clone())))
    };
    let (s_nat, nat) = self_rows(json!({"hero": "Natalya", "level": 15, "items": ["Rhea's Blessing"]}));
    let ap = num(&s_nat["stats"]["ability_power"]);
    assert_approx!(num(&nat["Passive"]["raw_damage"]), 11.0 + 0.02 * ap, abs = 0.2);

    let (s_ata, ata) = self_rows(json!({"hero": "Ata", "level": 15}));
    assert_approx!(num(&ata["Skill 1"]["components"]["own_hp"]), 0.10 * num(&s_ata["stats"]["max_hp"]), abs = 0.2);

    let (_, bal) = self_rows(json!({"hero": "Baldum", "level": 15, "items": ["Mail of Pain"]}));
    assert_approx!(num(&bal["Skill 1"]["components"]["armor"]), 0.30 * 300.0, abs = 0.2);

    let (_, rourke) = self_rows(json!({"hero": "Rourke", "level": 15}));
    assert_eq!(rourke["Ultimate"]["warnings"], json!([]));
}

#[test]
fn test_procs_include_defender_damage_taken_pct() {
    let mut atk =
        b(json!({"hero": "Valhein", "level": 15, "primary_faction": "Veda", "primary_enchantments": ["Holy Thunder"]}));
    let mut axe = b(
        json!({"hero": "Toro", "level": 15, "primary_faction": "Veda", "primary_enchantments": ["Axe of Sacrifice"]}),
    );
    let p_norm = num(&procs(&mut atk.clone(), &mut toro15(), false)[0]["damage"]);
    let p_axe = num(&procs(&mut atk, &mut axe, false)[0]["damage"]);
    assert_approx!(p_axe, p_norm * 1.01, rel = 1e-4);
}

#[test]
fn test_all_130_heroes_have_zero_skill_warnings() {
    for hero in ENG.level_stats.keys() {
        let skills = rows(&mut lv(hero, 15), &mut toro15());
        assert!(skills.len() >= 4, "{hero}");
        for sk in &skills {
            assert_eq!(sk["warnings"], json!([]), "{hero} {} has warnings: {}", sk["slot"], sk["warnings"]);
        }
    }
    // Specifically verify Tamyn's Passive does not add own_hp as physical damage
    let tamyn = by_slot(rows(&mut lv("Tamyn", 15), &mut toro15()));
    assert!(tamyn["Passive"]["components"].get("own_hp").is_none());
}

#[test]
fn test_duel_respects_active_combo_slots_for_passives() {
    // 1. Yena in Combined-Blade preset (no 'Passive' in active_combo_slots) should not proc Lunar Phase
    let yena = b(json!({"hero": "Yena", "level": 15, "active_combo_slots": ["Skill 3", "Skill 4", "Skill 5"]}));
    assert!(!breakdown(&duel(yena, toro15()), "a").contains_key("Lunar Phase (Passive)"));

    // 2. Edras in Berserker preset (with 'Passive (Berserker Mode)' in active_combo_slots) casts it in duel
    let edras = b(json!({"hero": "Edras", "level": 15,
        "active_combo_slots": ["Skill 2 (Berserker Mode)", "Ultimate (Berserker Mode)", "Passive (Berserker Mode)"]}));
    let res = duel(edras, toro15());
    let skills = res["a"]["skills"].as_array().unwrap();
    let name = skills.iter().find(|s| s["slot"] == "Passive (Berserker Mode)").unwrap()["name"].as_str().unwrap();
    assert!(breakdown(&res, "a").contains_key(name));
    assert!(dealt(&res, "a", name) > 0.0);
}

#[test]
fn test_arcana_aliases_resolution() {
    let mut build = b(json!({"hero": "Valhein", "level": 1, "arcana": {"Guerrilla": 5, "Spirit": 5, "Skewer": 10}}));
    let res = stats(&mut build);
    assert_eq!(build.arcana.get("Spirit"), Some(&10));
    assert_eq!(build.arcana.get("Dragon's Claw"), Some(&10));
    assert_approx!(num(&res["sources"]["arcana"]["armor_pierce_flat"]), 64.0);
    assert_approx!(num(&res["sources"]["arcana"]["movement_speed_pct"]), 10.0);
}

#[test]
fn test_claves_sancti_stats() {
    let res1 = stats(&mut b(json!({"hero": "Valhein", "level": 15, "items": ["Claves Sancti"]})));
    assert!(num(&res1["stats"]["critical_chance"]) >= 25.0);
    assert!(num(&res1["stats"]["critical_damage"]) >= 240.0); // Base 200 + 40

    // Duplicate Claves Sancti should stack AD, but NOT unique crit chance/damage passives
    let res2 = stats(&mut b(json!({"hero": "Valhein", "level": 15, "items": ["Claves Sancti", "Claves Sancti"]})));
    assert_eq!(num(&res2["stats"]["attack_damage"]), num(&res1["stats"]["attack_damage"]) + 100.0);
    assert_eq!(res2["stats"]["critical_chance"], res1["stats"]["critical_chance"]);
    assert_eq!(res2["stats"]["critical_damage"], res1["stats"]["critical_damage"]);
}

#[test]
fn test_recommend_matchup_runes_all_lanes() {
    // DSL Matchup: Omen vs Biron (flips from draw/loss to win)
    let dsl = runes("Omen", "Biron", "DS_Lane", 2).unwrap();
    assert_eq!(dsl["my_hero"], "Omen");
    assert_eq!(dsl["enemy_hero"], "Biron");
    assert!(num(&dsl["hp_advantage"]) > 0.0);
    assert_eq!(dsl["recommended_preset"]["winner"], "a");
    assert!(dsl["detailed_runes"].as_array().unwrap().len() >= 3);

    // DSL Matchup vs True Damage: Skud vs Florentino
    let flo = runes("Skud", "Florentino", "DS_Lane", 2).unwrap();
    let name = flo["recommended_preset"]["name"].as_str().unwrap();
    assert!(name.contains("Anti-True Damage") || name.contains("Bulk"));
    assert!(num(&flo["hp_advantage"]) >= 500.0);

    // ADL Matchup: Violet vs Hayate
    let adl = runes("Violet", "Hayate", "Dragon_Lane", 2).unwrap();
    assert_eq!(adl["my_hero"], "Violet");
    assert_eq!(adl["recommended_preset"]["winner"], "a");

    // MID Matchup: Tulen vs Liliana
    let mid = runes("Tulen", "Liliana", "Mid", 2).unwrap();
    assert_eq!(mid["my_hero"], "Tulen");
    assert!(mid["standard_preset"]["name"].as_str().unwrap().contains("Magic"));
}

#[test]
fn test_thai_canonical_arcana_names() {
    for name in [
        "Desolate",
        "Sword",
        "Rage",
        "Purity",
        "Authority",
        "Essence Reaver",
        "Immortal",
        "Feast",
        "Blood Magic",
        "Great Wall",
        "Herculean Power",
        "Secret Incantation",
        "Holy Light",
        "Prowess",
        "Dragon's Claw",
        "Golden Body",
    ] {
        assert!(ENG.arcana.contains_key(name), "{name}");
    }
    // Aliases resolve to canonical
    let mut build = b(json!({"hero": "Valhein", "level": 1, "arcana": {"Violate": 5, "Desolate": 5, "Hex": 10}}));
    let res = stats(&mut build);
    assert_eq!(build.arcana.get("Desolate"), Some(&10));
    assert_eq!(build.arcana.get("Purity"), Some(&10));
    assert_approx!(num(&res["sources"]["arcana"]["magic_pierce_flat"]), 24.0);
    assert_approx!(num(&res["sources"]["arcana"]["cooldown_reduction"]), 10.0);

    let mut build2 = b(
        json!({"hero": "Omen", "level": 1, "arcana": {"Reave": 5, "Essence Reaver": 5, "Mythril": 5, "Hercules": 5}}),
    );
    stats(&mut build2);
    assert_eq!(build2.arcana.get("Essence Reaver"), Some(&10));
    assert_eq!(build2.arcana.get("Authority"), Some(&5));
    assert_eq!(build2.arcana.get("Herculean Power"), Some(&5));
}

#[test]
fn test_ranged_carry_kites_melee_tank() {
    let no_kite = json!({"initial_delay": 0.0, "interval_multiplier": 1.0});
    // Ranged Carry (Hayate) kites Melee Tank (Toro) when kiting is enabled
    for level in [4, 15] {
        let sim = duel(lv("Toro", level), lv("Hayate", level))["simulation"].clone();
        assert_eq!(sim["winner"], "b");
        assert!(num(&sim["a"]["kiting"]["initial_delay"]) > 0.0);
        assert!(num(&sim["a"]["kiting"]["interval_multiplier"]) > 1.0);
        assert_eq!(sim["b"]["kiting"], no_kite);
    }
    // Disabling kiting turns off kiting penalties for both sides
    let off = |hero: &str| b(json!({"hero": hero, "level": 15, "enable_kiting": false}));
    let sim = duel(off("Toro"), off("Hayate"))["simulation"].clone();
    assert_eq!(sim["a"]["kiting"], no_kite);
    assert_eq!(sim["b"]["kiting"], no_kite);

    // Hayate multi-hit skill defaults scale automatically across 0% / 75% / 150% AS thresholds
    let low = lv("Hayate", 15);
    let mid = b(json!({"hero": "Hayate", "level": 15, "items": ["War Boots", "Blitz Blade", "Slikk's Sting"]}));
    let high = b(json!({"hero": "Hayate", "level": 15,
        "items": ["War Boots", "Fafnir's Talon", "Blitz Blade", "Claves Sancti", "Slikk's Sting", "Hyoga's Edge"],
        "arcana": {"Awake": 10, "Spirit": 10, "Dragon's Claw": 10}}));
    for (mut build, s1, ult) in [(low, 5, 10), (mid, 7, 13), (high, 9, 16)] {
        let slots = by_slot(rows(&mut build, &mut toro15()));
        assert_eq!(slots["Skill 1"]["hits"], json!(s1));
        assert_eq!(slots["Ultimate"]["hits"], json!(ult));
    }
    // Explicit skill_hits overrides remain respected
    let mut over = b(json!({"hero": "Hayate", "level": 15, "skill_hits": {"Skill 1": 3}}));
    assert_eq!(by_slot(rows(&mut over, &mut toro15()))["Skill 1"]["hits"], json!(3));
}

#[test]
fn test_phase1_verified_hero_stats() {
    let st = |hero: &str| stats(&mut lv(hero, 15))["stats"].clone();
    let wukong = st("Wukong");
    assert_approx!(num(&wukong["critical_chance"]), 22.0);
    assert_approx!(num(&wukong["critical_damage"]), 175.0);
    assert_approx!(num(&st("Quillen")["critical_damage"]), 125.0);
    for hero in ["Florentino", "Allain", "Charlotte"] {
        let s = st(hero);
        assert_eq!(num(&s["max_mana"]), 0.0);
        assert_eq!(num(&s["mana_regen_5s"]), 0.0);
    }
    assert_approx!(num(&st("Keera")["max_mana"]), 2060.0);
    assert_approx!(num(&st("Hayate")["attack_speed"]), 49.0);
    assert!(num(&st("Toro")["hp_regen_5s"]) > 0.0);
}

#[test]
fn test_phase2_item_passives_dedup_and_omni_warning() {
    // Duplicate boots warn and MS only counts once; Magic Ring CDR deduplicates
    let dup = stats(&mut b(json!({"hero": "Toro", "level": 15,
        "items": ["Hermes' Select", "Hermes' Select", "Magic Ring", "Magic Ring"]})));
    assert!(strs(&dup["item_warnings"]).iter().any(|w| w.contains("รองเท้า")));
    assert_approx!(num(&dup["sources"]["items"]["cooldown_reduction"]), 5.0);

    // Sonic Boots physical damage reduction (-10%)
    let sonic =
        stat(&mut b(json!({"hero": "Toro", "level": 15, "items": ["Sonic Boots"]})), "physical_damage_taken_pct");
    assert_approx!(sonic, -10.0);

    // AP scaling items: Holy of Holies, Hecate's Diadem, Frostguard, Mage Robe, Rhea's Blessing
    let ap = stats(&mut b(json!({"hero": "Tulen", "level": 15, "items": [
        "Orb of the Magi", "Hecate's Diadem", "Holy of Holies", "Frostguard", "Mage Robe", "Rhea's Blessing"]})));
    assert!(num(&ap["stats"]["ability_power"]) > 1200.0);
    assert_approx!(num(&ap["stats"]["magic_life_steal"]), 25.0);
    assert!(num(&ap["sources"]["items"]["cooldown_reduction"]) >= 12.5);
    assert!(num(&ap["stats"]["damage_dealt_pct"]) > 5.0);
    assert!(num(&ap["sources"]["items"]["armor"]) >= 200.0);

    // Omni Arms reports unverified Five Forces AD bonus honestly
    let omni = stats(&mut b(json!({"hero": "Violet", "level": 15, "items": ["Omni Arms"]})));
    assert!(strs(&omni["item_warnings"]).iter().any(|w| w.contains("Omni Arms")));
}

#[test]
fn test_phase2_duel_passives_actives_and_enchantments() {
    // Medallion of Troy + Blade of Eternity + Rock Shield vs high AD attacker; enable_actives=False toggles Rock Shield/Mail of Pain active
    let defender = |actives: bool| {
        b(json!({"hero": "Toro", "level": 15,
            "items": ["Medallion of Troy", "Mail of Pain", "Rock Shield", "Blade of Eternity", "Shield of the Lost"],
            "primary_faction": "Veda", "primary_enchantments": ["Sacred Bead", "Holy Verdict", "Sacred Protection"],
            "secondary_faction": "Afata", "secondary_enchantments": ["River Treader", "Vital Aid"],
            "enable_actives": actives}))
    };
    let attacker = b(json!({"hero": "Allain", "level": 15,
        "items": ["Fafnir's Talon", "Blitz Blade", "Death Sickle", "Fenrir's Tooth"],
        "primary_faction": "Lokheim", "primary_enchantments": ["Shadow Blade", "Deadly Claw", "Desperate Duel"],
        "secondary_faction": "Afata", "secondary_enchantments": ["River Treader", "Vital Aid"]}));

    let st_def = stats(&mut defender(true));
    for name in ["Sacred Protection", "Vital Aid"] {
        assert!(strs(&st_def["enchantments_modeled"]).contains(&name));
    }
    let res_on = duel(defender(true), attacker.clone());
    let res_off = duel(defender(false), attacker);
    assert!(breakdown(&res_on, "a").contains_key("Mail of Pain (Reflect)"));
    assert!(num(&res_on["simulation"]["a"]["damage_dealt"]) > num(&res_off["simulation"]["a"]["damage_dealt"]));
    assert!(breakdown(&res_on, "b").contains_key("Fafnir's Talon"));

    // Afata Regrowth + Nature's Rage + Lokheim Bone Cutter
    let mage = b(json!({"hero": "Krixi", "level": 15, "items": ["Apocalypse"],
        "primary_faction": "Afata", "primary_enchantments": ["River Treader", "Regrowth", "Nature's Rage"],
        "secondary_faction": "Lokheim", "secondary_enchantments": ["Bone Cutter"]}));
    let st_mage = stats(&mut mage.clone());
    assert_approx!(num(&st_mage["sources"]["enchantments"]["resistance"]), 12.5);
    assert!(strs(&st_mage["enchantments_modeled"]).contains(&"Regrowth"));
    assert!(strs(&st_mage["enchantments_modeled"]).contains(&"Nature's Rage"));
    let bd = breakdown(&duel(mage, defender(false)), "a");
    assert!(bd.contains_key("Nature's Rage Burn") || bd.contains_key("Apocalypse (Spellblade)"));

    // Nature's Rage must only shred the target's magic defense, never the caster's own magic defense.
    let caster_with_nr = b(json!({"hero": "Krixi", "level": 15, "items": ["Apocalypse"],
        "primary_faction": "Afata", "primary_enchantments": ["River Treader", "Regrowth", "Nature's Rage"]}));
    let caster_no_nr = b(json!({"hero": "Krixi", "level": 15, "items": ["Apocalypse"],
        "primary_faction": "Afata", "primary_enchantments": ["River Treader", "Regrowth"]}));
    let magic_opp = b(json!({"hero": "Liliana", "level": 15, "items": ["Boomstick", "Hecate's Diadem"]}));
    let duel_with = duel(caster_with_nr, magic_opp.clone());
    let duel_without = duel(caster_no_nr, magic_opp);
    assert!(
        num(&duel_with["simulation"]["b"]["damage_dealt"])
            <= num(&duel_without["simulation"]["b"]["damage_dealt"]) + 1e-6,
        "Nature's Rage caster must not take more magic damage from opponent than without it"
    );
}

#[test]
fn test_phase3_skills_charges_cdr_cap_and_lane_validation() {
    // Bonnie S1 has recharge_cooldown and multi-charge support
    let bonnie =
        by_slot(rows(&mut b(json!({"hero": "Bonnie", "level": 15, "items": ["Orb of the Magi"]})), &mut toro15()));
    assert!(bonnie["Skill 1"]["recharge_cooldown"].as_f64().is_some_and(|v| v > 0.0));

    // Ultimate CDR stays strictly capped at 40% even with Sacred Bead + 40% CDR items
    let mut sacred = b(json!({"hero": "Tulen", "level": 15,
        "items": ["Flashy Boots", "Boomstick", "Berith's Agony", "Hecate's Diadem"],
        "primary_faction": "Veda", "primary_enchantments": ["Sacred Bead"], "arcana": {"Purity": 10}}));
    let ult = by_slot(rows(&mut sacred, &mut toro15()))["Ultimate"].clone();
    let expected = (num(&ult["base_cooldown"]) * 0.60 * 100.0).round() / 100.0;
    assert_approx!(num(&ult["cooldown"]), expected, abs = 0.05);

    // Lane validation on recommend_matchup_runes
    err_contains(runes("Omen", "Biron", "InvalidLane", 2), "Unknown lane");
}

#[test]
fn test_soaring_aura_no_static_pierce_and_dynamic_cap() {
    let krixi = |items: Value| stat(&mut b(json!({"hero": "Krixi", "level": 15, "items": items})), "magic_pierce_flat");
    // Soaring Aura grants 10-24 flat pierce per stack dynamically (never statically at 0 stacks)
    assert_eq!(krixi(json!(["Soaring Aura"])), 0.0);
    assert_eq!(krixi(json!(["Spooky Mask"])), 75.0);
    // Static pierce comes only from Spooky Mask (no double-counting Soaring Aura stacks)
    assert_eq!(krixi(json!(["Spooky Mask", "Soaring Aura"])), 75.0);
}

#[test]
fn test_unlearned_skill_zeroes_hp_pct_scaling() {
    let lv1 =
        |hero: &str| b(json!({"hero": hero, "level": 1, "skill_levels": {"Skill 1": 1, "Skill 2": 0, "Ultimate": 0}}));
    let allain = by_slot(rows(&mut lv1("Allain"), &mut toro15()));
    assert_eq!(allain["Ultimate"]["skill_level"], json!(0));
    assert_eq!(num(&allain["Ultimate"]["target_current_hp_pct"]), 0.0);
    assert_eq!(num(&allain["Ultimate"]["target_lost_hp_pct"]), 0.0);

    let bf = by_slot(rows(&mut lv1("Butterfly"), &mut toro15()));
    assert_eq!(bf["Ultimate"]["skill_level"], json!(0));
    assert_eq!(num(&bf["Ultimate"]["target_lost_hp_pct"]), 0.0);
}

#[test]
fn test_charlotte_passive_final_hit_lost_hp_not_multiplied_by_7() {
    let st_def = stats(&mut lv("Thane", 15));
    let row_full = rows_at(&mut lv("Charlotte", 15), &mut lv("Thane", 15), 1.0)[0].clone();
    let row_half = rows_at(&mut lv("Charlotte", 15), &mut lv("Thane", 15), 0.5)[0].clone();
    assert_eq!(row_half["hits"], json!(7));
    let expected = 0.15 * num(&st_def["stats"]["max_hp"]) * 0.5;
    assert_approx!(num(&row_half["components"]["target_lost_hp"]), expected, abs = 0.2);
    assert_approx!(num(&row_half["raw_damage"]) - num(&row_full["raw_damage"]), expected, abs = 0.5);
}

#[test]
fn test_hero_passives_and_zero_dmg_skill_mechanics() {
    // 1. Omen with On-Hit build + Thirst + Untouchable (60% DR) + Ult (-20% opp dmg) beats Bijan across stages
    let omen = b(json!({"hero": "Omen", "level": 15,
        "items": ["War Boots", "Fafnir's Talon", "Blitz Blade", "Shield of the Lost", "Medallion of Troy", "Mail of Pain"],
        "arcana": {"Awake": 10, "Spirit": 10, "Dragon's Claw": 10}}));
    let bijan = b(json!({"hero": "Bijan", "level": 15,
        "items": ["Sonic Boots", "Spear of Longinus", "Frost Cape", "Medallion of Troy", "Mail of Pain", "Blade of Eternity"],
        "arcana": {"Onslaught": 10, "Assassinate": 10, "Dragon's Claw": 10}}));
    let res = duel(omen, bijan);
    assert_eq!(res["simulation"]["winner"], "a");
    assert!(breakdown(&res, "a").contains_key("Thirst (Passive True)"));
    assert!(breakdown(&res, "a").contains_key("Untouchable (Reflect)"));

    // 2. Stuart S2 Physical Immunity blocks physical damage while allowing magic damage
    let stuart = b(json!({"hero": "Stuart", "level": 15, "items": ["War Boots", "Claves Sancti"]}));
    let phys = b(json!({"hero": "Eland'orr", "level": 15, "items": ["War Boots"]}));
    let magic = b(json!({"hero": "Tulen", "level": 15, "items": ["Boomstick", "Hecate's Diadem"]}));
    assert_eq!(duel(stuart.clone(), phys)["simulation"]["winner"], "a");
    assert!(num(&duel(stuart, magic)["simulation"]["b"]["damage_dealt"]) > 0.0);

    // 3. Taara Ultimate HoT heals significantly and Max Static Shock applies anti-heal + True Damage DoT
    let taara = b(json!({"hero": "Taara", "level": 15, "items": ["Mantle of Ra", "Shield of the Lost"]}));
    let max = b(json!({"hero": "Max", "level": 15, "items": ["Sonic Boots", "Frost Cape"]}));
    assert!(breakdown(&duel(taara, max), "b").contains_key("Static Shock (Passive)"));
}

#[test]
fn test_full_130_hero_skill_mechanics_coverage() {
    // Thane Royal Power, Zephys missing-HP reduction, Dirak Arcane Body, the hero effect table and Thorne's S1
    // are in combat_rules.rs; the duels, hero tags and rune presets are checked here.
    assert_eq!(ENG.skills.len(), 130);

    // Yue > Ilumia: Borrowed Might + 2x sweet spot + poke-mage spacing beats immobile Ilumia
    let sim = duel(lv("Yue", 15), lv("Ilumia", 15))["simulation"].clone();
    assert_eq!(sim["winner"], "a");
    assert!(num(&sim["b"]["kiting"]["initial_delay"]) > num(&sim["a"]["kiting"]["initial_delay"]));

    // Maloch Plunder true-damage Cleave deals true damage in simulation
    let res = duel(lv("Maloch", 15), lv("Thane", 15));
    assert_eq!(res["simulation"]["winner"], "a");
    assert!(dealt(&res, "a", "Cleave") > 2000.0);

    // AP assassin and tank rune presets
    assert_eq!(ENG.hero_meta["Paine"].to_json()["damage_type"], "Magic");
    assert_eq!(ENG.hero_meta["Keera"].to_json()["damage_type"], "Magic");
    let paine = runes("Paine", "Valhein", "Jungle", 2).unwrap();
    assert!(paine["standard_preset"]["name"].as_str().unwrap().contains("Magic Pierce 88"));
    let roxie = runes("Roxie", "Omen", "DS_Lane", 2).unwrap();
    assert!(roxie["standard_preset"]["name"].as_str().unwrap().contains("Bulky Frontline"));
}

#[test]
fn test_combat_duel_fixes_marja_lauriel_flash_bolt_baron_mina_elsu() {
    // 1. Marja Soul Devourer Passive + multi-hit skills beat Airi at Lv.4/Lv.10 with fair items
    let res = duel(
        b(json!({"hero": "Marja", "level": 4, "items": ["Gilded Greaves", "Spell Tome"]})),
        b(json!({"hero": "Airi", "level": 4, "items": ["Gilded Greaves", "Mr. Stabby"]})),
    );
    assert_eq!(res["simulation"]["winner"], "a");
    assert!(breakdown(&res, "a").contains_key("Soul Devourer (Passive)"));

    // 2. Lauriel S2 3-fireball marks + 4s CD refund + 12s Ult zone procs Divine Punishment repeatedly
    let res = duel(
        b(json!({"hero": "Lauriel", "level": 15,
            "items": ["Gilded Greaves", "Berith's Agony", "Hecate's Diadem", "Rhea's Blessing"]})),
        b(json!({"hero": "Thane", "level": 15, "items": ["Sonic Boots", "Shield of the Lost", "Mail of Pain"]})),
    );
    assert_eq!(res["simulation"]["winner"], "a");
    assert!(dealt(&res, "a", "Divine Punishment (Passive)") > 1500.0);
    assert!(dealt(&res, "a", "Blink") > 2500.0);

    // 3. The Flash S2 5-punch & Ult multi-ticks deal viable burst vs squishy mage
    let kit = json!(["Enchanted Kicks", "Boomstick", "Hecate's Diadem"]);
    let res = duel(
        b(json!({"hero": "The Flash", "level": 15, "items": kit})),
        b(json!({"hero": "Krixi", "level": 15, "items": kit})),
    );
    assert_eq!(res["simulation"]["winner"], "a");
    assert!(dealt(&res, "a", "Mach Punch") > 1400.0);
    assert!(breakdown(&res, "a").contains_key("Sonicboom (Passive)"));

    // 4. Bolt Baron basic attacks deal magic damage scaling with AP + 2-hit passive proc
    let res = duel(
        b(json!({"hero": "Bolt Baron", "level": 15, "items": ["Gilded Greaves", "Zweihander", "Hecate's Diadem"]})),
        b(json!({"hero": "Thane", "level": 15, "items": ["Sonic Boots", "Shield of the Lost"]})),
    );
    assert!(breakdown(&res, "a").contains_key("Thunder Conductor (Passive)"));
    // Mina passive stacks and Elsu S2 ammo charges are in combat_rules.rs.
}
