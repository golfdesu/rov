//! A local Stripe API stand-in for the server and rov-cli (`stripe_api_base = stand_in.url`).
//! It serves the Checkout Session calls the backend makes: create (keyed by the
//! idempotency key), retrieve, expire and list by payment intent. Tests read `last_params` and `by_id`, change
//! sessions in `by_id`, and set `after_create` to act between Stripe creating a session and the server attaching it.
//! Shared by the api test binary and rov-cli's tests (`#[path]`), so it depends only on axum, tokio and serde_json.
#![allow(dead_code)]

use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::{Map, Value, json};

pub const SECRET: &str = "sk_test_fixture";

type AfterCreate = Box<dyn FnMut(&Value) + Send>;

#[derive(Default)]
pub struct StripeState {
    /// Sessions by id, in creation order.
    pub by_id: Map<String, Value>,
    pub by_key: Map<String, Value>,
    pub last_params: Option<Value>,
    pub last_key: Option<String>,
    pub fail_auth: bool,
    /// Live-mode sessions (cs_live_...).
    pub live: bool,
    pub after_create: Option<AfterCreate>,
}

pub struct StripeStandIn {
    pub url: String,
    state: Arc<Mutex<StripeState>>,
}

pub fn make_session(order_id: &str, session_id: &str, amount: i64, changes: Value) -> Value {
    let mut s = json!({
        "id": session_id, "object": "checkout.session", "mode": "payment", "livemode": false,
        "client_reference_id": order_id, "metadata": {"minidraft_order_id": order_id},
        "payment_method_types": ["promptpay"], "payment_intent": null, "currency": "thb", "amount_total": amount,
        "status": "open", "payment_status": "unpaid", "url": "https://checkout.stripe.com/c/pay/example",
    });
    for (k, v) in changes.as_object().cloned().unwrap_or_default() {
        s[k] = v;
    }
    s
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                match std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(b) => {
                        out.push(b);
                        i += 2;
                    }
                    None => out.push(b'%'),
                }
            }
            b'%' => out.push(b'%'),
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `key=value` pairs of a form or query string, decoded, blank values kept.
pub fn parse_pairs(body: &str) -> Vec<(String, String)> {
    body.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (percent_decode(k), percent_decode(v))
        })
        .collect()
}

fn form_value(text: &str) -> Value {
    if !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()) {
        text.parse::<i64>().map(Value::from).unwrap_or_else(|_| json!(text))
    } else {
        json!(text)
    }
}

/// Undo the Stripe form encoding: `a[b][0]=x` becomes `{"a": {"b": ["x"]}}`; digit strings become ints.
pub fn parse_form(body: &str) -> Value {
    let mut root = Value::Object(Map::new());
    for (key, value) in parse_pairs(body) {
        let parts: Vec<&str> = key.split(['[', ']']).filter(|p| !p.is_empty()).collect();
        let mut node = &mut root;
        for (i, part) in parts.iter().enumerate() {
            let last = i == parts.len() - 1;
            let next = if last {
                Value::Null
            } else if parts[i + 1].bytes().all(|b| b.is_ascii_digit()) {
                json!([])
            } else {
                json!({})
            };
            node = match node {
                Value::Array(list) => {
                    let idx: usize = part.parse().unwrap();
                    while list.len() <= idx {
                        list.push(Value::Null);
                    }
                    if last {
                        list[idx] = form_value(&value);
                    } else if list[idx].is_null() {
                        list[idx] = next;
                    }
                    &mut list[idx]
                }
                Value::Object(map) => {
                    if last {
                        map.insert((*part).to_string(), form_value(&value));
                        map.get_mut(*part).unwrap()
                    } else {
                        map.entry(part.to_string()).or_insert(next)
                    }
                }
                _ => panic!("form key {key} mixes a value and a container"),
            };
        }
    }
    root
}

impl StripeStandIn {
    pub fn new(secret: &str) -> Self {
        let state = Arc::new(Mutex::new(StripeState::default()));
        let (tx, rx) = std::sync::mpsc::channel();
        let (shared, secret) = (state.clone(), secret.to_string());
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                tx.send(listener.local_addr().unwrap()).unwrap();
                let app = axum::Router::new().fallback(
                    move |method: axum::http::Method,
                          uri: axum::http::Uri,
                          headers: axum::http::HeaderMap,
                          body: String| {
                        let (state, secret) = (shared.clone(), secret.clone());
                        async move {
                            let key = headers.get("idempotency-key").and_then(|v| v.to_str().ok()).map(String::from);
                            let (status, reply) = route(&state, &secret, method.as_str(), &uri, &body, key);
                            let status = axum::http::StatusCode::from_u16(status).unwrap();
                            (status, [("content-type", "application/json")], reply.to_string())
                        }
                    },
                );
                axum::serve(listener, app).await.unwrap();
            });
        });
        let addr = rx.recv().unwrap();
        Self { url: format!("http://{addr}"), state }
    }

    pub fn state(&self) -> MutexGuard<'_, StripeState> {
        self.state.lock().unwrap()
    }

    /// Replace the known sessions with these.
    pub fn set_sessions(&self, sessions: &[Value]) {
        let mut s = self.state();
        s.by_id = sessions.iter().map(|x| (x["id"].as_str().unwrap().to_string(), x.clone())).collect();
    }

    pub fn session(&self, id: &str) -> Value {
        self.state().by_id[id].clone()
    }

    pub fn set_after_create(&self, f: impl FnMut(&Value) + Send + 'static) {
        self.state().after_create = Some(Box::new(f));
    }
}

fn route(
    state: &Mutex<StripeState>,
    secret: &str,
    method: &str,
    uri: &axum::http::Uri,
    body: &str,
    key: Option<String>,
) -> (u16, Value) {
    if state.lock().unwrap().fail_auth {
        return (401, json!({"error": {"type": "invalid_request_error", "message": format!("Invalid key {secret}")}}));
    }
    let parts: Vec<String> = uri.path().trim_matches('/').split('/').map(percent_decode).collect();
    if parts.len() < 3 || parts[..3] != ["v1", "checkout", "sessions"] {
        return (404, json!({"error": {"type": "invalid_request_error", "message": "no route"}}));
    }
    let rest = &parts[3..];
    if method == "POST" && rest.is_empty() {
        return (200, create(state, parse_form(body), key));
    }
    let mut s = state.lock().unwrap();
    if method == "GET" && rest.is_empty() {
        let query = parse_pairs(uri.query().unwrap_or(""));
        let wanted = query.iter().find(|(k, _)| k == "payment_intent").map(|(_, v)| v.clone()).unwrap_or_default();
        let rows: Vec<Value> = s.by_id.values().filter(|x| x["payment_intent"] == wanted.as_str()).cloned().collect();
        return (200, json!({"object": "list", "data": rows, "has_more": false}));
    }
    let Some(session) = s.by_id.get_mut(&rest[0]) else {
        let error = json!({"type": "invalid_request_error", "code": "resource_missing", "message": "No such session"});
        return (404, json!({ "error": error }));
    };
    if method == "POST" && rest[1..] == ["expire"] {
        session["status"] = json!("expired");
    }
    (200, session.clone())
}

fn create(state: &Mutex<StripeState>, params: Value, key: Option<String>) -> Value {
    let (id, mut hook) = {
        let mut s = state.lock().unwrap();
        s.last_params = Some(params.clone());
        s.last_key = key.clone();
        let key = key.unwrap_or_else(|| format!("auto-{}", s.by_key.len()));
        if !s.by_key.contains_key(&key) {
            let id = format!("cs_{}_example{}", if s.live { "live" } else { "test" }, s.by_key.len());
            let amount = params["line_items"][0]["price_data"]["unit_amount"].as_i64().unwrap();
            let currency = params["line_items"][0]["price_data"]["currency"].as_str().unwrap_or("thb");
            let methods = params["allowed_payment_method_types"].clone();
            let payment_method_types = if methods.is_array() {
                methods
            } else if currency == "usd" {
                json!(["card"])
            } else {
                json!(["promptpay"])
            };
            let order = params["client_reference_id"].as_str().unwrap_or_default();
            let session = make_session(
                order,
                &id,
                amount,
                json!({"livemode": s.live, "currency": currency, "payment_method_types": payment_method_types}),
            );
            s.by_id.insert(id.clone(), session);
            s.by_key.insert(key.clone(), json!(id));
        }
        (s.by_key[&key].as_str().unwrap().to_string(), s.after_create.take())
    };
    if let Some(f) = hook.as_mut() {
        f(&params);
    }
    // Like the Python stand-in, the reply is the session as it is after the hook ran.
    let mut s = state.lock().unwrap();
    if let Some(f) = hook
        && s.after_create.is_none()
    {
        s.after_create = Some(f);
    }
    s.by_id[&id].clone()
}
