//! Game plans and saved-game lanes against the Python backend
//! (fixture written by `scripts/rust_parity/dump_game_plan.py`).

use indexmap::IndexMap;
use rov_core::game_plan::facts::{hero_facts, load_macro_knowledge};
use rov_core::game_plan::plan::build_game_plan;
use rov_core::game_plan::types::GamePlanRequest;
use rov_core::predictor::{Paths, Predictor};
use serde_json::{Value, json};

mod common;
use common::{diff, repo};

#[test]
fn game_plan_matches_python() {
    let raw = std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/game_plan_cases.json")).unwrap();
    let fx: Value = serde_json::from_str(&raw).unwrap();
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let knowledge = load_macro_knowledge(&repo());
    let facts =
        hero_facts(&repo().join("data/heroes_130_full.json"), &repo().join("data/hero_skills_full.json"), &knowledge)
            .unwrap();
    let mut failures = Vec::new();
    let mut steps = 0;
    for (i, c) in fx["plans"].as_array().unwrap().iter().enumerate() {
        let req: GamePlanRequest = serde_json::from_value(c["request"].clone()).unwrap();
        let got = match build_game_plan(&req, &p, &facts, &knowledge) {
            Ok(r) => serde_json::to_value(r).unwrap(),
            Err(_) => json!({"error": true}),
        };
        diff(&c["response"], &got, &format!("plan{i}"), &mut failures, &mut steps);
    }
    for (i, c) in fx["lanes"].as_array().unwrap().iter().enumerate() {
        let picks: Vec<String> = serde_json::from_value(c["picks"].clone()).unwrap();
        let lanes: IndexMap<String, String> = serde_json::from_value(c["pick_lanes"].clone()).unwrap();
        let got = serde_json::to_value(p.saved_game_lanes(&picks, &lanes)).unwrap();
        diff(&c["response"], &got, &format!("lanes{i}"), &mut failures, &mut steps);
    }
    eprintln!("mismatches={} float steps={steps}", failures.len());
    for f in failures.iter().take(30) {
        eprintln!("  {f}");
    }
    assert!(failures.is_empty() && steps == 0);
}
