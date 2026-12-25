//! Google and Discord sign-in: PKCE login redirects, a signed state cookie, the token
//! exchange and Google ID token verification as `google.oauth2.id_token.verify_oauth2_token` does it.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{RawQuery, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use hmac::{Hmac, KeyInit, Mac};
use rov_db::DbError;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::auth::{cookie, session_set_cookie};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult};
use crate::security::is_same_or_allowed_origin;
use crate::state::{AppState, blocking};
use crate::stripe::quote_plus;
use crate::validate::Fields;

const STATE_COOKIE: &str = "rov_oauth_state";
const STATE_TTL_SECONDS: i64 = 600;
const TIMEOUT: Duration = Duration::from_secs(10);
const CLOCK_SKEW_SECONDS: i64 = 60;
const GOOGLE_ISSUERS: [&str; 2] = ["accounts.google.com", "https://accounts.google.com"];

struct Provider {
    name: &'static str,
    authorize_url: &'static str,
    scope: &'static str,
    extra: &'static [(&'static str, &'static str)],
}

const GOOGLE: Provider = Provider {
    name: "google",
    authorize_url: "https://accounts.google.com/o/oauth2/v2/auth",
    scope: "openid email profile",
    extra: &[("prompt", "select_account")],
};

const DISCORD: Provider = Provider {
    name: "discord",
    authorize_url: "https://discord.com/oauth2/authorize",
    scope: "identify email",
    extra: &[],
};

fn client_id<'a>(st: &'a AppState, p: &Provider) -> &'a str {
    if p.name == "discord" { &st.config.discord_client_id } else { &st.config.google_client_id }
}

fn client_secret<'a>(st: &'a AppState, p: &Provider) -> &'a str {
    if p.name == "discord" { &st.config.discord_client_secret } else { &st.config.google_client_secret }
}

fn enabled(st: &AppState, p: &Provider) -> bool {
    if p.name == "discord" { st.config.discord_oauth_enabled() } else { st.config.google_oauth_enabled() }
}

fn hmac_hex(secret: &str, msg: &[u8]) -> String {
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(secret.as_bytes()).expect("any key length");
    mac.update(msg);
    hex::encode(mac.finalize().into_bytes())
}

/// `hmac.compare_digest` on the UTF-8 bytes.
fn matches_secret(expected: &str, received: &str) -> bool {
    let (a, b) = (expected.as_bytes(), received.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `json.dumps(payload, separators=(",", ":"), sort_keys=True)`, base64 (with padding) and an HMAC.
fn sign_state(st: &AppState, p: &Provider, payload: &Map<String, Value>) -> String {
    let sorted: std::collections::BTreeMap<&String, &Value> = payload.iter().collect();
    let raw = rov_core::pyjson::dumps_compact(&serde_json::to_value(sorted).unwrap_or_default());
    let b64 = URL_SAFE.encode(raw.as_bytes());
    let sig = hmac_hex(client_secret(st, p), b64.as_bytes());
    format!("{b64}.{sig}")
}

fn verify_state(st: &AppState, p: &Provider, token: Option<&str>) -> Option<Map<String, Value>> {
    let (b64, sig) = token?.split_once('.')?;
    if !matches_secret(&hmac_hex(client_secret(st, p), b64.as_bytes()), sig) {
        return None;
    }
    let padded = format!("{b64}{}", "=".repeat((4 - b64.len() % 4) % 4));
    let raw = URL_SAFE.decode(padded.as_bytes()).ok()?;
    let parsed: Map<String, Value> = serde_json::from_slice(&raw).ok()?;
    let exp = parsed.get("exp").and_then(Value::as_f64).unwrap_or(0.0) as i64;
    if parsed.get("provider").and_then(Value::as_str) != Some(p.name) || exp <= st.db.now() {
        return None;
    }
    Some(parsed)
}

/// `_resolve_oauth_redirect_uri`: the configured callback, else this host's.
fn redirect_uri(st: &AppState, ctx: &Ctx, p: &Provider) -> String {
    let explicit = if p.name == "discord" { &st.config.discord_redirect_uri } else { &st.config.google_redirect_uri };
    if !explicit.is_empty() {
        return explicit.clone();
    }
    let cfg = &st.config;
    let host = ctx.header("host").unwrap_or("").trim().to_string();
    if !host.is_empty() {
        let scheme = if ctx.is_https(cfg) { "https" } else { "http" };
        let candidate = format!("{scheme}://{host}");
        if is_same_or_allowed_origin(cfg, &ctx.headers, &ctx.peer, &candidate) || !cfg.is_production() {
            return format!("{candidate}/auth/{}/callback", p.name);
        }
    }
    format!("http://{host}/auth/{}/callback", p.name)
}

/// `http.cookies` quoting: a value with characters outside the legal set is double-quoted.
fn cookie_value(v: &str) -> String {
    let legal = |c: char| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~:".contains(c);
    if !v.is_empty() && v.chars().all(legal) { v.to_string() } else { format!("\"{v}\"") }
}

fn state_cookie(p: &Provider, value: Option<&str>, secure: bool) -> HeaderValue {
    let mut s = match value {
        Some(v) => format!(
            "{STATE_COOKIE}={}; HttpOnly; Max-Age={STATE_TTL_SECONDS}; Path=/auth/{}; SameSite=lax",
            cookie_value(v),
            p.name
        ),
        None => format!(
            "{STATE_COOKIE}=\"\"; expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Max-Age=0; Path=/auth/{}; SameSite=lax",
            p.name
        ),
    };
    if secure {
        s.push_str("; Secure");
    }
    HeaderValue::from_str(&s).expect("cookie is ASCII")
}

fn redirect(location: &str, cookies: Vec<HeaderValue>) -> Response {
    let mut r = StatusCode::FOUND.into_response();
    let h = r.headers_mut();
    h.insert(header::LOCATION, HeaderValue::from_str(location).unwrap_or(HeaderValue::from_static("/")));
    for c in cookies {
        h.append(header::SET_COOKIE, c);
    }
    r
}

fn error_redirect(st: &AppState, ctx: &Ctx, p: &Provider, reason: &str) -> Response {
    let secure = ctx.is_https(&st.config);
    redirect(&format!("/?auth_error={reason}"), vec![state_cookie(p, None, secure)])
}

fn start_login(st: &AppState, ctx: &Ctx, p: &Provider) -> ApiResult<Response> {
    let label = if p.name == "discord" { "Discord" } else { "Google" };
    if !enabled(st, p) {
        return Err(ApiError::new(503, format!("{label} login is not configured")));
    }
    let uri = redirect_uri(st, ctx, p);
    let ip = ctx.client_ip(&st.config);
    if !st.limiters.auth.check_and_record(&format!("oauth:{}:{ip}", p.name)) {
        return Err(ApiError::new(429, "Too many login attempts, please try again in a minute"));
    }
    let state = st.db.token_urlsafe(24);
    let verifier = st.db.token_urlsafe(48);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut params: Vec<(&str, &str)> = vec![
        ("client_id", client_id(st, p)),
        ("redirect_uri", &uri),
        ("response_type", "code"),
        ("scope", p.scope),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ];
    params.extend(p.extra.iter().copied());
    let location = format!("{}?{}", p.authorize_url, form(&params));
    let mut payload = Map::new();
    payload.insert("provider".into(), json!(p.name));
    payload.insert("state".into(), json!(state));
    payload.insert("verifier".into(), json!(verifier));
    payload.insert("exp".into(), json!(st.db.now() + STATE_TTL_SECONDS));
    let signed = sign_state(st, p, &payload);
    Ok(redirect(&location, vec![state_cookie(p, Some(&signed), ctx.is_https(&st.config))]))
}

/// `urlencode(pairs)`.
fn form(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", quote_plus(k), quote_plus(v))).collect::<Vec<_>>().join("&")
}

/// One HTTP call to a provider: the status and parsed JSON body. Any failure is the provider failing.
fn call(method: &str, url: &str, form_body: Option<String>, bearer: Option<&str>) -> Result<(u16, Value), ()> {
    static OAUTH_HTTP: std::sync::LazyLock<reqwest::Client> =
        std::sync::LazyLock::new(|| reqwest::Client::builder().timeout(TIMEOUT).build().expect("reqwest client"));
    let rt = tokio::runtime::Handle::current();
    rt.block_on(async {
        let mut rb = if method == "POST" { OAUTH_HTTP.post(url) } else { OAUTH_HTTP.get(url) };
        if let Some(b) = form_body {
            rb = rb.header("Content-Type", "application/x-www-form-urlencoded").body(b);
        }
        if let Some(t) = bearer {
            rb = rb.header("Authorization", format!("Bearer {t}"));
        }
        let resp = rb.send().await.map_err(|_| ())?;
        let status = resp.status().as_u16();
        let text = resp.text().await.map_err(|_| ())?;
        Ok((status, serde_json::from_str(&text).map_err(|_| ())?))
    })
}

/// Python `str(value or "")` for a JSON value.
fn py_str(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) if n.as_f64() != Some(0.0) => match n.as_i64() {
            Some(i) => i.to_string(),
            None => rov_core::pyfloat::py_repr(n.as_f64().unwrap_or(0.0)),
        },
        Some(Value::Bool(true)) => "True".into(),
        _ => String::new(),
    }
}

fn segment(s: &str) -> Option<Value> {
    let padded = format!("{s}{}", "=".repeat((4 - s.len() % 4) % 4));
    serde_json::from_slice(&URL_SAFE.decode(padded.as_bytes()).ok()?).ok()
}

/// `id_token.verify_oauth2_token(token, request, client_id, clock_skew_in_seconds=60)`: the claims, or None.
fn verify_google_id_token(st: &AppState, token: &str) -> Option<Map<String, Value>> {
    let (status, certs) = call("GET", &st.config.google_certs_url, None, None).ok()?;
    if status != 200 {
        return None;
    }
    let parts: Vec<&str> = token.split('.').collect();
    let [h, p, sig] = parts.as_slice() else { return None };
    let header = segment(h)?.as_object()?.clone();
    let payload = segment(p)?.as_object()?.clone();
    if header.get("alg").and_then(Value::as_str) != Some("RS256") {
        return None;
    }
    let keys: Vec<&Value> = certs.get("keys")?.as_array()?.iter().collect();
    let kid = header.get("kid").filter(|k| !py_str(Some(k)).is_empty());
    let candidates: Vec<&Value> = match kid {
        Some(k) => vec![*keys.iter().find(|key| key.get("kid") == Some(k))?],
        None => keys,
    };
    let message = format!("{h}.{p}");
    let verified = candidates.iter().any(|key| {
        let (Some(n), Some(e)) = (key.get("n").and_then(Value::as_str), key.get("e").and_then(Value::as_str)) else {
            return false;
        };
        jsonwebtoken::DecodingKey::from_rsa_components(n, e)
            .ok()
            .and_then(|k| {
                jsonwebtoken::crypto::verify(sig, message.as_bytes(), &k, jsonwebtoken::Algorithm::RS256).ok()
            })
            .unwrap_or(false)
    });
    if !verified {
        return None;
    }
    let now = st.db.now() as f64;
    let iat = payload.get("iat")?.as_f64()?;
    let exp = payload.get("exp")?.as_f64()?;
    if now < iat - CLOCK_SKEW_SECONDS as f64 || exp + (CLOCK_SKEW_SECONDS as f64) < now {
        return None;
    }
    if payload.get("aud").and_then(Value::as_str) != Some(st.config.google_client_id.as_str()) {
        return None;
    }
    let iss = payload.get("iss")?.as_str()?;
    GOOGLE_ISSUERS.contains(&iss).then_some(payload)
}

enum Failure {
    Failed,
    Unverified,
    Full,
}

impl From<DbError> for Failure {
    fn from(e: DbError) -> Self {
        match e {
            DbError::Runtime(_) => Failure::Full,
            other => {
                eprintln!("OAuth callback error: {other:?}");
                Failure::Failed
            }
        }
    }
}

fn google_session(st: &AppState, code: &str, verifier: &str, uri: &str) -> Result<String, Failure> {
    let cfg = &st.config;
    let body = form(&[
        ("code", code),
        ("client_id", &cfg.google_client_id),
        ("client_secret", &cfg.google_client_secret),
        ("redirect_uri", uri),
        ("grant_type", "authorization_code"),
        ("code_verifier", verifier),
    ]);
    let (status, data) = call("POST", &cfg.google_token_url, Some(body), None).map_err(|_| Failure::Failed)?;
    let raw = py_str(data.as_object().ok_or(Failure::Failed)?.get("id_token"));
    if status >= 400 || raw.is_empty() {
        return Err(Failure::Failed);
    }
    let info = verify_google_id_token(st, &raw).ok_or(Failure::Failed)?;
    if info.get("email_verified") != Some(&Value::Bool(true)) {
        return Err(Failure::Unverified);
    }
    let name = py_str(info.get("name"));
    let (user, is_new) =
        st.db.upsert_google_user_with_status(&py_str(info.get("sub")), &py_str(info.get("email")), Some(&name))?;
    if is_new {
        crate::admin_notify::notify_signup(st, &user, "google");
    }
    Ok(st.db.create_session(user.id, None)?)
}

fn discord_session(st: &AppState, code: &str, verifier: &str, uri: &str) -> Result<String, Failure> {
    let cfg = &st.config;
    let base = cfg.discord_api_base.trim_end_matches('/');
    let body = form(&[
        ("client_id", &cfg.discord_client_id),
        ("client_secret", &cfg.discord_client_secret),
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", uri),
        ("code_verifier", verifier),
    ]);
    let (status, data) =
        call("POST", &format!("{base}/oauth2/token"), Some(body), None).map_err(|_| Failure::Failed)?;
    let access = py_str(data.as_object().ok_or(Failure::Failed)?.get("access_token"));
    if status >= 400 || access.is_empty() {
        return Err(Failure::Failed);
    }
    let (status, profile) =
        call("GET", &format!("{base}/users/@me"), None, Some(&access)).map_err(|_| Failure::Failed)?;
    let profile = profile.as_object().filter(|_| status < 400).ok_or(Failure::Failed)?;
    let id = py_str(profile.get("id"));
    if id.is_empty() {
        return Err(Failure::Failed);
    }
    let username = py_str(profile.get("username"));
    let global = py_str(profile.get("global_name"));
    let display = if global.is_empty() { username.clone() } else { global };
    let email = py_str(profile.get("email"));
    let verified = profile.get("verified").is_some_and(|v| match v {
        Value::Bool(b) => *b,
        Value::Null => false,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    });
    let email = (!email.is_empty()).then_some(email.as_str());
    let (user, is_new) =
        st.db.upsert_oauth_user_with_status("discord", &id, email, Some(&username), Some(&display), verified)?;
    if is_new {
        crate::admin_notify::notify_signup(st, &user, "discord");
    }
    Ok(st.db.create_session(user.id, None)?)
}

fn callback(st: &AppState, ctx: &Ctx, p: &Provider, query: Option<&str>) -> Response {
    let q = Fields::query(query).map;
    let get = |k: &str| q.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let (code, state, error) = (get("code"), get("state"), get("error"));
    if !enabled(st, p) {
        return error_redirect(st, ctx, p, &format!("{}_unavailable", p.name));
    }
    if !error.is_empty() {
        let reason = if error == "access_denied" { "cancelled" } else { "failed" };
        return error_redirect(st, ctx, p, &format!("{}_{reason}", p.name));
    }
    let key = format!("{}:{}", if p.name == "discord" { "dcb" } else { "gcb" }, ctx.client_ip(&st.config));
    if !st.limiters.auth.check_and_record(&key) {
        return error_redirect(st, ctx, p, "rate_limited");
    }
    let stored = verify_state(st, p, cookie(&ctx.headers, STATE_COOKIE));
    let invalid = if p.name == "discord" { "discord_invalid_state" } else { "invalid_state" };
    let Some(stored) = stored else { return error_redirect(st, ctx, p, invalid) };
    if code.is_empty() || state.is_empty() || !matches_secret(&py_str(stored.get("state")), &state) {
        return error_redirect(st, ctx, p, invalid);
    }
    let verifier = py_str(stored.get("verifier"));
    let uri = redirect_uri(st, ctx, p);
    let result = if p.name == "discord" {
        discord_session(st, &code, &verifier, &uri)
    } else {
        google_session(st, &code, &verifier, &uri)
    };
    match result {
        Ok(token) => {
            let secure = ctx.is_https(&st.config);
            redirect("/", vec![session_set_cookie(Some(&token), secure), state_cookie(p, None, secure)])
        }
        Err(Failure::Full) => error_redirect(st, ctx, p, "registration_full"),
        Err(Failure::Unverified) => error_redirect(st, ctx, p, "email_unverified"),
        Err(Failure::Failed) => error_redirect(st, ctx, p, &format!("{}_failed", p.name)),
    }
}

pub async fn google_login(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<Response> {
    blocking(&st, move |st| start_login(st, &ctx, &GOOGLE)).await
}

pub async fn discord_login(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<Response> {
    blocking(&st, move |st| start_login(st, &ctx, &DISCORD)).await
}

pub async fn google_callback(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> Response {
    blocking(&st, move |st| callback(st, &ctx, &GOOGLE, q.as_deref())).await
}

pub async fn discord_callback(State(st): State<Arc<AppState>>, ctx: Ctx, RawQuery(q): RawQuery) -> Response {
    blocking(&st, move |st| callback(st, &ctx, &DISCORD, q.as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookie_quoting_follows_http_cookies() {
        assert_eq!(cookie_value("abc.def-_"), "abc.def-_");
        assert_eq!(cookie_value("eyJ9==.ab"), "\"eyJ9==.ab\"");
    }
}
