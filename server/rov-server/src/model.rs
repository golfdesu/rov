//! A small, declarative stand-in for pydantic v2 models: validate JSON in lax mode with pydantic's error
//! types, messages and locations, and return the `model_dump()` value (fields in order, defaults filled in,
//! ints coerced to floats where the field is a float). Request bodies and response models both use it.

use serde_json::{Map, Number, Value, json};

/// A field type. Statics reference each other, so nested models are plain `&'static` links.
pub enum Ty {
    Any,
    Str(StrC),
    Int(IntC),
    Float(FloatC),
    Bool,
    StrLit(&'static [&'static str]),
    IntLit(&'static [i64]),
    /// `T | None`.
    Opt(&'static Ty),
    List {
        item: &'static Ty,
        min: Option<usize>,
        max: Option<usize>,
    },
    /// `dict[K, V]` with JSON string keys validated as `key` (an `Int` key keeps its canonical text).
    Dict {
        key: &'static Ty,
        val: &'static Ty,
        max: Option<usize>,
    },
    Model(&'static Model),
    /// Another static type, so a field can reuse it.
    Ref(&'static Ty),
    /// `tuple[A, B, ...]`: a list of exactly these items (dumped as a list).
    Tuple(&'static [&'static Ty]),
    /// An `AfterValidator` / `field_validator(mode="after")`: runs only when the inner type passed.
    After(&'static Ty, fn(Value) -> Result<Value, String>),
    /// A `field_validator(mode="before")`: rewrites the input before validation.
    Before(fn(&Value) -> Value, &'static Ty),
}

#[derive(Clone, Copy, Default)]
pub struct StrC {
    pub min: Option<usize>,
    pub max: Option<usize>,
    pub pattern: Option<&'static str>,
    pub strip: bool,
}

#[derive(Clone, Copy, Default)]
pub struct IntC {
    pub strict: bool,
    pub gt: Option<i64>,
    pub ge: Option<i64>,
    pub lt: Option<i64>,
    pub le: Option<i64>,
}

#[derive(Clone, Copy, Default)]
pub struct FloatC {
    pub finite: bool,
    pub gt: Option<f64>,
    pub ge: Option<f64>,
    pub lt: Option<f64>,
    pub le: Option<f64>,
}

/// `model_config["extra"]`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Extra {
    Ignore,
    Forbid,
    /// Unknown keys are kept, after the declared fields.
    Allow,
}

pub struct Field {
    pub name: &'static str,
    pub ty: Ty,
    /// None: required. Defaults are not validated, as in pydantic.
    pub default: Option<fn() -> Value>,
    /// `Field(description=...)`, for the OpenAPI spec.
    pub doc: Option<&'static str>,
}

impl Field {
    /// The field with a `description` in the OpenAPI spec.
    pub const fn doc(mut self, doc: &'static str) -> Self {
        self.doc = Some(doc);
        self
    }
}

/// A `model_validator(mode="after")` on the validated fields; the second map is the raw input (for
/// `model_fields_set`). Err holds the message.
pub type ModelCheck = fn(&mut Map<String, Value>, &Map<String, Value>) -> Result<(), String>;

pub struct Model {
    pub name: &'static str,
    pub fields: &'static [Field],
    pub extra: Extra,
    /// `model_validator(mode="after")` on the validated fields.
    pub after: Option<ModelCheck>,
}

pub const fn field(name: &'static str, ty: Ty) -> Field {
    Field { name, ty, default: None, doc: None }
}

pub const fn opt(name: &'static str, ty: Ty, default: fn() -> Value) -> Field {
    Field { name, ty, default: Some(default), doc: None }
}

pub fn null() -> Value {
    Value::Null
}
pub fn empty_list() -> Value {
    Value::Array(Vec::new())
}
pub fn empty_obj() -> Value {
    Value::Object(Map::new())
}
pub fn f_false() -> Value {
    Value::Bool(false)
}
pub fn zero() -> Value {
    json!(0)
}
pub fn one() -> Value {
    json!(1)
}
pub fn empty_str() -> Value {
    json!("")
}

pub type Loc = Vec<Value>;

/// Collected errors. The flag is FastAPI's `from_attributes=True` validation (request parameters, bodies and
/// responses): a non-object given for a model is then `model_attributes_type` at any depth.
pub struct Errors(pub Vec<Value>, pub bool);

impl Errors {
    pub fn push(&mut self, kind: &str, loc: &Loc, msg: impl Into<String>, input: &Value, ctx: Option<Value>) {
        let mut m = Map::new();
        m.insert("type".into(), kind.into());
        m.insert("loc".into(), Value::Array(loc.clone()));
        m.insert("msg".into(), msg.into().into());
        m.insert("input".into(), input.clone());
        if let Some(c) = ctx {
            m.insert("ctx".into(), c);
        }
        self.0.push(Value::Object(m));
    }

    fn value_error(&mut self, loc: &Loc, msg: &str, input: &Value) {
        self.push("value_error", loc, format!("Value error, {msg}"), input, Some(json!({ "error": {} })));
    }
}

fn with(loc: &Loc, part: impl Into<Value>) -> Loc {
    let mut l = loc.clone();
    l.push(part.into());
    l
}

fn plural(n: usize, word: &str) -> String {
    if n == 1 { format!("{n} {word}") } else { format!("{n} {word}s") }
}

/// `'a', 'b' or 'c'` as pydantic lists literal choices.
fn expected<T: std::fmt::Display>(items: &[T], quote: bool) -> String {
    let parts: Vec<String> = items.iter().map(|x| if quote { format!("'{x}'") } else { x.to_string() }).collect();
    match parts.len() {
        0 => String::new(),
        1 => parts[0].clone(),
        n => format!("{} or {}", parts[..n - 1].join(", "), parts[n - 1]),
    }
}

fn check_str(c: &StrC, v: &Value, loc: &Loc, e: &mut Errors) -> Option<Value> {
    let Some(s) = v.as_str() else {
        e.push("string_type", loc, "Input should be a valid string", v, None);
        return None;
    };
    let s = if c.strip { s.trim() } else { s };
    let n = s.chars().count();
    if let Some(min) = c.min.filter(|m| n < *m) {
        let msg = format!("String should have at least {}", plural(min, "character"));
        e.push("string_too_short", loc, msg, v, Some(json!({ "min_length": min })));
        return None;
    }
    if let Some(max) = c.max.filter(|m| n > *m) {
        let msg = format!("String should have at most {}", plural(max, "character"));
        e.push("string_too_long", loc, msg, v, Some(json!({ "max_length": max })));
        return None;
    }
    if let Some(p) = c.pattern
        && !crate::validate::pattern_matches(p, s)
    {
        e.push(
            "string_pattern_mismatch",
            loc,
            format!("String should match pattern '{p}'"),
            v,
            Some(json!({ "pattern": p })),
        );
        return None;
    }
    Some(Value::String(s.to_string()))
}

/// The lax integer value of `v`, or an error.
pub fn lax_int(v: &Value, strict: bool) -> Result<i64, (&'static str, &'static str)> {
    const INT: (&str, &str) = ("int_type", "Input should be a valid integer");
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                return Ok(i);
            }
            if strict {
                return Err(INT);
            }
            match n.as_f64() {
                Some(f) if f.fract() == 0.0 && f.abs() < 9.2e18 => Ok(f as i64),
                Some(f) if f.is_finite() => {
                    Err(("int_from_float", "Input should be a valid integer, got a number with a fractional part"))
                }
                _ => Err(("finite_number", "Input should be a finite number")),
            }
        }
        Value::Bool(b) if !strict => Ok(i64::from(*b)),
        Value::String(s) if !strict => s
            .trim()
            .parse::<i64>()
            .map_err(|_| ("int_parsing", "Input should be a valid integer, unable to parse string as an integer")),
        _ => Err(INT),
    }
}

fn bounds_err<T: Copy + PartialOrd + std::fmt::Display + Into<Value>>(
    n: T,
    gt: Option<T>,
    ge: Option<T>,
    lt: Option<T>,
    le: Option<T>,
) -> Option<(&'static str, String, Value)> {
    if let Some(b) = gt.filter(|b| n <= *b) {
        return Some(("greater_than", format!("Input should be greater than {b}"), json!({ "gt": b.into() })));
    }
    if let Some(b) = ge.filter(|b| n < *b) {
        return Some((
            "greater_than_equal",
            format!("Input should be greater than or equal to {b}"),
            json!({ "ge": b.into() }),
        ));
    }
    if let Some(b) = lt.filter(|b| n >= *b) {
        return Some(("less_than", format!("Input should be less than {b}"), json!({ "lt": b.into() })));
    }
    if let Some(b) = le.filter(|b| n > *b) {
        return Some((
            "less_than_equal",
            format!("Input should be less than or equal to {b}"),
            json!({ "le": b.into() }),
        ));
    }
    None
}

fn check_int(c: &IntC, v: &Value, loc: &Loc, e: &mut Errors) -> Option<Value> {
    let n = match lax_int(v, c.strict) {
        Ok(n) => n,
        Err((kind, msg)) => {
            e.push(kind, loc, msg, v, None);
            return None;
        }
    };
    if let Some((kind, msg, ctx)) = bounds_err(n, c.gt, c.ge, c.lt, c.le) {
        e.push(kind, loc, msg, v, Some(ctx));
        return None;
    }
    Some(json!(n))
}

fn check_float(c: &FloatC, v: &Value, loc: &Loc, e: &mut Errors) -> Option<Value> {
    let f = match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::String(s) => match s.trim().parse::<f64>() {
            Ok(f) if !s.trim().is_empty() => f,
            _ => {
                e.push(
                    "float_parsing",
                    loc,
                    "Input should be a valid number, unable to parse string as a number",
                    v,
                    None,
                );
                return None;
            }
        },
        _ => {
            e.push("float_type", loc, "Input should be a valid number", v, None);
            return None;
        }
    };
    if c.finite && !f.is_finite() {
        e.push("finite_number", loc, "Input should be a finite number", v, None);
        return None;
    }
    if let Some((kind, msg, ctx)) = bounds_err(f, c.gt, c.ge, c.lt, c.le) {
        e.push(kind, loc, msg, v, Some(ctx));
        return None;
    }
    match Number::from_f64(f) {
        Some(n) => Some(Value::Number(n)),
        None => {
            e.push("finite_number", loc, "Input should be a finite number", v, None);
            None
        }
    }
}

fn check_bool(v: &Value, loc: &Loc, e: &mut Errors) -> Option<Value> {
    match v {
        Value::Bool(b) => Some(Value::Bool(*b)),
        Value::Number(n) if n.as_i64() == Some(0) || n.as_f64() == Some(0.0) => Some(Value::Bool(false)),
        Value::Number(n) if n.as_i64() == Some(1) || n.as_f64() == Some(1.0) => Some(Value::Bool(true)),
        Value::Number(_) => {
            e.push("bool_parsing", loc, "Input should be a valid boolean, unable to interpret input", v, None);
            None
        }
        Value::String(s) => match s.to_lowercase().as_str() {
            "1" | "on" | "t" | "true" | "y" | "yes" => Some(Value::Bool(true)),
            "0" | "off" | "f" | "false" | "n" | "no" => Some(Value::Bool(false)),
            _ => {
                e.push("bool_parsing", loc, "Input should be a valid boolean, unable to interpret input", v, None);
                None
            }
        },
        _ => {
            e.push("bool_type", loc, "Input should be a valid boolean", v, None);
            None
        }
    }
}

fn len_err(kind: &str, field_type: &str, n: usize, actual: usize, at_least: bool) -> (String, Value) {
    let unit = "item";
    let msg = format!(
        "{} should have {} {} after validation, not {actual}",
        field_type,
        if at_least { "at least" } else { "at most" },
        plural(n, unit)
    );
    let key = if kind == "too_short" { "min_length" } else { "max_length" };
    (msg, json!({ "field_type": field_type, key: n, "actual_length": actual }))
}

/// Validate `v` as `ty` at `loc`; errors go to `e`; the dumped value on success.
pub const MAX_COLLECTION_ERRORS: usize = 50;

pub(crate) fn validate(ty: &Ty, v: &Value, loc: &Loc, e: &mut Errors) -> Option<Value> {
    match ty {
        Ty::Any => Some(v.clone()),
        Ty::Str(c) => check_str(c, v, loc, e),
        Ty::Int(c) => check_int(c, v, loc, e),
        Ty::Float(c) => check_float(c, v, loc, e),
        Ty::Bool => check_bool(v, loc, e),
        Ty::StrLit(opts) => match v.as_str().filter(|s| opts.contains(s)) {
            Some(s) => Some(Value::String(s.to_string())),
            None => {
                let exp = expected(opts, true);
                e.push("literal_error", loc, format!("Input should be {exp}"), v, Some(json!({ "expected": exp })));
                None
            }
        },
        Ty::IntLit(opts) => match lax_int(v, false).ok().filter(|n| opts.contains(n) && !v.is_string()) {
            Some(n) => Some(json!(n)),
            None => {
                let exp = expected(opts, false);
                e.push("literal_error", loc, format!("Input should be {exp}"), v, Some(json!({ "expected": exp })));
                None
            }
        },
        Ty::Opt(inner) => {
            if v.is_null() {
                Some(Value::Null)
            } else {
                validate(inner, v, loc, e)
            }
        }
        Ty::List { item, min, max } => {
            let Some(items) = v.as_array() else {
                e.push("list_type", loc, "Input should be a valid list", v, None);
                return None;
            };
            if let Some(m) = max.filter(|m| items.len() > m.saturating_mul(2).max(m.saturating_add(32))) {
                let (msg, ctx) = len_err("too_long", "List", m, items.len(), false);
                e.push("too_long", loc, msg, &json!(format!("<list len={}>", items.len())), Some(ctx));
                return None;
            }
            let before = e.0.len();
            let mut out = Vec::with_capacity(items.len());
            for (i, x) in items.iter().enumerate() {
                if let Some(item_out) = validate(item, x, &with(loc, i), e) {
                    out.push(item_out);
                }
                if e.0.len() - before >= MAX_COLLECTION_ERRORS {
                    break;
                }
            }
            if e.0.len() > before {
                return None;
            }
            if let Some(m) = min.filter(|m| out.len() < *m) {
                let (msg, ctx) = len_err("too_short", "List", m, out.len(), true);
                e.push("too_short", loc, msg, v, Some(ctx));
                return None;
            }
            if let Some(m) = max.filter(|m| out.len() > *m) {
                let (msg, ctx) = len_err("too_long", "List", m, out.len(), false);
                e.push("too_long", loc, msg, v, Some(ctx));
                return None;
            }
            Some(Value::Array(out))
        }
        Ty::Dict { key, val, max } => {
            let Some(obj) = v.as_object() else {
                e.push("dict_type", loc, "Input should be a valid dictionary", v, None);
                return None;
            };
            if let Some(m) = max.filter(|m| obj.len() > m.saturating_mul(2).max(m.saturating_add(32))) {
                let (msg, ctx) = len_err("too_long", "Dictionary", m, obj.len(), false);
                e.push("too_long", loc, msg, &json!(format!("<dict len={}>", obj.len())), Some(ctx));
                return None;
            }
            let before = e.0.len();
            let mut out = Map::new();
            for (k, x) in obj {
                let kv = Value::String(k.clone());
                let key_out = validate(key, &kv, &with(&with(loc, k.as_str()), "[key]"), e);
                let val_out = validate(val, x, &with(loc, k.as_str()), e);
                if let (Some(ko), Some(vo)) = (key_out, val_out) {
                    let ks = match ko {
                        Value::String(s) => s,
                        other => other.to_string(),
                    };
                    out.insert(ks, vo);
                }
                if e.0.len() - before >= MAX_COLLECTION_ERRORS {
                    break;
                }
            }
            if e.0.len() > before {
                return None;
            }
            if let Some(m) = max.filter(|m| out.len() > *m) {
                let (msg, ctx) = len_err("too_long", "Dictionary", m, out.len(), false);
                e.push("too_long", loc, msg, v, Some(ctx));
                return None;
            }
            Some(Value::Object(out))
        }
        Ty::Model(m) => validate_model(m, v, loc, e, false),
        Ty::Ref(inner) => validate(inner, v, loc, e),
        Ty::Tuple(items) => {
            let Some(arr) = v.as_array() else {
                e.push("tuple_type", loc, "Input should be a valid tuple", v, None);
                return None;
            };
            let before = e.0.len();
            let mut out = Vec::new();
            for (i, ty) in items.iter().enumerate() {
                match arr.get(i) {
                    Some(x) => out.extend(validate(ty, x, &with(loc, i), e)),
                    None => e.push("missing", &with(loc, i), "Field required", v, None),
                }
            }
            if arr.len() > items.len() {
                let n = items.len();
                let msg =
                    format!("Tuple should have at most {} after validation, not {}", plural(n, "item"), arr.len());
                let ctx = json!({ "field_type": "Tuple", "max_length": n, "actual_length": arr.len() });
                e.push("too_long", loc, msg, v, Some(ctx));
            }
            (e.0.len() == before).then_some(Value::Array(out))
        }
        Ty::After(inner, f) => {
            let out = validate(inner, v, loc, e)?;
            match f(out) {
                Ok(x) => Some(x),
                Err(msg) => {
                    e.value_error(loc, &msg, v);
                    None
                }
            }
        }
        Ty::Before(f, inner) => validate(inner, &f(v), loc, e),
    }
}

/// Validate an object against `m`. `top` reports a non-object as FastAPI does for a body parameter.
pub fn validate_model(m: &Model, v: &Value, loc: &Loc, e: &mut Errors, top: bool) -> Option<Value> {
    let Some(obj) = v.as_object() else {
        if top || e.1 {
            e.push(
                "model_attributes_type",
                loc,
                "Input should be a valid dictionary or object to extract fields from",
                v,
                None,
            );
        } else {
            let msg = format!("Input should be a valid dictionary or instance of {}", m.name);
            e.push("model_type", loc, msg, v, Some(json!({ "class_name": m.name })));
        }
        return None;
    };
    let before = e.0.len();
    let mut out = Map::new();
    for f in m.fields {
        match obj.get(f.name) {
            Some(x) => {
                if let Some(val) = validate(&f.ty, x, &with(loc, f.name), e) {
                    out.insert(f.name.to_string(), val);
                }
            }
            None => match f.default {
                Some(d) => {
                    out.insert(f.name.to_string(), d());
                }
                None => e.push("missing", &with(loc, f.name), "Field required", v, None),
            },
        }
    }
    for (k, x) in obj {
        if m.extra == Extra::Ignore || m.fields.iter().any(|f| f.name == k) {
            continue;
        }
        if m.extra == Extra::Forbid {
            e.push("extra_forbidden", &with(loc, k.as_str()), "Extra inputs are not permitted", x, None);
        } else {
            out.insert(k.clone(), x.clone());
        }
    }
    if e.0.len() > before {
        return None;
    }
    if let Some(after) = m.after
        && let Err(msg) = after(&mut out, obj)
    {
        e.value_error(loc, &msg, v);
        return None;
    }
    Some(Value::Object(out))
}

/// A request body model: the validated `model_dump()`, or the FastAPI 422.
pub fn body(m: &Model, body: Option<Value>) -> Result<Value, crate::error::ApiError> {
    let loc: Loc = vec!["body".into()];
    let mut e = Errors(Vec::new(), true);
    let Some(v) = body else {
        e.push("missing", &loc, "Field required", &Value::Null, None);
        return Err(crate::validate::unprocessable(e.0));
    };
    match validate_model(m, &v, &loc, &mut e, true) {
        Some(out) if e.0.is_empty() => Ok(out),
        _ => Err(crate::validate::unprocessable(e.0)),
    }
}

/// `Model.model_validate(v).model_dump()` without a location prefix; None when invalid.
pub fn dump(m: &Model, v: &Value) -> Option<Value> {
    let mut e = Errors(Vec::new(), true);
    validate_model(m, v, &Vec::new(), &mut e, false).filter(|_| e.0.is_empty())
}

/// Validate `value` as the response model and send its dump, or HTTP 500 when invalid.
pub fn respond(m: &Model, value: &Value) -> crate::error::ApiResult<crate::error::PyJson> {
    dump(m, value)
        .map(crate::error::PyJson::ok)
        .ok_or_else(|| crate::error::ApiError::new(500, "Internal Server Error"))
}

/// Like `dump`, but returns pydantic's error list (no location prefix) on failure.
pub fn check(m: &Model, v: &Value) -> Result<Value, Vec<Value>> {
    let mut e = Errors(Vec::new(), false);
    match validate_model(m, v, &Vec::new(), &mut e, false) {
        Some(out) if e.0.is_empty() => Ok(out),
        _ => Err(e.0),
    }
}

/// Query parameters declared as model fields: a missing required one reports `input: null`, as FastAPI does.
pub fn query(m: &Model, raw: Option<&str>) -> Result<Map<String, Value>, crate::error::ApiError> {
    params(m, &crate::validate::Fields::query(raw).map, "query")
}

/// Parameters from one source (`query`, `path`, `header`) declared as model fields.
pub fn params(
    m: &Model,
    pairs: &Map<String, Value>,
    source: &str,
) -> Result<Map<String, Value>, crate::error::ApiError> {
    let mut e = Errors(Vec::new(), true);
    let out = collect_params(m, pairs, source, &mut e);
    if e.0.is_empty() { Ok(out) } else { Err(crate::validate::unprocessable(e.0)) }
}

/// Path parameters, then the body, as FastAPI validates an endpoint: one 422 lists the errors of both.
pub fn path_and_body(
    path_m: &Model,
    pairs: &Map<String, Value>,
    body_m: &Model,
    body: Option<Value>,
) -> Result<(Map<String, Value>, Value), crate::error::ApiError> {
    let mut e = Errors(Vec::new(), true);
    let path = collect_params(path_m, pairs, "path", &mut e);
    let loc: Loc = vec!["body".into()];
    let out = match body {
        None => {
            e.push("missing", &loc, "Field required", &Value::Null, None);
            None
        }
        Some(v) => validate_model(body_m, &v, &loc, &mut e, true),
    };
    match out {
        Some(b) if e.0.is_empty() => Ok((path, b)),
        _ => Err(crate::validate::unprocessable(e.0)),
    }
}

fn collect_params(m: &Model, pairs: &Map<String, Value>, source: &str, e: &mut Errors) -> Map<String, Value> {
    let mut out = Map::new();
    for f in m.fields {
        let loc: Loc = vec![source.into(), f.name.into()];
        match (pairs.get(f.name), f.default) {
            (Some(v), _) => {
                if let Some(x) = validate(&f.ty, v, &loc, e) {
                    out.insert(f.name.to_string(), x);
                }
            }
            (None, Some(d)) => {
                out.insert(f.name.to_string(), d());
            }
            (None, None) => e.push("missing", &loc, "Field required", &Value::Null, None),
        }
    }
    out
}
