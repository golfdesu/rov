//! Billing and Stripe Checkout routes. Team and hero pool routes live in
//! `billing_team.rs`.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, State};
use axum::response::Response;
use rov_core::pyjson::truthy;
use rov_db::{AuthUser, DbError, Obj};
use serde_json::{Value, json};

use crate::auth::{optional_user, required_user};
use crate::ctx::Ctx;
use crate::error::{ApiError, ApiResult, PyJson, no_content};
use crate::model;
use crate::predict_usage::{GUEST_PRACTICE_IP_LIMIT, ip_key, no_client_key};
use crate::routes::auth::{verify_expected, verify_expected_user};
use crate::schemas::billing::*;
use crate::security::extract_origin;
use crate::state::{AppState, blocking};
use crate::stripe::{Stripe, StripeError, WebhookError, construct_event};
use crate::validate::read_body;

const BILLING_EVENT_TYPES: [&str; 4] = [
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
];

pub(crate) fn internal() -> ApiError {
    ApiError::new(500, "Internal Server Error")
}

pub(crate) fn require_billing(st: &AppState) -> ApiResult<()> {
    if st.config.billing_enabled() { Ok(()) } else { Err(ApiError::new(404, "Not Found")) }
}

fn too_many_checkouts(st: &AppState, user: &AuthUser) -> ApiResult<()> {
    if st.limiters.billing.check_and_record(&format!("billing:{}", user.id)) {
        Ok(())
    } else {
        Err(ApiError::new(429, "Too many checkout requests"))
    }
}

/// `urlparse(origin).hostname`: the host without port or brackets, lowercased.
fn hostname(origin: &str) -> Option<String> {
    let netloc = origin.split_once("://")?.1;
    let host = netloc.rsplit_once('@').map_or(netloc, |(_, h)| h);
    if let Some(rest) = host.strip_prefix('[') {
        return rest.split_once(']').map(|(h, _)| h.to_lowercase());
    }
    let h = host.split(':').next().unwrap_or("");
    (!h.is_empty()).then(|| h.to_lowercase())
}

/// `_billing_request_origin`: where checkout returns to, only from an allowed origin.
pub(crate) fn request_origin(st: &AppState, ctx: &Ctx) -> ApiResult<String> {
    let cfg = &st.config;
    let raw = ctx.header("origin").unwrap_or("");
    let origin = if !raw.is_empty() {
        extract_origin(raw)
    } else {
        match extract_origin(&format!("http://{}/", ctx.header("host").unwrap_or(""))) {
            Some(o) if cfg.is_production() && ctx.is_https(cfg) && o.starts_with("http://") => {
                Some(format!("https://{}", &o["http://".len()..]))
            }
            other => other,
        }
    };
    let allowed: Vec<String> = cfg.cors_origins.iter().map(|o| o.trim_end_matches('/').to_lowercase()).collect();
    let Some(origin) = origin else { return Err(ApiError::new(403, "Invalid checkout origin")) };
    let ok = if cfg.is_production() {
        origin.starts_with("https://") && allowed.contains(&origin)
    } else {
        hostname(&origin).is_some_and(|h| matches!(h.as_str(), "localhost" | "127.0.0.1" | "::1"))
            && allowed.contains(&origin)
    };
    if ok { Ok(origin) } else { Err(ApiError::new(403, "Invalid checkout origin")) }
}

/// What a checkout step failed with: Stripe (502), a `ValueError` (409, or 400 for a webhook), or anything
/// else (500).
pub enum BillErr {
    Stripe(StripeError),
    Value(String),
    Db(DbError),
    Internal,
}

impl From<DbError> for BillErr {
    fn from(e: DbError) -> Self {
        match e {
            DbError::Value(m) => BillErr::Value(m),
            other => BillErr::Db(other),
        }
    }
}

fn checkout_error(e: BillErr, what: &str) -> ApiError {
    match e {
        BillErr::Stripe(err) => {
            eprintln!("Billing checkout {what} failed ({})", err.class_name());
            ApiError::new(502, "Stripe checkout unavailable")
        }
        BillErr::Value(m) => ApiError::new(409, m),
        BillErr::Db(err) => err.into(),
        BillErr::Internal => internal(),
    }
}

fn stripe(st: &AppState) -> Stripe<'_> {
    Stripe { base: &st.config.stripe_api_base, key: &st.config.stripe_secret_key }
}

/// A Stripe object attribute; a missing one is an `AttributeError`.
fn attr<'a>(session: &'a Value, key: &str) -> Result<&'a Value, BillErr> {
    session.get(key).ok_or(BillErr::Internal)
}

fn attr_str<'a>(session: &'a Value, key: &str) -> Result<&'a str, BillErr> {
    Ok(attr(session, key)?.as_str().unwrap_or_default())
}

fn session_method_matches(session: &Value, expected_method: &str) -> bool {
    session
        .get("payment_method_types")
        .and_then(Value::as_array)
        .is_some_and(|arr| arr.iter().any(|m| m.as_str() == Some(expected_method)))
}

fn session_amount_total(session: &Value) -> Option<i64> {
    match session.get("amount_total") {
        Some(Value::Number(n)) if n.is_i64() || n.is_u64() => n.as_i64(),
        Some(Value::Bool(b)) => Some(*b as i64),
        _ => None,
    }
}

fn validate_session_matches_order(session: &Value, order: &Obj, livemode: bool) -> Result<(), BillErr> {
    let text = |k: &str| order.get(k).and_then(Value::as_str).unwrap_or_default();
    let num = |k: &str| order.get(k).and_then(Value::as_i64).unwrap_or(0);
    let order_id = text("id");
    let currency = text("currency");
    let payment_method = text("payment_method");
    let prefix = if livemode { "cs_live_" } else { "cs_test_" };
    let sid = session.get("id").and_then(Value::as_str);
    let meta_order = session
        .get("metadata")
        .and_then(Value::as_object)
        .and_then(|m| m.get("minidraft_order_id"))
        .and_then(Value::as_str);
    if session.get("livemode") != Some(&Value::Bool(livemode))
        || session.get("mode").and_then(Value::as_str) != Some("payment")
        || session.get("currency").and_then(Value::as_str) != Some(currency)
        || session_amount_total(session) != Some(num("amount"))
        || session.get("client_reference_id").and_then(Value::as_str) != Some(order_id)
        || meta_order != Some(order_id)
        || !session_method_matches(session, payment_method)
        || !sid.is_some_and(|i| i.starts_with(prefix))
    {
        return Err(BillErr::Value("checkout_session_mismatch".into()));
    }
    Ok(())
}

/// `checkout_session`: the order's Checkout Session, created on first use.
fn checkout_session(
    st: &AppState,
    client: &Stripe,
    order: &Obj,
    livemode: bool,
    customer_email: Option<&str>,
) -> Result<Value, BillErr> {
    let db = &st.db;
    let text = |k: &str| order.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    let num = |k: &str| order.get(k).and_then(Value::as_i64).unwrap_or(0);
    let order_id = text("id");
    if let Some(sid) = order.get("stripe_session_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        let session = client.retrieve_session(sid).map_err(BillErr::Stripe)?;
        validate_session_matches_order(&session, order, livemode)?;
        return Ok(session);
    }
    let tier_name = match text("tier").as_str() {
        "pro" => "Pro",
        "duo" => "Duo",
        "business" => "Business",
        _ => return Err(BillErr::Internal),
    };
    let currency = text("currency");
    let payment_method = text("payment_method");
    if rov_db::expected_currency_for_method(&payment_method) != Some(currency.as_str()) {
        return Err(BillErr::Internal);
    }
    let locale = if payment_method == "promptpay" { "th" } else { "auto" };
    let mode_prefix = if livemode { "live" } else { "sandbox" };
    let origin = text("return_origin");
    // Lock THB checkouts strictly to PromptPay; omit on USD card checkouts (Value::Null is dropped
    // by `stripe::api_encode`) so Stripe Dashboard dynamically controls Card, Apple Pay, Google Pay, and Link.
    let mut params = json!({
        "mode": "payment",
        "locale": locale,
        "allowed_payment_method_types": if payment_method == "promptpay" { json!(["promptpay"]) } else { Value::Null },
        "adaptive_pricing": {"enabled": false},
        "client_reference_id": order_id,
        "metadata": {"minidraft_order_id": order_id},
        "success_url": format!("{origin}/profile"),
        "cancel_url": format!("{origin}/profile"),
        "expires_at": (num("created_at") + 3600).max(db.now() + 1860),
        "line_items": [{
            "quantity": 1,
            "price_data": {
                "currency": currency,
                "unit_amount": num("amount"),
                "product_data": {"name": format!("MiniDraft {tier_name} · {} days", num("days"))},
            },
        }],
    });
    let email = customer_email.unwrap_or("").trim();
    if !email.is_empty()
        && email.contains('@')
        && email.chars().count() <= 254
        && !email.chars().any(char::is_whitespace)
    {
        params["customer_email"] = json!(email);
    }
    let params = params.as_object().cloned().unwrap_or_default();
    let session = match client.create_session(&params, &format!("minidraft-{mode_prefix}-{order_id}")) {
        Ok(s) => s,
        Err(e) => {
            // An idempotency error means an earlier attempt reached Stripe with other parameters and its reply was
            // lost: nobody received that session's URL, so close the order and let the next attempt start anew.
            let close = match &e {
                StripeError::Idempotency => true,
                StripeError::InvalidRequest(code) => code.as_deref() != Some("idempotency_key_in_use"),
                StripeError::Other(..) => false,
            };
            if close {
                db.close_uncreated_billing_order(&order_id)?;
            }
            return Err(BillErr::Stripe(e));
        }
    };
    validate_session_matches_order(&session, order, livemode)?;
    let session_id = attr_str(&session, "id")?.to_string();
    match db.attach_billing_session(&order_id, &session_id) {
        Ok(status) => {
            if status == "paid" && attr_str(&session, "status")? == "open" {
                return client.retrieve_session(&session_id).map_err(BillErr::Stripe);
            }
            Ok(session)
        }
        Err(DbError::Value(m)) => {
            if m == "checkout_closed" && attr_str(&session, "status")? == "open" {
                // An unlinked session expires on its own even if Stripe is unavailable.
                let _ = client.expire_session(&session_id);
            }
            Err(BillErr::Value(m))
        }
        Err(e) => Err(e.into()),
    }
}

/// `hosted_checkout_url`: the session's payment page, only when it is open and hosted by Stripe.
fn hosted_checkout_url(session: &Value, expected_livemode: bool) -> Result<String, BillErr> {
    let url = session.get("url").and_then(Value::as_str).unwrap_or("");
    let (scheme, rest) = url.split_once("://").unwrap_or(("", ""));
    let netloc = rest.split(['/', '?', '#']).next().unwrap_or("");
    if attr_str(session, "status")? != "open"
        || truthy(attr(session, "livemode")?) != expected_livemode
        || !scheme.eq_ignore_ascii_case("https")
        || netloc != "checkout.stripe.com"
    {
        return Err(BillErr::Value("checkout_unavailable".into()));
    }
    Ok(url.to_string())
}

/// `apply_checkout_result`: settle the order a completed, failed or expired session belongs to (the webhook,
/// the checkout return and `rov-cli subscription reconcile-order`).
pub fn apply_checkout_result(
    db: &rov_db::UserDatabase,
    session: &Value,
    event_type: &str,
    livemode: bool,
) -> Result<Option<rov_db::SettledBillingOrder>, BillErr> {
    let data = session.as_object().ok_or(BillErr::Internal)?;
    let order_id = match data.get("metadata").filter(|m| truthy(m)) {
        None => return Ok(None),
        Some(Value::Object(m)) => m.get("minidraft_order_id").cloned().unwrap_or(Value::Null),
        Some(_) => return Err(BillErr::Internal),
    };
    if !truthy(&order_id) {
        return Ok(None);
    }
    let amount = session_amount_total(session);
    let prefix = if livemode { "cs_live_" } else { "cs_test_" };
    let id = data.get("id").and_then(Value::as_str);
    let currency = data.get("currency").and_then(Value::as_str);
    let payment_method = match currency {
        Some("thb") => Some("promptpay"),
        Some("usd") => Some("card"),
        _ => None,
    };
    if data.get("livemode") != Some(&Value::Bool(livemode))
        || data.get("mode").and_then(Value::as_str) != Some("payment")
        || data.get("client_reference_id") != Some(&order_id)
        || payment_method.is_none_or(|pm| !session_method_matches(session, pm))
        || amount.is_none()
        || !id.is_some_and(|i| i.starts_with(prefix))
    {
        return Err(BillErr::Value("checkout_session_mismatch".into()));
    }
    let (order_id, id, amount) = (order_id.as_str().unwrap_or_default(), id.unwrap_or_default(), amount.unwrap_or(0));
    let (currency, payment_method) = (currency.unwrap_or_default(), payment_method.unwrap_or_default());
    let status = data.get("status").and_then(Value::as_str);
    if data.get("payment_status").and_then(Value::as_str) == Some("paid") && status == Some("complete") {
        let payment = data.get("payment_intent").and_then(Value::as_str).filter(|p| p.starts_with("pi_"));
        let Some(payment) = payment else { return Err(BillErr::Value("checkout_payment_mismatch".into())) };
        return Ok(db.settle_billing_order_detailed(order_id, id, amount, currency, payment_method, Some(payment))?);
    } else if status == Some("expired") || event_type == "checkout.session.async_payment_failed" {
        db.settle_billing_order_detailed(order_id, id, amount, currency, payment_method, None)?;
    }
    Ok(None)
}

fn apply_checkout_and_notify(st: &AppState, session: &Value, event_type: &str, livemode: bool) -> Result<(), BillErr> {
    if let Some(settled) = apply_checkout_result(&st.db, session, event_type, livemode)? {
        crate::admin_notify::notify_subscription(st, &settled);
    }
    Ok(())
}

fn promo_until(st: &AppState) -> Option<i64> {
    if st.config.free_promo_active(st.db.now()) { st.config.free_promo_until_ts() } else { None }
}

pub async fn billing_summary(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        let promo_until = promo_until(st);
        let (active, orders, pass_status, claimable, gift) = st.db.get_billing_snapshot(user.id, promo_until)?;
        let current = match active {
            Some(mut pass) => {
                pass.insert("source".into(), pass_status.map_or(Value::Null, |p| Value::String(p.source)));
                Some(model::dump(&BILLING_PASS, &Value::Object(pass)).ok_or_else(internal)?)
            }
            None => None,
        };
        let current_tier = current.as_ref().and_then(|c| c["tier"].as_str());
        let can_buy = current.as_ref().is_none_or(|c| c["is_owner"] == true);
        let packages: Vec<Value> = BILLING_PACKAGES
            .iter()
            .filter(|pkg| can_buy && rov_db::billing_purchase_block(current_tier, pkg.tier).is_none())
            .map(|pkg| {
                json!({
                    "tier": pkg.tier,
                    "days": pkg.days,
                    "amount": pkg.amount,
                    "currency": pkg.currency,
                    "payment_method": pkg.payment_method,
                })
            })
            .collect();
        let mut order_list = Vec::new();
        for o in orders {
            order_list.push(model::dump(&BILLING_ORDER, &Value::Object(o)).ok_or_else(internal)?);
        }
        let gift = match gift {
            Some(g) => Some(model::dump(&PASS_GIFT, &Value::Object(g)).ok_or_else(internal)?),
            None => None,
        };
        Ok(PyJson::ok(json!({
            "packages": packages,
            "active_pass": current,
            "orders": order_list,
            "promo_claimable": claimable,
            "promo_expires_at": if claimable { json!(promo_until) } else { Value::Null },
            "is_owner_account": st.config.is_admin_username(&user.username),
            "gift": gift,
        })))
    })
    .await
}

pub async fn claim_promo(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = required_user(st, &ctx)?;
        let p = model::body(&EXPECTED_USER_REQ, raw)?;
        verify_expected(Some(&user), p["expected_username"].as_str())?;
        too_many_checkouts(st, &user)?;
        match st.db.claim_free_pro_promo(user.id, promo_until(st)) {
            Ok(pass) => {
                if let Some(expires_at) = pass.get("expires_at").and_then(Value::as_i64) {
                    crate::admin_notify::notify_promo_claim(st, &user, expires_at);
                }
                model::dump(&BILLING_PASS, &Value::Object(pass)).map(PyJson::ok).ok_or_else(internal)
            }
            Err(DbError::Value(reason)) => Err(ApiError::new(if reason == "promo_ended" { 410 } else { 409 }, reason)),
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn claim_gift(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = required_user(st, &ctx)?;
        verify_expected_user(Some(&user), &ctx)?;
        let p = model::body(&GIFT_CLAIM_REQ, raw)?;
        too_many_checkouts(st, &user)?;
        let gift_id = p["gift_id"].as_i64().unwrap_or_default();
        match st.db.claim_pass_gift(user.id, gift_id) {
            Ok(pass) => {
                let tier = pass.get("tier").and_then(Value::as_str).unwrap_or("pro");
                let is_campaign = pass.get("campaign_key").and_then(Value::as_str).is_some_and(|k| !k.is_empty());
                if !is_campaign && let Some(expires_at) = pass.get("expires_at").and_then(Value::as_i64) {
                    crate::admin_notify::notify_gift_claim(st, &user, gift_id, tier, expires_at);
                }
                model::dump(&BILLING_PASS, &Value::Object(pass)).map(PyJson::ok).ok_or_else(internal)
            }
            Err(DbError::Value(reason)) => {
                let status = match reason.as_str() {
                    "gift_not_found" => 404,
                    "gift_expired" => 410,
                    _ => 409,
                };
                Err(ApiError::new(status, reason))
            }
            Err(e) => Err(e.into()),
        }
    })
    .await
}

pub async fn start_checkout(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = required_user(st, &ctx)?;
        let p = tier_body(&CHECKOUT_REQ, raw)?;
        let origin = request_origin(st, &ctx)?;
        verify_expected(Some(&user), p["expected_username"].as_str())?;
        too_many_checkouts(st, &user)?;
        let livemode = st.config.stripe_livemode();
        let (tier, days, payment_method) = (
            p["tier"].as_str().unwrap_or_default(),
            p["days"].as_i64().unwrap_or(0),
            p["payment_method"].as_str().unwrap_or("promptpay"),
        );
        let run = || -> Result<Value, BillErr> {
            let pkg = billing_package(tier, days, payment_method).ok_or(BillErr::Internal)?;
            let order = st.db.reserve_billing_order(
                user.id,
                pkg.tier,
                pkg.days,
                pkg.amount,
                pkg.currency,
                pkg.payment_method,
                &origin,
            )?;
            let client = stripe(st);
            let session = checkout_session(st, &client, &order, livemode, user.email.as_deref())?;
            if attr_str(&session, "status")? != "open" {
                apply_checkout_and_notify(st, &session, "", livemode)?;
                return Ok(json!({"url": null}));
            }
            Ok(json!({"url": hosted_checkout_url(&session, livemode)?}))
        };
        run().map(PyJson::ok).map_err(|e| checkout_error(e, "start"))
    })
    .await
}

pub async fn cancel_checkout(
    State(st): State<Arc<AppState>>,
    ctx: Ctx,
    UrlPath(order_id): UrlPath<String>,
    body: Bytes,
) -> ApiResult<Response> {
    blocking(&st, move |st| {
        let raw = read_body(&ctx.headers, &body)?;
        require_billing(st)?;
        let user = required_user(st, &ctx)?;
        let p = model::body(&EXPECTED_USER_REQ, raw)?;
        request_origin(st, &ctx)?;
        verify_expected(Some(&user), p["expected_username"].as_str())?;
        too_many_checkouts(st, &user)?;
        let db = &st.db;
        let Some(mut order) = db.get_billing_order(user.id, &order_id)? else {
            return Err(ApiError::new(404, "Order not found"));
        };
        let pending = |o: &Obj| o.get("status").and_then(Value::as_str) == Some("pending");
        if !pending(&order) {
            return Ok(no_content());
        }
        if !order.get("stripe_session_id").is_some_and(truthy) {
            let id = order.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            if db.close_uncreated_billing_order(&id)? {
                return Ok(no_content());
            }
            match db.get_billing_order(user.id, &order_id)? {
                Some(o) if pending(&o) => order = o,
                _ => return Ok(no_content()),
            }
        }
        let livemode = st.config.stripe_livemode();
        let client = stripe(st);
        let run = || -> Result<Value, BillErr> {
            let mut session = checkout_session(st, &client, &order, livemode, None)?;
            if attr_str(&session, "status")? == "open" {
                let id = attr_str(&session, "id")?.to_string();
                session = match client.expire_session(&id) {
                    Ok(s) => s,
                    // A payment can complete between retrieval and expiration.
                    Err(StripeError::InvalidRequest(_)) => client.retrieve_session(&id).map_err(BillErr::Stripe)?,
                    Err(e) => return Err(BillErr::Stripe(e)),
                };
            }
            apply_checkout_and_notify(st, &session, "", livemode)?;
            Ok(session)
        };
        let session = run().map_err(|e| checkout_error(e, "cancellation"))?;
        let status = session.get("status").and_then(Value::as_str).ok_or_else(internal)?;
        let unpaid = || session.get("payment_status").and_then(Value::as_str) != Some("paid");
        if status == "open" || (status == "complete" && unpaid()) {
            return Err(ApiError::new(409, "checkout_pending"));
        }
        Ok(no_content())
    })
    .await
}

pub async fn billing_webhook(State(st): State<Arc<AppState>>, ctx: Ctx, body: Bytes) -> ApiResult<Response> {
    blocking(&st, move |st| {
        require_billing(st)?;
        let livemode = st.config.stripe_livemode();
        let reject = |kind: &str| {
            eprintln!("Rejected billing checkout event ({kind})");
            ApiError::new(400, "Invalid Stripe event")
        };
        let header = ctx.header("stripe-signature").unwrap_or("");
        let event = match construct_event(&body, header, &st.config.stripe_webhook_secret, st.db.now_f64()) {
            Ok(e) => e,
            Err(WebhookError::Value) => return Err(reject("ValueError")),
            Err(WebhookError::Signature) => return Err(reject("SignatureVerificationError")),
        };
        let ev = event.as_object().ok_or_else(internal)?;
        if ev.get("object").and_then(Value::as_str) == Some("v2.core.event") {
            return Err(reject("ValueError"));
        }
        let event_type = ev.get("type").ok_or_else(internal)?;
        if let Some(t) = event_type.as_str().filter(|t| BILLING_EVENT_TYPES.contains(t)) {
            let object = ev.get("data").and_then(|d| d.get("object")).ok_or_else(internal)?;
            match apply_checkout_and_notify(st, object, t, livemode) {
                Ok(()) => {}
                Err(BillErr::Value(_)) => return Err(reject("ValueError")),
                Err(BillErr::Db(e)) if e.is_integrity() => return Err(reject("IntegrityError")),
                Err(BillErr::Db(e)) => return Err(e.into()),
                Err(_) => return Err(internal()),
            }
        }
        Ok(no_content())
    })
    .await
}

/// Charge one Draft vs AI game: Free accounts per account, guests per browser (`X-Client-Id`) and per IP.
pub async fn consume_practice_quota(State(st): State<Arc<AppState>>, ctx: Ctx) -> ApiResult<PyJson> {
    blocking(&st, move |st| {
        if !st.limiters.practice_start.check_and_record(&format!("practice_start:{}", ctx.client_ip(&st.config))) {
            return Err(ApiError::new(429, "Too many requests, please slow down"));
        }
        let user = optional_user(st, &ctx)?;
        let (_, reset_at) = rov_db::quota_week(st.db.now());
        if !st.config.billing_enabled() {
            return Ok(PyJson::ok(json!({"used": 0, "limit": null, "reset_at": reset_at})));
        }
        let charged = match &user {
            Some(user) => st.db.consume_practice_weekly_quota(user.id),
            None => {
                let ip = ip_key(&ctx.client_ip(&st.config));
                let actor = match ctx.header("x-client-id").and_then(rov_db::valid_predict_client_id) {
                    Some(cid) => format!("client:{cid}"),
                    None => no_client_key(&ip),
                };
                let ips = &st.predict_usage.practice_ips;
                st.predict_usage.with_ip_lock(&ip, || {
                    if rov_db::quotas_active(st.db.now()) && ips.used(&ip, reset_at) >= GUEST_PRACTICE_IP_LIMIT {
                        return Err(DbError::Value("practice_quota_exhausted".into()));
                    }
                    let charged = st.db.consume_guest_practice_quota(&actor);
                    if matches!(charged, Ok((_, Some(_), _))) {
                        ips.count(&ip, reset_at);
                    }
                    charged
                })
            }
        };
        match charged {
            Ok((used, limit, reset_at)) => Ok(PyJson::ok(json!({"used": used, "limit": limit, "reset_at": reset_at}))),
            Err(DbError::Value(m)) => Err(ApiError::new(403, m)),
            Err(e) => Err(e.into()),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hostname_matches_urlparse() {
        assert_eq!(hostname("http://LocalHost:3000").as_deref(), Some("localhost"));
        assert_eq!(hostname("http://[::1]:3000").as_deref(), Some("::1"));
        assert_eq!(hostname("https://minidraft.app").as_deref(), Some("minidraft.app"));
    }
}
