//! Hero catalog against the Python backend (fixture written by `scripts/rust_parity/dump_catalog.py`).

use rov_core::catalog::{build_hero_details, tier_for};
use serde_json::{Value, json};

mod common;
use common::{diff, repo};

#[test]
fn catalog_matches_python() {
    let raw = std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/catalog.json")).unwrap();
    let fx: Value = serde_json::from_str(&raw).unwrap();
    let names: Vec<String> = serde_json::from_value(fx["hero_names"].clone()).unwrap();
    let mut failures = Vec::new();
    let mut steps = 0;
    diff(&fx["details"], &json!(build_hero_details(&repo(), &names)), "details", &mut failures, &mut steps);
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
