//! Shared helpers for the snapshot tests in `tests/fixtures/rust_parity/`.
//!
//! The fixtures were first recorded from the Python backend and proved the port. They are now Rust snapshots:
//! after a deliberate change (a retrained model, new pro games, a rule change) run
//! `UPDATE_SNAPSHOTS=1 cargo test --release` and review the fixture diff before committing it.
#![allow(dead_code)]

use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;

pub fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// `UPDATE_SNAPSHOTS` is set: write what the code returns now instead of comparing.
pub fn updating() -> bool {
    std::env::var_os("UPDATE_SNAPSHOTS").is_some()
}

fn fixture_path(name: &str) -> PathBuf {
    repo().join("tests/fixtures/rust_parity").join(name)
}

pub fn read_fixture(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(fixture_path(name)).unwrap()).unwrap()
}

/// Rewrite a fixture in its current layout: indented by one space if it was indented, else compact.
pub fn write_fixture(name: &str, v: &Value) {
    let path = fixture_path(name);
    let old = std::fs::read_to_string(&path).unwrap_or_default();
    let indented = old.starts_with("{\n") || old.starts_with("[\n");
    let mut buf = Vec::new();
    if indented {
        let mut ser =
            serde_json::Serializer::with_formatter(&mut buf, serde_json::ser::PrettyFormatter::with_indent(b" "));
        v.serialize(&mut ser).unwrap();
    } else {
        serde_json::to_writer(&mut buf, v).unwrap();
    }
    if old.ends_with('\n') {
        buf.push(b'\n');
    }
    std::fs::write(&path, buf).unwrap();
    eprintln!("updated {}", path.display());
}

/// Compare JSON: floats may differ by one rounding step (0.01) from float32 kernel order; all else exact.
pub fn diff(e: &Value, a: &Value, path: &str, out: &mut Vec<String>, float_steps: &mut usize) {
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
                    if std::env::var_os("PARITY_STEPS").is_some() {
                        eprintln!("step {path}: {p} vs {q}");
                    }
                } else {
                    out.push(format!("{path}: {p} != {q}"));
                }
            }
        }
        _ if e != a => out.push(format!("{path}: {e} != {a}")),
        _ => {}
    }
}
