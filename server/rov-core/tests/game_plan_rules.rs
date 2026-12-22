//! Game plan rules: early macro scoring and the macro knowledge
//! file. game_plan_parity.rs checks whole plans against the Python reference.

use indexmap::IndexMap;
use rov_core::game_plan::facts::{hero_facts, load_macro_knowledge, lookup_lane_matchup, score_hero_macro};
use rov_core::game_plan::plan::build_game_plan;
use rov_core::game_plan::types::GamePlanRequest;
use rov_core::predictor::{Paths, Predictor};
use rov_core::ranked::tips::MatchupIndex;
use serde_json::json;

fn repo() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Early macro uses level-1 stats and never the Ultimate (nor a form skill standing in for it).
#[test]
fn macro_profile_uses_level_one_stats_and_excludes_ultimate() {
    let hero = json!({
        "name": "Fixture", "attack_range": "Ranged", "primary_role": "Mage",
        "base_stats": {"max_hp": 3000, "attack_damage": 160, "armor": 130},
    });
    let skill = json!({"slot": "Skill 1", "type": "Magic / AoE", "damage_type": "magic", "base_damage": [400, 1000]});
    let mut ultimate = skill.clone();
    ultimate["slot"] = json!("Ultimate");
    ultimate["type"] = json!("True / AoE / Stun");
    ultimate["base_damage"] = json!([9999]);
    let mut form = ultimate.clone();
    form["slot"] = json!("Skill 4");
    form["level_slot"] = json!("Ultimate");
    let effects = IndexMap::new();
    let empty = json!({});
    let fallback = score_hero_macro(&hero, std::slice::from_ref(&skill), &empty, &effects, None);
    let all = score_hero_macro(&hero, &[skill.clone(), ultimate, form], &empty, &effects, None);
    assert_eq!(fallback, all);
    let profile = score_hero_macro(&hero, &[skill], &json!({"hp": 3900}), &effects, None);
    assert!(profile.skirmish_lv1_2 > fallback.skirmish_lv1_2);
    assert_eq!(profile.waveclear_lv1, fallback.waveclear_lv1);
    for score in [profile.waveclear_lv1, profile.skirmish_lv1_2, profile.invade_power, profile.objective_burn] {
        assert!((0.0..=10.0).contains(&score));
    }
}

#[test]
fn macro_knowledge_covers_every_hero_and_patch_timers() {
    let k = load_macro_knowledge(&repo());
    assert_eq!(k["hero_tempo_curves"].as_object().unwrap().len(), 130);
    assert_eq!(k["patch_rules"]["first_objective_min"], "2:00");
    assert_eq!(k["patch_rules"]["tower_shield_end_min"], "4:00");
    assert_eq!(k["patch_rules"]["infinite_slayer_min"], "8:00");
    assert_eq!(k["hero_macro_profiles"]["Nakroth"]["start_buff"], "blue");
    let playbooks = &k["comp_playbooks"];
    assert!(
        playbooks.as_array().is_some_and(|a| !a.is_empty()) || playbooks.as_object().is_some_and(|o| !o.is_empty())
    );

    let meta = &k["meta"];
    assert!(meta["source_games"].as_i64().unwrap() >= 2500);
    assert_eq!(meta["profiled_heroes"], 130);
    assert_eq!(k["hero_macro_profiles"].as_object().unwrap().len(), 130);
    assert_eq!(meta["playbooks_count"], 47);
    assert!(meta["lane_matchups_count"].as_i64().unwrap() >= 400);
    assert!(meta["duo_tempo_pairs_count"].as_i64().unwrap() >= 800);
    assert_eq!(meta["lv4_power_heroes"], 130);

    let lanes = k["lane_matchups"].as_object().unwrap();
    let mut keys: Vec<&str> = lanes.keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, ["DS_Lane", "Dragon_Lane", "Jungle", "Mid", "Roam"]);
    assert!(lanes["DS_Lane"]["Marja|Ryoma"]["games"].as_i64().unwrap() >= 100);
    assert!(lanes["Jungle"]["Billow|Keera"]["games"].as_i64().unwrap() >= 100);
    let lv4 = k["hero_lv4_power"].as_object().unwrap();
    assert_eq!(lv4.len(), 130);
    assert!(lv4.values().all(|v| (0.0..=10.0).contains(&v.as_f64().unwrap())));

    let direct = lookup_lane_matchup(&k, "Jungle", "Billow", "Keera").unwrap();
    let reverse = lookup_lane_matchup(&k, "Jungle", "Keera", "Billow").unwrap();
    assert_eq!(direct.1, reverse.1);
    assert!((direct.0 + reverse.0).abs() < 1e-9);
}

#[test]
fn game_plan_v2_uses_power_spikes_initiator_order_omits_filler_and_returns_item_tips() {
    let base = repo();
    let p = Predictor::load(&Paths::under(&base), 1).unwrap();
    let k = load_macro_knowledge(&base);
    let data = base.join("data");
    let facts = hero_facts(&data.join("heroes_130_full.json"), &data.join("hero_skills_full.json"), &k).unwrap();
    let matchups = MatchupIndex::load(&data);

    // Blue: early-spike comp (Valhein lv2, Ryoma lv2, Natalya lv2, Ormarr lv2, Skud lv4) with no global heroes
    // Red: late-scaling comp (Capheny 2_items, Lauriel 2_items, Yan 2_items, Allain 2_items, Helen lv4) with no global
    let req = GamePlanRequest {
        blue_picks: vec!["Skud".into(), "Ryoma".into(), "Natalya".into(), "Valhein".into(), "Ormarr".into()],
        red_picks: vec!["Allain".into(), "Yan".into(), "Lauriel".into(), "Capheny".into(), "Helen".into()],
        blue_bans: vec![],
        red_bans: vec![],
        pick_lanes: IndexMap::new(),
        perspective: "blue".into(),
        lang: "en".into(),
    };
    let plan = build_game_plan(&req, &p, &facts, &k, Some(&matchups)).unwrap();
    let early = plan.tempo.iter().find(|t| t.phase == "early").unwrap();
    let late = plan.tempo.iter().find(|t| t.phase == "late").unwrap();
    assert_eq!(early.advantage, "ally", "Early lv2 comp should lead early: {:?}", plan.tempo);
    assert_eq!(late.advantage, "enemy", "Late 2_items comp should lead late: {:?}", plan.tempo);
    assert!(!plan.mid_late_macro.iter().any(|c| c.kind == "global_pressure"), "No global heroes -> omit filler card");

    // In chain_control, initiators (Roam/DS/Engage) must appear before carries/mages.
    for c in &plan.combos {
        if c.kind == "chain_control" {
            assert_ne!(c.heroes.0, "Valhein", "Carry should not be ordered as primary initiator: {c:?}");
        }
    }

    // Counter-item flip check (Zata vs Sephera has a huge Soul Scroll flip in counter_item_flips.csv).
    let flip_req = GamePlanRequest {
        blue_picks: vec!["Florentino".into(), "Keera".into(), "Zata".into(), "Violet".into(), "Toro".into()],
        red_picks: vec!["Yena".into(), "Billow".into(), "Sephera".into(), "Hayate".into(), "Dolia".into()],
        blue_bans: vec![],
        red_bans: vec![],
        pick_lanes: IndexMap::new(),
        perspective: "blue".into(),
        lang: "th".into(),
    };
    let flip_plan = build_game_plan(&flip_req, &p, &facts, &k, Some(&matchups)).unwrap();
    assert!(
        flip_plan.item_tips.iter().any(|t| t.hero == "Zata" && t.opponent == "Sephera" && t.item == "Soul Scroll"),
        "Expected Zata Soul Scroll flip vs Sephera, got {:?}",
        flip_plan.item_tips
    );

    // Duration-WR selection bias guard: Elsu (raw late_wr > early_wr) + Ryoma vs Capheny (raw early_wr > late_wr)
    // must still keep the early-spike comp ahead early and the late-scaling comp ahead late.
    let bias_req = GamePlanRequest {
        blue_picks: vec!["Riktor".into(), "Ryoma".into(), "Natalya".into(), "Elsu".into(), "Zip".into()],
        red_picks: vec!["Airi".into(), "Wukong".into(), "Lauriel".into(), "Capheny".into(), "Helen".into()],
        blue_bans: vec![],
        red_bans: vec![],
        pick_lanes: IndexMap::new(),
        perspective: "blue".into(),
        lang: "en".into(),
    };
    let bias_plan = build_game_plan(&bias_req, &p, &facts, &k, Some(&matchups)).unwrap();
    let bias_early = bias_plan.tempo.iter().find(|t| t.phase == "early").unwrap();
    let bias_late = bias_plan.tempo.iter().find(|t| t.phase == "late").unwrap();
    assert_eq!(bias_early.advantage, "ally", "Elsu/Ryoma early comp must lead early: {:?}", bias_plan.tempo);
    assert_eq!(bias_late.advantage, "enemy", "Capheny/Airi late comp must lead late: {:?}", bias_plan.tempo);
}
