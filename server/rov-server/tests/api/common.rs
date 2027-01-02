//! The app in-process for API tests: `TestApp::new()` is a development server on its own temporary database (real
//! clock and tokens, like the running binary), `app.client()` a client with a cookie jar. Calls block, so tests
//! are plain `#[test]` functions. The ONNX model and the async runtime are shared by every test in the binary.
//!
//! ```ignore
//! let app = TestApp::with(|c| c.admin_usernames = vec!["owner".into()]);
//! let user = app.db().register_user("alice", "pw", None).unwrap();
//! let mut client = app.client();
//! let r = client.post("/predict", json!({"ally_picks": []}));
//! assert_eq!(r.status, 200, "{}", r.text());
//! ```
#![allow(dead_code)]

use std::collections::{BTreeMap, HashMap};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, LazyLock};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request};
use http_body_util::BodyExt;
use rov_core::predictor::Predictor;
use rov_db::{Clock, SystemClock, SystemTokens, UserDatabase};
use rov_server::config::Config;
use rov_server::state::AppState;
use serde_json::Value;
use tower::ServiceExt;

pub const SESSION_COOKIE: &str = "rov_session";

pub fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

/// One runtime for every test: handlers, `spawn_blocking` work and stand-in servers run on it.
pub static RT: LazyLock<tokio::runtime::Runtime> =
    LazyLock::new(|| tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap());

/// ONNX Runtime allows one environment per process, so every app shares the model.
static PREDICTOR: LazyLock<Arc<Predictor>> = LazyLock::new(|| AppState::load_predictor(&repo()).unwrap());

static NEXT_DIR: AtomicU32 = AtomicU32::new(0);
static NEXT_IP: AtomicU32 = AtomicU32::new(1);

/// A header giving the request its own client address, so per-IP rate limits never trip in long tests. The client
/// connects from loopback, a trusted proxy by default, so the server takes CF-Connecting-IP.
pub fn fresh_ip() -> (&'static str, String) {
    let n = NEXT_IP.fetch_add(1, Ordering::Relaxed);
    ("CF-Connecting-IP", format!("10.{}.{}.{}", n >> 16 & 255, n >> 8 & 255, n & 255))
}

pub struct TestApp {
    pub st: Arc<AppState>,
    router: Router,
    pub dir: PathBuf,
}

impl TestApp {
    pub fn new() -> Self {
        Self::with(|_| {})
    }

    /// A development app with these config changes (production: `c.env = "production".into()`).
    pub fn with(change: impl FnOnce(&mut Config)) -> Self {
        Self::with_clock(change, Arc::new(SystemClock))
    }

    pub fn with_clock(change: impl FnOnce(&mut Config), clock: Arc<dyn Clock>) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "rov_api_{}_{}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self::at_with_clock(dir, change, clock)
    }

    /// The app a module's read-only tests share (the Python `shared_backend`): `static APP: LazyLock<TestApp> =
    /// LazyLock::new(|| TestApp::shared("golden"));`. Its directory is reused, so runs do not pile up.
    pub fn shared(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("rov_api_shared_{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self::at(dir, |_| {})
    }

    /// An app on an existing directory (`app.db` in it): a restart keeps the database.
    pub fn at(dir: PathBuf, change: impl FnOnce(&mut Config)) -> Self {
        Self::at_with_clock(dir, change, Arc::new(SystemClock))
    }

    fn at_with_clock(dir: PathBuf, change: impl FnOnce(&mut Config), clock: Arc<dyn Clock>) -> Self {
        let db_path = dir.join("app.db");
        let mut c = Config::from_env(&repo());
        c.env = "development".into();
        c.app_db_path = db_path.clone();
        c.draft_session_path = dir.join("app_draft_session.json");
        c.request_log_dir = Some(dir.join("logs"));
        // A developer's shell must not reach the tests.
        for f in [
            &mut c.stripe_secret_key,
            &mut c.stripe_webhook_secret,
            &mut c.google_client_id,
            &mut c.google_client_secret,
            &mut c.discord_client_id,
            &mut c.discord_client_secret,
            &mut c.cf_api_token,
            &mut c.cf_account_id,
            &mut c.cf_zone_id,
        ] {
            f.clear();
        }
        change(&mut c);
        let db = UserDatabase::with_sources(&db_path, rov_db::MAX_USERS_DEFAULT, clock, Arc::new(SystemTokens));
        let st = Arc::new(AppState::with_predictor(c, db, PREDICTOR.clone()).unwrap());
        let router = rov_server::build_app(st.clone());
        Self { st, router, dir }
    }

    pub fn db(&self) -> &UserDatabase {
        &self.st.db
    }

    /// A database method by name with JSON arguments, as `rov-cli db` and the Python `RustDb` call it: the result
    /// is the JSON the Python tests read (`{"$user": id}` passes an account). Panics on a database error.
    pub fn call(&self, method: &str, args: Value) -> Value {
        self.try_call(method, args).unwrap_or_else(|e| panic!("{method}: {e}"))
    }

    /// `call`, with the database error as `{"error": kind, "msg": text}`.
    pub fn try_call(&self, method: &str, args: Value) -> Result<Value, Value> {
        try_call_on(self.db(), method, args)
    }

    /// A new account (`{"id", "username", ..}`).
    pub fn register(&self, username: &str) -> Value {
        self.call("register_user", serde_json::json!({"username": username, "password": "test-password"}))
    }

    /// The SQLite database itself, for setting up rows the API cannot make.
    pub fn sql(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(self.dir.join("app.db")).unwrap()
    }

    pub fn client(&self) -> Client<'_> {
        self.client_for("localhost:8000")
    }

    pub fn client_for(&self, host: &str) -> Client<'_> {
        Client { app: self, headers: vec![("host".into(), host.into())], cookies: BTreeMap::new() }
    }

    /// A client already signed in as this user (a session made in the database, as the Python tests did).
    pub fn signed_in(&self, user_id: i64) -> Client<'_> {
        let token = self.db().create_session(user_id, None).unwrap();
        let mut client = self.client();
        client.cookies.insert(SESSION_COOKIE.into(), token);
        client
    }
}

impl Drop for TestApp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub struct Resp {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Bytes,
}

impl Resp {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|e| panic!("not JSON ({e}): {}", self.text()))
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }

    pub fn headers_all(&self, name: &str) -> Vec<String> {
        self.headers.get_all(name).iter().filter_map(|v| v.to_str().ok().map(String::from)).collect()
    }
}

pub struct Client<'a> {
    app: &'a TestApp,
    /// Sent with every request (the httpx client's `headers`); later entries win.
    pub headers: Vec<(String, String)>,
    pub cookies: BTreeMap<String, String>,
}

impl Client<'_> {
    pub fn header(mut self, name: &str, value: &str) -> Self {
        self.set_header(name, value);
        self
    }

    pub fn set_header(&mut self, name: &str, value: &str) {
        self.headers.retain(|(k, _)| !k.eq_ignore_ascii_case(name));
        self.headers.push((name.into(), value.into()));
    }

    /// Every request from now on comes from its own address.
    pub fn with_fresh_ip(mut self) -> Self {
        let (k, v) = fresh_ip();
        self.set_header(k, &v);
        self
    }

    pub fn get(&mut self, path: &str) -> Resp {
        self.send("GET", path, None, &[])
    }

    pub fn delete(&mut self, path: &str) -> Resp {
        self.send("DELETE", path, None, &[])
    }

    pub fn post(&mut self, path: &str, json: Value) -> Resp {
        self.send_json("POST", path, &json, &[])
    }

    pub fn put(&mut self, path: &str, json: Value) -> Resp {
        self.send_json("PUT", path, &json, &[])
    }

    pub fn send_json(&mut self, method: &str, path: &str, json: &Value, headers: &[(&str, &str)]) -> Resp {
        let mut all = vec![("content-type", "application/json")];
        all.extend_from_slice(headers);
        self.send(method, path, Some(serde_json::to_vec(json).unwrap()), &all)
    }

    /// One request; `headers` apply to it only and win over the client's.
    pub fn send(&mut self, method: &str, path: &str, body: Option<Vec<u8>>, headers: &[(&str, &str)]) -> Resp {
        self.send_body(method, path, Body::from(body.unwrap_or_default()), headers)
    }

    /// `send` with any body, such as a stream without a length (`Body::from_stream`).
    pub fn send_body(&mut self, method: &str, path: &str, body: Body, headers: &[(&str, &str)]) -> Resp {
        let mut merged: Vec<(String, String)> = self.headers.clone();
        for (k, v) in headers {
            merged.retain(|(m, _)| !m.eq_ignore_ascii_case(k));
            merged.push((k.to_string(), v.to_string()));
        }
        let mut rb = Request::builder().method(method).uri(path);
        for (k, v) in &merged {
            // Raw bytes, so a test can send non-ASCII header text as a client would (UTF-8 on the wire).
            rb = rb.header(k.as_str(), axum::http::HeaderValue::from_bytes(v.as_bytes()).unwrap());
        }
        if !self.cookies.is_empty() && !merged.iter().any(|(k, _)| k.eq_ignore_ascii_case("cookie")) {
            let jar: Vec<String> = self.cookies.iter().map(|(k, v)| format!("{k}={v}")).collect();
            rb = rb.header("cookie", jar.join("; "));
        }
        let mut req = rb.body(body).unwrap();
        req.extensions_mut().insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 50000))));
        let router = self.app.router.clone();
        let (status, headers, body) = RT.block_on(async move {
            let resp = router.oneshot(req).await.unwrap();
            let (parts, body) = resp.into_parts();
            (parts.status.as_u16(), parts.headers, body.collect().await.unwrap().to_bytes())
        });
        for raw in headers.get_all("set-cookie").iter().filter_map(|v| v.to_str().ok()) {
            let Some((name, rest)) = raw.split_once('=') else { continue };
            let value = rest.split(';').next().unwrap_or("").trim();
            let lower = raw.to_ascii_lowercase();
            if value.is_empty() || value == "\"\"" || lower.contains("max-age=0") {
                self.cookies.remove(name.trim());
            } else {
                self.cookies.insert(name.trim().to_string(), value.to_string());
            }
        }
        Resp { status, headers, body }
    }
}

/// `path?k=v&..` with the values URL-encoded (httpx `params=`).
pub fn with_query(path: &str, params: &[(&str, &str)]) -> String {
    let enc = |s: &str| -> String {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
                _ => format!("%{b:02X}"),
            })
            .collect()
    };
    let q: Vec<String> = params.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect();
    format!("{path}?{}", q.join("&"))
}

/// The draft states of tests/golden_scenarios.py: a few real pro games replayed to several draft steps.
pub fn golden_payloads() -> Vec<(String, Value)> {
    const STEPS: [(i64, &str, &str); 18] = [
        (1, "ban", "blue"),
        (1, "ban", "red"),
        (1, "ban", "blue"),
        (1, "ban", "red"),
        (1, "pick", "blue"),
        (1, "pick", "red"),
        (1, "pick", "red"),
        (1, "pick", "blue"),
        (1, "pick", "blue"),
        (1, "pick", "red"),
        (2, "ban", "red"),
        (2, "ban", "blue"),
        (2, "ban", "red"),
        (2, "ban", "blue"),
        (2, "pick", "red"),
        (2, "pick", "blue"),
        (2, "pick", "blue"),
        (2, "pick", "red"),
    ]; // fmt: skip
    static MATCHES: LazyLock<Value> = LazyLock::new(|| {
        serde_json::from_str(&std::fs::read_to_string(repo().join("data/matches_draft_full.json")).unwrap()).unwrap()
    });
    let mut out = Vec::new();
    for g in [0usize, 1000, 2500, 4100] {
        let m = &MATCHES[g];
        for step in [0usize, 3, 4, 6, 9, 10, 13, 15, 17] {
            let mut done: BTreeMap<(&str, &str), usize> = BTreeMap::new();
            for (_, action, side) in &STEPS[..step] {
                *done.entry((side, action)).or_default() += 1;
            }
            let (phase, action, side) = STEPS[step];
            let other = if side == "blue" { "red" } else { "blue" };
            let take = |team: &str, kind: &str| -> Value {
                let n = done.get(&(team, kind)).copied().unwrap_or(0);
                let list = m[format!("{team}_{kind}s")].as_array().unwrap();
                Value::Array(list.iter().take(n).cloned().collect())
            };
            let req = serde_json::json!({
                "mode": action,
                "side": side,
                "phase": phase,
                "ally_picks": take(side, "pick"),
                "enemy_picks": take(other, "pick"),
                "ally_bans": take(side, "ban"),
                "enemy_bans": take(other, "ban"),
                "top_k": 20,
            });
            out.push((format!("g{g}_s{step}"), req));
        }
    }
    out
}

/// A database method by name on any database (the Python `RustDb`); see `TestApp::call`.
pub fn call_on(db: &UserDatabase, method: &str, args: Value) -> Value {
    try_call_on(db, method, args).unwrap_or_else(|e| panic!("{method}: {e}"))
}

pub fn try_call_on(db: &UserDatabase, method: &str, args: Value) -> Result<Value, Value> {
    fn user_ids(v: &Value, out: &mut Vec<i64>) {
        match v {
            Value::Object(m) => {
                if let Some(id) = m.get("$user").and_then(Value::as_i64) {
                    out.push(id);
                }
                m.values().for_each(|x| user_ids(x, out));
            }
            Value::Array(a) => a.iter().for_each(|x| user_ids(x, out)),
            _ => {}
        }
    }
    let args = args.as_object().cloned().unwrap_or_default();
    let mut ids = Vec::new();
    user_ids(&Value::Object(args.clone()), &mut ids);
    let mut users = HashMap::new();
    for id in ids {
        users.insert(id, db.get_user_by_id(id).unwrap().expect("no such user"));
    }
    rov_db::dispatch::call(db, method, &args, &users, &HashMap::new())
        .map(|(v, _)| v)
        .map_err(|e| rov_db::dispatch::dispatch_error_json(&e))
}

/// A database on its own file, without an app (the Python `RustDb(path)`).
pub fn open_db(path: &Path) -> UserDatabase {
    UserDatabase::with_sources(path, rov_db::MAX_USERS_DEFAULT, Arc::new(SystemClock), Arc::new(SystemTokens))
}

/// A fresh temporary directory for tests that make their own database files.
pub fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "rov_api_{name}_{}_{}",
        std::process::id(),
        NEXT_DIR.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
