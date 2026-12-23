//! Health, hero list, draft steps and the public text pages.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use rov_core::draft_steps::DRAFT_STEPS;
use rov_core::pyfloat::py_round;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson};
use crate::state::AppState;

/// JSON the browser keeps but checks on every use, so new tiers show at once after a deploy.
pub fn revalidated_json(ctx: &Ctx, body: Vec<u8>, etag: Option<String>) -> Response {
    // Weak: the proxy compresses the body.
    let etag = etag.unwrap_or_else(|| format!("W/\"{}\"", &hex::encode(Sha256::digest(&body))[..20]));
    let matched = ctx.header("if-none-match").is_some_and(|h| h.split(',').any(|t| t.trim() == etag));
    let mut r = if matched { StatusCode::NOT_MODIFIED.into_response() } else { body.into_response() };
    let h = r.headers_mut();
    if !matched {
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, no-cache"));
    h.insert(header::ETAG, HeaderValue::from_str(&etag).unwrap());
    r
}

/// Serve pre-serialized static JSON with a precomputed weak ETag (zero-copy `Bytes` clone, no per-request hash).
pub fn revalidated_bytes(ctx: &Ctx, body: &Bytes, etag: &str) -> Response {
    let matched = ctx.header("if-none-match").is_some_and(|h| h.split(',').any(|t| t.trim() == etag));
    let mut r = if matched { StatusCode::NOT_MODIFIED.into_response() } else { body.clone().into_response() };
    let h = r.headers_mut();
    if !matched {
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, no-cache"));
    h.insert(header::ETAG, HeaderValue::from_str(etag).unwrap());
    r
}

pub async fn health(State(st): State<Arc<AppState>>) -> PyJson {
    let mut out = Map::new();
    out.insert("status".into(), "healthy".into());
    out.insert("model_loaded".into(), true.into());
    if !st.config.is_production() {
        out.insert("architecture".into(), st.predictor.architecture.clone().into());
        out.insert("num_heroes".into(), st.predictor.hero_names.len().into());
        out.insert("val_loss".into(), json!(py_round(st.val_loss, 5)));
        if let Some(meta) = st.dataset_metadata() {
            out.insert("dataset_metadata".into(), meta);
        }
    }
    PyJson::ok(Value::Object(out))
}

pub async fn heroes(State(st): State<Arc<AppState>>, ctx: Ctx) -> Response {
    let (body, etag) = if st.config.is_production() { &st.heroes_json_public } else { &st.heroes_json_dev };
    revalidated_bytes(&ctx, body, etag)
}

pub async fn draft_steps() -> PyJson {
    let steps: Vec<Value> = DRAFT_STEPS
        .iter()
        .map(|s| {
            json!({
                "step": s.idx, "phase": s.phase,
                "action": if s.action == 1 { "pick" } else { "ban" },
                "side": if s.side == 0 { "blue" } else { "red" },
            })
        })
        .collect();
    PyJson::ok(json!({ "steps": steps }))
}

/// A public text file from the built UI, falling back to `src/frontend/public`.
pub(crate) fn public_text(st: &AppState, name: &str) -> Option<String> {
    [st.config.frontend_dist().join(name), st.config.frontend_dir().join("public").join(name)]
        .iter()
        .find(|p| p.is_file())
        .and_then(|p| std::fs::read_to_string(p).ok())
}

fn text(body: String, content_type: &'static str) -> Response {
    let mut r = body.into_response();
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    r
}

pub async fn privacy(State(st): State<Arc<AppState>>) -> ApiResult<Response> {
    public_text(&st, "privacy.html")
        .map(|t| text(t, "text/html; charset=utf-8"))
        .ok_or_else(|| ApiError::new(404, "Privacy policy page not found"))
}

pub async fn robots(State(st): State<Arc<AppState>>) -> ApiResult<Response> {
    public_text(&st, "robots.txt")
        .map(|t| text(t, "text/plain; charset=utf-8"))
        .ok_or_else(|| ApiError::new(404, "robots.txt not found"))
}
