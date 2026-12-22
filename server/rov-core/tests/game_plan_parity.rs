//! Game plans and saved-game lanes snapshot.
//! Snapshot first recorded from the Python backend; `UPDATE_SNAPSHOTS=1` rewrites it (see `common/mod.rs`).

use indexmap::IndexMap;
use rov_core::game_plan::facts::{hero_facts, load_macro_knowledge};
use rov_core::game_plan::plan::build_game_plan;
use rov_core::game_plan::types::GamePlanRequest;
use rov_core::predictor::{Paths, Predictor};
use rov_core::ranked::tips::MatchupIndex;
use serde_json::json;

mod common;
use common::{diff, read_fixture, repo, updating, write_fixture};

#[test]
fn game_plan_matches_snapshot() {
    let mut fx = read_fixture("game_plan_cases.json");
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let knowledge = load_macro_knowledge(&repo());
    let matchups = MatchupIndex::load(&repo().join("data"));
    let facts =
        hero_facts(&repo().join("data/heroes_130_full.json"), &repo().join("data/hero_skills_full.json"), &knowledge)
            .unwrap();
    let mut failures = Vec::new();
    let mut steps = 0;
    for (i, c) in fx["plans"].as_array_mut().unwrap().iter_mut().enumerate() {
        let req: GamePlanRequest = serde_json::from_value(c["request"].clone()).unwrap();
        let got = match build_game_plan(&req, &p, &facts, &knowledge, Some(&matchups)) {
            Ok(r) => serde_json::to_value(r).unwrap(),
            Err(_) => json!({"error": true}),
        };
        if updating() {
            c["response"] = got;
            continue;
        }
        diff(&c["response"], &got, &format!("plan{i}"), &mut failures, &mut steps);
    }
    for (i, c) in fx["lanes"].as_array_mut().unwrap().iter_mut().enumerate() {
        let picks: Vec<String> = serde_json::from_value(c["picks"].clone()).unwrap();
        let lanes: IndexMap<String, String> = serde_json::from_value(c["pick_lanes"].clone()).unwrap();
        let got = serde_json::to_value(p.saved_game_lanes(&picks, &lanes)).unwrap();
        if updating() {
            c["response"] = got;
            continue;
        }
        diff(&c["response"], &got, &format!("lanes{i}"), &mut failures, &mut steps);
    }
    if updating() {
        write_fixture("game_plan_cases.json", &fx);
        return;
    }
    eprintln!("mismatches={} float steps={steps}", failures.len());
    for f in failures.iter().take(30) {
        eprintln!("  {f}");
    }
    assert!(failures.is_empty() && steps == 0);
}
