//! Python `json.dumps(..., ensure_ascii=False)` text, for output whose exact bytes matter (JSON-LD in pages,
//! cache keys hashed from JSON).

use serde_json::Value;

use crate::pyfloat::py_repr;

/// `json.dumps(v, ensure_ascii=False)` with the default separators `", "` and `": "`.
pub fn dumps(v: &Value) -> String {
    let mut out = String::new();
    write(v, ", ", ": ", &mut out);
    out
}

/// `json.dumps(v, ensure_ascii=False, separators=(",", ":"))`.
pub fn dumps_compact(v: &Value) -> String {
    let mut out = String::new();
    write(v, ",", ":", &mut out);
    out
}

fn write(v: &Value, item_sep: &str, key_sep: &str, out: &mut String) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) if n.is_f64() => {
            let x = n.as_f64().unwrap();
            // json.dumps writes Python's float repr; non-finite values cannot occur in serde_json numbers.
            out.push_str(&py_repr(x));
        }
        Value::Number(n) => out.push_str(&n.to_string()),
        // serde_json escapes the same set as Python with ensure_ascii=False: `"`, `\`, and controls below 0x20
        // (\b \f \n \r \t by name, the rest as lowercase \u00XX).
        Value::String(s) => out.push_str(&serde_json::to_string(s).unwrap()),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push_str(item_sep);
                }
                write(x, item_sep, key_sep, out);
            }
            out.push(']');
        }
        Value::Object(m) => {
            out.push('{');
            for (i, (k, x)) in m.iter().enumerate() {
                if i > 0 {
                    out.push_str(item_sep);
                }
                out.push_str(&serde_json::to_string(k).unwrap());
                out.push_str(key_sep);
                write(x, item_sep, key_sep, out);
            }
            out.push('}');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_python_json_dumps() {
        // json.dumps({"a": [1, 2.5, None, True], "b": "x\"<\u001f\nไทย", "c": {"d": 1e16, "e": 0.0001}},
        //            ensure_ascii=False)
        let v = json!({"a": [1, 2.5, null, true], "b": "x\"<\u{1f}\nไทย", "c": {"d": 1e16, "e": 0.0001}});
        assert_eq!(dumps(&v), r#"{"a": [1, 2.5, null, true], "b": "x\"<\u001f\nไทย", "c": {"d": 1e+16, "e": 0.0001}}"#);
        assert_eq!(dumps_compact(&json!({"a": [1, 2]})), r#"{"a":[1,2]}"#);
    }
}
