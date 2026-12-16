//! Skill mechanics and hero facts snapshot. Snapshot first recorded from the Python backend; `UPDATE_SNAPSHOTS=1` rewrites it (see `common/mod.rs`).

use rov_core::combat::skill_mechanics::extract_all;
use rov_core::game_plan::facts::{hero_facts, load_macro_knowledge};
use serde_json::{Value, json};

mod common;
use common::{read_fixture, repo, updating, write_fixture};

fn read(p: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(repo().join(p)).unwrap()).unwrap()
}

#[test]
fn mechanics_and_facts_match_snapshot() {
    let mut fx = read_fixture("facts.json");
    let skills = read("data/hero_skills_full.json");
    let mech = extract_all(skills["heroes"].as_object().unwrap());
    let got: Vec<Value> = mech
        .iter()
        .map(|((h, s), e)| json!({"hero": h, "slot": s, "effect": serde_json::to_value(e).unwrap()}))
        .collect();
    let knowledge = load_macro_knowledge(&repo());
    let facts =
        hero_facts(&repo().join("data/heroes_130_full.json"), &repo().join("data/hero_skills_full.json"), &knowledge)
            .unwrap();
    if updating() {
        fx["mechanics"] = json!(got);
        fx["facts"] = facts
            .iter()
            .map(|(name, f)| {
                let entry = json!({
                    "carry": f.carry, "engage": f.engage, "diver": f.diver, "poke": f.poke, "heal": f.heal,
                    "team_healer": f.team_healer, "shield": f.shield, "control": f.control,
                    "suppress": f.suppress, "mobile": f.mobile, "damage": f.damage,
                    "macro": {
                        "waveclear_lv1": f.macro_.waveclear_lv1, "skirmish_lv1_2": f.macro_.skirmish_lv1_2,
                        "invade_power": f.macro_.invade_power, "objective_burn": f.macro_.objective_burn,
                    },
                });
                (name.clone(), entry)
            })
            .collect::<serde_json::Map<String, Value>>()
            .into();
        write_fixture("facts.json", &fx);
        return;
    }
    let want = fx["mechanics"].as_array().unwrap();
    assert_eq!(got.len(), want.len(), "mechanics count");
    for (g, w) in got.iter().zip(want) {
        assert_eq!(g, w, "mechanics entry");
    }

    let want = fx["facts"].as_object().unwrap();
    assert_eq!(facts.len(), want.len());
    for ((name, f), (wname, w)) in facts.iter().zip(want) {
        assert_eq!(name, wname);
        let flags = [
            ("carry", f.carry),
            ("engage", f.engage),
            ("diver", f.diver),
            ("poke", f.poke),
            ("heal", f.heal),
            ("team_healer", f.team_healer),
            ("shield", f.shield),
            ("control", f.control),
            ("suppress", f.suppress),
            ("mobile", f.mobile),
        ];
        for (k, v) in flags {
            assert_eq!(w[k].as_bool(), Some(v), "{name}.{k}");
        }
        for (i, d) in f.damage.iter().enumerate() {
            assert_eq!(w["damage"][i].as_f64(), Some(*d), "{name}.damage[{i}]");
        }
        let m = &w["macro"];
        let pairs = [
            ("waveclear_lv1", f.macro_.waveclear_lv1),
            ("skirmish_lv1_2", f.macro_.skirmish_lv1_2),
            ("invade_power", f.macro_.invade_power),
            ("objective_burn", f.macro_.objective_burn),
        ];
        for (k, v) in pairs {
            let e = m[k].as_f64().unwrap();
            assert!((e - v).abs() < 1e-12, "{name}.macro.{k}: {e} != {v}");
        }
    }
}
