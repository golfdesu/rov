//! The coach brief route (moved from the old tests/test_inbox_game_plan.py): access by pass, what is sent to the
//! provider, the cache, cooldowns, daily and global caps, timeouts, trimming and the midnight refund. Runs the
//! app in process with a settable clock and a local stand-in for the provider.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request};
use http_body_util::BodyExt;
use rov_db::{FixedTokens, TestClock, UserDatabase, coach_brief_quota_window};
use rov_server::config::Config;
use rov_server::state::AppState;
use serde_json::{Value, json};
use tower::ServiceExt;

const COACH: &str = "/draft/coach-brief";
const PLAN: &str = "/draft/game-plan";
const TIMEOUT: Duration = Duration::from_millis(400);

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

fn draft() -> Value {
    json!({
        "blue_picks": ["Airi", "Nakroth", "Krixi", "Violet", "Lumburr"],
        "red_picks": ["Maloch", "Kriknak", "Aleister", "Hayate", "Helen"],
        "blue_bans": ["Zip", "Rouie", "Paine", "Yue"],
        "red_bans": ["Bijan", "Yena", "Zata", "Florentino"],
        "pick_lanes": {
            "Airi": "DS_Lane", "Nakroth": "Jungle", "Krixi": "Mid", "Violet": "Dragon_Lane", "Lumburr": "Roam",
            "Maloch": "DS_Lane", "Kriknak": "Jungle", "Aleister": "Mid", "Hayate": "Dragon_Lane", "Helen": "Roam",
        },
    })
}

fn with(base: &Value, patch: Value) -> Value {
    let mut v = base.clone();
    for (k, x) in patch.as_object().unwrap() {
        v[k] = x.clone();
    }
    v
}

fn mock_brief() -> Value {
    json!({
        "headline": "Fight around your timing",
        "win_condition": "Use your favorable lane to gain space.",
        "early_game": "Push the wave before moving into river.",
        "mid_late_game": "Group when key abilities are ready.",
        "teamfight_plan": "Watch for threats to your backline.",
        "counter_items": "Consider anti-heal.",
    })
}

/// What the provider stand-in answers, and the requests it saw.
struct Provider {
    timeout: bool,
    finish_reason: String,
    content: String,
    elapsed: f64,
    calls: Vec<(String, String, Value)>,
}

struct Env {
    app: Router,
    st: Arc<AppState>,
    clock: Arc<TestClock>,
    provider: Arc<Mutex<Provider>>,
    _dir: PathBuf,
}

async fn provider_stand_in(provider: Arc<Mutex<Provider>>, clock: Arc<TestClock>) -> String {
    use axum::response::IntoResponse;
    let app = Router::new().fallback(move |uri: axum::http::Uri, headers: HeaderMap, body: String| {
        let provider = provider.clone();
        let clock = clock.clone();
        async move {
            let (timeout, reply) = {
                let mut p = provider.lock().unwrap();
                let key = headers.get("x-goog-api-key").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                p.calls.push((uri.path().to_string(), key, serde_json::from_str(&body).unwrap()));
                clock.set(clock_now(&clock) + p.elapsed);
                let reply = json!({"candidates": [{
                    "finishReason": p.finish_reason, "content": {"parts": [{"text": p.content}]},
                }]});
                (p.timeout, reply)
            };
            if timeout {
                tokio::time::sleep(TIMEOUT * 3).await;
            }
            ([("content-type", "application/json")], reply.to_string()).into_response()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

/// One model per process (ONNX Runtime allows a single environment).
fn predictor() -> Arc<rov_core::predictor::Predictor> {
    static P: std::sync::OnceLock<Arc<rov_core::predictor::Predictor>> = std::sync::OnceLock::new();
    P.get_or_init(|| AppState::load_predictor(&repo()).unwrap()).clone()
}

fn clock_now(clock: &TestClock) -> f64 {
    use rov_db::Clock;
    clock.time()
}

async fn env(name: &str, api_key: &str, global_cap: i64) -> Env {
    let dir = std::env::temp_dir().join(format!("rov_coach_{name}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("app.db");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as f64;
    let clock = Arc::new(TestClock::new(now.floor()));
    let db = UserDatabase::with_sources(
        &db_path,
        rov_db::MAX_USERS_DEFAULT,
        clock.clone(),
        Arc::new(FixedTokens::default()),
    );
    let provider = Arc::new(Mutex::new(Provider {
        timeout: false,
        finish_reason: "STOP".into(),
        content: mock_brief().to_string(),
        elapsed: 0.0,
        calls: vec![],
    }));
    let mut cfg = Config::from_env(&repo());
    cfg.env = "development".into();
    cfg.app_db_path = db_path.clone();
    cfg.draft_session_path = db_path.with_file_name("draft_session_state.json");
    cfg.request_log_dir = None;
    cfg.admin_usernames = vec!["coach_admin".into()];
    cfg.gemini_api_key = api_key.into();
    cfg.gemini_model = "gemini-3.5-flash-lite".into();
    cfg.coach_brief_global_daily_cap = global_cap;
    cfg.coach_provider_timeout = TIMEOUT;
    cfg.gemini_base_url = provider_stand_in(provider.clone(), clock.clone()).await;
    let st = Arc::new(AppState::with_predictor(cfg, db, predictor()).unwrap());
    Env { app: rov_server::build_app(st.clone()), st, clock, provider, _dir: dir }
}

impl Env {
    fn now(&self) -> i64 {
        clock_now(&self.clock) as i64
    }

    /// A signed-in account; with a tier, it holds that pass for a day.
    fn account(&self, name: &str, tier: Option<&str>) -> (i64, String) {
        let user = self.st.db.register_user(name, "test-password", None).unwrap();
        if let Some(tier) = tier {
            self.st.db.grant_pass(user.id, tier, 1).unwrap();
        }
        (user.id, self.st.db.create_session(user.id, None).unwrap())
    }

    async fn post(
        &self,
        path: &str,
        session: Option<&str>,
        body: &Value,
        headers: &[(&str, &str)],
    ) -> (u16, HeaderMap, Value) {
        let mut rb = Request::builder()
            .method("POST")
            .uri(path)
            .header("host", "testserver")
            .header("content-type", "application/json");
        if let Some(s) = session {
            rb = rb.header("cookie", format!("rov_session={s}"));
        }
        for (k, v) in headers {
            rb = rb.header(*k, *v);
        }
        let resp = self.app.clone().oneshot(rb.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = resp.status().as_u16();
        let headers = resp.headers().clone();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    fn calls(&self) -> Vec<(String, String, Value)> {
        self.provider.lock().unwrap().calls.clone()
    }
}

fn sent_facts(call: &(String, String, Value)) -> Value {
    serde_json::from_str(call.2["contents"][0]["parts"][0]["text"].as_str().unwrap()).unwrap()
}

fn sorted(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = serde_json::from_value(v.clone()).unwrap();
    out.sort();
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn access_grounding_and_cache() {
    let d = draft();
    let off = env("off", "", 500).await;
    let (_, s) = off.account("coach_pro", Some("pro"));
    assert_eq!(off.post(COACH, Some(&s), &d, &[]).await.0, 503);
    assert!(off.post(PLAN, Some(&s), &d, &[]).await.2["coach_brief"].is_null());

    let e = env("access", "mock-provider-key", 500).await;
    let (_, pro) = e.account("coach_pro", Some("pro"));
    let (_, duo) = e.account("coach_duo", Some("duo"));
    let (team_id, _) = e.account("coach_team_owner", Some("team_pro"));
    let (member_id, member) = e.account("coach_team_member", None);
    let (_, free) = e.account("coach_free", None);
    let (_, admin) = e.account("coach_admin", None);
    e.st.db.invite_team_member(team_id, "coach_team_member").unwrap();
    e.st.db.respond_to_team_invite(member_id, team_id, true).unwrap();

    assert_eq!(e.post(COACH, None, &d, &[]).await.0, 401);
    assert_eq!(e.post(COACH, Some(&free), &d, &[]).await.0, 403);
    assert_eq!(e.post(COACH, Some(&pro), &d, &[("x-expected-user", "coach_other")]).await.0, 409);
    for (s, limit) in [(&pro, 15), (&duo, 15), (&member, 25), (&admin, 15), (&free, 0)] {
        assert_eq!(e.post(PLAN, Some(s), &d, &[]).await.2["coach_brief"]["daily_limit"], limit);
    }
    assert!(e.calls().is_empty());

    let (status, headers, body) = e.post(COACH, Some(&pro), &with(&d, json!({"lang": "en"})), &[]).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(body["brief"], mock_brief());
    assert_eq!((body["remaining_today"].as_i64(), body["cached"].as_bool()), (Some(14), Some(false)));
    let calls = e.calls();
    let (path, key, sent) = &calls[0];
    assert!(path.ends_with("/gemini-3.5-flash-lite:generateContent"), "{path}");
    assert_eq!(key, "mock-provider-key");
    let generation = &sent["generationConfig"];
    assert_eq!(generation["responseMimeType"], "application/json");
    assert_eq!(generation["maxOutputTokens"], 1024);
    assert_eq!(generation["thinkingConfig"], json!({"thinkingLevel": "minimal"}));
    assert!(sent["systemInstruction"]["parts"][0]["text"].as_str().unwrap().contains("English"));
    let facts = sent_facts(&calls[0]);
    let plan = e.post(PLAN, Some(&pro), &with(&d, json!({"lang": "en"})), &[]).await.2;
    let mut want: Vec<&str> =
        plan.as_object().unwrap().keys().map(String::as_str).filter(|k| *k != "coach_brief").collect();
    want.extend(["ally_heroes", "enemy_heroes", "counter_item_hints"]);
    want.sort();
    let mut got: Vec<&str> = facts.as_object().unwrap().keys().map(String::as_str).collect();
    got.sort();
    assert_eq!(got, want);
    assert_eq!(sorted(&facts["ally_heroes"]), sorted(&d["blue_picks"]));
    assert_eq!(sorted(&facts["enemy_heroes"]), sorted(&d["red_picks"]));
    let kinds: Vec<&str> =
        facts["early_macro"].as_array().unwrap().iter().map(|c| c["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["mid_prio", "river_control", "jungle_invade", "first_objective"]);
    assert_eq!(
        facts["counter_item_hints"],
        json!({
            "anti_heal": ["Curse of Death", "Soul Scroll"],
            "cleanse": ["Support Cleanse item (team cleanse)", "Purify (self cleanse)"],
        })
    );
    assert!(!sent.to_string().contains("coach_pro"));

    // Pick order does not matter, the cache is shared, and a free account still cannot read it.
    let mut swapped = with(&d, json!({"lang": "en"}));
    for side in ["blue_picks", "red_picks"] {
        swapped[side].as_array_mut().unwrap().reverse();
    }
    let cached = e.post(COACH, Some(&pro), &swapped, &[]).await.2;
    assert_eq!((cached["cached"].as_bool(), cached["remaining_today"].as_i64()), (Some(true), Some(14)));
    assert_eq!(e.post(COACH, Some(&duo), &swapped, &[]).await.2["remaining_today"], 15);
    assert_eq!(e.post(COACH, Some(&free), &swapped, &[]).await.0, 403);
    assert_eq!(e.calls().len(), 1);

    let red = e.post(COACH, Some(&duo), &with(&d, json!({"lang": "en", "perspective": "red"})), &[]).await;
    assert_eq!(red.0, 200, "{}", red.2);
    let facts = sent_facts(&e.calls()[1]);
    assert_eq!(sorted(&facts["ally_heroes"]), sorted(&d["red_picks"]));
    assert_eq!(sorted(&facts["enemy_heroes"]), sorted(&d["blue_picks"]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cooldown_caps_timeout_and_fallback() {
    let d = draft();
    let e = env("cooldown", "mock-provider-key", 2).await;
    let (_, a) = e.account("coach_a", Some("pro"));
    let (_, b) = e.account("coach_b", Some("pro"));

    e.provider.lock().unwrap().timeout = true;
    let (status, _, body) = e.post(COACH, Some(&a), &d, &[]).await;
    assert_eq!(status, 503);
    assert_eq!(body["detail"]["code"], "provider_timeout");
    assert_eq!(body["detail"]["remaining_today"], 15);
    assert_eq!(e.post(PLAN, Some(&a), &d, &[]).await.2["coach_brief"]["remaining_today"], 15);
    let (status, headers, body) = e.post(COACH, Some(&a), &d, &[]).await;
    assert_eq!((status, headers["retry-after"].to_str().unwrap()), (429, "20"));
    assert_eq!(body["detail"]["code"], "cooldown");
    assert_eq!(e.calls().len(), 1);

    e.provider.lock().unwrap().timeout = false;
    e.clock.set(clock_now(&e.clock) + 20.0);
    let (status, _, body) = e.post(COACH, Some(&a), &d, &[]).await;
    assert_eq!((status, body["remaining_today"].as_i64()), (200, Some(14)));
    // Two provider calls today reach the global cap of 2; a cached brief is still served.
    let (status, _, body) = e.post(COACH, Some(&b), &with(&d, json!({"perspective": "red"})), &[]).await;
    assert_eq!((status, body["detail"]["code"].as_str()), (503, Some("global_limit")));
    assert_eq!(e.post(COACH, Some(&b), &d, &[]).await.2["cached"], true);
    assert_eq!(e.calls().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn long_response_is_trimmed_and_complete_max_tokens_is_accepted() {
    let e = env("long", "mock-provider-key", 500).await;
    let (_, s) = e.account("coach_long", Some("pro"));
    let sentence = "ดันเวฟกลางก่อน แล้วเดินกับโรมเพื่อคุมแม่น้ำ. ";
    {
        let mut p = e.provider.lock().unwrap();
        p.finish_reason = "MAX_TOKENS".into();
        p.content =
            with(&mock_brief(), json!({"headline": "Test headline ".repeat(20), "early_game": sentence.repeat(30)}))
                .to_string();
    }
    let (status, _, body) = e.post(COACH, Some(&s), &draft(), &[]).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["remaining_today"], 14);
    let brief = &body["brief"];
    let headline = brief["headline"].as_str().unwrap();
    assert!(headline.chars().count() <= 160 && headline.ends_with('…'));
    let early = brief["early_game"].as_str().unwrap();
    let (n, unit) = (early.chars().count(), sentence.chars().count());
    assert!(n <= 500 && early.ends_with('.'));
    assert_eq!(early, sentence.repeat((n + 1) / unit).trim());
    assert_eq!(e.post(COACH, Some(&s), &draft(), &[]).await.2["brief"], *brief);
    assert_eq!(e.calls().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn incomplete_response_refunds_the_reservation_day_across_midnight() {
    let e = env("midnight", "mock-provider-key", 500).await;
    let reset = coach_brief_quota_window(e.now()).1;
    e.clock.set((reset - 3) as f64);
    let (user_id, s) = e.account("coach_midnight", Some("pro"));
    {
        let mut p = e.provider.lock().unwrap();
        p.finish_reason = "MAX_TOKENS".into();
        p.content = r#"{"headline":"#.into();
        p.elapsed = 4.0;
    }
    let (status, _, body) = e.post(COACH, Some(&s), &draft(), &[]).await;
    assert_eq!(status, 503);
    let detail = &body["detail"];
    assert_eq!(detail["code"], "provider_unavailable");
    assert_eq!((detail["remaining_today"].as_i64(), detail["reset_at"].as_i64()), (Some(15), Some(reset + 86400)));
    assert_eq!(e.st.db.get_coach_brief_quota(user_id, 15, reset - 3).unwrap(), (15, reset));
    assert_eq!(e.post(COACH, Some(&s), &draft(), &[]).await.2["detail"]["code"], "cooldown");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daily_user_limit_and_expired_cache_leases() {
    let e = env("quota", "mock-provider-key", 500).await;
    let (user_id, s) = e.account("coach_quota", Some("pro"));
    let reset = coach_brief_quota_window(e.now()).1;
    let start = reset - 86400 + 60;
    for i in 0..15 {
        let r = e.st.db.reserve_coach_brief(user_id, &format!("key-{i}"), 15, 500, start + i * 20).unwrap();
        assert_eq!(r.status, "reserved");
    }
    e.clock.set((start + 14 * 20) as f64);
    let (status, _, body) = e.post(COACH, Some(&s), &draft(), &[]).await;
    assert_eq!(status, 429);
    let detail = &body["detail"];
    assert_eq!(detail["code"], "user_limit");
    assert_eq!((detail["remaining_today"].as_i64(), detail["reset_at"].as_i64()), (Some(0), Some(reset)));
    assert!(e.calls().is_empty());

    let next_day = reset + 20;
    assert_eq!(e.st.db.reserve_coach_brief(user_id, "key-0", 15, 500, next_day).unwrap().status, "reserved");
    e.st.db.finish_coach_brief("key-0", start, Some(&mock_brief().to_string())).unwrap();
    assert_eq!(e.st.db.reserve_coach_brief(user_id, "key-0", 15, 500, next_day).unwrap().status, "in_progress");
}

/// A client that goes away while the provider is working must not leave the cache lease behind: the next request
/// for the same draft gets a brief instead of waiting for the lease to expire.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dropped_request_releases_the_cache_lease() {
    let d = draft();
    let e = env("dropped", "mock-provider-key", 50).await;
    let (_, a) = e.account("coach_gone", Some("pro"));
    let (_, b) = e.account("coach_next", Some("pro"));
    e.provider.lock().unwrap().timeout = true;
    assert!(tokio::time::timeout(TIMEOUT / 4, e.post(COACH, Some(&a), &d, &[])).await.is_err());
    tokio::time::sleep(TIMEOUT / 4).await;
    e.provider.lock().unwrap().timeout = false;
    let (status, _, body) = e.post(COACH, Some(&b), &d, &[]).await;
    assert_eq!((status, &body["cached"]), (200, &json!(false)), "{body}");
}
