//! Ranked Assistant responses against the Python scorer
//! (fixture written by `scripts/rust_parity/dump_ranked.py`).

use rov_core::predictor::{Paths, Predictor};
use rov_core::ranked::scorer::RankedScorer;
use rov_core::ranked::types::RankedPredictRequest;
use serde_json::Value;

mod common;
use common::{diff, repo};

#[test]
fn ranked_matches_python() {
    let raw = std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/ranked_cases.json")).unwrap();
    let cases: Vec<Value> = serde_json::from_str(&raw).unwrap();
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let scorer = RankedScorer::new(&p, &repo()).unwrap();
    let mut failures = Vec::new();
    let mut float_steps = 0;
    for (i, c) in cases.iter().enumerate() {
        let req: RankedPredictRequest = serde_json::from_value(c["request"].clone()).unwrap();
        let got = match scorer.predict(&p, &req) {
            Ok(r) => serde_json::to_value(r).unwrap(),
            Err(e) => serde_json::json!({"error": e.to_string()}),
        };
        let mut out = Vec::new();
        diff(&c["response"], &got, &format!("case{i}"), &mut out, &mut float_steps);
        failures.extend(out);
    }
    eprintln!("cases={} mismatches={} one-step float diffs={float_steps}", cases.len(), failures.len());
    for f in failures.iter().take(30) {
        eprintln!("  {f}");
    }
    assert!(failures.is_empty());
}
