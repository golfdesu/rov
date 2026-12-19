//! Server security checks (moved from tests/test_security.py): path traversal on screenshot and media routes,
//! combat input bounds, the streamed body cap, CSRF Origin checks, CSP, the multi-IP account lockout, CORS for
//! X-Expected-User and the updatedAt bounds. The checkpoint and tracked-secret checks stay in that Python file.

use std::collections::VecDeque;
use std::pin::Pin;
use std::task::{Context, Poll};

use axum::body::Body;
use bytes::Bytes;
use http_body::Frame;
use serde_json::json;

use crate::common::{TestApp, with_query};

fn production(change: impl FnOnce(&mut rov_server::config::Config)) -> TestApp {
    TestApp::with(|c| {
        c.env = "production".into();
        c.cors_origins = vec!["https://minidraft.app".into()];
        change(c);
    })
}

/// A request body sent in chunks with no length (HTTP chunked transfer).
struct Chunked(VecDeque<Bytes>);

impl http_body::Body for Chunked {
    type Data = Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        Poll::Ready(self.0.pop_front().map(|b| Ok(Frame::data(b))))
    }
}

/// The path as an HTTP client sends it: characters a URI cannot hold (the backslash) percent-encoded.
fn wire(path: &str) -> String {
    path.replace('\\', "%5C")
}

#[test]
fn test_path_traversal_fuzzing() {
    let app = TestApp::new();
    let mut client = app.client();
    let payloads = [
        "../../etc/passwd",
        "..%2F..%2Fetc%2Fpasswd",
        "..%2f..%2fetc%2fpasswd",
        "..\\..\\windows\\system32",
        "..%5C..%5Cwindows",
        "..%5c..%5cwindows",
        "....//....//etc",
        "/etc/passwd",
        "C:\\Windows\\System32",
        "item/../../src/api.py",
        "heroes/../../data/items.json",
        "%2e%2e%2f%2e%2e%2fetc",
        "%2e%2e%5c%2e%2e%5cwindows",
    ];
    for payload in payloads {
        for route in ["hero-screenshots", "item-screenshots"] {
            let status = client.get(&wire(&format!("/combat/{route}/{payload}"))).status;
            assert!([400, 404].contains(&status), "{route} '{payload}' returned {status}");
        }
    }
}

#[test]
fn test_static_media_containment() {
    let app = TestApp::new();
    let mut client = app.client();
    for route in [
        "/heroes-media/../data/matches_draft_full.json",
        "/heroes-media/..%2Fdata%2Fmatches_draft_full.json",
        "/items-media/../src/api.py",
        "/items-media/..%2Fsrc%2Fapi.py",
        "/heroes-media/../package.json",
        "/items-media/../requirements.txt",
    ] {
        let status = client.get(route).status;
        assert!([400, 404].contains(&status), "static escape route '{route}' returned {status}");
    }
}

#[test]
fn test_combat_input_boundaries_and_dos_protection() {
    let app = TestApp::new();
    let mut client = app.client();
    let bad_hero = client.post(
        "/combat/duel",
        json!({"a": {"hero": "MaliciousHero<script>", "level": 12, "items": []},
               "b": {"hero": "Toro", "level": 12, "items": []}}),
    );
    assert!([400, 422].contains(&bad_hero.status));
    let bad_items =
        client.post("/combat/stats", json!({"build": {"hero": "Valhein", "items": ["NonExistentItemExploit"]}}));
    assert!([400, 422].contains(&bad_items.status));
    for level in ["999", "0"] {
        let path = with_query(
            "/combat/rune-recommendation",
            &[("my_hero", "Omen"), ("enemy_hero", "Biron"), ("lane", "DS_Lane"), ("level", level)],
        );
        assert_eq!(client.get(&path).status, 422, "level {level}");
    }
}

#[test]
fn test_production_stream_body_cap_csrf_nan_and_csp() {
    let app = production(|_| {});
    let mut client = app.client();
    let origin = ("Origin", "https://minidraft.app");
    // 1. Chunked / streamed request > 256 KB without a Content-Length header.
    let mut chunks = VecDeque::from([Bytes::from_static(b"{\"mode\":\"pick\",\"pad\":\"")]);
    chunks.extend((0..5).map(|_| Bytes::from(vec![b'x'; 64 * 1024])));
    chunks.push_back(Bytes::from_static(b"\"}"));
    let body = Body::new(Chunked(chunks));
    let streamed = client.send_body("POST", "/predict", body, &[("Content-Type", "application/json"), origin]);
    assert_eq!(streamed.status, 413);

    // 2. Infinity (1e400) rejected on the draft session.
    let inf = br#"{"blueWinRate": 1e400, "winHistory": [1e400]}"#.to_vec();
    let r = client.send("PUT", "/draft/session", Some(inf), &[("Content-Type", "application/json"), origin]);
    assert_eq!(r.status, 422);

    // 3. Cross-origin / subdomain Origin rejected on state-changing routes.
    for bad in ["https://evil.minidraft.app", "null"] {
        assert_eq!(client.send("POST", "/auth/logout", None, &[("Origin", bad)]).status, 403, "{bad}");
    }

    // 4. CSP includes form-action 'self' and allows Cloudflare Web Analytics without relaxing script-src.
    let health = client.get("/health");
    let csp = health.header("content-security-policy").unwrap_or_default();
    assert!(csp.contains("form-action 'self'"));
    assert!(csp.contains("script-src 'self' https://static.cloudflareinsights.com;"));
    assert!(csp.contains(
        "connect-src 'self' https://cloudflareinsights.com https://us.i.posthog.com https://eu.i.posthog.com \
         https://us-assets.i.posthog.com https://eu-assets.i.posthog.com;"
    ));
    let script_src = csp.split_once("script-src").unwrap().1.split(';').next().unwrap();
    assert!(!script_src.contains("'unsafe-inline'"));
}

#[test]
fn test_multi_ip_account_lockout() {
    // Requests come from loopback, a trusted proxy, so CF-Connecting-IP sets the client address.
    let app = production(|c| c.trusted_proxies = vec!["private".into(), "loopback".into()]);
    let mut client = app.client();
    let origin = ("Origin", "https://minidraft.app");
    let reg = client.send_json(
        "POST",
        "/auth/register",
        &json!({"username": "victim1", "password": "correcthorse"}),
        &[origin, ("CF-Connecting-IP", "198.51.100.1")],
    );
    assert_eq!(reg.status, 201, "{}", reg.text());
    for i in 0..20 {
        let ip = format!("203.0.113.{}", i + 1);
        let r = client.send_json(
            "POST",
            "/auth/login",
            &json!({"username": "victim1", "password": "wrongpassword"}),
            &[origin, ("CF-Connecting-IP", &ip)],
        );
        assert_eq!(r.status, 401, "attempt {i}");
    }
    // The 21st attempt from yet another fresh IP is blocked, even with the right password.
    let blocked = client.send_json(
        "POST",
        "/auth/login",
        &json!({"username": "victim1", "password": "correcthorse"}),
        &[origin, ("CF-Connecting-IP", "203.0.113.200")],
    );
    assert_eq!(blocked.status, 429);
}

#[test]
fn test_updated_at_bounds_cors_header_csp_and_db_monotonic_guard() {
    let app = TestApp::with(|c| c.cors_origins = vec!["http://localhost:3000".into()]);
    // 1. The monotonic updated_at guard keeps stale client writes from overwriting newer state.
    let user = app.call("register_user", json!({"username": "syncuser", "password": "password123"}))["id"].clone();
    app.call(
        "save_user_draft_state",
        json!({"user_id": user, "payload": {"stepIndex": 5, "updatedAt": 2000}, "updated_at": 2000}),
    );
    app.call(
        "save_user_draft_state",
        json!({"user_id": user, "payload": {"stepIndex": 0, "updatedAt": 1000}, "updated_at": 1000}),
    );
    assert_eq!(app.call("get_user_draft_state", json!({"user_id": user}))["stepIndex"], json!(5));

    // 2. CORS preflight allows X-Expected-User, dev CSP permits Arcana CDN icons, and updatedAt >= 2**63 is a 422.
    let mut client = app.client();
    let origin = ("Origin", "http://localhost:3000");
    let preflight = client.send(
        "OPTIONS",
        "/draft/session",
        None,
        &[
            origin,
            ("Access-Control-Request-Method", "PUT"),
            ("Access-Control-Request-Headers", "Content-Type, X-Expected-User"),
        ],
    );
    assert_eq!(preflight.status, 200);
    let allowed = preflight.header("access-control-allow-headers").unwrap_or_default().to_lowercase();
    assert!(allowed.contains("x-expected-user"), "{allowed}");
    let health = client.get("/health");
    assert!(
        health.header("content-security-policy").unwrap_or_default().contains("https://cdngarenanow-a.akamaihd.net")
    );

    let login =
        client.send_json("POST", "/auth/login", &json!({"username": "syncuser", "password": "password123"}), &[origin]);
    assert_eq!(login.status, 200);
    let json_headers = [("Content-Type", "application/json"), origin];
    let huge = br#"{"updatedAt": 10000000000000000000000000}"#.to_vec();
    assert_eq!(client.send("PUT", "/draft/session", Some(huge), &json_headers).status, 422);
    assert_eq!(client.send_json("PUT", "/draft/session", &json!({"updatedAt": -5}), &[origin]).status, 422);
}

#[test]
fn test_oversized_list_rejected_without_amplification_and_encoded_blocked_paths() {
    let app = production(|_| {});
    let mut client = app.client();
    let origin = ("Origin", "https://minidraft.app");

    // Percent-encoded paths cannot slip past the production blocklist middleware.
    for blocked in ["/dataset_metadata%2Ejson", "/%69tems/test.png", "/%64ocs"] {
        assert_eq!(client.get(blocked).status, 404, "{blocked}");
    }

    // Extreme over-length arrays fail fast without cloning or validating thousands of items.
    let huge_list: Vec<serde_json::Value> = (0..1000).map(|_| json!(123)).collect();
    let resp = client.send_json("POST", "/predict", &json!({"mode": "pick", "ally_picks": huge_list}), &[origin]);
    assert_eq!(resp.status, 422);
    let detail = resp.json()["detail"].clone();
    assert_eq!(detail.as_array().unwrap().len(), 1);
    assert_eq!(detail[0]["type"], "too_long");
    assert_eq!(detail[0]["input"], json!("<list len=1000>"));
}
