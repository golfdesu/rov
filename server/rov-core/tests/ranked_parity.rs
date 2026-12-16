//! Ranked Assistant responses snapshot.
//! Snapshot first recorded from the Python backend; `UPDATE_SNAPSHOTS=1` rewrites it (see `common/mod.rs`).

use rov_core::predictor::{Paths, Predictor};
use rov_core::ranked::scorer::RankedScorer;
use rov_core::ranked::types::RankedPredictRequest;
use serde_json::Value;

mod common;
use common::{diff, read_fixture, repo, updating, write_fixture};

#[test]
fn ranked_matches_snapshot() {
    let mut cases: Vec<Value> = serde_json::from_value(read_fixture("ranked_cases.json")).unwrap();
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let scorer = RankedScorer::new(&p, &repo()).unwrap();
    let mut failures = Vec::new();
    let mut float_steps = 0;
    for (i, c) in cases.iter_mut().enumerate() {
        let req: RankedPredictRequest = serde_json::from_value(c["request"].clone()).unwrap();
        let got = match scorer.predict(&p, &req) {
            Ok(r) => serde_json::to_value(r).unwrap(),
            Err(e) => serde_json::json!({"error": e.to_string()}),
        };
        if updating() {
            c["response"] = got;
            continue;
        }
        let mut out = Vec::new();
        diff(&c["response"], &got, &format!("case{i}"), &mut out, &mut float_steps);
        failures.extend(out);
    }
    if updating() {
        write_fixture("ranked_cases.json", &Value::Array(cases));
        return;
    }
    eprintln!("cases={} mismatches={} one-step float diffs={float_steps}", cases.len(), failures.len());
    for f in failures.iter().take(30) {
        eprintln!("  {f}");
    }
    assert!(failures.is_empty());
}
