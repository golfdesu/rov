//! Full `/predict` responses on 276 golden-board variants (first recorded from the Python predictor).

use rov_core::predictor::types::DraftStateRequest;
use rov_core::predictor::{Paths, Predictor};
use serde_json::Value;

mod common;
use common::{diff, read_fixture, repo, updating, write_fixture};

#[test]
fn predict_matches_snapshot() {
    let mut cases: Vec<Value> = serde_json::from_value(read_fixture("predict_cases.json")).unwrap();
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let mut failures = Vec::new();
    let mut float_steps = 0;
    for c in &mut cases {
        let name = c["name"].as_str().unwrap_or("?");
        let req: DraftStateRequest = serde_json::from_value(c["request"].clone()).unwrap();
        let got = serde_json::to_value(p.predict(&req).unwrap()).unwrap();
        if updating() {
            c["response"] = got;
            continue;
        }
        let mut out = Vec::new();
        diff(&c["response"], &got, name, &mut out, &mut float_steps);
        failures.extend(out);
    }
    if updating() {
        write_fixture("predict_cases.json", &Value::Array(cases));
        return;
    }
    eprintln!("cases={} mismatches={} one-step float diffs={float_steps}", cases.len(), failures.len());
    for f in failures.iter().take(25) {
        eprintln!("  {f}");
    }
    assert!(failures.is_empty());
}
