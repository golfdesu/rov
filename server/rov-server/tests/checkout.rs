//! Checkout retries after a lost Stripe reply (moved from the old tests/test_bugfix_regressions.py). Needs a settable clock,
//! so the app runs in process against a local Stripe stand-in.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request};
use http_body_util::BodyExt;
use rov_db::{Clock, FixedTokens, TestClock, UserDatabase};
use rov_server::config::Config;
use rov_server::state::AppState;
use serde_json::{Value, json};
use tower::ServiceExt;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// What the stand-in saw: the form body sent under each idempotency key, and how many replies to drop.
#[derive(Default)]
struct Stripe {
    params_by_key: HashMap<String, String>,
    replies_lost: u32,
}

/// Stripe's rules for a create call: a key reused with other parameters is an idempotency error. A lost reply is
/// a server error after Stripe recorded the call, without a retry.
async fn stripe_stand_in(stripe: Arc<Mutex<Stripe>>) -> String {
    use axum::response::IntoResponse;
    let app = Router::new().fallback(move |headers: HeaderMap, body: String| {
        let stripe = stripe.clone();
        async move {
            let key = headers.get("idempotency-key").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
            let mut s = stripe.lock().unwrap();
            let (status, reply) = if s.params_by_key.entry(key).or_insert_with(|| body.clone()) != &body {
                let error =
                    json!({"type": "idempotency_error", "message": "Keys can only be used with the same parameters"});
                (400, json!({ "error": error }))
            } else if s.replies_lost > 0 {
                s.replies_lost -= 1;
                (500, json!({"error": {"type": "api_error", "message": "reply lost"}}))
            } else {
                (200, session_for(&body))
            };
            let status = axum::http::StatusCode::from_u16(status).unwrap();
            (status, [("content-type", "application/json"), ("stripe-should-retry", "false")], reply.to_string())
                .into_response()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

/// The open session Stripe answers for a create call's form body.
fn session_for(body: &str) -> Value {
    let field = |name: &str| {
        body.split('&').find_map(|pair| pair.strip_prefix(&format!("{name}="))).unwrap_or_default().to_string()
    };
    let order_id = field("client_reference_id");
    let amount: i64 = field("line_items[0][price_data][unit_amount]").parse().unwrap();
    json!({
        "id": "cs_test_new", "object": "checkout.session", "mode": "payment", "livemode": false,
        "client_reference_id": order_id, "metadata": {"minidraft_order_id": order_id},
        "payment_method_types": ["promptpay"], "payment_intent": null, "currency": "thb", "amount_total": amount,
        "status": "open", "payment_status": "unpaid", "url": "https://checkout.stripe.com/c/pay/new",
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn checkout_retry_after_a_lost_stripe_reply_starts_a_new_order() {
    let dir = std::env::temp_dir().join(format!("rov_checkout_retry_{}", std::process::id()));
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
    let stripe = Arc::new(Mutex::new(Stripe { replies_lost: 1, ..Default::default() }));
    let mut cfg = Config::from_env(&repo());
    cfg.env = "development".into();
    cfg.app_db_path = db_path.clone();
    cfg.draft_session_path = db_path.with_file_name("draft_session_state.json");
    cfg.request_log_dir = None;
    cfg.stripe_secret_key = "sk_test_fixture".into();
    cfg.stripe_webhook_secret = "whsec_fixture".into();
    cfg.stripe_api_base = stripe_stand_in(stripe.clone()).await;
    let predictor = AppState::load_predictor(&repo()).unwrap();
    let st = Arc::new(AppState::with_predictor(cfg, db, predictor).unwrap());
    let app = rov_server::build_app(st.clone());
    let user = st.db.register_user("late_payer", "test-password", None).unwrap();
    let session = st.db.create_session(user.id, None).unwrap();

    let checkout = |minutes: f64| {
        clock.set(now.floor() + minutes * 60.0);
        let req = Request::builder()
            .method("POST")
            .uri("/billing/checkout")
            .header("host", "localhost:8000")
            .header("origin", "http://localhost:3000")
            .header("content-type", "application/json")
            .header("cookie", format!("rov_session={session}"))
            .body(Body::from(json!({"tier": "pro", "days": 30, "expected_username": "late_payer"}).to_string()))
            .unwrap();
        let app = app.clone();
        async move {
            let resp = app.oneshot(req).await.unwrap();
            let status = resp.status().as_u16();
            let body: Value = serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
            (status, body)
        }
    };
    let orders = |st: &AppState| -> Vec<(String, String)> {
        let list = st.db.list_billing_orders(Some(user.id), None, None, 20).unwrap();
        list.iter()
            .map(|o| (o["id"].as_str().unwrap().to_string(), o["status"].as_str().unwrap().to_string()))
            .collect()
    };

    let (status, _) = checkout(0.0).await;
    assert_ne!(status, 200);
    let first = orders(&st);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].1, "pending"); // a lost reply keeps the order, so a quick retry reuses the same session

    // 40 minutes later the session's expiry differs, so Stripe refuses the old key for good: the order closes.
    let (status, _) = checkout(40.0).await;
    assert_ne!(status, 200);
    assert_eq!(orders(&st), vec![(first[0].0.clone(), "closed".to_string())]);

    let (status, body) = checkout(41.0).await;
    assert_eq!(status, 200, "{body}");
    let after = orders(&st);
    assert_eq!(after.len(), 2);
    assert!(after.iter().any(|(id, s)| id != &first[0].0 && s == "pending"));
    assert!(clock.time() > now);
    let _ = std::fs::remove_dir_all(&dir);
}
