//! Full `/predict` responses against the Python predictor
//! (fixture written by `scripts/rust_parity/dump_predict.py`).

use rov_core::predictor::types::DraftStateRequest;
use rov_core::predictor::{Paths, Predictor};
use serde_json::Value;
use std::path::PathBuf;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Compare JSON: floats may differ by one rounding step (0.01) from float32 kernel order; all else exact.
fn diff(e: &Value, a: &Value, path: &str, out: &mut Vec<String>, float_steps: &mut usize) {
    match (e, a) {
        (Value::Object(x), Value::Object(y)) => {
            let kx: Vec<_> = x.keys().collect();
            let ky: Vec<_> = y.keys().collect();
            if kx != ky {
                out.push(format!("{path}: keys {kx:?} != {ky:?}"));
                return;
            }
            for (k, v) in x {
                diff(v, &y[k], &format!("{path}.{k}"), out, float_steps);
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                out.push(format!("{path}: len {} != {}", x.len(), y.len()));
                return;
            }
            for (i, (p, q)) in x.iter().zip(y).enumerate() {
                diff(p, q, &format!("{path}[{i}]"), out, float_steps);
            }
        }
        (Value::Number(p), Value::Number(q)) if p.is_f64() || q.is_f64() => {
            let (p, q) = (p.as_f64().unwrap_or(f64::NAN), q.as_f64().unwrap_or(f64::NAN));
            if p != q {
                if (p - q).abs() <= 0.0100001 {
                    *float_steps += 1;
                } else {
                    out.push(format!("{path}: {p} != {q}"));
                }
            }
        }
        _ if e != a => out.push(format!("{path}: {e} != {a}")),
        _ => {}
    }
}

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
        let got = serde_json::to_value(p.predict(&req).unwrap()).unwrap();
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
