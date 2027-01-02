//! The small part of Stripe that billing uses, with the behaviour of the Python `stripe` 17 client: form
//! encoding, one retry, error classes, and the webhook signature check (`stripe.Webhook.construct_event`).

use std::time::Duration;

use hmac::{Hmac, KeyInit, Mac};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use rand::RngExt;
use serde_json::Value;
use sha2::Sha256;
use subtle::ConstantTimeEq;

/// The API version the Python client pins.
const API_VERSION: &str = "2026-11-18.endive";
const TIMEOUT: Duration = Duration::from_secs(10);
const RETRY_DELAY: Duration = Duration::from_millis(500);
const WEBHOOK_TOLERANCE: f64 = 300.0;

/// The `stripe.StripeError` classes billing tells apart.
#[derive(Debug)]
pub enum StripeError {
    /// `IdempotencyError`: an earlier request with this key had other parameters.
    Idempotency,
    /// `InvalidRequestError` (HTTP 400 or 404) with its error code.
    InvalidRequest(Option<String>),
    /// Any other error: the Python class name (`AuthenticationError`, `APIConnectionError`, ...) and a detail
    /// for logs. Neither holds the key or request data.
    Other(&'static str, String),
}

impl StripeError {
    pub fn class_name(&self) -> &'static str {
        match self {
            StripeError::Idempotency => "IdempotencyError",
            StripeError::InvalidRequest(_) => "InvalidRequestError",
            StripeError::Other(class, _) => class,
        }
    }
}

/// `urllib.parse.quote_plus` keeps letters, digits and `_.-~`.
const QUOTE_PLUS: &AsciiSet = &NON_ALPHANUMERIC.remove(b'_').remove(b'.').remove(b'-').remove(b'~').remove(b' ');

pub fn quote_plus(s: &str) -> String {
    utf8_percent_encode(s, QUOTE_PLUS).to_string().replace(' ', "+")
}

/// `stripe._encode._api_encode`: nested objects become `key[sub]`, lists `key[i]`, booleans `true`/`false`,
/// and nulls are dropped.
pub fn api_encode(key: &str, v: &Value, out: &mut Vec<(String, String)>) {
    match v {
        Value::Null => {}
        Value::Object(m) => m.iter().for_each(|(k, sv)| api_encode(&format!("{key}[{k}]"), sv, out)),
        Value::Array(items) => {
            for (i, sv) in items.iter().enumerate() {
                api_encode(&format!("{key}[{i}]"), sv, out);
            }
        }
        Value::Bool(b) => out.push((key.into(), b.to_string())),
        Value::String(s) => out.push((key.into(), s.clone())),
        Value::Number(n) => out.push((key.into(), n.to_string())),
    }
}

/// `urlencode(list(_api_encode(params)))`, with square brackets put back (the client does so for readability).
pub fn form_body(params: &serde_json::Map<String, Value>) -> String {
    let mut pairs = Vec::new();
    for (k, v) in params {
        api_encode(k, v, &mut pairs);
    }
    let encoded =
        pairs.iter().map(|(k, v)| format!("{}={}", quote_plus(k), quote_plus(v))).collect::<Vec<_>>().join("&");
    encoded.replace("%5B", "[").replace("%5D", "]")
}

/// Shared outbound HTTP client configuration used by `AppState` and CLI tools.
pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder().timeout(TIMEOUT).build().expect("reqwest client")
}

pub struct Stripe<'a> {
    pub http: &'a reqwest::Client,
    pub base: &'a str,
    pub key: &'a str,
}

impl Stripe<'_> {
    pub async fn create_session(
        &self,
        params: &serde_json::Map<String, Value>,
        key: &str,
    ) -> Result<Value, StripeError> {
        self.call("POST", "/v1/checkout/sessions", Some(form_body(params)), Some(key)).await
    }

    /// `checkout.sessions.list(params)`: the query string is the parameters in order, encoded as a form.
    pub async fn list_sessions(&self, params: &serde_json::Map<String, Value>) -> Result<Value, StripeError> {
        self.call("GET", &format!("/v1/checkout/sessions?{}", form_body(params)), None, None).await
    }

    pub async fn retrieve_session(&self, id: &str) -> Result<Value, StripeError> {
        self.call("GET", &format!("/v1/checkout/sessions/{}", quote_plus(id)), None, None).await
    }

    pub async fn expire_session(&self, id: &str) -> Result<Value, StripeError> {
        self.call("POST", &format!("/v1/checkout/sessions/{}/expire", quote_plus(id)), Some(String::new()), None).await
    }

    /// One async request with at most one retry (never pins Tokio blocking pool threads).
    async fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<String>,
        key: Option<&str>,
    ) -> Result<Value, StripeError> {
        let idempotency = match (method, key) {
            (_, Some(k)) => Some(k.to_string()),
            ("POST", None) => Some(random_key()),
            _ => None,
        };
        let url = format!("{}{}", self.base.trim_end_matches('/'), path);
        let mut tries = 0;
        loop {
            let reply = self.send(method, &url, body.clone(), idempotency.as_deref()).await;
            let retry = tries < 1
                && match &reply {
                    Err(e) => e.is_connect() || e.is_timeout(),
                    Ok((status, should_retry, _)) => match should_retry.as_deref() {
                        Some("false") => false,
                        Some("true") => true,
                        _ => *status == 409 || *status >= 500,
                    },
                };
            if retry {
                tries += 1;
                tokio::time::sleep(RETRY_DELAY).await;
                continue;
            }
            let (status, _, text) = reply
                .map_err(|e| StripeError::Other("APIConnectionError", format!("connection: {}", e.without_url())))?;
            return interpret(status, &text);
        }
    }

    async fn send(
        &self,
        method: &str,
        url: &str,
        body: Option<String>,
        idempotency: Option<&str>,
    ) -> reqwest::Result<(u16, Option<String>, String)> {
        let mut rb = self
            .http
            .request(reqwest::Method::from_bytes(method.as_bytes()).unwrap_or(reqwest::Method::GET), url)
            .bearer_auth(self.key)
            .header("Stripe-Version", API_VERSION)
            .header("User-Agent", "MiniDraft-Server");
        if let Some(k) = idempotency {
            rb = rb.header("Idempotency-Key", k);
        }
        if let Some(b) = body {
            rb = rb.header("Content-Type", "application/x-www-form-urlencoded").body(b);
        }
        let resp = rb.send().await?;
        let status = resp.status().as_u16();
        let should_retry = resp.headers().get("stripe-should-retry").and_then(|v| v.to_str().ok()).map(String::from);
        Ok((status, should_retry, resp.text().await?))
    }
}

fn random_key() -> String {
    let mut b = [0u8; 16];
    rand::rng().fill(&mut b[..]);
    hex::encode(b)
}

/// `_interpret_response` and `specific_v1_api_error`.
fn interpret(status: u16, text: &str) -> Result<Value, StripeError> {
    let parsed: Option<Value> = serde_json::from_str(text).ok();
    if (200..300).contains(&status) {
        return parsed.ok_or_else(|| StripeError::Other("APIError", format!("invalid response body (HTTP {status})")));
    }
    let Some(err) = parsed.as_ref().and_then(|p| p.get("error")).filter(|e| e.is_object()) else {
        return Err(StripeError::Other("APIError", format!("invalid response object (HTTP {status})")));
    };
    let code = err.get("code").and_then(Value::as_str);
    if status == 429 || (status == 400 && code == Some("rate_limit")) {
        return Err(StripeError::Other("RateLimitError", "rate limited".into()));
    }
    if status == 400 || status == 404 {
        if err.get("type").and_then(Value::as_str) == Some("idempotency_error") {
            return Err(StripeError::Idempotency);
        }
        return Err(StripeError::InvalidRequest(code.map(String::from)));
    }
    let class = match status {
        401 => "AuthenticationError",
        402 => "CardError",
        403 => "PermissionError",
        _ => "APIError",
    };
    Err(StripeError::Other(class, format!("HTTP {status}")))
}

/// Why `construct_event` refused a webhook: `ValueError` (bad body) or `SignatureVerificationError`.
#[derive(Debug, PartialEq)]
pub enum WebhookError {
    Value,
    Signature,
}

/// `stripe.Webhook.construct_event(payload, header, secret)` at time `now`: the parsed event.
pub fn construct_event(payload: &[u8], header: &str, secret: &str, now: f64) -> Result<Value, WebhookError> {
    let text = std::str::from_utf8(payload).map_err(|_| WebhookError::Value)?;
    if header.is_empty() || secret.trim_matches([' ', '\t', '\r', '\n', '\x0c', '\x0b']).is_empty() {
        return Err(WebhookError::Signature);
    }
    let items: Vec<Vec<&str>> = header.split(',').map(|i| i.splitn(3, '=').collect()).collect();
    let timestamp: i64 = items
        .iter()
        .find(|i| i[0] == "t")
        .and_then(|i| i.get(1))
        .and_then(|t| python_int(t))
        .ok_or(WebhookError::Signature)?;
    // A `v1` item without `=` raises inside the list comprehension, like a missing timestamp.
    let mut signatures = Vec::new();
    for i in items.iter().filter(|i| i[0] == "v1") {
        signatures.push(*i.get(1).ok_or(WebhookError::Signature)?);
    }
    if signatures.is_empty() {
        return Err(WebhookError::Signature);
    }
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(secret.as_bytes()).map_err(|_| WebhookError::Signature)?;
    mac.update(format!("{timestamp}.{text}").as_bytes());
    let expected = hex::encode(mac.finalize().into_bytes());
    // Constant-time, like stripe-python's `hmac.compare_digest`.
    if !signatures.iter().any(|s| bool::from(s.as_bytes().ct_eq(expected.as_bytes()))) {
        return Err(WebhookError::Signature);
    }
    if (timestamp as f64) < now - WEBHOOK_TOLERANCE {
        return Err(WebhookError::Signature);
    }
    serde_json::from_str(text).map_err(|_| WebhookError::Value)
}

/// `int(text)`: surrounding whitespace, a sign and `_` between digits are allowed.
fn python_int(t: &str) -> Option<i64> {
    let s = t.trim();
    let digits = s.strip_prefix(['+', '-']).unwrap_or(s);
    if digits.is_empty() || digits.starts_with('_') || digits.ends_with('_') || digits.contains("__") {
        return None;
    }
    s.replace('_', "").parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn form_body_matches_the_python_client() {
        let p = json!({"mode": "payment", "allowed_payment_method_types": ["promptpay"],
            "adaptive_pricing": {"enabled": false}, "line_items": [{"quantity": 1,
            "price_data": {"product_data": {"name": "MiniDraft Pro · 30 days"}}}], "skip": null});
        assert_eq!(
            form_body(p.as_object().unwrap()),
            "mode=payment&allowed_payment_method_types[0]=promptpay&adaptive_pricing[enabled]=false\
             &line_items[0][quantity]=1&line_items[0][price_data][product_data][name]=MiniDraft+Pro+%C2%B7+30+days"
        );
    }

    #[test]
    fn webhook_signature_and_tolerance() {
        let body = br#"{"type":"x"}"#;
        let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(b"whsec_a").unwrap();
        mac.update(b"1000.{\"type\":\"x\"}");
        let sig = hex::encode(mac.finalize().into_bytes());
        let header = format!("t=1000,v1={sig}");
        assert!(construct_event(body, &header, "whsec_a", 1200.0).is_ok());
        assert_eq!(construct_event(body, &header, "whsec_a", 1301.0), Err(WebhookError::Signature));
        assert_eq!(construct_event(body, &header, "whsec_b", 1200.0), Err(WebhookError::Signature));
        assert_eq!(construct_event(body, "v1=abc", "whsec_a", 1200.0), Err(WebhookError::Signature));
    }
}
