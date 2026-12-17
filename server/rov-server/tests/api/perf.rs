//! Caching and SPA routing (moved from the old tests/test_perf_optimizations.py). The cache-control rule per file kind is a
//! unit test in static_files.rs; the SQLite indexes are in rov-db/tests/schema.rs.

use std::sync::LazyLock;

use serde_json::json;

use crate::common::{TestApp, repo, with_query};

static APP: LazyLock<TestApp> = LazyLock::new(|| TestApp::shared("perf"));

#[test]
fn test_predict_repeats_give_the_same_answer() {
    let body = json!({"mode": "ban", "side": "blue", "phase": 1, "top_k": 5, "global_bans": ["Florentino"]});
    let names = |v: serde_json::Value| -> Vec<serde_json::Value> {
        v["recommendations"].as_array().unwrap().iter().map(|r| r["hero_name"].clone()).collect()
    };
    let first = APP.client().with_fresh_ip().post("/predict", body.clone()).json();
    assert_eq!(first["recommendations"].as_array().unwrap().len(), 5);
    let second = APP.client().with_fresh_ip().post("/predict", body).json();
    assert_eq!(names(second), names(first));
}

#[test]
fn test_heroes_cache_control_and_etag() {
    let mut client = APP.client();
    let res = client.get("/heroes");
    assert_eq!(res.status, 200);
    // Kept by the browser but checked on every use: a new tier shows right after a deploy.
    assert_eq!(res.header("cache-control"), Some("public, no-cache"));
    let etag = res.header("etag").unwrap().to_string();
    for sent in [etag.clone(), format!("\"old\", {etag}")] {
        let unchanged = client.send("GET", "/heroes", None, &[("If-None-Match", &sent)]);
        assert_eq!((unchanged.status, unchanged.body.len(), unchanged.header("etag")), (304, 0, Some(etag.as_str())));
    }
    assert_eq!(client.send("GET", "/heroes", None, &[("If-None-Match", "\"old\"")]).json(), res.json());
}

#[test]
fn test_static_304_keeps_the_cache_control_of_its_200() {
    if !repo().join("src/frontend/dist/favicon.svg").is_file() {
        return;
    }
    let mut client = APP.client();
    let res = client.get("/favicon.svg");
    assert_eq!((res.status, res.header("cache-control")), (200, Some("public, max-age=86400")));
    let etag = res.header("etag").unwrap().to_string();
    let unchanged = client.send("GET", "/favicon.svg", None, &[("If-None-Match", &etag)]);
    assert_eq!((unchanged.status, unchanged.header("cache-control")), (304, Some("public, max-age=86400")));
}

#[test]
fn test_spa_routes_serve_index_html_without_conflicting_with_api() {
    if !repo().join("src/frontend/dist/index.html").is_file() {
        return;
    }
    let mut client = APP.client();
    for path in ["/practice", "/analytics", "/plans", "/profile", "/admin"] {
        let res = client.get(path);
        assert_eq!(res.status, 200, "{path}");
        assert!(res.header("content-type").unwrap_or("").contains("text/html"), "{path}");
        assert_eq!(res.header("cache-control"), Some("no-cache"), "{path}");
    }
    let api = APP.client().with_fresh_ip().get("/analytics/sample");
    assert_eq!(api.status, 200);
    assert!(api.header("content-type").unwrap_or("").contains("application/json"));
}

#[test]
fn test_sample_analytics_is_cached_json() {
    for dataset in ["rpl-2026-winter", "rpl-2026-summer", "sample-league-2026"] {
        let params = [
            ("team", ""),
            ("opponent", "ALL"),
            ("date_preset", "all"),
            ("period_mode", "split_half"),
            ("dataset", dataset),
        ];
        let got = APP.client().with_fresh_ip().get(&with_query("/analytics/sample", &params));
        assert_eq!(got.status, 200);
        assert_eq!(got.header("cache-control"), Some("public, max-age=300"));
        assert_eq!(got.header("content-type"), Some("application/json"));
        assert!(!got.json()["teamNames"].as_array().unwrap().is_empty());
    }
}

#[test]
fn test_rust_server_loads_and_serves_the_onnx_model() {
    // Moved from the old tests/test_onnx_inference.py.
    if !repo().join("models/sota_draft_gnn_transformer.onnx").exists() {
        return;
    }
    let health = APP.client().get("/health");
    assert!(health.status == 200 && health.json()["model_loaded"] == json!(true));
    let reply =
        APP.client().with_fresh_ip().post("/predict", json!({"mode": "pick", "phase": 1, "side": "blue", "top_k": 3}));
    assert_eq!(reply.status, 200, "{}", reply.text());
    assert_eq!(reply.json()["recommendations"].as_array().unwrap().len(), 3);
}

#[test]
fn test_combat_duel_route_accepts_independent_builds_and_wall_scenario() {
    // Moved from the old tests/test_combat_rework_mechanics.py; the mechanics are in rov-core/tests/combat_rules.rs.
    let resp = APP.client().with_fresh_ip().post(
        "/combat/duel",
        json!({
            "a": {"hero": "Yan", "level": 15, "items": ["Gilded Greaves", "Spear of Longinus", "Omni Arms"],
                  "arcana": {"Onslaught": 10}},
            "b": {"hero": "Baldum", "level": 15, "items": ["Sonic Boots", "Shield of the Lost", "Mail of Pain"],
                  "arcana": {"Golden Body": 10}},
            "scenario": {
                "terrain_type": "wall_test",
                "label": "abstract_api_wall_duel",
                "pos_a": [2.0, 0.0],
                "pos_b": [7.5, 0.0],
                "walls": [{"x_min": 3.0, "y_min": -4.0, "x_max": 6.2, "y_max": 4.0, "label": "thick_wall"}],
            },
        }),
    );
    assert_eq!(resp.status, 200, "{}", resp.text());
    let sim = &resp.json()["simulation"];
    assert_eq!(sim["terrain"]["label"], "abstract_api_wall_duel");
    assert!(sim["terrain"]["wall_events"].is_array());
}
