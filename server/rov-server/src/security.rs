//! Request guards: client address, HTTPS and origin checks, the production
//! lockdown, the body size limit and the security headers.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use http_body_util::BodyExt;
use serde_json::json;

use crate::config::Config;
use crate::error::PyJson;
use crate::state::AppState;

pub const SECURITY_HEADERS: [(&str, &str); 7] = [
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
    ("referrer-policy", "no-referrer"),
    ("permissions-policy", "camera=(), microphone=(), geolocation=()"),
    ("x-permitted-cross-domain-policies", "none"),
    ("cross-origin-opener-policy", "same-origin"),
    (
        "content-security-policy",
        "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' https://cloudflareinsights.com https://us.i.posthog.com https://eu.i.posthog.com https://us-assets.i.posthog.com https://eu-assets.i.posthog.com; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    ),
];

const PROD_BLOCKED_PREFIXES: [&str; 8] =
    ["/docs/", "/redoc/", "/openapi.json/", "/heroes-media", "/items-media", "/items/", "/enchantments/", "/skills/"];
const PROD_BLOCKED_EXACT: [&str; 7] =
    ["/docs", "/redoc", "/openapi.json", "/dataset_metadata.json", "/items", "/enchantments", "/skills"];
const NO_STORE_PREFIXES: [&str; 19] = [
    "/health",
    "/auth/",
    "/draft/session",
    "/draft/ranked-pool",
    "/draft/practice-history",
    "/draft/game-plan",
    "/draft/replay-review",
    "/predict",
    "/practice/predict",
    "/combat/",
    "/tier-lists",
    "/survey/",
    "/feedback",
    "/inbox",
    "/announcements",
    "/telemetry/",
    "/admin/",
    "/billing",
    "/rooms",
];
pub const MAX_PROD_BODY_BYTES: usize = 256 * 1024;
pub const MAX_DRAFT_SESSION_BODY_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_PRACTICE_HISTORY_BODY_BYTES: usize = 2 * 1024 * 1024;

/// The TCP peer, or `testclient` when the request did not come through a socket (as Starlette's TestClient).
pub fn peer(req_ext: &axum::http::Extensions) -> String {
    req_ext.get::<ConnectInfo<SocketAddr>>().map_or_else(|| "testclient".into(), |c| c.0.ip().to_string())
}

fn is_private(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || o[0] == 0
                || (o[0] == 192 && o[1] == 0 && o[2] == 0 && o[3] < 8)
                || (o[0] == 192 && o[1] == 0 && o[2] == 2)
                || (o[0] == 198 && (o[1] & 0xfe) == 18)
                || (o[0] == 198 && o[1] == 51 && o[2] == 100)
                || (o[0] == 203 && o[1] == 0 && o[2] == 113)
                || o[0] >= 240
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            v6.is_loopback() || v6.is_unspecified() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80
        }
    }
}

fn in_network(ip: &IpAddr, rule: &str) -> Option<bool> {
    let (net, bits) = rule.split_once('/')?;
    let net: IpAddr = net.parse().ok()?;
    let bits: u32 = bits.parse().ok()?;
    Some(match (ip, net) {
        (IpAddr::V4(a), IpAddr::V4(b)) if bits <= 32 => {
            let mask = if bits == 0 { 0 } else { u32::MAX << (32 - bits) };
            (u32::from(*a) & mask) == (u32::from(b) & mask)
        }
        (IpAddr::V6(a), IpAddr::V6(b)) if bits <= 128 => {
            let mask = if bits == 0 { 0 } else { u128::MAX << (128 - bits) };
            (u128::from(*a) & mask) == (u128::from(b) & mask)
        }
        _ => false,
    })
}

pub fn is_trusted_proxy(cfg: &Config, host: &str) -> bool {
    let raw = host.trim().to_lowercase();
    if raw.is_empty() {
        return false;
    }
    let trusted = &cfg.trusted_proxies;
    if raw == "localhost" {
        return trusted.iter().any(|t| t == "loopback" || t == "localhost" || t == "127.0.0.1");
    }
    let Ok(ip) = raw.parse::<IpAddr>() else { return false };
    trusted.iter().any(|rule| match rule.as_str() {
        "loopback" => ip.is_loopback(),
        "private" => ip.is_loopback() || is_private(&ip),
        r if r.contains('/') => in_network(&ip, r).unwrap_or(false),
        r => r.parse::<IpAddr>().is_ok_and(|x| x == ip),
    })
}

fn parse_valid_ip(raw: &str) -> Option<String> {
    raw.trim().parse::<IpAddr>().ok().map(|ip| ip.to_string())
}

pub fn header_str<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("")
}

/// The client address: Cloudflare's or the last untrusted forwarded address behind a trusted proxy.
pub fn client_ip(cfg: &Config, h: &HeaderMap, peer: &str) -> String {
    if is_trusted_proxy(cfg, peer) {
        let cf = header_str(h, "cf-connecting-ip").trim();
        if let Some(ip) = (!cf.is_empty()).then(|| parse_valid_ip(cf.split(',').next().unwrap_or(""))).flatten() {
            return ip;
        }
        let parts: Vec<&str> =
            header_str(h, "x-forwarded-for").split(',').map(str::trim).filter(|p| !p.is_empty()).collect();
        if let Some(ip) = parts.iter().rev().filter_map(|p| parse_valid_ip(p)).find(|ip| !is_trusted_proxy(cfg, ip)) {
            return ip;
        }
        if let Some(ip) = parts.iter().rev().find_map(|p| parse_valid_ip(p)) {
            return ip;
        }
    }
    if peer.is_empty() { "unknown".into() } else { peer.into() }
}

pub fn is_https(cfg: &Config, h: &HeaderMap, peer: &str) -> bool {
    if is_trusted_proxy(cfg, peer) {
        let proto = header_str(h, "x-forwarded-proto").split(',').next().unwrap_or("").trim().to_lowercase();
        if proto == "https" {
            return true;
        }
    }
    if cfg.is_production() {
        let host = header_str(h, "host").split(':').next().unwrap_or("").trim().to_lowercase();
        if !host.is_empty() && !matches!(host.as_str(), "127.0.0.1" | "localhost" | "testserver") {
            return true;
        }
    }
    false
}

/// `scheme://netloc` of an http(s) URL, lowercased; None for anything else.
pub fn extract_origin(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let (scheme, rest) = raw.split_once("://")?;
    let scheme = scheme.to_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let netloc = rest.split(['/', '?', '#']).next().unwrap_or("");
    if netloc.is_empty() {
        return None;
    }
    Some(format!("{scheme}://{}", netloc.to_lowercase()))
}

pub fn is_same_or_allowed_origin(cfg: &Config, h: &HeaderMap, peer: &str, candidate: &str) -> bool {
    let mut allowed: Vec<String> = cfg.cors_origins.iter().map(|o| o.trim_end_matches('/').to_lowercase()).collect();
    let host = header_str(h, "host").trim().to_lowercase();
    if !host.is_empty() {
        let scheme = if is_https(cfg, h, peer) { "https" } else { "http" };
        allowed.push(format!("{scheme}://{host}"));
        allowed.push(format!("http://{host}"));
    }
    allowed.contains(&candidate.trim_end_matches('/').to_lowercase())
}

/// Lowercased path with percent-encoding, backslashes, repeated slashes and dot segments resolved.
pub fn normalize_request_path(raw: &str) -> String {
    let decoded = percent_encoding::percent_decode_str(raw).decode_utf8_lossy();
    let cleaned = if decoded.is_empty() { "/".to_string() } else { decoded.replace('\\', "/") };
    let mut parts: Vec<&str> = Vec::new();
    for seg in cleaned.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    format!("/{}", parts.join("/")).to_lowercase()
}

fn deny(status: u16, detail: &str) -> Response {
    let mut r = PyJson(axum::http::StatusCode::from_u16(status).unwrap(), json!({ "detail": detail })).into_response();
    for (k, v) in SECURITY_HEADERS {
        r.headers_mut().insert(k, HeaderValue::from_static(v));
    }
    r
}

/// Production lockdown, cross-site write checks, security headers and `no-store` on private routes.
pub async fn security_and_lockdown(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    let cfg = &st.config;
    let norm = normalize_request_path(req.uri().path());
    let prod = cfg.is_production();
    if prod
        && (PROD_BLOCKED_EXACT.contains(&norm.as_str())
            || PROD_BLOCKED_PREFIXES.iter().any(|p| norm.starts_with(p))
            || (!cfg.billing_enabled() && (norm == "/billing" || norm.starts_with("/billing/"))))
    {
        return deny(404, "Not Found");
    }
    let peer = peer(req.extensions());
    if prod && matches!(*req.method(), Method::POST | Method::PUT | Method::PATCH | Method::DELETE) {
        let h = req.headers();
        let origin = header_str(h, "origin").trim();
        if !origin.is_empty() {
            if !extract_origin(origin).is_some_and(|o| is_same_or_allowed_origin(cfg, h, &peer, &o)) {
                return deny(403, "Forbidden origin");
            }
        } else if crate::auth::session_cookie(h).is_some() {
            let referer = header_str(h, "referer").trim();
            if !referer.is_empty()
                && !extract_origin(referer).is_some_and(|o| is_same_or_allowed_origin(cfg, h, &peer, &o))
            {
                return deny(403, "Forbidden referer");
            }
        }
    }
    let https = is_https(cfg, req.headers(), &peer);
    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    for (k, v) in SECURITY_HEADERS {
        if !headers.contains_key(k) {
            let value = if k == "content-security-policy" && !prod {
                HeaderValue::from_str(&v.replace(
                    "img-src 'self' data: blob:;",
                    "img-src 'self' https://cdngarenanow-a.akamaihd.net data: blob:;",
                ))
                .unwrap()
            } else {
                HeaderValue::from_static(v)
            };
            headers.insert(k, value);
        }
    }
    if prod && https && !headers.contains_key(header::STRICT_TRANSPORT_SECURITY) {
        headers
            .insert(header::STRICT_TRANSPORT_SECURITY, HeaderValue::from_static("max-age=31536000; includeSubDomains"));
    }
    if NO_STORE_PREFIXES.iter().any(|p| norm.starts_with(p)) && !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    resp
}

/// How much of a refused body is read before answering 413.
const REFUSED_BODY_DRAIN_BYTES: usize = 1 << 20;

/// Caps production request bodies (by `Content-Length` and by the bytes actually received).
pub async fn max_body_size(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    if !st.config.is_production() || !matches!(*req.method(), Method::POST | Method::PUT | Method::PATCH) {
        return next.run(req).await;
    }
    let norm = normalize_request_path(req.uri().path());
    let limit = match (req.method() == Method::PUT, norm.as_str()) {
        (true, "/draft/session") => MAX_DRAFT_SESSION_BODY_BYTES,
        (true, "/draft/practice-history") => MAX_PRACTICE_HISTORY_BODY_BYTES,
        _ => MAX_PROD_BODY_BYTES,
    };
    if let Some(raw) = req.headers().get(header::CONTENT_LENGTH) {
        match raw.to_str().ok().and_then(|s| s.trim().parse::<i64>().ok()) {
            Some(n) if n < 0 => return deny(400, "Invalid Content-Length"),
            Some(n) if n as u64 > limit as u64 => {
                // Read (and drop) up to 1 MiB first: closing with the body unread resets the connection, and the
                // client never sees the 413.
                let _ = http_body_util::Limited::new(req.into_body(), REFUSED_BODY_DRAIN_BYTES).collect().await;
                return deny(413, "Payload Too Large");
            }
            Some(_) => {}
            None => return deny(400, "Invalid Content-Length"),
        }
    }
    let (parts, body) = req.into_parts();
    let Ok(collected) = http_body_util::Limited::new(body, limit).collect().await else {
        return deny(413, "Payload Too Large");
    };
    next.run(Request::from_parts(parts, Body::from(collected.to_bytes()))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_origins() {
        assert_eq!(normalize_request_path("//Admin/../Docs/"), "/docs");
        assert_eq!(normalize_request_path("\\billing\\x"), "/billing/x");
        assert_eq!(extract_origin(" HTTPS://MiniDraft.app/x?y"), Some("https://minidraft.app".into()));
        assert_eq!(extract_origin("javascript:alert(1)"), None);
    }

    /// Only loopback proxies are trusted by default; RFC 1918 hosts need an explicit rule (`test_security.py`).
    #[test]
    fn trusted_proxies_default_to_loopback() {
        let mut cfg = Config::from_env(std::path::Path::new("."));
        cfg.trusted_proxies = vec!["loopback".into()];
        assert!(is_trusted_proxy(&cfg, "127.0.0.1") && is_trusted_proxy(&cfg, "::1"));
        for host in ["10.0.0.5", "172.16.0.10", "203.0.113.10"] {
            assert!(!is_trusted_proxy(&cfg, host), "{host}");
        }
        cfg.trusted_proxies = vec!["loopback".into(), "10.0.0.0/8".into()];
        assert!(is_trusted_proxy(&cfg, "10.0.0.5"));
    }
}
