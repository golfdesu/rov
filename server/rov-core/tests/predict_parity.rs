//! Full `/predict` responses against the Python predictor
//! (fixture written by `scripts/rust_parity/dump_predict.py`).

use rov_core::predictor::types::DraftStateRequest;
use rov_core::predictor::{Paths, Predictor};
use serde_json::Value;

mod common;
use common::{diff, repo};

#[test]
fn predict_matches_python() {
    let raw = std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/predict_cases.json")).unwrap();
    let cases: Vec<Value> = serde_json::from_str(&raw).unwrap();
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let mut failures = Vec::new();
    let mut float_steps = 0;
    for c in &cases {
        let name = c["name"].as_str().unwrap_or("?");
        let req: DraftStateRequest = serde_json::from_value(c["request"].clone()).unwrap();
        let mut got = serde_json::to_value(p.predict(&req).unwrap()).unwrap();
        // Added after the port (covered by tests/board_win.rs); the Python fixture never had it.
        if let Some(o) = got.as_object_mut() {
            o.shift_remove("board_win_rate_pct");
        }
        let mut out = Vec::new();
        diff(&c["response"], &got, name, &mut out, &mut float_steps);
        failures.extend(out);
    }
    eprintln!("cases={} mismatches={} one-step float diffs={float_steps}", cases.len(), failures.len());
    for f in failures.iter().take(25) {
        eprintln!("  {f}");
    }
    assert!(failures.is_empty());
}
