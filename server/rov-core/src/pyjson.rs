//! Python `json.dumps(..., ensure_ascii=False)` text, for output whose exact bytes matter (JSON-LD in pages,
//! cache keys hashed from JSON).

use serde_json::Value;

use crate::pyfloat::py_repr;

/// `json.dumps(v, ensure_ascii=False)` with the default separators `", "` and `": "`.
pub fn dumps(v: &Value) -> String {
    let mut out = String::new();
    write(v, ", ", ": ", false, &mut out);
    out
}

/// `json.dumps(v)`: default separators and `ensure_ascii=True` (non-ASCII as lowercase `\uXXXX`, surrogate
/// pairs above U+FFFF).
pub fn dumps_ascii(v: &Value) -> String {
    let mut out = String::new();
    write(v, ", ", ": ", true, &mut out);
    out
}

/// `json.dumps(v, ensure_ascii=False, separators=(",", ":"))`.
pub fn dumps_compact(v: &Value) -> String {
    let mut out = String::new();
    write(v, ",", ":", false, &mut out);
    out
}

fn write_str(s: &str, ascii: bool, out: &mut String) {
    let quoted = serde_json::to_string(s).unwrap();
    if !ascii {
        out.push_str(&quoted);
        return;
    }
    for c in quoted.chars() {
        if c.is_ascii() && c != '\u{7f}' {
            out.push(c);
        } else {
            let mut units = [0u16; 2];
            for u in c.encode_utf16(&mut units) {
                out.push_str(&format!("\\u{u:04x}"));
            }
        }
    }
}

fn write(v: &Value, item_sep: &str, key_sep: &str, ascii: bool, out: &mut String) {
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
        Value::String(s) => write_str(s, ascii, out),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push_str(item_sep);
                }
                write(x, item_sep, key_sep, ascii, out);
            }
            out.push(']');
        }
        Value::Object(m) => {
            out.push('{');
            for (i, (k, x)) in m.iter().enumerate() {
                if i > 0 {
                    out.push_str(item_sep);
                }
                write_str(k, ascii, out);
                out.push_str(key_sep);
                write(x, item_sep, key_sep, ascii, out);
            }
            out.push('}');
        }
    }
}

/// Python `bool(v)` for a JSON value.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

/// Python `bool(v)` for an optional JSON value.
pub fn truthy_opt(v: Option<&Value>) -> bool {
    v.is_some_and(truthy)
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
        // json.dumps(["ไท", "\U0001F600", "\x7f"])
        assert_eq!(dumps_ascii(&json!(["ไท", "\u{1F600}", "\u{7f}"])), r#"["\u0e44\u0e17", "\ud83d\ude00", "\u007f"]"#);
    }

    #[test]
    fn truthy_matches_python_bool() {
        for falsy in [json!(null), json!(false), json!(0), json!(0.0), json!(""), json!([]), json!({})] {
            assert!(!truthy(&falsy), "expected falsy: {falsy}");
            assert!(!truthy_opt(Some(&falsy)));
        }
        assert!(!truthy_opt(None));
        for truthy_val in [json!(true), json!(1), json!(-0.5), json!("a"), json!([1]), json!({"a": 1})] {
            assert!(truthy(&truthy_val), "expected truthy: {truthy_val}");
            assert!(truthy_opt(Some(&truthy_val)));
        }
    }
}
