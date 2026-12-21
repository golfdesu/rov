//! Python value semantics the mixins rely on: `==` across ints and floats, truthiness, `str.casefold`, and
//! `sqlite3.Row` as a dict.

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension, Params, Row};
use serde_json::{Map, Value};

pub type Obj = Map<String, Value>;

/// Python `json.dumps(v, ensure_ascii=False)`.
pub(crate) fn dumps(v: &Value) -> String {
    rov_core::pyjson::dumps(v)
}

/// Python `==` on JSON values: `1 == 1.0 == True`, dicts ignore key order.
pub(crate) fn py_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| py_eq(p, q)),
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| py_eq(v, w)))
        }
        _ => match (py_num(a), py_num(b)) {
            (Some(p), Some(q)) => p == q,
            _ => a == b,
        },
    }
}

fn py_num(v: &Value) -> Option<f64> {
    match v {
        Value::Bool(b) => Some(f64::from(u8::from(*b))),
        Value::Number(n) => n.as_f64(),
        _ => None,
    }
}

pub(crate) fn py_eq_opt(a: Option<&Value>, b: Option<&Value>) -> bool {
    py_eq(a.unwrap_or(&Value::Null), b.unwrap_or(&Value::Null))
}

pub(crate) use rov_core::pyjson::{truthy, truthy_opt};

/// Format a Unix epoch (seconds) in Bangkok time.
pub(crate) fn th(ts: i64, fmt: &str) -> String {
    use chrono::TimeZone;
    crate::thailand_tz().timestamp_opt(ts, 0).unwrap().format(fmt).to_string()
}

/// Truthy field of `r` as a JSON string, else `null`.
pub(crate) fn opt_str(r: &Obj, k: &str) -> Value {
    r.get(k).filter(|v| truthy(v)).map_or(Value::Null, |v| py_str(v).into())
}

/// Whole days remaining from `now` until `exp` (rounded up, clamped to 0).
pub(crate) fn days_left(exp: i64, now: i64) -> i64 {
    (exp - now + 86399).div_euclid(86400).max(0)
}

/// `d.get(key) or default` for a string field.
pub(crate) fn str_or<'a>(d: &'a Obj, key: &str, default: &'a str) -> &'a str {
    match d.get(key) {
        Some(Value::String(s)) if !s.is_empty() => s,
        _ => default,
    }
}

/// Python `str(v)` of a JSON scalar.
pub(crate) fn py_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        Value::Number(n) => match (n.as_i64(), n.as_f64()) {
            (Some(i), _) => i.to_string(),
            (None, Some(f)) => rov_core::pyfloat::py_repr(f),
            _ => n.to_string(),
        },
        other => dumps(other).replace('"', "'"),
    }
}

/// Python `str.casefold()` for the scripts team names use (full folding beyond lowercase for the common cases).
pub(crate) fn casefold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            'ß' | 'ẞ' => out.push_str("ss"),
            'ς' => out.push('σ'),
            'ſ' => out.push('s'),
            'ﬀ' => out.push_str("ff"),
            'ﬁ' => out.push_str("fi"),
            'ﬂ' => out.push_str("fl"),
            'İ' => out.push_str("i\u{307}"),
            _ => out.extend(c.to_lowercase()),
        }
    }
    out
}

pub(crate) fn sql_value(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(n) => Value::from(n),
        ValueRef::Real(f) => serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Value::String(String::from_utf8_lossy(b).into_owned()),
    }
}

/// `dict(sqlite3.Row)`.
pub(crate) fn row_obj(r: &Row) -> rusqlite::Result<Obj> {
    let stmt = r.as_ref();
    let mut m = Obj::new();
    for i in 0..stmt.column_count() {
        m.insert(stmt.column_name(i)?.to_string(), sql_value(r.get_ref(i)?));
    }
    Ok(m)
}

pub(crate) fn one_obj<P: Params>(conn: &Connection, sql: &str, p: P) -> rusqlite::Result<Option<Obj>> {
    conn.query_row(sql, p, row_obj).optional()
}

pub(crate) fn all_obj<P: Params>(conn: &Connection, sql: &str, p: P) -> rusqlite::Result<Vec<Obj>> {
    let mut stmt = conn.prepare(sql)?;
    stmt.query_map(p, row_obj)?.collect()
}

pub(crate) fn scalar_i64<P: Params>(conn: &Connection, sql: &str, p: P) -> rusqlite::Result<i64> {
    conn.query_row(sql, p, |r| r.get(0))
}

pub(crate) fn exists<P: Params>(conn: &Connection, sql: &str, p: P) -> rusqlite::Result<bool> {
    Ok(conn.query_row(sql, p, |_| Ok(())).optional()?.is_some())
}

pub(crate) fn get_i64(o: &Obj, k: &str) -> i64 {
    o.get(k).and_then(Value::as_i64).unwrap_or(0)
}

pub(crate) fn get_str<'a>(o: &'a Obj, k: &str) -> &'a str {
    o.get(k).and_then(Value::as_str).unwrap_or("")
}
