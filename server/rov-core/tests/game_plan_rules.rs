//! Game plan rules (moved from the old tests/test_inbox_game_plan.py): early macro scoring and the macro knowledge
//! file. game_plan_parity.rs checks whole plans against the Python reference.

use indexmap::IndexMap;
use rov_core::game_plan::facts::{load_macro_knowledge, lookup_lane_matchup, score_hero_macro};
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
    assert_eq!(meta["source_games"], 3535);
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
