//! Sandbox checkout, order ownership, webhook fulfillment, Duo and Business groups and history limits on the
//! server, with Stripe as the local stand-in in stripe.rs. Rules that need a
//! set clock are in server/rov-db/tests/billing_rules.rs; which settings turn live billing on is a unit test in
//! server/rov-server/src/config.rs.

use hmac::{Hmac, KeyInit, Mac};
use serde_json::{Value, json};
use sha2::Sha256;

use crate::common::{Client, Resp, TestApp, open_db};
use crate::stripe::StripeStandIn;

pub const ORIGIN: (&str, &str) = ("Origin", "http://localhost:3000");
pub const WEBHOOK_SECRET: &str = "whsec_local_test_fixture";
pub const USERNAME: &str = "billing_tester";
const TEAM_HISTORY_LIMIT: usize = 500;

/// The server with sandbox billing against a local Stripe stand-in, plus `change`; the user is USERNAME.
pub struct Sandbox {
    pub app: TestApp,
    pub stripe: StripeStandIn,
    pub user: i64,
}

impl Sandbox {
    pub fn with(change: impl FnOnce(&mut rov_server::config::Config)) -> Self {
        Self::with_clock(change, std::sync::Arc::new(rov_db::SystemClock))
    }

    pub fn with_clock(
        change: impl FnOnce(&mut rov_server::config::Config),
        clock: std::sync::Arc<dyn rov_db::Clock>,
    ) -> Self {
        let stripe = StripeStandIn::new("sk_test_fixture");
        let url = stripe.url.clone();
        let app = TestApp::with_clock(
            move |c| {
                c.stripe_secret_key = "sk_test_fixture".into();
                c.stripe_webhook_secret = WEBHOOK_SECRET.into();
                c.stripe_api_base = url;
                change(c);
            },
            clock,
        );
        let user = new_user(&app, USERNAME, Some("Billing Tester"));
        Self { app, stripe, user }
    }

    pub fn new() -> Self {
        Self::with(|_| {})
    }

    /// A client signed in as USERNAME.
    pub fn client(&self) -> Client<'_> {
        self.app.signed_in(self.user)
    }

    /// Sign `client` in as `user_id` (a new session cookie, as the Python tests set it).
    pub fn sign_in(&self, client: &mut Client, user_id: i64) {
        let other = self.app.signed_in(user_id);
        client.cookies = other.cookies;
    }

    pub fn session(&self, id: &str) -> Value {
        self.stripe.session(id)
    }

    pub fn last_params(&self) -> Value {
        self.stripe.state().last_params.clone().unwrap()
    }

    pub fn session_count(&self) -> usize {
        self.stripe.state().by_id.len()
    }

    /// Reserve and settle an order straight in the database.
    pub fn pay(&self, user_id: i64, tier: &str, days: i64, amount: i64, session: &str, payment: &str) {
        let order = reserve(&self.app, user_id, tier, days, amount);
        settle(&self.app, &order, session, amount, payment);
    }

    pub fn expire_pass(&self, user_id: i64, at: i64) {
        self.app.sql().execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (at, user_id)).unwrap();
    }
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

pub fn new_user(app: &TestApp, name: &str, display: Option<&str>) -> i64 {
    let user =
        app.call("register_user", json!({"username": name, "password": "test-password", "display_name": display}));
    user["id"].as_i64().unwrap()
}

pub fn reserve(app: &TestApp, user_id: i64, tier: &str, days: i64, amount: i64) -> Value {
    app.call(
        "reserve_billing_order",
        json!({"user_id": user_id, "tier": tier, "days": days, "amount": amount, "origin": ORIGIN.1}),
    )
}

pub fn settle(app: &TestApp, order: &Value, session: &str, amount: i64, payment: &str) -> Value {
    app.call(
        "settle_billing_order",
        json!({"order_id": order["id"], "session_id": session, "amount": amount, "payment_id": payment}),
    )
}

pub fn invite_and_accept(app: &TestApp, owner: i64, member: i64, member_name: &str) {
    app.call("invite_team_member", json!({"owner_id": owner, "username": member_name}));
    app.call("respond_to_team_invite", json!({"user_id": member, "owner_id": owner, "accept": true}));
}

pub fn checkout(client: &mut Client, tier: &str, days: i64, extra: Value) -> Resp {
    let mut body = json!({"tier": tier, "days": days, "expected_username": USERNAME});
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        body[k] = v;
    }
    client.send_json("POST", "/billing/checkout", &body, &[ORIGIN])
}

/// A signed Stripe webhook event carrying `session`.
pub fn event(client: &mut Client, session: &Value, event_type: &str, secret: &str) -> Resp {
    let payload =
        json!({"id": "evt_example", "object": "event", "type": event_type, "data": {"object": session}}).to_string();
    let ts = now();
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(format!("{ts}.{payload}").as_bytes());
    let signature = hex::encode(mac.finalize().into_bytes());
    let header = format!("t={ts},v1={signature}");
    client.send("POST", "/billing/webhook", Some(payload.into_bytes()), &[("Stripe-Signature", &header)])
}

pub fn completed(client: &mut Client, session: &Value) -> Resp {
    event(client, session, "checkout.session.completed", WEBHOOK_SECRET)
}

/// `base` with the keys of `changes` set.
pub fn merged(base: &Value, changes: Value) -> Value {
    let mut out = base.clone();
    for (k, v) in changes.as_object().cloned().unwrap_or_default() {
        out[k] = v;
    }
    out
}

pub fn paid(session: &Value, payment: &str) -> Value {
    merged(session, json!({"status": "complete", "payment_status": "paid", "payment_intent": payment}))
}

pub fn draft_game(source_id: &str) -> Value {
    json!({
        "id": source_id, "seriesName": format!("Series {source_id}"), "timestamp": "12:00:00",
        "blueTeamName": "Blue", "redTeamName": "Red",
    })
}

fn tiers(packages: &Value) -> Vec<(String, i64)> {
    packages
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["tier"].as_str().unwrap().to_string(), p["days"].as_i64().unwrap()))
        .collect()
}

#[test]
fn test_checkout_uses_server_price_and_keeps_one_open_order() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    assert_eq!(checkout(&mut client, "pro", 30, json!({"amount": 1})).status, 200);
    let params = sb.last_params();
    assert_eq!((&params["mode"], &params["locale"]), (&json!("payment"), &json!("th")));
    assert!(params.get("customer_email").is_none());
    assert_eq!(params["allowed_payment_method_types"], json!(["promptpay"]));
    assert_eq!(params["line_items"][0]["price_data"]["unit_amount"], json!(5900));
    assert_eq!(params["success_url"], "http://localhost:3000/profile");
    assert_eq!(checkout(&mut client, "pro", 30, json!({})).status, 200);
    assert_eq!(sb.session_count(), 1);
    assert_eq!(checkout(&mut client, "pro", 90, json!({})).json()["detail"], "pending_order");
    let order = client.get("/billing").json()["orders"][0].clone();
    assert_eq!(order["status"], "pending");
    let path = format!("/billing/orders/{}/cancel", order["id"].as_str().unwrap());
    assert_eq!(client.send_json("POST", &path, &json!({"expected_username": USERNAME}), &[ORIGIN]).status, 204);
    assert_eq!(checkout(&mut client, "pro", 90, json!({})).status, 200);
    assert_eq!(sb.last_params()["line_items"][0]["price_data"]["unit_amount"], json!(13900));
}

#[test]
fn old_bundle_checkout_creates_business_order() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    assert_eq!(checkout(&mut client, "team_pro", 30, json!({})).status, 200);
    let billing = client.get("/billing").json();
    assert_eq!(billing["orders"][0]["tier"], "business");
    assert_eq!(billing["orders"][0]["amount"], 23900);
}

#[test]
fn test_cancel_before_checkout_attachment_never_returns_payment_link() {
    let sb = Sandbox::new();
    let db_path = sb.app.dir.join("app.db");
    sb.stripe.set_after_create(move |params| {
        let db = open_db(&db_path);
        let closed = crate::common::call_on(
            &db,
            "close_uncreated_billing_order",
            json!({"order_id": params["client_reference_id"]}),
        );
        assert_eq!(closed, json!(true));
    });
    let mut client = sb.client();
    let r = checkout(&mut client, "pro", 30, json!({}));
    assert_eq!(r.status, 409);
    assert_eq!(r.json(), json!({"detail": "checkout_closed"}));
    assert_eq!(sb.session("cs_test_example0")["status"], "expired");
    assert!(sb.app.call("user_pass_status", json!({"user_id": sb.user})).is_null());
}

#[test]
fn test_paid_webhook_validates_payment_and_grants_access_once() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    assert_eq!(checkout(&mut client, "pro", 30, json!({})).status, 200);
    let complete = paid(&sb.session("cs_test_example0"), "pi_example0");
    assert_eq!(event(&mut client, &complete, "checkout.session.completed", "wrong_key").status, 400);
    for change in [
        json!({"amount_total": 1}),
        json!({"currency": "usd"}),
        json!({"livemode": true}),
        json!({"payment_method_types": ["card"]}),
    ] {
        assert_eq!(completed(&mut client, &merged(&complete, change.clone())).status, 400, "{change}");
    }
    assert_eq!(completed(&mut client, &merged(&complete, json!({"payment_status": "unpaid"}))).status, 204);
    assert!(client.get("/billing").json()["active_pass"].is_null());
    assert_eq!(completed(&mut client, &complete).status, 204);
    let state = client.get("/billing").json();
    assert_eq!(state["active_pass"]["tier"], "pro");
    let want: Vec<(String, i64)> = [
        ("duo", 30),
        ("duo", 90),
        ("business", 30),
        ("business", 90),
        ("duo", 30),
        ("duo", 90),
        ("business", 30),
        ("business", 90),
    ]
    .iter()
    .map(|(t, d)| (t.to_string(), *d))
    .collect();
    assert_eq!(tiers(&state["packages"]), want);
    assert_eq!(state["orders"][0]["status"], "paid");
    let expires_at = state["active_pass"]["expires_at"].as_i64().unwrap();
    assert_eq!(expires_at, state["orders"][0]["paid_at"].as_i64().unwrap() + 30 * 86400);
    assert_eq!(event(&mut client, &complete, "checkout.session.async_payment_succeeded", WEBHOOK_SECRET).status, 204);
    assert_eq!(client.get("/billing").json()["active_pass"]["expires_at"], json!(expires_at));

    // An active Pro cannot buy Pro again before it ends, but can move up to Duo (with bonus days) or Business.
    for days in [30, 90] {
        let r = checkout(&mut client, "pro", days, json!({}));
        assert_eq!(r.status, 409);
        assert_eq!(r.json()["detail"], "pass_active");
    }
    assert_eq!(sb.session_count(), 1);
    assert_eq!(client.get("/billing").json()["orders"].as_array().unwrap().len(), 1);

    assert_eq!(checkout(&mut client, "duo", 30, json!({})).status, 200);
    let duo = paid(&sb.session("cs_test_example1"), "pi_example1");
    assert_eq!(completed(&mut client, &duo).status, 204);
    let state = client.get("/billing").json();
    let duo_order = state["orders"].as_array().unwrap().iter().find(|o| o["tier"] == "duo").unwrap().clone();
    let duo_paid = duo_order["paid_at"].as_i64().unwrap();
    let credit_days = (expires_at - duo_paid) / 86400 / 2;
    assert_eq!(state["active_pass"]["tier"], "duo");
    assert_eq!(state["active_pass"]["expires_at"], json!(duo_paid + (30 + credit_days) * 86400));

    sb.expire_pass(sb.user, now() - 1);
    let state = client.get("/billing").json();
    assert!(state["active_pass"].is_null());
    assert_eq!(state["packages"].as_array().unwrap().len(), 13);
    assert_eq!(checkout(&mut client, "pro", 90, json!({})).status, 200);
    let renewal = paid(&sb.session("cs_test_example2"), "pi_example2");
    assert_eq!(completed(&mut client, &renewal).status, 204);
    let state = client.get("/billing").json();
    let renewal_order = state["orders"].as_array().unwrap().iter().find(|o| o["days"] == 90).unwrap().clone();
    assert_eq!(state["active_pass"]["expires_at"], json!(renewal_order["paid_at"].as_i64().unwrap() + 90 * 86400));
}

#[test]
fn test_card_usd_checkout_settlement_and_currency_guard() {
    let sb = Sandbox::new();
    let mut client = sb.client();

    // 7-day card pass is rejected; 30-day card pass creates a USD Stripe Checkout session.
    assert_eq!(checkout(&mut client, "pro", 7, json!({"payment_method": "card"})).status, 422);
    let r = checkout(&mut client, "pro", 30, json!({"payment_method": "card"}));
    assert_eq!(r.status, 200);
    let params = sb.last_params();
    assert!(params.get("allowed_payment_method_types").is_none());
    assert_eq!(params["locale"], json!("auto"));
    assert_eq!(params["adaptive_pricing"]["enabled"], json!("false"));
    assert_eq!(params["line_items"][0]["price_data"]["currency"], json!("usd"));
    assert_eq!(params["line_items"][0]["price_data"]["unit_amount"], json!(249));

    // Trying to start a PromptPay checkout while a Card order is pending is rejected.
    let conflict = checkout(&mut client, "pro", 30, json!({"payment_method": "promptpay"}));
    assert_eq!(conflict.status, 409);
    assert_eq!(conflict.json()["detail"], "pending_order");

    // Tampered currency webhook (thb/promptpay for a usd/card order) is rejected.
    let session = sb.session("cs_test_example0");
    let mut tampered = paid(&session, "pi_card_tampered");
    tampered["currency"] = json!("thb");
    tampered["payment_method_types"] = json!(["promptpay"]);
    assert_eq!(completed(&mut client, &tampered).status, 400);

    // Valid USD card webhook settles the order and activates the pass.
    let settled = paid(&session, "pi_card_ok");
    assert_eq!(completed(&mut client, &settled).status, 204);
    let after = client.get("/billing").json();
    assert_eq!(after["active_pass"]["tier"], "pro");
    let order = &after["orders"][0];
    assert_eq!(order["status"], "paid");
    assert_eq!(order["amount"], 249);
    assert_eq!(order["currency"], "usd");
    assert_eq!(order["payment_method"], "card");
}

#[test]
fn test_order_ownership_origin_and_production_gate() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    assert_eq!(checkout(&mut client, "pro", 30, json!({"expected_username": "another_user"})).status, 409);
    let body = json!({"tier": "pro", "days": 30, "expected_username": USERNAME});
    let r = client.send_json("POST", "/billing/checkout", &body, &[("Origin", "https://elsewhere.example")]);
    assert_eq!(r.status, 403);
    assert_eq!(checkout(&mut client, "pro", 30, json!({})).status, 200);
    let order = client.get("/billing").json()["orders"][0].clone();
    let other = new_user(&sb.app, "another_user", Some("Another User"));
    sb.sign_in(&mut client, other);
    assert_eq!(client.get("/billing").json()["orders"], json!([]));
    let path = format!("/billing/orders/{}/cancel", order["id"].as_str().unwrap());
    let cancel = client.send_json("POST", &path, &json!({"expected_username": "another_user"}), &[ORIGIN]);
    assert_eq!(cancel.status, 404);
    client.cookies.clear();
    assert_eq!(client.get("/billing").status, 401);

    // Sandbox billing never runs in production.
    let url = sb.stripe.url.clone();
    let prod = TestApp::with(move |c| {
        c.env = "production".into();
        c.stripe_secret_key = "sk_test_fixture".into();
        c.stripe_webhook_secret = WEBHOOK_SECRET.into();
        c.stripe_api_base = url;
    });
    let user = new_user(&prod, USERNAME, None);
    let mut prod_client = prod.signed_in(user);
    for path in ["/billing", "/billing/team", "/billing/hero-pools"] {
        assert_eq!(prod_client.get(path).status, 404, "{path}");
    }
    assert_eq!(checkout(&mut prod_client, "pro", 30, json!({})).status, 404);
    assert_eq!(sb.session_count(), 1);
}

#[test]
fn test_concurrent_webhooks_and_team_upgrade() {
    let sb = Sandbox::new();
    let pro = reserve(&sb.app, sb.user, "pro", 90, 13900);
    let path = sb.app.dir.join("app.db");
    // Separate connections, like separate server workers.
    std::thread::scope(|s| {
        for _ in 0..4 {
            let (path, pro) = (&path, &pro);
            s.spawn(move || {
                let db = open_db(path);
                crate::common::call_on(
                    &db,
                    "settle_billing_order",
                    json!({"order_id": pro["id"], "session_id": "cs_test_pro", "amount": 13900, "payment_id": "pi_pro"}),
                );
            });
        }
    });
    for _ in 0..4 {
        settle(&sb.app, &pro, "cs_test_pro", 13900, "pi_pro");
    }
    let summary = sb.app.call("billing_summary", json!({"user_id": sb.user}));
    let (active, orders) = (&summary[0], &summary[1]);
    assert_eq!(active["expires_at"].as_i64().unwrap(), orders[0]["paid_at"].as_i64().unwrap() + 90 * 86400);
    let team = reserve(&sb.app, sb.user, "business", 30, 23900);
    settle(&sb.app, &team, "cs_test_team", 23900, "pi_team");
    let summary = sb.app.call("billing_summary", json!({"user_id": sb.user}));
    let team_active = &summary[0];
    let paid_at =
        summary[1].as_array().unwrap().iter().find(|o| o["id"] == team["id"]).unwrap()["paid_at"].as_i64().unwrap();
    let credit_days = (active["expires_at"].as_i64().unwrap() - paid_at) / 86400 / 3;
    assert_eq!(team_active["tier"], "business");
    assert_eq!(team_active["expires_at"], json!(paid_at + (30 + credit_days) * 86400));
    let mut client = sb.client();
    assert_eq!(client.get("/billing").json()["packages"], json!([]));
    for (tier, reason) in [("business", "pass_active"), ("pro", "team_active")] {
        for days in [30, 90] {
            let r = checkout(&mut client, tier, days, json!({}));
            assert_eq!(r.status, 409);
            assert_eq!(r.json()["detail"], reason);
        }
    }
    assert_eq!(sb.session_count(), 0);
    assert_eq!(client.get("/billing").json()["orders"].as_array().unwrap().len(), 2);
}

#[test]
fn test_duo_checkout_invitation_and_shared_history() {
    let sb = Sandbox::new();
    let owner = sb.user;
    let member = new_user(&sb.app, "duo_friend", Some("Friend"));
    let outsider = new_user(&sb.app, "duo_other", Some("Other"));
    let mut client = sb.client();
    assert_eq!(checkout(&mut client, "duo", 30, json!({})).status, 200);
    assert_eq!(sb.last_params()["line_items"][0]["price_data"]["unit_amount"], json!(10900));
    assert_eq!(completed(&mut client, &paid(&sb.session("cs_test_example0"), "pi_duo")).status, 204);
    let own = client.get("/billing/team").json()["team"].clone();
    assert!(own["capacity"] == 2 && own["is_owner"] == true);
    assert_eq!(checkout(&mut client, "business", 30, json!({})).json()["detail"], "duo_transition");
    let invite =
        |c: &mut Client, name: &str| c.send_json("POST", "/billing/team/invite", &json!({"username": name}), &[ORIGIN]);
    assert_eq!(invite(&mut client, "duo_friend").status, 204);
    assert_eq!(invite(&mut client, "duo_other").json()["detail"], "team_full");
    let accept = format!("/billing/team/accept/{owner}");

    sb.sign_in(&mut client, outsider);
    assert_eq!(client.get("/billing/team").json(), json!({"team": null, "received": []}));
    assert_eq!(client.send("POST", &accept, None, &[ORIGIN]).status, 404);
    assert_eq!(client.get("/billing/team/history").status, 403);
    sb.sign_in(&mut client, member);
    assert_eq!(client.get("/billing/team").json()["received"][0]["owner_username"], USERNAME);
    assert_eq!(client.send("POST", &accept, None, &[ORIGIN]).status, 204);
    assert_eq!(client.send("POST", &accept, None, &[ORIGIN]).status, 204);
    assert_eq!(client.get("/billing").json()["active_pass"]["is_owner"], json!(false));
    assert_eq!(client.get("/billing").json()["packages"], json!([]));
    assert_eq!(client.get("/auth/me").json()["user"]["draft_history_limit"], json!(500));
    assert_eq!(invite(&mut client, "duo_other").status, 403);

    let copied_bans = json!({"teamAUsed": ["Omen", "Liliana"], "teamBUsed": ["Zip", "Aoi"], "universalBans": ["Toro"]});
    let game =
        merged(&draft_game("personal-game"), json!({"gameNumber": 3, "blueSideTeam": "B", "globalBans": copied_bans}));
    let legacy_game = draft_game("legacy-game");
    let session = json!({"globalBans": {"universalBans": ["Alice"]}, "seriesGames": [game, legacy_game]});
    assert_eq!(client.put("/draft/session", session).status, 200);
    let body = json!({"owner_id": owner, "tier": "duo", "source_id": game["id"]});
    assert_eq!(client.send_json("POST", "/billing/team/history", &body, &[ORIGIN]).status, 403);
    assert_eq!(client.get("/billing/team/history").status, 403);
    let batch = json!({"owner_id": owner, "tier": "duo", "source_ids": [game["id"]]});
    assert_eq!(client.send_json("POST", "/billing/team/history/batch", &batch, &[ORIGIN]).status, 403);
    assert_eq!(client.send("DELETE", "/billing/team/history/1", None, &[ORIGIN]).status, 403);
    assert_eq!(client.get("/draft/session").json()["seriesGames"].as_array().unwrap().len(), 2);
    sb.sign_in(&mut client, owner);
    assert_eq!(client.get("/billing/team/history").status, 403);
    assert_eq!(client.send_json("POST", "/billing/team/history", &body, &[ORIGIN]).status, 403);
    let shared = merged(
        &body,
        json!({"source_id": "shared-game", "tier": "business", "game": merged(&draft_game("shared-game"), json!({"globalBans": copied_bans}))}),
    );
    assert_eq!(client.send_json("POST", "/billing/team/history", &shared, &[ORIGIN]).status, 403);
    assert_eq!(client.send("POST", &format!("/billing/team/remove/{member}"), None, &[ORIGIN]).status, 204);
    sb.sign_in(&mut client, member);
    assert_eq!(client.get("/billing/team/history").status, 403);
    assert_eq!(client.send_json("POST", "/billing/team/history", &body, &[ORIGIN]).status, 403);
    assert_eq!(client.get("/draft/session").json()["seriesGames"][0]["id"], game["id"]);
    assert_eq!(client.get("/auth/me").json()["user"]["draft_history_limit"], json!(7));
}

#[test]
fn test_business_seats_capacity_and_expiry() {
    let sb = Sandbox::new();
    let owner = sb.user;
    sb.pay(owner, "business", 90, 56900, "cs_test_team", "pi_team");
    let names: Vec<String> = (0..5).map(|n| format!("team_member_{n}")).collect();
    let members: Vec<i64> = names.iter().map(|n| new_user(&sb.app, n, Some("Member"))).collect();
    for name in &names[..4] {
        sb.app.call("invite_team_member", json!({"owner_id": owner, "username": name}));
    }
    let full = sb.app.try_call("invite_team_member", json!({"owner_id": owner, "username": names[4]})).unwrap_err();
    assert!(full.to_string().contains("team_full"), "{full}");
    let path = sb.app.dir.join("app.db");
    std::thread::scope(|s| {
        for &member in &members[..4] {
            let path = &path;
            s.spawn(move || {
                let db = open_db(path);
                crate::common::call_on(
                    &db,
                    "respond_to_team_invite",
                    json!({"user_id": member, "owner_id": owner, "accept": true}),
                );
            });
        }
    });
    let mut client = sb.client();
    assert_eq!(client.get("/billing/team").json()["team"]["members"].as_array().unwrap().len(), 5);

    // Fill the shared history to one below its limit, so the next new game is the last one that fits.
    let filler: Vec<Value> = (0..TEAM_HISTORY_LIMIT - 1).map(|n| draft_game(&format!("filler-{n}"))).collect();
    let ids: Vec<Value> = filler.iter().map(|g| g["id"].clone()).collect();
    sb.app.call(
        "save_team_games",
        json!({"user_id": owner, "owner_id": owner, "tier": "business", "game_ids": ids, "games": filler}),
    );
    let save = |game: &Value| {
        sb.app.try_call(
            "save_team_game",
            json!({"user_id": owner, "owner_id": owner, "tier": "business", "game_id": game["id"], "game": game}),
        )
    };
    let (first, second) = (draft_game("team-game-1"), draft_game("team-game-2"));
    let game_id = save(&first).unwrap();
    assert_eq!(save(&first).unwrap(), game_id);
    let err = save(&second).unwrap_err();
    assert!(err.to_string().contains("history_full"), "{err}");
    sb.app.call("delete_team_game", json!({"user_id": owner, "game_id": game_id}));
    save(&second).unwrap();
    sb.expire_pass(owner, now());
    assert!(sb.app.call("team_overview", json!({"user_id": members[0]}))["team"].is_null());
    assert_eq!(client.get("/billing/team/history").status, 403);
}

#[test]
fn test_duo_schema_migrates_existing_billing_rows() {
    let dir = crate::common::temp_dir("legacy_billing");
    let path = dir.join("legacy-billing.db");
    let (user, order) = {
        let legacy = open_db(&path);
        let user = crate::common::call_on(
            &legacy,
            "register_user",
            json!({"username": "team_owner", "password": "test-password", "display_name": "Owner"}),
        )["id"]
            .as_i64()
            .unwrap();
        let order = crate::common::call_on(
            &legacy,
            "reserve_billing_order",
            json!({"user_id": user, "tier": "business", "days": 30, "amount": 23900, "origin": ORIGIN.1}),
        );
        crate::common::call_on(
            &legacy,
            "settle_billing_order",
            json!({"order_id": order["id"], "session_id": "cs_test_legacy", "amount": 23900, "payment_id": "pi_legacy"}),
        );
        (user, order)
    };
    // Put the billing tables back to their shape from before Duo existed.
    rewrite_table_sql(&path, "'pro', 'duo', 'business'", "'pro', 'business'");
    let sql: String = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT sql FROM sqlite_master WHERE name = 'billing_passes'", [], |r| r.get(0))
        .unwrap();
    assert!(!sql.contains("'duo'"));
    let db = open_db(&path);
    let call = |m: &str, a: Value| crate::common::call_on(&db, m, a);
    assert_eq!(call("team_overview", json!({"user_id": user}))["team"]["capacity"], json!(5));
    assert_eq!(
        call("get_billing_order", json!({"user_id": user, "order_id": order["id"]}))["stripe_payment_id"],
        "pi_legacy"
    );
    let another = call(
        "register_user",
        json!({"username": "duo_owner", "password": "test-password", "display_name": "Duo Owner"}),
    );
    let duo = call(
        "reserve_billing_order",
        json!({"user_id": another["id"], "tier": "duo", "days": 90, "amount": 25900, "origin": ORIGIN.1}),
    );
    assert_eq!(duo["tier"], "duo");
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Put a table back to an older shape by editing its CREATE statement in place.
pub fn rewrite_table_sql(path: &std::path::Path, old: &str, new: &str) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute_batch("PRAGMA writable_schema = ON").unwrap();
    conn.execute("UPDATE sqlite_master SET sql = replace(sql, ?, ?) WHERE type = 'table'", (old, new)).unwrap();
    conn.execute_batch("PRAGMA writable_schema = OFF; PRAGMA user_version = 0;").unwrap();
}

#[test]
fn test_sandbox_personal_history_preserves_existing_games_at_capacity() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let games: Vec<Value> = (0..8).map(|n| draft_game(&n.to_string())).collect();
    let put = |c: &mut Client, games: &[Value], at: i64| {
        c.put("/draft/session", json!({"seriesGames": games, "updatedAt": at}))
    };
    assert_eq!(put(&mut client, &games[..7], 1).status, 200);
    let full = put(&mut client, &games, 2);
    assert!(full.status == 422 && full.json()["detail"] == "history_full");
    assert_eq!(client.get("/draft/session").json()["seriesGames"].as_array().unwrap().len(), 7);
    sb.pay(sb.user, "pro", 30, 5900, "cs_test_pro", "pi_pro");
    assert_eq!(put(&mut client, &games, 3).status, 200);
    sb.expire_pass(sb.user, now());
    let updated = client.put("/draft/session", json!({"seriesGames": games, "updatedAt": 4, "stepIndex": 1}));
    assert!(updated.status == 200 && updated.json()["seriesGames"].as_array().unwrap().len() == 8);
    let mut more = games.clone();
    more.push(draft_game("new"));
    assert_eq!(put(&mut client, &more, 5).status, 422);
    assert_eq!(put(&mut client, &games[1..], 6).status, 200);
}

#[test]
fn test_free_history_limit_change_preserves_games_saved_under_old_limit() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let legacy: Vec<Value> = (0..14).map(|n| draft_game(&format!("legacy-{n}"))).collect();
    // Saved when the free limit was 14.
    let payload = json!({"seriesGames": legacy, "updatedAt": 1}).to_string();
    sb.app
        .sql()
        .execute(
            "INSERT INTO user_draft_states (user_id, payload_json, updated_at) VALUES (?, ?, 1)",
            (sb.user, payload),
        )
        .unwrap();
    let ids = |games: &[Value]| -> Vec<Value> { games.iter().map(|g| g["id"].clone()).collect() };
    let saved_ids = |c: &mut Client| ids(c.get("/draft/session").json()["seriesGames"].as_array().unwrap());

    assert_eq!(client.get("/auth/me").json()["user"]["draft_history_limit"], json!(7));
    assert_eq!(saved_ids(&mut client), ids(&legacy));
    let mut edited = legacy.clone();
    edited[0]["gameName"] = json!("Edited game");
    let put = |c: &mut Client, games: &[Value], at: i64| {
        c.put("/draft/session", json!({"seriesGames": games, "updatedAt": at}))
    };
    assert_eq!(put(&mut client, &edited, 2).status, 200);
    assert_eq!(client.get("/draft/session").json()["seriesGames"][0]["gameName"], "Edited game");

    let new_game = draft_game("new-game");
    let with_new = |games: &[Value]| -> Vec<Value> { games.iter().cloned().chain([new_game.clone()]).collect() };
    let blocked = put(&mut client, &with_new(&edited), 3);
    assert!(blocked.status == 422 && blocked.json()["detail"] == "history_full");
    assert_eq!(saved_ids(&mut client), ids(&legacy));
    assert_eq!(put(&mut client, &edited[..7], 4).status, 200);
    let still_full = put(&mut client, &with_new(&edited[..7]), 5);
    assert!(still_full.status == 422 && still_full.json()["detail"] == "history_full");
    assert_eq!(put(&mut client, &edited[..6], 6).status, 200);
    assert_eq!(put(&mut client, &with_new(&edited[..6]), 7).status, 200);
    let mut want = ids(&edited[..6]);
    want.push(json!("new-game"));
    assert_eq!(saved_ids(&mut client), want);
}

#[test]
fn test_downgraded_history_allows_renaming_an_existing_game() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    sb.pay(sb.user, "pro", 30, 5900, "cs_test_pro", "pi_pro");
    let mut games: Vec<Value> = (0..8)
        .map(|n| merged(&draft_game(&n.to_string()), json!({"seriesName": "", "blueTeamName": format!("Team {n}")})))
        .collect();
    assert_eq!(client.put("/draft/session", json!({"seriesGames": games, "updatedAt": 1})).status, 200);
    sb.expire_pass(sb.user, now());
    games[0]["blueTeamName"] = json!("Renamed team");
    let renamed = client.put("/draft/session", json!({"seriesGames": games, "updatedAt": 2}));
    assert_eq!(renamed.status, 200, "{}", renamed.text());
    assert_eq!(renamed.json()["seriesGames"][0]["blueTeamName"], "Renamed team");
    games[0]["id"] = json!("new-game");
    games[0]["blueTeamName"] = json!("New team");
    let replaced = client.put("/draft/session", json!({"seriesGames": games, "updatedAt": 3}));
    assert_eq!(replaced.status, 422);
    assert_eq!(replaced.json()["detail"], "history_full");
}
