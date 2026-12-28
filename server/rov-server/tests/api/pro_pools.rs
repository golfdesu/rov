//! API & SSR tests for `GET /meta/pro-pools`, `GET /pro-pools`, and `GET /pro-pools/`.

use crate::common::TestApp;

#[test]
fn pro_pools_json_serves_revalidated_bytes_identically_for_anon_and_authed() {
    let app = TestApp::new();
    let first = app.client().get("/meta/pro-pools");
    assert_eq!(first.status, 200, "{}", first.text());
    assert_eq!(first.header("cache-control"), Some("public, no-cache"));
    let etag = first.header("etag").expect("weak etag header").to_owned();
    assert!(etag.starts_with("W/\""), "{etag}");

    let payload = first.json();
    assert_eq!(payload["season"], 2026);
    assert_eq!(payload["total_games"], 1997);
    assert_eq!(payload["teams"].as_array().unwrap().len(), 28);
    assert!(payload["lane_pools"].as_array().unwrap().len() >= 435);

    // Conditional GET returns 304 Not Modified with empty body.
    let cached = app.client().send("GET", "/meta/pro-pools", None, &[("If-None-Match", &etag)]);
    assert_eq!(cached.status, 304);
    assert!(cached.body.is_empty());

    // Signed-in user receives byte-identical public payload.
    let uid = app.register("pro_pools_reader")["id"].as_i64().unwrap();
    let authed = app.signed_in(uid).get("/meta/pro-pools");
    assert_eq!(authed.status, 200);
    assert_eq!(authed.body, first.body);
}

#[test]
fn pro_pools_ssr_page_and_trailing_slash_redirect() {
    let app = TestApp::new();
    let page = app.client().get("/pro-pools");
    assert_eq!(page.status, 200);
    assert!(page.header("content-type").unwrap_or_default().starts_with("text/html"));
    let html = page.text();
    assert!(html.contains(r#"id="prerender""#));
    assert!(html.contains(r#"rel="canonical" href="https://minidraft.app/pro-pools""#));
    assert!(html.contains("Hero Pool"));
    assert!(html.contains("Buriram United Esports"));

    let redir = app.client().get("/pro-pools/");
    assert_eq!(redir.status, 301);
    assert_eq!(redir.header("location"), Some("/pro-pools"));
}
