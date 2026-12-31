//! Live billing mode, the free Pro promo, owner billing and growth reports, practice limits and quota, the 7-day
//! Pro pass, ranked tip gating and the /plans prices.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use crate::billing_checkout::{
    ORIGIN, Sandbox, USERNAME, WEBHOOK_SECRET, checkout, completed, draft_game, invite_and_accept, merged, new_user,
    now, paid, reserve, rewrite_table_sql, settle,
};
use crate::common::{Client, TestApp, call_on, open_db, repo, temp_dir};
use crate::stripe::StripeStandIn;

const FREE_WEEKLY_PRACTICE_LIMIT: i64 = rov_db::FREE_WEEKLY_PRACTICE_LIMIT;

fn live(c: &mut rov_server::config::Config) {
    c.env = "production".into();
    c.stripe_secret_key = "rk_live_fixture".into();
    c.stripe_webhook_secret = WEBHOOK_SECRET.into();
    c.stripe_live_enabled = true;
}

fn claim(client: &mut Client, username: &str) -> crate::common::Resp {
    client.send_json("POST", "/billing/promo/claim", &json!({"expected_username": username}), &[ORIGIN])
}

fn by_username(rows: &Value) -> BTreeMap<String, Value> {
    rows.as_array().unwrap().iter().map(|r| (r["username"].as_str().unwrap().to_string(), r.clone())).collect()
}

fn admin_sandbox(promo_until: Option<i64>) -> Sandbox {
    Sandbox::with(move |c| {
        c.admin_usernames = vec![USERNAME.into()];
        if let Some(ts) = promo_until {
            c.free_promo_until = ts.to_string();
        }
    })
}

#[test]
fn per_user_pass_gift_claim() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let other = new_user(&sb.app, "gift_other", None);
    let mut other_client = sb.app.signed_in(other);
    let gift = sb.app.call(
        "create_pass_gift",
        json!({
            "target_username": USERNAME, "tier": "pro", "days": 7,
            "reason": "private compensation", "created_by_user_id": other,
        }),
    );
    let body = json!({"gift_id": gift["id"]});
    assert_eq!(
        client.get("/billing").json()["gift"],
        json!({
            "id": gift["id"], "tier": "pro", "days": 7, "claim_by": gift["claim_by"],
            "blocked_reason": null, "blocked_until": null,
        })
    );
    assert!(other_client.get("/billing").json()["gift"].is_null());
    let wrong = other_client.send_json("POST", "/billing/gift/claim", &body, &[ORIGIN]);
    assert_eq!((wrong.status, wrong.json()["detail"].clone()), (404, json!("gift_not_found")));
    assert_eq!(sb.app.client().send_json("POST", "/billing/gift/claim", &body, &[ORIGIN]).status, 401);
    assert_eq!(
        client.send_json("POST", "/billing/gift/claim", &body, &[ORIGIN, ("X-Expected-User", "gift_other")]).status,
        409
    );
    assert_eq!(client.get("/auth/me").json()["user"]["is_paid"], false);
    let claimed = client.send_json("POST", "/billing/gift/claim", &body, &[ORIGIN]);
    assert_eq!(claimed.status, 200);
    assert_eq!(claimed.json()["tier"], "pro");
    assert_eq!(claimed.json()["source"], "gift");
    let me = client.get("/auth/me").json();
    assert_eq!(me["user"]["is_paid"], true);
    assert_eq!(me["user"]["pass_source"], "gift");
    let summary = client.get("/billing").json();
    assert!(summary["gift"].is_null());
    assert_eq!(summary["active_pass"]["expires_at"], claimed.json()["expires_at"]);
    assert_eq!(summary["orders"], json!([]));
    let dup = client.send_json("POST", "/billing/gift/claim", &body, &[ORIGIN]);
    assert_eq!((dup.status, dup.json()["detail"].clone()), (409, json!("gift_already_claimed")));
}

#[test]
fn billing_reports_blocked_pass_gifts_until_they_expire_or_become_claimable() {
    let sb = Sandbox::new();
    let member = new_user(&sb.app, "gift_member", None);
    let mut client = sb.client();
    let mut member_client = sb.app.signed_in(member);
    let gift = |uid| sb.app.call("create_pass_gift", json!({"target_user_id": uid, "tier": "pro", "days": 7}));
    let owner_gift = gift(sb.user);
    let member_gift = gift(member);
    sb.app.db().grant_pass(sb.user, "business", 7).unwrap();
    invite_and_accept(&sb.app, sb.user, member, "gift_member");

    for (c, gift, reason) in
        [(&mut client, &owner_gift, "higher_tier_active"), (&mut member_client, &member_gift, "group_member")]
    {
        let summary = c.get("/billing").json();
        assert_eq!(
            summary["gift"],
            json!({
                "id": gift["id"], "tier": "pro", "days": 7, "claim_by": gift["claim_by"],
                "blocked_reason": reason, "blocked_until": summary["active_pass"]["expires_at"],
            })
        );
        assert!(summary["gift"]["blocked_until"].as_i64().unwrap() < gift["claim_by"].as_i64().unwrap());
        let denied = c.send_json("POST", "/billing/gift/claim", &json!({"gift_id": gift["id"]}), &[ORIGIN]);
        assert_eq!((denied.status, denied.json()["detail"].clone()), (409, json!(reason)));
        assert_eq!(c.get("/billing").json()["gift"], summary["gift"]);
    }
    sb.app.db().grant_pass(sb.user, "business", 30).unwrap();
    let summary = client.get("/billing").json();
    assert_eq!(summary["gift"]["blocked_reason"], "higher_tier_active");
    assert_eq!(summary["gift"]["blocked_until"], summary["active_pass"]["expires_at"]);
    assert!(summary["gift"]["blocked_until"].as_i64().unwrap() >= owner_gift["claim_by"].as_i64().unwrap());
    sb.app.db().manage_team_member(sb.user, member, false).unwrap();
    assert_eq!(
        member_client.get("/billing").json()["gift"],
        json!({
            "id": member_gift["id"], "tier": "pro", "days": 7, "claim_by": member_gift["claim_by"],
            "blocked_reason": null, "blocked_until": null,
        })
    );
}

#[test]
fn business_pass_gift_extends_an_active_business_pass() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    sb.app.db().grant_pass(sb.user, "business", 30).unwrap();
    let before = client.get("/billing").json()["active_pass"]["expires_at"].as_i64().unwrap();
    let gift = sb.app.call(
        "create_pass_gift",
        json!({
            "target_username": USERNAME, "tier": "business", "days": 7,
        }),
    );
    assert_eq!(client.get("/billing").json()["gift"]["tier"], "business");
    let claimed = client.send_json("POST", "/billing/gift/claim", &json!({"gift_id": gift["id"]}), &[ORIGIN]);
    assert_eq!(claimed.status, 200);
    assert_eq!(claimed.json()["tier"], "business");
    assert_eq!(claimed.json()["source"], "gift");
    assert_eq!(claimed.json()["expires_at"], before + 7 * 86_400);
    assert!(client.get("/billing").json()["gift"].is_null());
    let me = client.get("/auth/me").json();
    assert_eq!(me["user"]["pass_tier"], "business");
    assert_eq!(me["user"]["is_paid"], true);
}

#[test]
fn test_live_billing_mode_uses_https_production_origins_and_rejects_test_events() {
    // Which settings turn live billing on is a unit test in rov-server/src/config.rs.
    let stripe = StripeStandIn::new("rk_live_fixture");
    stripe.state().live = true;
    let url = stripe.url.clone();
    let app = TestApp::with(move |c| {
        live(c);
        c.cors_origins = vec!["https://minidraft.app".into(), "https://www.minidraft.app".into()];
        c.stripe_api_base = url;
    });
    let user = new_user(&app, USERNAME, Some("Live Tester"));
    let mut client = app.client_for("minidraft.app");
    client.cookies = app.signed_in(user).cookies;
    let me = client.get("/auth/me").json();
    assert_eq!(me["stripe_sandbox_enabled"], json!(true));
    assert_eq!(me["stripe_livemode"], json!(true));
    assert_eq!(me["user"]["stripe_livemode"], json!(true));

    // A loopback origin is refused in production.
    let body = json!({"tier": "pro", "days": 30, "expected_username": USERNAME});
    assert_eq!(client.send_json("POST", "/billing/checkout", &body, &[ORIGIN]).status, 403);
    let ok = client.send_json("POST", "/billing/checkout", &body, &[("Origin", "https://minidraft.app")]);
    assert_eq!(ok.status, 200);
    assert_eq!(ok.json()["url"], "https://checkout.stripe.com/c/pay/example");
    assert!(stripe.state().last_key.clone().unwrap().starts_with("minidraft-live-"));

    let live_session = stripe.session("cs_live_example0");
    // A test-mode session is refused in live mode.
    let spoofed = merged(&live_session, json!({"id": "cs_test_spoofed", "livemode": false}));
    assert_eq!(completed(&mut client, &paid(&spoofed, "pi_spoof")).status, 400);
    assert!(client.get("/billing").json()["active_pass"].is_null());
    assert_eq!(completed(&mut client, &paid(&live_session, "pi_live_0")).status, 204);
    assert_eq!(client.get("/billing").json()["active_pass"]["tier"], "pro");
}

#[test]
fn test_cancel_uncreated_order_and_normalized_cors_origin() {
    let app = TestApp::with(|c| {
        live(c);
        c.cors_origins = vec!["https://MINIDRAFT.APP/".into()];
        c.stripe_api_base = "http://127.0.0.1:9".into(); // nothing listens: Stripe is unreachable
    });
    let user = new_user(&app, USERNAME, Some("Cancel Tester"));
    let mut client = app.client_for("minidraft.app");
    client.cookies = app.signed_in(user).cookies;
    // A configured origin with a trailing slash in upper case still matches.
    let origin = [("Origin", "https://minidraft.app")];
    let body = json!({"tier": "pro", "days": 30, "expected_username": USERNAME});
    assert_eq!(client.send_json("POST", "/billing/checkout", &body, &origin).status, 502);
    let summary = client.get("/billing").json();
    assert_eq!(summary["orders"].as_array().unwrap().len(), 1);
    let pending = summary["orders"][0].clone();
    assert_eq!(pending["status"], "pending");
    // An order Stripe never created closes in the database without calling Stripe.
    let path = format!("/billing/orders/{}/cancel", pending["id"].as_str().unwrap());
    assert_eq!(client.send_json("POST", &path, &json!({"expected_username": USERNAME}), &origin).status, 204);
    assert_eq!(client.get("/billing").json()["orders"][0]["status"], "closed");
}

#[test]
fn test_free_pro_promo_claim_and_expiry() {
    let sandbox = |c: &mut rov_server::config::Config| {
        c.stripe_secret_key = "sk_test_fixture".into();
        c.stripe_webhook_secret = WEBHOOK_SECRET.into();
    };
    let future = now() + 5 * 86400;
    let app = TestApp::with(move |c| {
        sandbox(c);
        c.free_promo_until = future.to_string();
    });
    let user = new_user(&app, USERNAME, Some("Billing Tester"));
    let mut client = app.signed_in(user);

    let me = client.get("/auth/me").json();
    assert_eq!(me["free_promo_until"], json!(future));
    assert_eq!((&me["user"]["is_paid"], &me["user"]["draft_history_limit"]), (&json!(false), &json!(7)));
    let summary = client.get("/billing").json();
    assert_eq!((&summary["promo_claimable"], &summary["promo_expires_at"]), (&json!(true), &json!(future)));

    let claimed = claim(&mut client, USERNAME);
    assert_eq!(claimed.status, 200);
    assert_eq!((&claimed.json()["tier"], &claimed.json()["expires_at"]), (&json!("pro"), &json!(future)));
    let after = client.get("/auth/me").json();
    assert!(after["free_promo_until"].is_null());
    assert_eq!((&after["user"]["is_paid"], &after["user"]["draft_history_limit"]), (&json!(true), &json!(500)));
    assert_eq!(client.get("/billing").json()["promo_claimable"], json!(false));
    let dup = claim(&mut client, USERNAME);
    assert!(dup.status == 409 && dup.json()["detail"] == "promo_already_claimed");

    // A paid account cannot claim over its active pass.
    let paid_user = new_user(&app, "already_paid", Some("Paid"));
    let order = reserve(&app, paid_user, "pro", 30, 5900);
    settle(&app, &order, "cs_test_paid_promo", 5900, "pi_paid_promo");
    let mut paid_client = app.signed_in(paid_user);
    assert_eq!(paid_client.get("/billing").json()["promo_claimable"], json!(false));
    let over = claim(&mut paid_client, "already_paid");
    assert!(over.status == 409 && over.json()["detail"] == "pass_active");

    // Save above both Free limits on the promo account, then end the promo: the data stays.
    let games: Vec<Value> = (0..16).map(|i| draft_game(&format!("promo-g-{i}"))).collect();
    assert_eq!(client.put("/draft/session", json!({"seriesGames": games, "updatedAt": 1})).status, 200);
    for idx in 0..3 {
        app.call(
            "upsert_hero_pool",
            json!({"user_id": user, "scope": "personal", "team_name": format!("Team-{idx}"), "lanes": {"DS_Lane": ["Florentino"]}}),
        );
    }
    app.sql().execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (now() - 10, user)).unwrap();
    let ended_at = now() - 10;
    let ended = TestApp::at(app.dir.clone(), move |c| {
        sandbox(c);
        c.free_promo_until = ended_at.to_string();
    });
    let mut ended_client = ended.client();
    ended_client.cookies = client.cookies.clone();
    let expired_me = ended_client.get("/auth/me").json();
    assert!(expired_me["free_promo_until"].is_null());
    assert_eq!(
        (&expired_me["user"]["is_paid"], &expired_me["user"]["draft_history_limit"]),
        (&json!(false), &json!(7))
    );
    assert_eq!(ended_client.get("/draft/session").json()["seriesGames"].as_array().unwrap().len(), 16);
    assert_eq!(ended.call("list_hero_pools", json!({"user_id": user}))["personal"].as_array().unwrap().len(), 3);
    let r = claim(&mut ended_client, USERNAME);
    assert!(r.status == 410 && r.json()["detail"] == "promo_ended");
}

#[test]
fn test_admin_stats_and_users_include_paid_and_promo_passes() {
    let future = now() + 10 * 86400;
    let sb = admin_sandbox(Some(future));
    // A paid Duo owner, a Business owner and member, and a free Pro promo user.
    let paid_user = new_user(&sb.app, "paid_duo_buyer", Some("Paid Buyer"));
    sb.pay(paid_user, "duo", 30, 10900, "cs_test_admin_duo", "pi_admin_duo");
    let biz_owner = new_user(&sb.app, "biz_owner_admin", Some("Biz Owner"));
    let biz_member = new_user(&sb.app, "biz_member_admin", Some("Biz Member"));
    sb.pay(biz_owner, "business", 30, 23900, "cs_test_admin_biz", "pi_admin_biz");
    invite_and_accept(&sb.app, biz_owner, biz_member, "biz_member_admin");
    let promo_holder = new_user(&sb.app, "promo_claim_user", Some("Promo Holder"));
    let mut client = sb.client();
    sb.sign_in(&mut client, promo_holder);
    assert_eq!(claim(&mut client, "promo_claim_user").status, 200);
    sb.sign_in(&mut client, sb.user);

    let stats = client.get("/admin/stats");
    assert_eq!(stats.status, 200);
    let billing = stats.json()["billing"].clone();
    for (key, want) in [
        ("active_total", 4),
        ("active_paid_users", 2),
        ("active_team_members", 1),
        ("active_promo_users", 1),
        ("total_promo_claims", 1),
        ("total_paid_orders", 2),
    ] {
        assert_eq!(billing[key], json!(want), "{key}");
    }
    assert_eq!(billing["active_paid_by_tier"]["duo"], json!(1));
    assert_eq!(billing["active_paid_by_tier"]["business"], json!(1));
    assert_eq!(billing["active_by_tier"]["business"], json!(2));
    assert_eq!(billing["total_revenue_thb"].as_f64(), Some(348.0));

    let passes = by_username(&billing["active_passes"]);
    let duo = &passes["paid_duo_buyer"];
    assert!(duo["tier"] == "duo" && duo["source"] == "paid");
    assert_eq!(duo["paid_amount_thb"].as_f64(), Some(109.0));
    assert!(duo["days_left"].as_i64().unwrap() >= 29);
    assert!(duo["acquired_at_th"].as_str().is_some_and(|s| !s.is_empty()));
    let member = &passes["biz_member_admin"];
    assert!(member["tier"] == "business" && member["source"] == "team_member");
    assert_eq!(member["team_owner_username"], "biz_owner_admin");
    assert_eq!(member["paid_amount_thb"].as_f64(), Some(0.0));
    assert!(member["acquired_at_th"].is_null());
    let promo = &passes["promo_claim_user"];
    assert!(promo["tier"] == "pro" && promo["source"] == "promo_free");
    assert!(promo["days_left"].as_i64().unwrap() >= 9);
    assert!(promo["acquired_at_th"].as_str().is_some_and(|s| !s.is_empty()));

    let users = client.get("/admin/users");
    assert_eq!(users.status, 200);
    let users = by_username(&users.json()["users"]);
    let nonempty = |v: &Value| v.as_str().is_some_and(|s| !s.is_empty());
    assert!(users["paid_duo_buyer"]["pass_tier"] == "duo" && users["paid_duo_buyer"]["pass_source"] == "paid");
    assert!(nonempty(&users["paid_duo_buyer"]["pass_expires_at_th"]));
    let m = &users["biz_member_admin"];
    assert!(
        m["pass_tier"] == "business" && m["pass_source"] == "team_member" && m["pass_team_owner"] == "biz_owner_admin"
    );
    let p = &users["promo_claim_user"];
    assert!(p["pass_tier"] == "pro" && p["pass_source"] == "promo_free" && nonempty(&p["pass_expires_at_th"]));

    // Extending a paid Business owner with a 7-day gift surfaces paid_days_left + bonus_days on both owner and seat,
    // and increments total_gift_claims alongside pure gift claims.
    let biz_owner_id = passes["biz_owner_admin"]["user_id"].as_i64().unwrap();
    let biz_gift = sb.app.call(
        "create_pass_gift",
        json!({"target_user_id": biz_owner_id, "tier": "business", "days": 7, "reason": "celebration"}),
    );
    sb.app.db().claim_pass_gift(biz_owner_id, biz_gift["id"].as_i64().unwrap()).unwrap();
    let pure_gift_uid = new_user(&sb.app, "pure_gift_admin_test", Some("Pure Gift"));
    let pure_gift = sb.app.call(
        "create_pass_gift",
        json!({"target_user_id": pure_gift_uid, "tier": "pro", "days": 7, "reason": "celebration"}),
    );
    sb.app.db().claim_pass_gift(pure_gift_uid, pure_gift["id"].as_i64().unwrap()).unwrap();

    let after = client.get("/admin/stats").json()["billing"].clone();
    assert_eq!(after["active_gift_users"], json!(1));
    assert_eq!(after["total_gift_claims"], json!(2));
    let after_passes = by_username(&after["active_passes"]);
    for uname in ["biz_owner_admin", "biz_member_admin"] {
        let row = &after_passes[uname];
        assert!(row["paid_days_left"].as_i64().unwrap() >= 29, "{uname}: {row}");
        assert_eq!(row["bonus_days"], json!(7), "{uname}: {row}");
        assert_eq!(row["bonus_source"], json!("gift"), "{uname}: {row}");
    }
    let pure_row = &after_passes["pure_gift_admin_test"];
    assert_eq!(pure_row["source"], json!("gift"));
    assert!(pure_row["paid_days_left"].is_null());
    assert_eq!(pure_row["bonus_days"], json!(0));
}

#[test]
fn test_admin_stats_separates_admin_test_orders_and_promo_status() {
    let future = now() + 2 * 86400;
    let sb = admin_sandbox(Some(future));
    // The owner buys Pro (a test order) while a real customer buys Business.
    sb.pay(sb.user, "pro", 30, 5900, "cs_test_admin_self", "pi_admin_self");
    let customer = new_user(&sb.app, "real_biz_cust", Some("Real Biz"));
    sb.pay(customer, "business", 90, 56900, "cs_test_real_biz", "pi_real_biz");
    let promo_tester = new_user(&sb.app, "promo_expiring_u", Some("Promo Expiring"));
    let mut client = sb.client();
    sb.sign_in(&mut client, promo_tester);
    assert_eq!(claim(&mut client, "promo_expiring_u").status, 200);
    let me = client.get("/auth/me").json()["user"].clone();
    assert!(me["pass_source"] == "promo_free" && me["pass_tier"] == "pro" && me["pass_expires_at"] == future);
    let billing = client.get("/billing").json();
    assert_eq!(billing["active_pass"]["source"], "promo_free");
    assert_eq!(billing["is_owner_account"], json!(false));

    sb.sign_in(&mut client, sb.user);
    let me = client.get("/auth/me").json();
    assert_eq!(me["is_admin"], json!(true));
    assert_eq!(me["user"]["pass_source"], "paid");
    assert_eq!(client.get("/billing").json()["is_owner_account"], json!(true));

    let stats = client.get("/admin/stats");
    assert_eq!(stats.status, 200);
    let b = stats.json()["billing"].clone();
    for (key, want) in [
        ("active_paid_users", 1),
        ("total_paid_orders", 1),
        ("active_promo_users", 1),
        ("active_total", 2),
        ("active_admin_passes", 1),
        ("admin_test_orders", 1),
    ] {
        assert_eq!(b[key], json!(want), "{key}");
    }
    assert_eq!(b["total_revenue_thb"].as_f64(), Some(569.0));
    assert_eq!(b["admin_test_revenue_thb"].as_f64(), Some(59.0));
    let passes = by_username(&b["active_passes"]);
    assert_eq!(passes[USERNAME]["is_admin"], json!(true));
    assert_eq!(passes["real_biz_cust"]["is_admin"], json!(false));
    assert_eq!(b["recent_orders"].as_array().unwrap().len(), 2);
    let orders = by_username(&b["recent_orders"]);
    assert!(orders[USERNAME]["is_admin"] == true && orders[USERNAME]["amount_thb"].as_f64() == Some(59.0));
    assert!(
        orders["real_biz_cust"]["is_admin"] == false && orders["real_biz_cust"]["amount_thb"].as_f64() == Some(569.0)
    );
}

#[test]
fn test_admin_growth_report_funnel_promo_winback_and_ranked() {
    let sb = admin_sandbox(None);
    let app = &sb.app;
    let t = now();
    let expired_key = format!("free_pro_{}", t - 2 * 86400);
    let returner = new_user(app, "promo_returner", Some("Returner"));
    let gone = new_user(app, "promo_gone", Some("Gone"));
    let buyer = new_user(app, "promo_buyer", Some("Buyer"));
    let earlier_buyer = new_user(app, "earlier_buyer", Some("Earlier buyer"));
    {
        let conn = app.sql();
        for uid in [returner, gone, buyer, sb.user] {
            conn.execute(
                "INSERT INTO pass_gifts(user_id, kind, tier, days, campaign_key, created_at, claim_by, claimed_at) \
                 VALUES (?, 'promo', 'pro', 0, ?, ?, ?, ?)",
                (uid, &expired_key, t - 9 * 86400, t - 2 * 86400, t - 9 * 86400),
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO pass_gifts(user_id, kind, tier, days, campaign_key, created_at, claim_by, claimed_at) \
             VALUES (?, 'promo', 'pro', 0, ?, ?, ?, ?)",
            (gone, format!("free_pro_{}", t + 86400), t, t + 86400, t),
        )
        .unwrap();
    }
    app.call("record_daily_visit", json!({"client_id": "client-returner", "user_id": returner}));
    app.call("record_daily_visit", json!({"client_id": "client-guest-01", "user_id": null}));
    app.call("record_daily_visit", json!({"client_id": "client-owner-01", "user_id": sb.user}));
    app.call(
        "record_site_events",
        json!({"events": {"tab_plans": 3, "tab_rank": 2, "draft_completed_18": 4, "practice_started": 1}}),
    );
    sb.pay(buyer, "pro", 30, 5900, "cs_growth_paid", "pi_growth_paid");
    reserve(app, returner, "pro", 7, 1900);
    reserve(app, earlier_buyer, "pro", 7, 1900);
    // Paying for an older order still counts as today's revenue, even if the same member has
    // a separate unpaid checkout in the report window.
    app.sql()
        .execute(
            "INSERT INTO billing_orders(id, user_id, tier, days, amount, return_origin, created_at, status, paid_at)
             VALUES ('growth-old-checkout', ?, 'pro', 30, 4900, 'http://localhost:8000', ?, 'paid', ?)",
            (earlier_buyer, t - 31 * 86400, t),
        )
        .unwrap();
    sb.pay(sb.user, "pro", 30, 5900, "cs_growth_owner", "pi_growth_owner");
    app.call(
        "save_user_ranked_pool",
        json!({"user_id": returner, "position": "Mid", "mode": "boost", "lanes": {"Mid": ["Tulen"]}}),
    );
    app.call("save_user_ranked_pool", json!({"user_id": gone, "position": "Mid", "mode": "boost", "lanes": {}}));

    assert_eq!(app.client().get("/admin/growth").status, 404);
    let mut client = sb.client();
    let res = client.get("/admin/growth");
    assert_eq!(res.status, 200);
    let body = res.json();
    let trend = body["trend"].as_array().unwrap();
    assert_eq!(trend.len(), 30);
    let today = trend.last().unwrap();
    // The owner's browser is left out of visit counts, so only the returner and the guest remain.
    for (key, want) in [
        ("dau", 2),
        ("new_clients", 2),
        ("plans_views", 3),
        ("rank_opens", 2),
        ("games_completed", 4),
        ("sessions_started", 1),
        ("orders_created", 3),
        ("orders_paid", 2),
    ] {
        assert_eq!(today[key], json!(want), "{key}");
    }
    assert_eq!(today["revenue_thb"].as_f64(), Some(108.0));
    let funnel = &body["funnel"];
    assert_eq!(funnel["visitor_clients"], json!(2));
    assert_eq!(funnel["active_members"], json!(1)); // the owner's visit is left out
    assert_eq!(funnel["checkout_users"], json!(3));
    assert_eq!(funnel["paid_users"], json!(1));
    assert_eq!(funnel["revenue_thb"].as_f64(), Some(108.0));

    let promo = &body["promo_expired"];
    let users = by_username(&promo["users"]);
    // The owner and the claim that has not ended are left out.
    assert_eq!(
        users.keys().cloned().collect::<BTreeSet<_>>(),
        ["promo_buyer", "promo_gone", "promo_returner"].iter().map(|s| s.to_string()).collect()
    );
    assert_eq!(users["promo_returner"]["returned_after_expiry"], json!(true));
    assert_eq!(users["promo_returner"]["days_since_active"], json!(0));
    assert!(users["promo_gone"]["last_active_date"].is_null());
    assert!(users["promo_buyer"]["paid"] == true && users["promo_buyer"]["has_active_pass"] == true);
    assert!(promo["total"] == 3 && promo["converted_paid"] == 1);
    assert_eq!(promo["win_back_targets"], json!(1));
    assert_eq!(promo["users"][0]["username"], "promo_returner");
    let ranked = &body["ranked"];
    assert!(ranked["pool_users"] == 1 && ranked["pool_users_updated_7d"] == 1);
    assert_eq!(ranked["opens_7d"], json!(2));
}

#[test]
fn test_member_practice_counter_and_unique_page_usage() {
    let sb = admin_sandbox(None);
    let member = new_user(&sb.app, "practice_member", Some("Practice Member"));
    let mut client = sb.client();
    let admin_cookies = client.cookies.clone();

    // A signed-in member: Draft vs AI games feed the member's counter; page visits count once per client, day and page.
    sb.sign_in(&mut client, member);
    assert_eq!(client.post("/telemetry/event", json!({"events": {"practice_completed_18": 2}})).status, 200);
    assert_eq!(
        client.post("/telemetry/event", json!({"events": {"practice_completed_18": 1, "tab_practice": 1}})).status,
        200
    );
    assert_eq!(client.post("/telemetry/event", json!({"events": {"rank_game_started": 2}})).status, 200);
    for page in ["practice", "practice", "rank"] {
        assert_eq!(client.post("/telemetry/page", json!({"client_id": "member-client-1", "page": page})).status, 200);
    }
    assert_eq!(client.post("/telemetry/page", json!({"client_id": "member-client-1", "page": "admin"})).status, 422);

    // Guest games only reach the totals; guest page visits count as clients, not members.
    client.cookies.clear();
    assert_eq!(client.post("/telemetry/event", json!({"events": {"practice_completed_18": 5}})).status, 200);
    assert_eq!(client.post("/telemetry/page", json!({"client_id": "guest-client-01", "page": "practice"})).status, 200);

    // Owner traffic is left out of page usage.
    client.cookies = admin_cookies;
    assert_eq!(client.post("/telemetry/page", json!({"client_id": "owner-client-1", "page": "rank"})).status, 200);

    let users = by_username(&client.get("/admin/users").json()["users"]);
    assert_eq!(users["practice_member"]["practice_games"], json!(3));
    assert_eq!(users["practice_member"]["rank_games"], json!(2));
    assert_eq!(users[USERNAME]["rank_games"], json!(0));
    let growth = client.get("/admin/growth").json();
    let pages: BTreeMap<String, Value> = growth["pages_7d"]["pages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["page"].as_str().unwrap().to_string(), p.clone()))
        .collect();
    assert_eq!(pages["practice"], json!({"page": "practice", "clients": 2, "members": 1}));
    assert_eq!(pages["rank"], json!({"page": "rank", "clients": 1, "members": 1}));
    assert!(
        growth["ranked"]["games_7d"] == 2 && growth["trend"].as_array().unwrap().last().unwrap()["rank_games"] == 2
    );
}

fn practice_entry(idx: usize) -> Value {
    json!({
        "id": format!("p-{idx:04}"), "signature": format!("sig-{idx:04}"),
        "recordedAt": format!("2026-11-26T{:02}:{:02}:{:02}Z", idx / 3600, (idx / 60) % 60, idx % 60),
        "gameNumber": 1, "gameCount": 1, "startingSide": "blue", "playerSide": "blue",
        "bluePicks": ["Florentino", "Nakroth", "Tulen", "Violet", "Zip"],
        "redPicks": ["Riktor", "Keera", "Liliana", "Hayate", "Thane"], "blueBans": ["Aoi"], "redBans": ["Dolia"],
        "playerEstimate": 52.5,
    })
}

#[test]
fn test_practice_history_limit_free_100_and_paid_1000() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let entries = |n: usize| -> Vec<Value> { (0..n).map(practice_entry).collect() };
    let me = client.get("/auth/me").json()["user"].clone();
    assert!(me["is_paid"] == false && me["practice_history_limit"] == 100);
    let free = client.put("/draft/practice-history", json!({"entries": entries(105), "updatedAt": 1000}));
    assert_eq!(free.status, 200);
    assert_eq!(free.json()["entries"].as_array().unwrap().len(), 100);
    assert_eq!(free.json()["entries"][0]["id"], "p-0104");

    sb.pay(sb.user, "pro", 30, 5900, "cs_test_practice_1000", "pi_practice_1000");
    let me = client.get("/auth/me").json()["user"].clone();
    assert!(me["is_paid"] == true && me["pass_source"] == "paid" && me["pass_tier"] == "pro");
    assert_eq!(me["practice_history_limit"], json!(1000));
    let paid = client.put("/draft/practice-history", json!({"entries": entries(120), "updatedAt": 2000}));
    assert_eq!(paid.status, 200);
    assert_eq!(paid.json()["entries"].as_array().unwrap().len(), 120);
    assert_eq!(paid.json()["entries"][0]["id"], "p-0119");

    let capped = sb.app.call(
        "save_user_practice_history",
        json!({"user_id": sb.user, "payload": {"entries": entries(1010), "updatedAt": 3000}, "updated_at": 3000}),
    );
    let list = capped["entries"].as_array().unwrap();
    assert_eq!(list.len(), 1000);
    assert_eq!((&list[0]["id"], &list[999]["id"]), (&json!("p-1009"), &json!("p-0010")));
}

#[test]
fn test_checkout_prefills_verified_email_and_omits_blank_or_invalid_email() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let set_email = |email: &str| {
        sb.app.sql().execute("UPDATE users SET email = ? WHERE id = ?", (email, sb.user)).unwrap();
    };
    set_email("  player@example.com  ");
    assert_eq!(checkout(&mut client, "pro", 30, json!({})).status, 200);
    assert_eq!(sb.last_params()["locale"], "th");
    assert_eq!(sb.last_params()["customer_email"], "player@example.com");
    let order = client.get("/billing").json()["orders"][0].clone();
    let path = format!("/billing/orders/{}/cancel", order["id"].as_str().unwrap());
    assert_eq!(client.send_json("POST", &path, &json!({"expected_username": USERNAME}), &[ORIGIN]).status, 204);

    set_email("not-an-email");
    assert_eq!(checkout(&mut client, "pro", 90, json!({})).status, 200);
    assert_eq!(sb.last_params()["locale"], "th");
    assert!(sb.last_params().get("customer_email").is_none());
}

#[test]
fn test_pro_7_day_pass_checkout_settlement_and_validation() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let packages: BTreeMap<(String, i64, String), Value> = client.get("/billing").json()["packages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            (
                (
                    p["tier"].as_str().unwrap().to_string(),
                    p["days"].as_i64().unwrap(),
                    p["payment_method"].as_str().unwrap().to_string(),
                ),
                p["amount"].clone(),
            )
        })
        .collect();
    assert_eq!(packages[&("pro".to_string(), 7, "promptpay".to_string())], json!(1900));
    assert!(!packages.contains_key(&("pro".to_string(), 7, "card".to_string())));
    assert!(!packages.contains_key(&("duo".to_string(), 7, "promptpay".to_string())));
    assert!(!packages.contains_key(&("business".to_string(), 7, "promptpay".to_string())));
    assert_eq!(checkout(&mut client, "pro", 7, json!({"payment_method": "card"})).status, 422);
    assert_eq!(checkout(&mut client, "duo", 7, json!({})).status, 422);
    assert_eq!(checkout(&mut client, "business", 7, json!({})).status, 422);
    assert_eq!(checkout(&mut client, "pro", 7, json!({})).status, 200);
    let params = sb.last_params();
    assert_eq!(params["line_items"][0]["price_data"]["unit_amount"], json!(1900));
    assert_eq!(params["line_items"][0]["price_data"]["product_data"]["name"], "MiniDraft Pro · 7 days");
    let order_id = params["client_reference_id"].clone();
    assert_eq!(completed(&mut client, &paid(&sb.session("cs_test_example0"), "pi_pro_7")).status, 204);
    let after = client.get("/billing").json();
    assert!(after["active_pass"]["tier"] == "pro" && after["active_pass"]["source"] == "paid");
    let order = &after["orders"][0];
    assert!(order["id"] == order_id && order["days"] == 7 && order["status"] == "paid");
}

#[test]
fn test_billing_orders_schema_migrates_to_allow_7_day_orders() {
    let dir = temp_dir("legacy_30_90");
    let path = dir.join("legacy-30-90-billing.db");
    let (user, old) = {
        let legacy = open_db(&path);
        let user = call_on(
            &legacy,
            "register_user",
            json!({"username": "pro_player", "password": "test-password", "display_name": "Player"}),
        );
        let old = call_on(
            &legacy,
            "reserve_billing_order",
            json!({"user_id": user["id"], "tier": "pro", "days": 30, "amount": 5900, "origin": ORIGIN.1}),
        );
        call_on(
            &legacy,
            "settle_billing_order",
            json!({"order_id": old["id"], "session_id": "cs_test_old30", "amount": 5900, "payment_id": "pi_old30"}),
        );
        (user, old)
    };
    rewrite_table_sql(&path, "CHECK(days IN (7, 30, 90))", "CHECK(days IN (30, 90))");
    let db = open_db(&path);
    assert_eq!(
        call_on(&db, "get_billing_order", json!({"user_id": user["id"], "order_id": old["id"]}))["stripe_payment_id"],
        "pi_old30"
    );
    let another = call_on(
        &db,
        "register_user",
        json!({"username": "trial_player", "password": "test-password", "display_name": "Trial"}),
    );
    let order = call_on(
        &db,
        "reserve_billing_order",
        json!({"user_id": another["id"], "tier": "pro", "days": 7, "amount": 1900, "origin": ORIGIN.1}),
    );
    assert_eq!((&order["tier"], &order["days"], &order["amount"]), (&json!("pro"), &json!(7), &json!(1900)));
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn test_ranked_predict_gates_pro_matchup_tips_for_free_vs_paid() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let payload = json!({
        "position": "Mid", "enemy_picks": ["Bonnie"], "enemy_pick_lanes": {"Bonnie": "Mid"}, "ally_picks": [],
        "excluded_heroes": [], "pool_heroes": [], "pool_mode": "boost", "top_k": 5,
    });
    let free = client.post("/predict/ranked", payload.clone());
    assert_eq!(free.status, 200);
    let recs = free.json()["recommendations"].as_array().unwrap().clone();
    assert_eq!(recs.len(), 5);
    assert!(!recs[0]["hero_name"].as_str().unwrap().starts_with("__PRO_LOCKED_"));
    assert_eq!(
        (&recs[3]["hero_name"], &recs[4]["hero_name"]),
        (&json!("__PRO_LOCKED_4__"), &json!("__PRO_LOCKED_5__"))
    );
    assert!(recs[3]["strong_against"] == json!([]) && recs[3]["synergizes_with"] == json!([]));
    assert!(recs.iter().any(|r| r["has_pro_matchup_tips"] == true));
    assert!(recs.iter().all(|r| r["power_curve"].is_null() && r["counter_items"] == json!([])));
    assert!(recs.iter().all(|r| r["enemy_matchups"] == json!([]) && r["team_power_curve"].is_null()));

    assert_eq!(checkout(&mut client, "pro", 7, json!({})).status, 200);
    assert_eq!(completed(&mut client, &paid(&sb.session("cs_test_example0"), "pi_ranked_pro7")).status, 204);
    let res = client.post("/predict/ranked", payload.clone());
    assert_eq!(res.status, 200);
    let recs = res.json()["recommendations"].as_array().unwrap().clone();
    assert!(recs.iter().all(|r| !r["hero_name"].as_str().unwrap().starts_with("__PRO_LOCKED_")));
    let with_curve: Vec<&Value> = recs.iter().filter(|r| !r["power_curve"].is_null()).collect();
    assert!(!with_curve.is_empty());
    for level in ["lv4", "lv10", "lv15"] {
        let v = with_curve[0]["power_curve"][level].as_str().unwrap();
        assert!(["advantage", "even", "disadvantage"].contains(&v), "{level}={v}");
    }
    assert!(recs.iter().any(|r| {
        r["enemy_matchups"]
            .as_array()
            .is_some_and(|ms| ms.iter().any(|m| m["reasons"].as_array().is_some_and(|rs| !rs.is_empty())))
    }));

    // Paid -> Free cache isolation: a fresh Free user requesting the same cached payload must still get redacted tips.
    let free_uid = new_user(&sb.app, "ranked_free_after_paid", None);
    let mut free_client = sb.app.signed_in(free_uid);
    let free_after_paid = free_client.post("/predict/ranked", payload);
    assert_eq!(free_after_paid.status, 200);
    let free_recs = free_after_paid.json()["recommendations"].as_array().unwrap().clone();
    assert!(free_recs.iter().all(|r| r["enemy_matchups"] == json!([]) && r["power_curve"].is_null()));
}

#[test]
fn test_practice_weekly_quota_blocks_free_accounts_and_unlocks_on_paid() {
    // The week's start date and the pre-launch Monday rule are tested with a set clock in rov-db billing_rules.rs.
    let sb = quota_sandbox();
    let mut client = sb.client();
    for used in 1..=FREE_WEEKLY_PRACTICE_LIMIT {
        let r = client.post("/practice/start", json!({}));
        assert_eq!(r.status, 200);
        assert_eq!((&r.json()["used"], &r.json()["limit"]), (&json!(used), &json!(FREE_WEEKLY_PRACTICE_LIMIT)));
    }
    let blocked = client.post("/practice/start", json!({}));
    assert_eq!(blocked.status, 403);
    assert_eq!(blocked.json()["detail"], "practice_quota_exhausted");

    let user = client.get("/auth/me").json()["user"].clone();
    assert_eq!(user["is_paid"], json!(false));
    assert_eq!(user["practice_weekly_limit"], json!(FREE_WEEKLY_PRACTICE_LIMIT));
    assert_eq!(user["practice_weekly_used"], json!(FREE_WEEKLY_PRACTICE_LIMIT));
    // Next Monday 00:00 in Bangkok (1970-01-01 was a Thursday).
    let day = (quota_now() + 7 * 3600).div_euclid(86400);
    let monday = day + 7 - (day + 3).rem_euclid(7);
    assert_eq!(user["practice_weekly_reset_at"], json!(monday * 86400 - 7 * 3600));

    // A granted pass: the Stripe stand-in signs webhooks with the real clock, not this test's.
    sb.app.db().grant_pass(sb.user, "pro", 7).unwrap();
    let user = client.get("/auth/me").json()["user"].clone();
    assert!(user["is_paid"] == true && user["practice_weekly_limit"].is_null());
    let start = client.post("/practice/start", json!({}));
    assert_eq!(start.status, 200);
    assert!(start.json()["limit"].is_null());
}

#[test]
fn test_practice_weekly_quota_counts_guests_per_browser_and_per_address() {
    let sb = quota_sandbox();
    let fresh = crate::common::fresh_ip();
    let guest = |cid: &str| sb.app.client().header(fresh.0, &fresh.1).header("X-Client-Id", cid);
    let mut first = guest("guest-practice-0");
    for used in 1..=rov_db::GUEST_WEEKLY_PRACTICE_LIMIT {
        let r = first.post("/practice/start", json!({}));
        assert_eq!(r.status, 200);
        assert_eq!(
            (&r.json()["used"], &r.json()["limit"]),
            (&json!(used), &json!(rov_db::GUEST_WEEKLY_PRACTICE_LIMIT))
        );
    }
    let blocked = first.post("/practice/start", json!({}));
    assert_eq!((blocked.status, blocked.json()["detail"].clone()), (403, json!("practice_quota_exhausted")));

    // A new browser id on the same address starts over until the address's own weekly cap is used up.
    let per_ip = 30 / rov_db::GUEST_WEEKLY_PRACTICE_LIMIT;
    for n in 1..per_ip {
        let mut other = guest(&format!("guest-practice-{n}"));
        for _ in 0..rov_db::GUEST_WEEKLY_PRACTICE_LIMIT {
            assert_eq!(other.post("/practice/start", json!({})).status, 200);
        }
    }
    let capped = guest("guest-practice-new").post("/practice/start", json!({}));
    assert_eq!((capped.status, capped.json()["detail"].clone()), (403, json!("practice_quota_exhausted")));
    // Another address is not affected.
    let elsewhere =
        sb.app.client().with_fresh_ip().header("X-Client-Id", "guest-practice-new").post("/practice/start", json!({}));
    assert_eq!(elsewhere.status, 200);
}

/// Usage limits start on `rov_db::QUOTA_START_DATE`; quota tests run on a clock at or after it.
fn quota_now() -> i64 {
    now().max(1_797_915_600) // 2026-12-22 12:00 Bangkok
}

fn quota_sandbox() -> Sandbox {
    Sandbox::with_clock(|_| {}, std::sync::Arc::new(rov_db::TestClock::new(quota_now() as f64)))
}

fn finished_draft(red_roam: &str, perspective: &str) -> Value {
    let blue = ["Airi", "Nakroth", "Krixi", "Violet", "Lumburr"];
    let red = ["Maloch", "Kriknak", "Aleister", "Hayate", red_roam];
    let lanes = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
    let pick_lanes: serde_json::Map<String, Value> =
        blue.iter().chain(&red).zip(lanes.iter().chain(&lanes)).map(|(h, l)| ((*h).to_string(), json!(l))).collect();
    json!({"blue_picks": blue, "red_picks": red, "pick_lanes": pick_lanes, "perspective": perspective})
}

fn assert_preview(plan: &Value, locked: &str) {
    assert_eq!(plan["locked"], json!(locked));
    assert!(!plan["tempo"].as_array().unwrap().is_empty() && plan["timing_advice"].as_str().is_some());
    for key in ["lanes", "alerts", "combos", "early_macro", "mid_late_macro"] {
        assert_eq!(plan[key], json!([]), "{key}");
    }
    assert_eq!(plan["teamfight_plan"], json!(""));
}

#[test]
fn test_game_plan_weekly_quota_gates_free_accounts_and_lifts_on_paid() {
    let sb = quota_sandbox();
    assert_preview(&sb.app.client().post("/draft/game-plan", finished_draft("Helen", "blue")).json(), "sign_in");

    let mut client = sb.client();
    let first = client.post("/draft/game-plan", finished_draft("Helen", "blue")).json();
    assert!(first["locked"].is_null() && !first["lanes"].as_array().unwrap().is_empty());
    assert_eq!(first["quota"]["used"], json!(1));
    assert_eq!(first["quota"]["limit"], json!(rov_db::FREE_WEEKLY_GAME_PLAN_LIMIT));
    // The other side of the same draft is not charged again.
    assert_eq!(client.post("/draft/game-plan", finished_draft("Helen", "red")).json()["quota"]["used"], json!(1));

    let (week, _) = rov_db::quota_week(quota_now());
    let conn = sb.app.sql();
    for n in 2..=rov_db::FREE_WEEKLY_GAME_PLAN_LIMIT {
        conn.execute(
            "INSERT INTO game_plan_quota (user_id, week_start, draft_key, created_at) VALUES (?, ?, ?, 0)",
            rusqlite::params![sb.user, week, format!("other{n}")],
        )
        .unwrap();
    }
    let blocked = client.post("/draft/game-plan", finished_draft("Thane", "blue"));
    assert_eq!(blocked.status, 200);
    assert_preview(&blocked.json(), "quota");
    assert_eq!(blocked.json()["quota"]["used"], json!(rov_db::FREE_WEEKLY_GAME_PLAN_LIMIT));
    assert!(client.post("/draft/game-plan", finished_draft("Helen", "blue")).json()["locked"].is_null());
    let users = sb.app.call("get_admin_users_report", json!({}));
    let me = users["users"].as_array().unwrap().iter().find(|u| u["id"] == json!(sb.user)).unwrap().clone();
    assert_eq!(me["game_plan_weekly_used"], json!(rov_db::FREE_WEEKLY_GAME_PLAN_LIMIT));

    // A granted pass: the Stripe stand-in signs webhooks with the real clock, not this test's.
    sb.app.db().grant_pass(sb.user, "pro", 7).unwrap();
    let full = client.post("/draft/game-plan", finished_draft("Thane", "blue")).json();
    assert!(full["locked"].is_null() && full["quota"].is_null() && !full["lanes"].as_array().unwrap().is_empty());
}

#[test]
fn test_plans_page_prices_match_backend_catalog() {
    // The fallback prices in planCatalog.ts and /auth/me plan_catalog.packages must equal what checkout charges.
    let sb = Sandbox::new();
    let mut client = sb.client();
    let source = std::fs::read_to_string(repo().join("src/frontend/src/utils/planCatalog.ts")).unwrap();
    let pattern = regex::Regex::new(
        r#"\{ tier: "(\w+)", days: (\d+), amount: (\d+), currency: "(\w+)", payment_method: "(\w+)" \}"#,
    )
    .unwrap();
    let shown: BTreeMap<(String, i64, String, String), i64> = pattern
        .captures_iter(&source)
        .map(|c| ((c[1].to_string(), c[2].parse().unwrap(), c[4].to_string(), c[5].to_string()), c[3].parse().unwrap()))
        .collect();
    let extract_pkgs = |arr: &Vec<Value>| -> BTreeMap<(String, i64, String, String), i64> {
        arr.iter()
            .map(|p| {
                (
                    (
                        p["tier"].as_str().unwrap().to_string(),
                        p["days"].as_i64().unwrap(),
                        p["currency"].as_str().unwrap().to_string(),
                        p["payment_method"].as_str().unwrap().to_string(),
                    ),
                    p["amount"].as_i64().unwrap(),
                )
            })
            .collect()
    };
    let charged = extract_pkgs(client.get("/billing").json()["packages"].as_array().unwrap());
    let from_auth = extract_pkgs(client.get("/auth/me").json()["plan_catalog"]["packages"].as_array().unwrap());
    assert_eq!(charged.len(), 13);
    assert_eq!(shown, charged);
    assert_eq!(from_auth, charged);

    // The fallback limits must equal the served ones too (nested group seats are compared separately).
    let limit = regex::Regex::new(r"(?m)^    (\w+): (\d+),\r?$").unwrap();
    let fallback: BTreeMap<String, i64> =
        limit.captures_iter(&source).map(|c| (c[1].to_string(), c[2].parse().unwrap())).collect();
    let served = client.get("/auth/me").json()["plan_catalog"]["limits"].clone();
    let served_ints: BTreeMap<String, i64> =
        served.as_object().unwrap().iter().filter_map(|(k, v)| v.as_i64().map(|n| (k.clone(), n))).collect();
    assert_eq!(fallback, served_ints);
    assert_eq!(served["group_seats"], json!({"duo": 2, "business": 5}));
    assert!(source.contains("group_seats: { duo: 2, business: 5 },"));
}

#[test]
fn test_admin_without_pass_gets_paid_access_and_billing_off_is_paid() {
    let sb = Sandbox::with_clock(
        |c| c.admin_usernames = vec![USERNAME.into()],
        std::sync::Arc::new(rov_db::TestClock::new(quota_now() as f64)),
    );
    let mut client = sb.client();
    let me = client.get("/auth/me").json();
    assert_eq!(me["user"]["is_paid"], json!(true));
    assert_eq!(me["user"]["draft_history_limit"], json!(500));
    assert_eq!(me["user"]["practice_history_limit"], json!(1000));
    assert!(me["user"]["practice_weekly_limit"].is_null());
    assert!(me["user"]["predict_weekly_limit"].is_null());
    assert_eq!(client.get("/billing/hero-pools").json()["is_paid"], json!(true));
    assert_eq!(client.get("/billing/hero-pools").json()["personal_limit"], json!(50));
    let pred = client.post("/predict", json!({"mode": "ban", "side": "red", "phase": 1, "enemy_bans": ["Florentino"]}));
    assert_eq!(pred.status, 200, "{}", pred.text());
    assert!(pred.json().get("quota").is_none());

    // When billing is off, /auth/me reports is_paid: true for regular accounts too.
    let off = TestApp::new();
    let uid = off.register("billing_off_user")["id"].as_i64().unwrap();
    let off_me = off.signed_in(uid).get("/auth/me").json();
    assert_eq!(off_me["user"]["is_paid"], json!(true));
}
