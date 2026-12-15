//! Scrim Analytics sample datasets against the Python backend (fixture written by
//! `scripts/rust_parity/dump_sample_analytics.py`). Each case stores a SHA-256 of a canonical text form; when
//! `server/target/parity/sample_analytics_full.json` exists (`--full`), mismatching cases are diffed path by path.

use rov_core::analytics::sample::SampleAnalytics;
use serde_json::Value;
use sha2::{Digest, Sha256};

mod common;
use common::{diff, repo};

/// Python `format(x, ".9e")`.
fn py_e9(x: f64) -> String {
    let s = format!("{x:.9e}");
    let (mant, exp) = s.split_once('e').unwrap();
    let e: i32 = exp.parse().unwrap();
    format!("{mant}e{}{:02}", if e < 0 { '-' } else { '+' }, e.abs())
}

/// Same text form as `canonical()` in the dump script.
fn canonical(v: &Value, out: &mut String) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) if n.is_f64() => out.push_str(&py_e9(n.as_f64().unwrap())),
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => out.push_str(&serde_json::to_string(s).unwrap()),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                canonical(x, out);
            }
            out.push(']');
        }
        Value::Object(m) => {
            out.push('{');
            for (i, (k, x)) in m.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).unwrap());
                out.push(':');
                canonical(x, out);
            }
            out.push('}');
        }
    }
}

fn sha(v: &Value) -> String {
    let mut s = String::new();
    canonical(v, &mut s);
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn sample_analytics_matches_python() {
    let raw = std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/sample_analytics_cases.json")).unwrap();
    let fx: Value = serde_json::from_str(&raw).unwrap();
    let full: Option<Vec<Value>> =
        std::fs::read_to_string(repo().join("server/target/parity/sample_analytics_full.json"))
            .ok()
            .map(|s| serde_json::from_str(&s).unwrap());
    let sa = SampleAnalytics::load(&repo()).unwrap();
    let mut failures = Vec::new();
    let mut steps = 0;
    let cases = fx["cases"].as_array().unwrap();
    for (i, c) in cases.iter().enumerate() {
        let s = |k: &str| c[k].as_str().unwrap();
        let got = sa.get(s("team"), s("opponent"), s("preset"), s("mode"), s("ds"));
        match (got, c.get("error")) {
            (Err(e), Some(want)) if want.as_str() == Some(&e.to_string()) => {}
            (Err(e), _) => failures.push(format!("case{i}: error {e}")),
            (Ok(_), Some(want)) => failures.push(format!("case{i}: expected error {want}")),
            (Ok(v), None) => {
                if sha(&v) != s("sha256") {
                    match full.as_ref().map(|f| &f[i]) {
                        Some(want) => {
                            let before = failures.len();
                            diff(want, &v, &format!("case{i}"), &mut failures, &mut steps);
                            if failures.len() == before {
                                failures.push(format!("case{i}: hash differs (types or last-digit floats)"));
                            }
                        }
                        None => failures.push(format!("case{i}: hash differs (run the dump with --full to diff)")),
                    }
                }
            }
        }
    }
    eprintln!("cases={} mismatches={} float steps={steps}", cases.len(), failures.len());
    for f in failures.iter().take(40) {
        eprintln!("{f}");
    }
    assert!(failures.is_empty());
}
