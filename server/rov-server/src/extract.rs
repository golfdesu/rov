//! Typed request extraction, domain validation, and route-layer feature guards.

use std::collections::HashMap;
use std::marker::PhantomData;
use std::sync::{Arc, LazyLock, Mutex};

use axum::body::Bytes;
use axum::extract::{FromRequest, FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use indexmap::IndexMap;
use regex::Regex;
use rov_db::AuthUser;
use serde::de::{self, DeserializeOwned, IgnoredAny, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use utoipa::openapi::schema::{ObjectBuilder, Schema, SchemaType, Type};
use utoipa::openapi::{OneOfBuilder, RefOr};
use utoipa::{PartialSchema, ToSchema};

use crate::auth::{admin_user, optional_user, required_user};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::state::{AppState, blocking};

/// Maximum JSON container nesting depth accepted before returning 400 (prevents stack overflow DoS).
pub const MAX_JSON_DEPTH: usize = 1000;

/// One structured validation error item inside `{"detail": [...]}` (422 Unprocessable Entity).
#[derive(Debug, Clone, Serialize)]
pub struct ValidationIssue {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub loc: Vec<Value>,
    pub msg: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<Value>,
}

/// Collection of validation errors returned as a 422 response with `detail: ValidationIssue[]`.
#[derive(Debug, Default)]
pub struct ValidationErrors(pub Vec<ValidationIssue>);

impl ValidationErrors {
    pub fn new() -> Self {
        Self(Vec::new())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn push(&mut self, kind: &'static str, loc: &[&str], msg: impl Into<String>) {
        self.0.push(ValidationIssue {
            kind,
            loc: loc.iter().map(|s| Value::String((*s).to_string())).collect(),
            msg: msg.into(),
            input: None,
        });
    }

    pub fn push_with_input(&mut self, kind: &'static str, loc: &[&str], msg: impl Into<String>, input: Value) {
        self.0.push(ValidationIssue {
            kind,
            loc: loc.iter().map(|s| Value::String((*s).to_string())).collect(),
            msg: msg.into(),
            input: Some(input),
        });
    }

    pub fn merge_prefix(&mut self, prefix: &str, other: ValidationErrors) {
        for mut issue in other.0 {
            issue.loc.insert(0, Value::String(prefix.to_string()));
            self.0.push(issue);
        }
    }

    pub fn finish(self) -> ApiResult<()> {
        if self.0.is_empty() { Ok(()) } else { Err(ApiError::new(422, json!(self.0))) }
    }

    pub fn into_api_error(self) -> ApiError {
        ApiError::new(422, json!(self.0))
    }

    pub fn check_str(
        &mut self,
        field: &str,
        value: &str,
        min: Option<usize>,
        max: Option<usize>,
        pattern: Option<&'static str>,
    ) {
        let len = value.chars().count();
        if let Some(m) = min
            && len < m
        {
            self.push("string_too_short", &["body", field], format!("String should have at least {m} character(s)"));
            return;
        }
        if let Some(m) = max
            && len > m
        {
            self.push("string_too_long", &["body", field], format!("String should have at most {m} character(s)"));
            return;
        }
        if let Some(p) = pattern
            && !pattern_matches(p, value)
        {
            self.push("string_pattern_mismatch", &["body", field], format!("String should match pattern '{p}'"));
        }
    }

    pub fn check_i64(&mut self, field: &str, value: i64, gt: Option<i64>, ge: Option<i64>, le: Option<i64>) {
        if let Some(b) = gt
            && value <= b
        {
            self.push("greater_than", &["body", field], format!("Input should be greater than {b}"));
        }
        if let Some(b) = ge
            && value < b
        {
            self.push("greater_than_equal", &["body", field], format!("Input should be greater than or equal to {b}"));
        }
        if let Some(b) = le
            && value > b
        {
            self.push("less_than_equal", &["body", field], format!("Input should be less than or equal to {b}"));
        }
    }

    pub fn check_finite(&mut self, field: &str, value: f64, ge: Option<f64>, le: Option<f64>) {
        if !value.is_finite() {
            self.push("finite_number", &["body", field], "Input should be a finite number");
            return;
        }
        if let Some(b) = ge
            && value < b
        {
            self.push("greater_than_equal", &["body", field], format!("Input should be greater than or equal to {b}"));
        }
        if let Some(b) = le
            && value > b
        {
            self.push("less_than_equal", &["body", field], format!("Input should be less than or equal to {b}"));
        }
    }

    pub fn check_str_list(
        &mut self,
        field: &str,
        items: &[String],
        min_items: Option<usize>,
        max_items: Option<usize>,
        min_chars: Option<usize>,
        max_chars: Option<usize>,
    ) {
        if let Some(m) = min_items
            && items.len() < m
        {
            self.push("too_short", &["body", field], format!("List should have at least {m} item(s)"));
        }
        if let Some(m) = max_items
            && items.len() > m
        {
            self.push_with_input(
                "too_long",
                &["body", field],
                format!("List should have at most {m} items, not {}", items.len()),
                json!(format!("<list len={}>", items.len())),
            );
            return;
        }
        for s in items {
            let n = s.chars().count();
            if let Some(m) = min_chars
                && n < m
            {
                self.push(
                    "string_too_short",
                    &["body", field],
                    format!("String should have at least {m} character(s)"),
                );
                break;
            }
            if let Some(m) = max_chars
                && n > m
            {
                self.push("string_too_long", &["body", field], format!("String should have at most {m} character(s)"));
                break;
            }
        }
    }

    pub fn check_pick_lanes(&mut self, field: &str, map: &IndexMap<String, String>, max: usize) {
        if map.len() > max {
            self.push("too_long", &["body", field], format!("Dictionary should have at most {max} items"));
            return;
        }
        for (k, v) in map {
            let n = k.chars().count();
            if k.trim().is_empty() {
                self.push("value_error", &["body", field], "Empty hero name in pickLanes");
                return;
            }
            if n > 64 {
                self.push("string_too_long", &["body", field], "String should have at most 64 characters");
                return;
            }
            if !rov_core::predictor::tables::LANE_KEYS.contains(&v.as_str()) {
                self.push("literal_error", &["body", field], format!("Invalid lane '{v}'"));
                return;
            }
        }
    }
}

/// Domain validation hook run immediately after serde deserialization.
pub trait Validate: Sized {
    fn validate(&mut self) -> Result<(), ValidationErrors> {
        Ok(())
    }
}

/// Compile and cache regex patterns used by field validation.
pub fn pattern_matches(pattern: &'static str, s: &str) -> bool {
    static CACHE: LazyLock<Mutex<HashMap<&'static str, Regex>>> = LazyLock::new(Default::default);
    let re = {
        let mut cache = CACHE.lock().unwrap_or_else(|p| p.into_inner());
        cache.entry(pattern).or_insert_with(|| Regex::new(pattern).unwrap_or_else(|e| panic!("{pattern}: {e}"))).clone()
    };
    re.is_match(s)
}

/// Iterative JSON nesting depth check that refuses > `max_depth` containers without touching recursion stack.
pub fn check_json_depth(bytes: &[u8], max_depth: usize) -> ApiResult<()> {
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for &b in bytes {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' | b'[' => {
                depth += 1;
                if depth > max_depth {
                    return Err(ApiError::new(400, "There was an error parsing the body"));
                }
            }
            b'}' | b']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    Ok(())
}

fn parse_too_long_marker(msg: &str) -> Option<(usize, usize)> {
    let rest = msg.split("__TOO_LONG__:").nth(1)?;
    let mut parts = rest.split(':');
    let total = parts.next()?.parse().ok()?;
    let max_part = parts.next()?.split(|c: char| !c.is_ascii_digit()).next()?;
    let max = max_part.parse().ok()?;
    Some((total, max))
}

fn is_json_content_type(headers: &HeaderMap) -> bool {
    let ct = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase();
    if ct.is_empty() {
        return true;
    }
    let mime = ct.split(';').next().unwrap_or("").trim();
    mime.split_once('/').is_some_and(|(main, sub)| main == "application" && (sub == "json" || sub.ends_with("+json")))
}

/// Parse and validate raw HTTP request bytes into a typed request struct.
pub fn parse_json_body<T: DeserializeOwned + Validate>(headers: &HeaderMap, bytes: &[u8]) -> ApiResult<T> {
    if bytes.is_empty() {
        let mut errs = ValidationErrors::new();
        errs.push("missing", &["body"], "Field required");
        return Err(errs.into_api_error());
    }
    if !is_json_content_type(headers) {
        let mut errs = ValidationErrors::new();
        errs.push("model_attributes_type", &["body"], "Input should be a valid JSON object");
        return Err(errs.into_api_error());
    }
    check_json_depth(bytes, MAX_JSON_DEPTH)?;
    let Ok(text) = std::str::from_utf8(bytes) else {
        let mut errs = ValidationErrors::new();
        errs.push("json_invalid", &["body"], "Request body must be valid UTF-8 JSON");
        return Err(errs.into_api_error());
    };
    if !text.trim_start().starts_with('{') {
        if let Err(e) = serde_json::from_str::<serde::de::IgnoredAny>(text) {
            let mut errs = ValidationErrors::new();
            errs.push("json_invalid", &["body"], e.to_string());
            return Err(errs.into_api_error());
        }
        let mut errs = ValidationErrors::new();
        errs.push("model_attributes_type", &["body"], "Input should be a valid JSON object");
        return Err(errs.into_api_error());
    }
    let mut parsed: T = serde_json::from_str(text).map_err(|e| {
        let msg = e.to_string();
        if let Some((total, max)) = parse_too_long_marker(&msg) {
            let mut errs = ValidationErrors::new();
            errs.push_with_input(
                "too_long",
                &["body"],
                format!("List should have at most {max} items, not {total}"),
                json!(format!("<list len={total}>")),
            );
            return errs.into_api_error();
        }
        let kind = if e.is_syntax() || e.is_eof() { "json_invalid" } else { "value_error" };
        let mut errs = ValidationErrors::new();
        errs.push(kind, &["body"], msg);
        errs.into_api_error()
    })?;
    parsed.validate().map_err(ValidationErrors::into_api_error)?;
    Ok(parsed)
}

/// Axum extractor that validates JSON depth, deserializes `T`, and runs `Validate::validate()`.
pub struct ValidatedJson<T>(pub T);

impl<S, T> FromRequest<S> for ValidatedJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned + Validate + Send,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let headers = req.headers().clone();
        let bytes = Bytes::from_request(req, state)
            .await
            .map_err(|_| ApiError::new(400, "There was an error parsing the body"))?;
        parse_json_body(&headers, &bytes).map(ValidatedJson)
    }
}

/// Deserialize a bounded `Vec<T>` without allocating or validating items beyond `MAX`.
pub fn de_bounded_vec<'de, D, T, const MAX: usize>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    struct BoundedVisitor<T, const MAX: usize>(PhantomData<T>);

    impl<'de, T: DeserializeOwned, const MAX: usize> Visitor<'de> for BoundedVisitor<T, MAX> {
        type Value = Vec<T>;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "a list of at most {MAX} items")
        }

        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            let cap = seq.size_hint().unwrap_or(0).min(MAX).min(64);
            let mut raw = Vec::with_capacity(cap);
            while let Some(item) = seq.next_element::<Value>()? {
                if raw.len() == MAX {
                    let mut total = MAX + 1;
                    while seq.next_element::<IgnoredAny>()?.is_some() {
                        total += 1;
                    }
                    return Err(de::Error::custom(format!("__TOO_LONG__:{total}:{MAX}")));
                }
                raw.push(item);
            }
            let mut out = Vec::with_capacity(raw.len());
            for v in raw {
                out.push(serde_json::from_value(v).map_err(de::Error::custom)?);
            }
            Ok(out)
        }
    }

    deserializer.deserialize_seq(BoundedVisitor::<T, MAX>(PhantomData))
}

/// Deserialize an optional bounded `Option<Vec<T>>`.
pub fn de_opt_bounded_vec<'de, D, T, const MAX: usize>(deserializer: D) -> Result<Option<Vec<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: DeserializeOwned,
{
    struct OptBoundedVisitor<T, const MAX: usize>(PhantomData<T>);

    impl<'de, T: DeserializeOwned, const MAX: usize> Visitor<'de> for OptBoundedVisitor<T, MAX> {
        type Value = Option<Vec<T>>;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "null or a list of at most {MAX} items")
        }

        fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_some<D2: Deserializer<'de>>(self, deserializer: D2) -> Result<Self::Value, D2::Error> {
            de_bounded_vec::<D2, T, MAX>(deserializer).map(Some)
        }
    }

    deserializer.deserialize_option(OptBoundedVisitor::<T, MAX>(PhantomData))
}

/// Distinguishes omitted PATCH/PUT fields from explicit `null` clears and concrete values.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum PatchField<T> {
    #[default]
    Missing,
    Null,
    Value(T),
}

impl<T> PatchField<T> {
    pub fn is_present(&self) -> bool {
        !matches!(self, PatchField::Missing)
    }

    pub fn is_null(&self) -> bool {
        matches!(self, PatchField::Null)
    }

    pub fn as_option(&self) -> Option<Option<&T>> {
        match self {
            PatchField::Missing => None,
            PatchField::Null => Some(None),
            PatchField::Value(v) => Some(Some(v)),
        }
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for PatchField<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Option::<T>::deserialize(deserializer).map(|opt| match opt {
            Some(v) => PatchField::Value(v),
            None => PatchField::Null,
        })
    }
}

impl<T: PartialSchema> utoipa::__dev::ComposeSchema for PatchField<T> {
    fn compose(_: Vec<RefOr<Schema>>) -> RefOr<Schema> {
        RefOr::T(Schema::OneOf(
            OneOfBuilder::new()
                .item(T::schema())
                .item(ObjectBuilder::new().schema_type(SchemaType::Type(Type::Null)).build())
                .build(),
        ))
    }
}

impl<T: ToSchema> ToSchema for PatchField<T> {}

/// Parse a positive signed 64-bit SQLite ID from a path parameter (`1..=i64::MAX`).
pub fn parse_positive_i64(raw: &str, field: &str) -> ApiResult<i64> {
    match raw.trim().parse::<i64>() {
        Ok(n) if n > 0 => Ok(n),
        _ => {
            let mut errs = ValidationErrors::new();
            errs.push("int_parsing", &["path", field], format!("{field} must be a positive 64-bit integer"));
            Err(errs.into_api_error())
        }
    }
}

/// Parse URL query parameters with last-value-wins semantics (matching Starlette).
pub fn parse_query_map(raw: Option<&str>) -> IndexMap<String, String> {
    let mut out = IndexMap::new();
    for (k, v) in form_urlencoded::parse(raw.unwrap_or("").as_bytes()) {
        out.insert(k.into_owned(), v.into_owned());
    }
    out
}

pub fn parse_query_bool(q: &IndexMap<String, String>, name: &str, default: bool) -> ApiResult<bool> {
    let Some(raw) = q.get(name) else { return Ok(default) };
    match raw.to_lowercase().as_str() {
        "1" | "on" | "t" | "true" | "y" | "yes" => Ok(true),
        "0" | "off" | "f" | "false" | "n" | "no" => Ok(false),
        _ => {
            let mut errs = ValidationErrors::new();
            errs.push("bool_parsing", &["query", name], "Input should be a valid boolean");
            Err(errs.into_api_error())
        }
    }
}

pub fn parse_query_i64(q: &IndexMap<String, String>, name: &str, default: i64, min: i64, max: i64) -> ApiResult<i64> {
    let Some(raw) = q.get(name) else { return Ok(default) };
    let Ok(n) = raw.trim().parse::<i64>() else {
        let mut errs = ValidationErrors::new();
        errs.push("int_parsing", &["query", name], "Input should be a valid integer");
        return Err(errs.into_api_error());
    };
    if !(min..=max).contains(&n) {
        let mut errs = ValidationErrors::new();
        errs.push("value_error", &["query", name], format!("Input should be between {min} and {max}"));
        return Err(errs.into_api_error());
    }
    Ok(n)
}

/// Route-layer guard for `/billing/*` sub-router: returns 404 when billing is disabled.
pub async fn require_billing_mw(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    if st.config.billing_enabled() { next.run(req).await } else { ApiError::not_found().into_response() }
}

/// Route-layer guard for `/combat/*` sub-router: returns 404 in production.
pub async fn require_development_mw(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    if st.config.is_production() { ApiError::not_found().into_response() } else { next.run(req).await }
}

/// Authenticated user extractor (401 when not signed in).
pub struct AuthUserExt(pub AuthUser);

impl FromRequestParts<Arc<AppState>> for AuthUserExt {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &Arc<AppState>) -> Result<Self, Self::Rejection> {
        let ctx = Ctx::from_request_parts(parts, state).await.expect("infallible");
        blocking(state, move |st| required_user(st, &ctx)).await.map(AuthUserExt)
    }
}

/// Optional authenticated user extractor (`None` for guests).
pub struct OptionalUserExt(pub Option<AuthUser>);

impl FromRequestParts<Arc<AppState>> for OptionalUserExt {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &Arc<AppState>) -> Result<Self, Self::Rejection> {
        let ctx = Ctx::from_request_parts(parts, state).await.expect("infallible");
        blocking(state, move |st| optional_user(st, &ctx)).await.map(OptionalUserExt)
    }
}

/// Admin-only extractor (404 for guests and non-admin accounts).
pub struct AdminUserExt(pub AuthUser);

impl FromRequestParts<Arc<AppState>> for AdminUserExt {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &Arc<AppState>) -> Result<Self, Self::Rejection> {
        let ctx = Ctx::from_request_parts(parts, state).await.expect("infallible");
        blocking(state, move |st| admin_user(st, &ctx)).await.map(AdminUserExt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deep_nesting_is_refused_without_overflowing_the_stack() {
        let deep = vec![b'['; 200_000];
        let err = check_json_depth(&deep, MAX_JSON_DEPTH).unwrap_err();
        assert_eq!(err.status.as_u16(), 400);
        let ok = format!("{}{}", "[".repeat(MAX_JSON_DEPTH), "]".repeat(MAX_JSON_DEPTH));
        assert!(check_json_depth(ok.as_bytes(), MAX_JSON_DEPTH).is_ok());
        let in_str = format!("\"{}\"", "[".repeat(5000));
        assert!(check_json_depth(in_str.as_bytes(), MAX_JSON_DEPTH).is_ok());
    }
}
