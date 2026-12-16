//! Replays `tests/fixtures/rust_parity/http_scenarios.json` (first recorded from the FastAPI app) through the axum
//! app and compares status, headers and body bytes. `UPDATE_SNAPSHOTS=1` re-records changed statuses and bodies.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt;
use rov_db::{FixedTokens, TestClock, UserDatabase};
use rov_server::config::Config;
use rov_server::state::AppState;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const SESSION: &str = "rov_session";

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

fn config(env: &Value, name: &str, db_path: &Path) -> Config {
    let base = repo();
    let mut c = Config::from_env(&base);
    let s = |k: &str| env[k].as_str().unwrap_or("").to_string();
    c.env = name.to_string();
    c.app_db_path = db_path.to_path_buf();
    c.draft_session_path = db_path.with_file_name("draft_session_state.json");
    c.request_log_dir = None;
    c.fixed_predict_elapsed_ms = Some(0);
    c.frontend_dist_override = Some(PathBuf::from(s("ROV_FRONTEND_DIST")));
    c.admin_usernames = s("ROV_ADMIN_USERNAMES").split(',').filter(|x| !x.is_empty()).map(String::from).collect();
    c.cors_origins = if name == "production" {
        vec!["https://minidraft.app".into(), "https://www.minidraft.app".into()]
    } else {
        ["localhost:3000", "127.0.0.1:3000", "localhost:5173", "127.0.0.1:5173", "localhost:8000", "127.0.0.1:8000"]
            .iter()
            .map(|h| format!("http://{h}"))
            .collect()
    };
    c.trusted_proxies = vec!["loopback".into()];
    c.free_promo_until = s("ROV_FREE_PROMO_UNTIL");
    for f in [
        &mut c.stripe_secret_key,
        &mut c.stripe_webhook_secret,
        &mut c.google_client_id,
        &mut c.google_client_secret,
        &mut c.discord_client_id,
        &mut c.discord_client_secret,
        &mut c.gemini_api_key,
        &mut c.cf_api_token,
        &mut c.cf_account_id,
        &mut c.cf_zone_id,
    ] {
        f.clear();
    }
    c
}

/// A local Gemini stand-in answering each call with the next recorded reply (status and JSON body).
async fn gemini_stand_in(replies: Vec<Value>) -> String {
    use axum::response::IntoResponse;
    let queue = Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from(replies)));
    let app = axum::Router::new().fallback(move || {
        let queue = queue.clone();
        async move {
            let reply = queue.lock().unwrap().pop_front().expect("unexpected Gemini call");
            let status = axum::http::StatusCode::from_u16(reply["status"].as_u64().unwrap() as u16).unwrap();
            (status, [("content-type", "application/json")], reply["body"].to_string()).into_response()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

type Recorded = Arc<std::sync::Mutex<Vec<Value>>>;

/// A local Stripe stand-in answering each call with the next recorded reply; it records the requests (method,
/// path, form body and billing's own idempotency key) so the test can compare them with Python's.
async fn stripe_stand_in(exchanges: Vec<Value>) -> (String, Recorded) {
    use axum::response::IntoResponse;
    let queue = Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from(exchanges)));
    let seen: Recorded = Arc::default();
    let log = seen.clone();
    let app = axum::Router::new().fallback(
        move |method: axum::http::Method, uri: axum::http::Uri, headers: axum::http::HeaderMap, body: String| {
            let queue = queue.clone();
            let log = log.clone();
            async move {
                let key = headers
                    .get("idempotency-key")
                    .and_then(|v| v.to_str().ok())
                    .filter(|k| k.starts_with("minidraft-"))
                    .map(String::from);
                let post = method == axum::http::Method::POST;
                log.lock().unwrap().push(serde_json::json!({
                    "method": method.as_str(),
                    "path": uri.path_and_query().map_or("", |p| p.as_str()),
                    "body": if post { Some(body) } else { None },
                    "idempotency_key": key,
                }));
                let reply = queue.lock().unwrap().pop_front().expect("unexpected Stripe call");
                let status = axum::http::StatusCode::from_u16(reply["status"].as_u64().unwrap() as u16).unwrap();
                (status, [("content-type", "application/json")], reply["response"].to_string()).into_response()
            }
        },
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}"), seen)
}

/// A local Google/Discord stand-in: `/certs` serves the recorded JWKS; every other call gets the next recorded
/// reply and is recorded (method, path, form body, Authorization header).
async fn oauth_stand_in(exchanges: Vec<Value>, jwks: Value) -> (String, Recorded) {
    use axum::response::IntoResponse;
    let queue = Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from(exchanges)));
    let seen: Recorded = Arc::default();
    let log = seen.clone();
    let app = axum::Router::new().fallback(
        move |method: axum::http::Method, uri: axum::http::Uri, headers: axum::http::HeaderMap, body: String| {
            let (queue, log, jwks) = (queue.clone(), log.clone(), jwks.clone());
            async move {
                let json = [("content-type", "application/json")];
                if uri.path() == "/certs" {
                    return (axum::http::StatusCode::OK, json, jwks.to_string()).into_response();
                }
                let post = method == axum::http::Method::POST;
                log.lock().unwrap().push(serde_json::json!({
                    "method": method.as_str(),
                    "path": uri.path(),
                    "body": if post { Some(body) } else { None },
                    "authorization": headers.get("authorization").and_then(|v| v.to_str().ok()),
                }));
                let reply = queue.lock().unwrap().pop_front().expect("unexpected OAuth call");
                let status = axum::http::StatusCode::from_u16(reply["status"].as_u64().unwrap() as u16).unwrap();
                (status, json, reply["response"].to_string()).into_response()
            }
        },
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("http://{addr}"), seen)
}

/// The recorded calls of a stand-in against the fixture's, on the given keys.
fn compare_calls(name: &str, what: &str, seen: &Recorded, fixture: &Value, keys: &[&str]) -> usize {
    let seen = seen.lock().unwrap().clone();
    let want: Vec<Value> = fixture
        .as_array()
        .unwrap()
        .iter()
        .map(|x| Value::Object(keys.iter().map(|k| (k.to_string(), x[*k].clone())).collect()))
        .collect();
    let mut bad = 0;
    for (j, w) in want.iter().enumerate() {
        if seen.get(j) != Some(w) {
            bad += 1;
            println!("MISMATCH {name} {what} call {j}\n   got: {:?}\n  want: {w}", seen.get(j));
        }
    }
    if seen.len() != want.len() {
        bad += 1;
        println!("MISMATCH {name} {what} calls {} != {}", seen.len(), want.len());
    }
    bad
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn coach_cache_keys_match_python() {
    let fixture: Value = serde_json::from_str(
        &std::fs::read_to_string(repo().join("tests/fixtures/rust_parity/http_scenarios.json")).unwrap(),
    )
    .unwrap();
    let dir = std::env::temp_dir().join(format!("rov_http_keys_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("app.db");
    let db = UserDatabase::with_sources(
        &db_path,
        rov_db::MAX_USERS_DEFAULT,
        Arc::new(TestClock::new(0.0)),
        Arc::new(FixedTokens::default()),
    );
    let cfg = config(&fixture["env"], "development", &db_path);
    let st = AppState::with_predictor(cfg, db, AppState::load_predictor(&repo()).unwrap()).unwrap();
    for case in fixture["coach_keys"].as_array().unwrap() {
        let (key, _) = rov_server::routes::coach::coach_brief_facts(&st, &case["request"]).unwrap();
        assert_eq!(Some(key.as_str()), case["key"].as_str(), "{}", case["request"]);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn http_scenarios_match_snapshot() {
    let fixture_path = repo().join("tests/fixtures/rust_parity/http_scenarios.json");
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(&fixture_path).unwrap()).unwrap();
    let t0 = fixture["t0"].as_f64().unwrap();
    let mut mismatches = 0;
    // UPDATE_SNAPSHOTS=1: a step whose only difference is its status or body is re-recorded; headers must still match.
    let updating = std::env::var_os("UPDATE_SNAPSHOTS").is_some();
    let mut updates: Vec<(usize, usize, u16, String, String)> = Vec::new();
    // A cleared cookie's `expires` is the real time of the response.
    let expires = regex::Regex::new(r"expires=[^;]*").unwrap();
    let predictor = AppState::load_predictor(&repo()).unwrap();
    for (si, sc) in fixture["scenarios"].as_array().unwrap().iter().enumerate() {
        let name = sc["name"].as_str().unwrap();
        let dir = std::env::temp_dir().join(format!("rov_http_{}_{si}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("app.db");
        let clock = Arc::new(TestClock::new(t0));
        let db = UserDatabase::with_sources(
            &db_path,
            rov_db::MAX_USERS_DEFAULT,
            clock.clone(),
            Arc::new(FixedTokens::default()),
        );
        let mut cfg = config(&fixture["env"], sc["env"].as_str().unwrap(), &db_path);
        for (k, v) in sc["config"].as_object().into_iter().flatten() {
            let v = v.as_str().unwrap_or_default().to_string();
            match k.as_str() {
                "stripe_secret_key" => cfg.stripe_secret_key = v,
                "stripe_webhook_secret" => cfg.stripe_webhook_secret = v,
                "gemini_api_key" => cfg.gemini_api_key = v,
                "google_client_id" => cfg.google_client_id = v,
                "google_client_secret" => cfg.google_client_secret = v,
                "discord_client_id" => cfg.discord_client_id = v,
                "discord_client_secret" => cfg.discord_client_secret = v,
                other => panic!("unsupported config override {other}"),
            }
        }
        if let Some(replies) = sc.get("gemini").and_then(Value::as_array) {
            cfg.gemini_base_url = gemini_stand_in(replies.clone()).await;
        }
        let mut stripe_seen = None;
        if let Some(exchanges) = sc.get("stripe").and_then(Value::as_array) {
            let (base, seen) = stripe_stand_in(exchanges.clone()).await;
            cfg.stripe_api_base = base;
            stripe_seen = Some(seen);
        }
        let mut oauth_seen = None;
        if let Some(exchanges) = sc.get("oauth").and_then(Value::as_array) {
            let (base, seen) = oauth_stand_in(exchanges.clone(), sc["google_jwks"].clone()).await;
            cfg.google_token_url = format!("{base}/oauth2.googleapis.com/token");
            cfg.google_certs_url = format!("{base}/certs");
            cfg.discord_api_base = format!("{base}/discord.com/api");
            oauth_seen = Some(seen);
        }
        let st = Arc::new(AppState::with_predictor(cfg, db, predictor.clone()).unwrap());
        let app = rov_server::build_app(st.clone());
        let mut jar: Option<String> = None;
        let mut results = sc["results"].as_array().unwrap().iter().enumerate();
        for (i, step) in sc["steps"].as_array().unwrap().iter().enumerate() {
            if let Some(t) = step.get("clock") {
                clock.set(t.as_f64().unwrap());
                continue;
            }
            // Python-only Stripe stand-in steps: their effect is in the recorded replies.
            if step.get("stripe_fault").is_some() || step.get("stripe_set").is_some() {
                continue;
            }
            let (ri, want) = results.next().unwrap();
            let hdrs = step["headers"].as_object().unwrap();
            let mut rb =
                Request::builder().method(step["method"].as_str().unwrap()).uri(step["path"].as_str().unwrap());
            // The TestClient's defaults, unless the step sets its own.
            for (k, v) in [("host", "testserver"), ("user-agent", "testclient"), ("accept", "*/*")] {
                if !hdrs.contains_key(k) {
                    rb = rb.header(k, v);
                }
            }
            for (k, v) in hdrs {
                rb = rb.header(k.as_str(), v.as_str().unwrap());
            }
            if let (Some(tok), false) = (&jar, hdrs.contains_key("cookie")) {
                rb = rb.header("cookie", format!("{SESSION}={tok}"));
            }
            let body = step.get("body").and_then(Value::as_str).unwrap_or("").to_string();
            let resp = app.clone().oneshot(rb.body(Body::from(body)).unwrap()).await.unwrap();
            let status = resp.status().as_u16();
            let headers = resp.headers().clone();
            for raw in headers.get_all("set-cookie").iter().filter_map(|v| v.to_str().ok()) {
                if let Some(rest) = raw.strip_prefix(&format!("{SESSION}=")) {
                    let value = rest.split(';').next().unwrap_or("");
                    jar = if raw.contains("Max-Age=0") || value.is_empty() || value == "\"\"" {
                        None
                    } else {
                        Some(value.to_string())
                    };
                }
            }
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let sha = hex::encode(Sha256::digest(&bytes));
            let label = format!("{name}#{i} {} {}", step["method"], step["path"]);
            let mut bad = Vec::new();
            let mut body_or_status = false;
            if want["status"].as_u64() != Some(status as u64) {
                bad.push(format!("status {status} != {}", want["status"]));
                body_or_status = true;
            }
            let ignore: Vec<&str> = step
                .get("ignore")
                .and_then(Value::as_array)
                .map_or(vec![], |a| a.iter().filter_map(Value::as_str).collect());
            for h in [
                "content-type",
                "cache-control",
                "etag",
                "location",
                "set-cookie",
                "x-content-type-options",
                "x-frame-options",
                "content-security-policy",
                "strict-transport-security",
            ] {
                if ignore.contains(&h) {
                    continue;
                }
                let got: Vec<&str> = headers.get_all(h).iter().filter_map(|v| v.to_str().ok()).collect();
                let got = (!got.is_empty()).then(|| expires.replace_all(&got.join("\n"), "expires=*").to_string());
                let exp = want["headers"]
                    .get(h)
                    .and_then(Value::as_str)
                    .map(|e| expires.replace_all(e, "expires=*").to_string());
                if got != exp {
                    bad.push(format!("header {h}: {got:?} != {exp:?}"));
                }
            }
            if want["body_sha256"].as_str() != Some(sha.as_str()) {
                body_or_status = true;
                let text = String::from_utf8_lossy(&bytes);
                // Full bodies for diffing: server/target/parity/http_<scenario>_<step>.{got,want}.json
                let out = repo().join("server/target/parity");
                let _ = std::fs::create_dir_all(&out);
                let stem = format!("http_{}_{}", sc["name"].as_str().unwrap_or("x"), i);
                let _ = std::fs::write(out.join(format!("{stem}.got.json")), &bytes);
                let _ = std::fs::write(out.join(format!("{stem}.want.json")), want["body"].as_str().unwrap_or(""));
                bad.push(format!(
                    "body differs\n   got: {}\n  want: {}",
                    text.chars().take(400).collect::<String>(),
                    want["body"].as_str().unwrap_or("<large>").chars().take(400).collect::<String>()
                ));
            }
            if updating && body_or_status && bad.iter().all(|b| !b.starts_with("header ")) {
                updates.push((si, ri, status, sha, String::from_utf8_lossy(&bytes).into_owned()));
                continue;
            }
            if !bad.is_empty() {
                mismatches += 1;
                println!("MISMATCH {label}\n  {}", bad.join("\n  "));
            }
        }
        if let Some(seen) = stripe_seen {
            mismatches +=
                compare_calls(name, "stripe", &seen, &sc["stripe"], &["method", "path", "body", "idempotency_key"]);
        }
        if let Some(seen) = oauth_seen {
            mismatches +=
                compare_calls(name, "oauth", &seen, &sc["oauth"], &["method", "path", "body", "authorization"]);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
    if updating && !updates.is_empty() {
        let mut fixture = fixture;
        for (si, ri, status, sha, text) in updates {
            let r = &mut fixture["scenarios"][si]["results"][ri];
            r["status"] = status.into();
            r["body_sha256"] = sha.into();
            if r.get("body").is_some_and(Value::is_string) {
                r["body"] = text.into();
            }
        }
        let mut buf = Vec::new();
        let fmt = serde_json::ser::PrettyFormatter::with_indent(b" ");
        serde::Serialize::serialize(&fixture, &mut serde_json::Serializer::with_formatter(&mut buf, fmt)).unwrap();
        buf.push(b'\n');
        std::fs::write(&fixture_path, buf).unwrap();
    }
    println!("mismatches={mismatches}");
    assert_eq!(mismatches, 0);
}
