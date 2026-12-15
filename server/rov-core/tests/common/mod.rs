//! Shared helpers for the parity tests.

use serde_json::Value;
use std::path::PathBuf;

pub fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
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
