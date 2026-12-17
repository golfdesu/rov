//! Request validation with FastAPI's 422 body: `{"detail": [{"type", "loc", "msg", "input", "ctx"?}, ...]}`,
//! using pydantic v2's error types and messages, and `json.loads` error messages for unreadable bodies.

use axum::http::HeaderMap;
use regex::Regex;
use serde_json::{Map, Value, json};

use crate::error::ApiError;

fn err(kind: &str, loc: &[Value], msg: impl Into<String>, input: Value, ctx: Option<Value>) -> Value {
    let mut m = Map::new();
    m.insert("type".into(), kind.into());
    m.insert("loc".into(), Value::Array(loc.to_vec()));
    m.insert("msg".into(), msg.into().into());
    m.insert("input".into(), input);
    if let Some(c) = ctx {
        m.insert("ctx".into(), c);
    }
    Value::Object(m)
}

/// `pattern` matches `s`; each schema pattern is compiled once and kept.
pub fn pattern_matches(pattern: &'static str, s: &str) -> bool {
    static CACHE: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<&'static str, Regex>>> =
        std::sync::LazyLock::new(Default::default);
    let re = {
        let mut cache = CACHE.lock().unwrap_or_else(|p| p.into_inner());
        cache.entry(pattern).or_insert_with(|| Regex::new(pattern).unwrap_or_else(|e| panic!("{pattern}: {e}"))).clone()
    };
    re.is_match(s)
}

pub fn unprocessable(errors: Vec<Value>) -> ApiError {
    ApiError::new(422, Value::Array(errors))
}

fn plural(n: usize, word: &str) -> String {
    if n == 1 { format!("{n} {word}") } else { format!("{n} {word}s") }
}

/// Nesting deeper than this is refused before it can exhaust the worker's stack. Python's `json.loads`
/// hit its recursion limit near the same depth, and FastAPI then answered 400.
const MAX_JSON_DEPTH: usize = 1000;
/// Message for a body nested past [`MAX_JSON_DEPTH`]; `read_body` turns it into FastAPI's 400.
pub const TOO_DEEP: &str = "maximum nesting depth exceeded";

/// Python's `json.loads` error for `text`: (message, character position), or None when it parses.
pub fn python_json_error(text: &str) -> Option<(String, usize)> {
    let chars: Vec<char> = text.chars().collect();
    let mut p = Parser { s: &chars, i: 0, depth: 0 };
    p.ws();
    if let Err(e) = p.value() {
        return Some(e);
    }
    p.ws();
    if p.i < chars.len() {
        return Some(("Extra data".into(), p.i));
    }
    None
}

struct Parser<'a> {
    s: &'a [char],
    i: usize,
    depth: usize,
}

type PResult = Result<(), (String, usize)>;

impl Parser<'_> {
    fn ws(&mut self) {
        while self.i < self.s.len() && matches!(self.s[self.i], ' ' | '\t' | '\n' | '\r') {
            self.i += 1;
        }
    }

    fn peek(&self) -> Option<char> {
        self.s.get(self.i).copied()
    }

    fn lit(&mut self, word: &str) -> bool {
        let w: Vec<char> = word.chars().collect();
        if self.s[self.i..].starts_with(&w) {
            self.i += w.len();
            true
        } else {
            false
        }
    }

    fn value(&mut self) -> PResult {
        let start = self.i;
        match self.peek() {
            Some('"') => self.string(),
            Some('{' | '[') => {
                if self.depth >= MAX_JSON_DEPTH {
                    return Err((TOO_DEEP.into(), start));
                }
                self.depth += 1;
                let r = if self.peek() == Some('{') { self.object() } else { self.array() };
                self.depth -= 1;
                r
            }
            Some('n') if self.lit("null") => Ok(()),
            Some('t') if self.lit("true") => Ok(()),
            Some('f') if self.lit("false") => Ok(()),
            Some('N') if self.lit("NaN") => Ok(()),
            Some('I') if self.lit("Infinity") => Ok(()),
            Some('-') if self.s[self.i..].starts_with(&['-', 'I']) && self.lit("-Infinity") => Ok(()),
            Some(c) if c == '-' || c.is_ascii_digit() => {
                if self.number() {
                    Ok(())
                } else {
                    Err(("Expecting value".into(), start))
                }
            }
            _ => Err(("Expecting value".into(), start)),
        }
    }

    fn number(&mut self) -> bool {
        let start = self.i;
        if self.peek() == Some('-') {
            self.i += 1;
        }
        match self.peek() {
            Some('0') => self.i += 1,
            Some(c) if c.is_ascii_digit() => {
                while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                    self.i += 1;
                }
            }
            _ => {
                self.i = start;
                return false;
            }
        }
        if self.peek() == Some('.') && self.s.get(self.i + 1).is_some_and(|c| c.is_ascii_digit()) {
            self.i += 1;
            while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                self.i += 1;
            }
        }
        if matches!(self.peek(), Some('e' | 'E')) {
            let save = self.i;
            self.i += 1;
            if matches!(self.peek(), Some('+' | '-')) {
                self.i += 1;
            }
            if self.peek().is_some_and(|c| c.is_ascii_digit()) {
                while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                    self.i += 1;
                }
            } else {
                self.i = save;
            }
        }
        true
    }

    fn string(&mut self) -> PResult {
        let start = self.i;
        self.i += 1;
        loop {
            let Some(c) = self.peek() else {
                return Err(("Unterminated string starting at".into(), start));
            };
            match c {
                '"' => {
                    self.i += 1;
                    return Ok(());
                }
                '\\' => {
                    let esc = self.i;
                    self.i += 1;
                    match self.peek() {
                        Some('"' | '\\' | '/' | 'b' | 'f' | 'n' | 'r' | 't') => self.i += 1,
                        Some('u') => {
                            let hex: String = self.s.iter().skip(self.i + 1).take(4).collect();
                            if hex.len() != 4 || !hex.chars().all(|h| h.is_ascii_hexdigit()) {
                                return Err(("Invalid \\uXXXX escape".into(), esc));
                            }
                            self.i += 5;
                        }
                        None => return Err(("Unterminated string starting at".into(), start)),
                        _ => return Err(("Invalid \\escape".into(), esc)),
                    }
                }
                c if (c as u32) < 0x20 => return Err(("Invalid control character at".into(), self.i)),
                _ => self.i += 1,
            }
        }
    }

    fn object(&mut self) -> PResult {
        self.i += 1;
        self.ws();
        if self.peek() == Some('}') {
            self.i += 1;
            return Ok(());
        }
        loop {
            if self.peek() != Some('"') {
                return Err(("Expecting property name enclosed in double quotes".into(), self.i));
            }
            self.string()?;
            self.ws();
            if self.peek() != Some(':') {
                return Err(("Expecting ':' delimiter".into(), self.i));
            }
            self.i += 1;
            self.ws();
            self.value()?;
            self.ws();
            match self.peek() {
                Some('}') => {
                    self.i += 1;
                    return Ok(());
                }
                Some(',') => {
                    let comma = self.i;
                    self.i += 1;
                    self.ws();
                    if self.peek() != Some('"') {
                        let msg = if self.peek() == Some('}') {
                            "Illegal trailing comma before end of object"
                        } else {
                            "Expecting property name enclosed in double quotes"
                        };
                        return Err((msg.into(), if self.peek() == Some('}') { comma } else { self.i }));
                    }
                }
                _ => return Err(("Expecting ',' delimiter".into(), self.i)),
            }
        }
    }

    fn array(&mut self) -> PResult {
        self.i += 1;
        self.ws();
        if self.peek() == Some(']') {
            self.i += 1;
            return Ok(());
        }
        loop {
            self.value()?;
            self.ws();
            match self.peek() {
                Some(']') => {
                    self.i += 1;
                    return Ok(());
                }
                Some(',') => {
                    let comma = self.i;
                    self.i += 1;
                    self.ws();
                    if self.peek() == Some(']') {
                        return Err(("Illegal trailing comma before end of array".into(), comma));
                    }
                }
                _ => return Err(("Expecting ',' delimiter".into(), self.i)),
            }
        }
    }
}

/// The request body as FastAPI reads it for a model parameter: None when empty, the parsed JSON when the
/// content type is JSON (or missing), else the raw text.
pub fn read_body(headers: &HeaderMap, bytes: &[u8]) -> Result<Option<Value>, ApiError> {
    if bytes.is_empty() {
        return Ok(None);
    }
    let ct = headers.get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase();
    let mime = ct.split(';').next().unwrap_or("").trim().to_string();
    let is_json = ct.is_empty()
        || mime
            .split_once('/')
            .is_some_and(|(main, sub)| main == "application" && (sub == "json" || sub.ends_with("+json")));
    let text = String::from_utf8_lossy(bytes).to_string();
    if !is_json {
        return Ok(Some(Value::String(text)));
    }
    // Valid JSON is parsed once; the slower Python-compatible scan only runs to explain a body serde_json refused.
    // Anything serde_json accepts also parses in Python, so the order does not change an answer.
    if let Ok(v) = serde_json::from_str::<Value>(&text) {
        return Ok(Some(v));
    }
    if let Some((msg, pos)) = python_json_error(&text) {
        if msg == TOO_DEEP {
            return Err(ApiError::new(400, json!("There was an error parsing the body")));
        }
        return Err(unprocessable(vec![err(
            "json_invalid",
            &["body".into(), pos.into()],
            "JSON decode error",
            json!({}),
            Some(json!({ "error": msg })),
        )]));
    }
    // NaN and Infinity parse in Python but not in serde_json; pydantic then rejects them as non-finite anyway.
    Ok(Some(Value::String(text)))
}

/// The field failed; its error is already in `Fields::errors`.
#[derive(Debug, Clone, Copy)]
pub struct Invalid;

/// String constraints of a pydantic field.
#[derive(Default, Clone, Copy)]
pub struct Str {
    pub min: Option<usize>,
    pub max: Option<usize>,
    pub pattern: Option<&'static str>,
    pub strip: bool,
}

/// Integer constraints; `strict` rejects strings, floats and booleans (`StrictInt`).
#[derive(Default, Clone, Copy)]
pub struct Int {
    pub strict: bool,
    pub gt: Option<i64>,
    pub ge: Option<i64>,
    pub lt: Option<i64>,
    pub le: Option<i64>,
}

/// Errors collected while reading one model, in field order (as pydantic reports them).
pub struct Fields {
    pub map: Map<String, Value>,
    root: Value,
    prefix: Vec<Value>,
    pub errors: Vec<Value>,
}

impl Fields {
    /// A body model: missing body and non-object bodies fail at once, as in pydantic.
    pub fn body(body: Option<Value>) -> Result<Fields, ApiError> {
        match body {
            None => Err(unprocessable(vec![err("missing", &["body".into()], "Field required", Value::Null, None)])),
            Some(Value::Object(map)) => {
                Ok(Fields { root: Value::Object(map.clone()), map, prefix: vec!["body".into()], errors: Vec::new() })
            }
            Some(other) => Err(unprocessable(vec![err(
                "model_attributes_type",
                &["body".into()],
                "Input should be a valid dictionary or object to extract fields from",
                other,
                None,
            )])),
        }
    }

    /// Query parameters as a flat string map, reported under `("query", name)`.
    pub fn query(raw: Option<&str>) -> Fields {
        let mut map = Map::new();
        // Starlette's QueryParams.get: a repeated name keeps its last value.
        for (k, v) in url_pairs(raw.unwrap_or("")) {
            map.insert(k, Value::String(v));
        }
        Fields { root: Value::Object(map.clone()), map, prefix: vec!["query".into()], errors: Vec::new() }
    }

    fn loc(&self, name: &str, extra: &[Value]) -> Vec<Value> {
        let mut l = self.prefix.clone();
        l.push(name.into());
        l.extend_from_slice(extra);
        l
    }

    fn push(&mut self, kind: &str, loc: Vec<Value>, msg: impl Into<String>, input: Value, ctx: Option<Value>) {
        self.errors.push(err(kind, &loc, msg, input, ctx));
    }

    fn missing(&mut self, name: &str) {
        let root = self.root.clone();
        self.push("missing", self.loc(name, &[]), "Field required", root, None);
    }

    /// The raw value: `Some(None)` for absent optional fields, None when required and absent (error recorded).
    pub fn get(&mut self, name: &str, required: bool) -> Option<Option<Value>> {
        match self.map.get(name) {
            Some(v) => Some(Some(v.clone())),
            None if required => {
                self.missing(name);
                None
            }
            None => Some(None),
        }
    }

    fn check_str(&mut self, loc: Vec<Value>, v: &Value, rule: Str) -> Option<String> {
        let Some(s) = v.as_str() else {
            self.push("string_type", loc, "Input should be a valid string", v.clone(), None);
            return None;
        };
        let s2 = if rule.strip { s.trim().to_string() } else { s.to_string() };
        let n = s2.chars().count();
        if let Some(min) = rule.min.filter(|m| n < *m) {
            let msg = format!("String should have at least {}", plural(min, "character"));
            self.push("string_too_short", loc, msg, v.clone(), Some(json!({ "min_length": min })));
            return None;
        }
        if let Some(max) = rule.max.filter(|m| n > *m) {
            let msg = format!("String should have at most {}", plural(max, "character"));
            self.push("string_too_long", loc, msg, v.clone(), Some(json!({ "max_length": max })));
            return None;
        }
        if let Some(p) = rule.pattern
            && !pattern_matches(p, &s2)
        {
            let msg = format!("String should match pattern '{p}'");
            self.push("string_pattern_mismatch", loc, msg, v.clone(), Some(json!({ "pattern": p })));
            return None;
        }
        Some(s2)
    }

    /// A required string field.
    pub fn string(&mut self, name: &str, rule: Str) -> Option<String> {
        let v = self.get(name, true)??;
        self.check_str(self.loc(name, &[]), &v, rule)
    }

    /// An optional string field (`str | None = None`): absent or null gives None.
    pub fn opt_string(&mut self, name: &str, rule: Str) -> Result<Option<String>, Invalid> {
        match self.map.get(name).cloned() {
            None | Some(Value::Null) => Ok(None),
            Some(v) => self.check_str(self.loc(name, &[]), &v, rule).map(Some).ok_or(Invalid),
        }
    }

    fn check_int(&mut self, loc: Vec<Value>, v: &Value, rule: Int) -> Option<i64> {
        let n = match v {
            Value::Number(n) if n.is_i64() => n.as_i64(),
            Value::Number(n) if rule.strict => {
                let _ = n;
                None
            }
            Value::Number(n) => match n.as_f64() {
                Some(f) if f.fract() == 0.0 && f.abs() < 9.2e18 => Some(f as i64),
                Some(_) => {
                    let msg = "Input should be a valid integer, got a number with a fractional part";
                    self.push("int_from_float", loc, msg, v.clone(), None);
                    return None;
                }
                None => None,
            },
            Value::Bool(b) if !rule.strict => Some(i64::from(*b)),
            Value::String(s) if !rule.strict => match s.trim().parse::<i64>() {
                Ok(n) => Some(n),
                Err(_) => {
                    let msg = "Input should be a valid integer, unable to parse string as an integer";
                    self.push("int_parsing", loc, msg, v.clone(), None);
                    return None;
                }
            },
            _ => None,
        };
        let Some(n) = n else {
            self.push("int_type", loc, "Input should be a valid integer", v.clone(), None);
            return None;
        };
        let checks: [(Option<i64>, bool, &str, &str); 4] = [
            (rule.gt, rule.gt.is_some_and(|g| n <= g), "greater_than", "greater than"),
            (rule.ge, rule.ge.is_some_and(|g| n < g), "greater_than_equal", "greater than or equal to"),
            (rule.lt, rule.lt.is_some_and(|g| n >= g), "less_than", "less than"),
            (rule.le, rule.le.is_some_and(|g| n > g), "less_than_equal", "less than or equal to"),
        ];
        for (bound, failed, kind, words) in checks {
            if let (Some(b), true) = (bound, failed) {
                let key = match kind {
                    "greater_than" => "gt",
                    "greater_than_equal" => "ge",
                    "less_than" => "lt",
                    _ => "le",
                };
                self.push(kind, loc, format!("Input should be {words} {b}"), v.clone(), Some(json!({ key: b })));
                return None;
            }
        }
        Some(n)
    }

    pub fn int(&mut self, name: &str, rule: Int) -> Option<i64> {
        let v = self.get(name, true)??;
        self.check_int(self.loc(name, &[]), &v, rule)
    }

    /// `list[int] | None` with an optional maximum length; items are checked first, then the length.
    pub fn opt_int_list(&mut self, name: &str, item: Int, max_len: Option<usize>) -> Result<Option<Vec<i64>>, Invalid> {
        let v = match self.map.get(name).cloned() {
            None | Some(Value::Null) => return Ok(None),
            Some(v) => v,
        };
        let Some(items) = v.as_array() else {
            self.push("list_type", self.loc(name, &[]), "Input should be a valid list", v.clone(), None);
            return Err(Invalid);
        };
        let before = self.errors.len();
        let out: Vec<i64> = items
            .iter()
            .enumerate()
            .filter_map(|(i, x)| self.check_int(self.loc(name, &[i.into()]), x, item))
            .collect();
        if self.errors.len() > before {
            return Err(Invalid);
        }
        if let Some(max) = max_len.filter(|m| out.len() > *m) {
            let msg = format!("List should have at most {} after validation, not {}", plural(max, "item"), out.len());
            let ctx = json!({ "field_type": "List", "max_length": max, "actual_length": out.len() });
            self.push("too_long", self.loc(name, &[]), msg, v.clone(), Some(ctx));
            return Err(Invalid);
        }
        Ok(Some(out))
    }

    /// A boolean query parameter with a default, parsed as pydantic does.
    pub fn query_bool(&mut self, name: &str, default: bool) -> Option<bool> {
        let Some(v) = self.map.get(name).cloned() else { return Some(default) };
        let s = v.as_str().unwrap_or("").to_lowercase();
        match s.as_str() {
            "1" | "on" | "t" | "true" | "y" | "yes" => Some(true),
            "0" | "off" | "f" | "false" | "n" | "no" => Some(false),
            _ => {
                let msg = "Input should be a valid boolean, unable to interpret input";
                self.push("bool_parsing", self.loc(name, &[]), msg, v, None);
                None
            }
        }
    }

    /// `extra="forbid"`: every key not in `allowed`, in body order.
    pub fn forbid_extra(&mut self, allowed: &[&str]) {
        let extra: Vec<(String, Value)> = self
            .map
            .iter()
            .filter(|(k, _)| !allowed.contains(&k.as_str()))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for (k, v) in extra {
            self.push("extra_forbidden", self.loc(&k, &[]), "Extra inputs are not permitted", v, None);
        }
    }

    /// Fail with every collected error.
    pub fn finish(self) -> Result<(), ApiError> {
        if self.errors.is_empty() { Ok(()) } else { Err(unprocessable(self.errors)) }
    }
}

/// `application/x-www-form-urlencoded` pairs, as Starlette parses a query string.
pub fn url_pairs(raw: &str) -> Vec<(String, String)> {
    let dec = |s: &str| percent_encoding::percent_decode_str(&s.replace('+', " ")).decode_utf8_lossy().to_string();
    raw.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (dec(k), dec(v))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::python_json_error;

    #[test]
    fn python_json_messages() {
        let e = |s: &str| python_json_error(s);
        assert_eq!(e("{bad json"), Some(("Expecting property name enclosed in double quotes".into(), 1)));
        assert_eq!(e(""), Some(("Expecting value".into(), 0)));
        assert_eq!(e("[1,]"), Some(("Illegal trailing comma before end of array".into(), 2)));
        assert_eq!(e("{\"a\" 1}"), Some(("Expecting ':' delimiter".into(), 5)));
        assert_eq!(e("[1 2]"), Some(("Expecting ',' delimiter".into(), 3)));
        assert_eq!(e("{} x"), Some(("Extra data".into(), 3)));
        assert_eq!(e("\"abc"), Some(("Unterminated string starting at".into(), 0)));
        assert_eq!(e("{\"a\": NaN, \"b\": -Infinity}"), None);
    }
    #[test]
    fn deep_nesting_is_refused_without_overflowing_the_stack() {
        let deep = "[".repeat(200_000);
        assert_eq!(python_json_error(&deep), Some((super::TOO_DEEP.into(), super::MAX_JSON_DEPTH)));
        let ok = format!("{}{}", "[".repeat(super::MAX_JSON_DEPTH), "]".repeat(super::MAX_JSON_DEPTH));
        assert_eq!(python_json_error(&ok), None);
    }
}
