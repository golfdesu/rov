//! Hero catalog snapshot. Snapshot first recorded from the Python backend; `UPDATE_SNAPSHOTS=1` rewrites it (see `common/mod.rs`).

use rov_core::catalog::{build_hero_details, tier_for};
use serde_json::json;

mod common;
use common::{diff, read_fixture, repo, updating, write_fixture};

#[test]
fn catalog_matches_snapshot() {
    let mut fx = read_fixture("catalog.json");
    let names: Vec<String> = serde_json::from_value(fx["hero_names"].clone()).unwrap();
    let mut failures = Vec::new();
    let mut steps = 0;
    let details = json!(build_hero_details(&repo(), &names));
    if updating() {
        fx["details"] = details;
        for t in fx["tiers"].as_array_mut().unwrap() {
            t[1] = json!(tier_for(t[0].as_f64().unwrap()));
        }
        write_fixture("catalog.json", &fx);
        return;
    }
    diff(&fx["details"], &details, "details", &mut failures, &mut steps);
    for t in fx["tiers"].as_array().unwrap() {
        let got = tier_for(t[0].as_f64().unwrap());
        if got != t[1].as_str().unwrap() {
            failures.push(format!("tier_for({}) = {got}, want {}", t[0], t[1]));
        }
    }
    eprintln!("heroes={} mismatches={} float steps={steps}", names.len(), failures.len());
    for f in failures.iter().take(30) {
        eprintln!("{f}");
    }
    assert!(failures.is_empty() && steps == 0);
}
