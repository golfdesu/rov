//! The OpenAPI spec equals its snapshot (`tests/fixtures/rust_parity/openapi.json`, first built by FastAPI), so
//! an API change shows up as a reviewed fixture diff. `UPDATE_SNAPSHOTS=1 cargo test --release` rewrites it. Numbers compare by value (pydantic writes some bounds as
//! floats), objects regardless of key order, arrays in order.

use serde_json::Value;

fn diff(path: &str, got: &Value, want: &Value, out: &mut Vec<String>) {
    match (got, want) {
        (Value::Object(g), Value::Object(w)) => {
            for (k, wv) in w {
                match g.get(k) {
                    Some(gv) => diff(&format!("{path}/{k}"), gv, wv, out),
                    None => out.push(format!("{path}/{k}: missing, want {wv}")),
                }
            }
            for (k, gv) in g {
                if !w.contains_key(k) {
                    out.push(format!("{path}/{k}: extra {gv}"));
                }
            }
        }
        (Value::Array(g), Value::Array(w)) if g.len() == w.len() => {
            for (i, (gv, wv)) in g.iter().zip(w).enumerate() {
                diff(&format!("{path}/{i}"), gv, wv, out);
            }
        }
        (Value::Number(g), Value::Number(w)) if g.as_f64() == w.as_f64() => {}
        _ if got == want => {}
        _ => out.push(format!("{path}: got {got}, want {want}")),
    }
}

#[test]
fn spec_matches_snapshot() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/rust_parity/openapi.json");
    let want: Value = serde_json::from_str(&std::fs::read_to_string(&root).unwrap()).unwrap();
    let got = rov_server::openapi::spec();
    if std::env::var_os("UPDATE_SNAPSHOTS").is_some() {
        use serde::Serialize;
        let mut buf = Vec::new();
        let mut ser =
            serde_json::Serializer::with_formatter(&mut buf, serde_json::ser::PrettyFormatter::with_indent(b" "));
        got.serialize(&mut ser).unwrap();
        buf.push(b'\n');
        std::fs::write(&root, buf).unwrap();
        return;
    }
    let mut out = Vec::new();
    diff("", &got, &want, &mut out);
    for line in out.iter().take(60) {
        println!("{}", &line[..line.len().min(400)]);
    }
    assert!(out.is_empty(), "{} differences", out.len());
}
