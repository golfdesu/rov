//! Database regression tests for passes, orders, promos, saved state, usage counters, visits and admin reports
//!. The retention chain is a
//! unit test in rov-db/src/analytics_stats.rs.

use serde_json::{Value, json};

use crate::bugfix_http::{create_user, pay};
use crate::common::{TestApp, call_on, open_db, temp_dir, try_call_on};

const USER_DAILY_CAP: i64 = 100;

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

fn expire_pass(app: &TestApp, user_id: i64) {
    let t = now() - 10;
    app.sql()
        .execute("UPDATE billing_passes SET expires_at = ?, paid_until = ? WHERE user_id = ?", (t, t, user_id))
        .unwrap();
}

fn status(app: &TestApp, user_id: i64) -> Value {
    app.call("user_pass_status", json!({"user_id": user_id}))
}

fn head2(v: &Value) -> (Value, Value) {
    (v[0].clone(), v[1].clone())
}

fn order(app: &TestApp, user_id: i64, origin: &str) -> String {
    let o = app.call(
        "reserve_billing_order",
        json!({"user_id": user_id, "tier": "pro", "days": 30, "amount": 5900, "origin": origin}),
    );
    o["id"].as_str().unwrap().to_string()
}

fn settle(app: &TestApp, order_id: &str, session: &str, payment: &str) {
    app.call(
        "settle_billing_order",
        json!({"order_id": order_id, "session_id": session, "amount": 5900, "payment_id": payment}),
    );
}

/// `YYYY-MM-DD` of a Unix time in Bangkok (UTC+7).
fn bangkok_date(secs: i64) -> String {
    let z = (secs + 7 * 3600).div_euclid(86400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

// --- Passes, orders and promos ---

#[test]
fn test_fmt_epoch_handles_extreme_timestamps_in_admin_users_report() {
    let app = TestApp::new();
    let uid = create_user(&app, "extreme_ts_user");
    // Saves can no longer store such a version (it is capped near the server clock), but rows from before can hold one.
    app.sql()
        .execute(
            "INSERT INTO user_draft_states (user_id, payload_json, updated_at) VALUES (?, ?, ?)",
            (uid, r#"{"stepIndex": 0}"#, i64::MAX),
        )
        .unwrap();
    let report = app.call("get_admin_users_report", json!({}));
    let row = report["users"].as_array().unwrap().iter().find(|u| u["username"] == "extreme_ts_user").unwrap().clone();
    assert!(row["last_draft_save_th"].is_null());
}

#[test]
fn test_claim_promo_source_and_team_pass_precedence() {
    let app = TestApp::new();
    let t = now();
    let owner_id = create_user(&app, "team_owner");
    let member_id = create_user(&app, "pro_member");
    let promo = app.call("claim_free_pro_promo", json!({"user_id": member_id, "expires_at": t + 86400}));
    assert_eq!((&promo["tier"], &promo["source"]), (&json!("pro"), &json!("promo_free")));
    let conn = app.sql();
    conn.execute(
        "INSERT INTO billing_passes(user_id, tier, expires_at) VALUES (?, 'business', ?)",
        (owner_id, t + 86400 * 30),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO team_memberships(owner_id, user_id, tier) VALUES (?, ?, 'business')",
        (owner_id, member_id),
    )
    .unwrap();
    let snap = app.call("get_billing_snapshot", json!({"user_id": member_id, "promo_until": null}));
    let active = &snap[0];
    assert!(active["tier"] == "business" && active["is_owner"] == json!(0));
    assert_eq!(head2(&snap[2]), (json!("business"), json!("team_member")));
    assert_eq!(head2(&status(&app, member_id)), (json!("business"), json!("team_member")));
    // The owner keeps the manual source rather than being counted as a team member.
    assert_eq!(head2(&status(&app, owner_id)), (json!("business"), json!("manual")));
}

#[test]
fn test_pass_source_uses_current_promo_after_paid_pass_expires() {
    let app = TestApp::new();
    let uid = create_user(&app, "returning_pro");
    let first = order(&app, uid, "http://localhost:8000");
    settle(&app, &first, "cs_test_expired_pass", "pi_test_expired_pass");
    let expire_now = || {
        app.sql().execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (now() - 1, uid)).unwrap();
    };
    expire_now();
    let expiry = now() + 86400;
    app.call("claim_free_pro_promo", json!({"user_id": uid, "expires_at": expiry}));
    let expected = json!(["pro", "promo_free", expiry]);
    let auth = |app: &TestApp| {
        app.call("get_auth_user_context", json!({"user_id": uid, "promo_until": expiry, "billing_enabled": true}))
            ["pass_status"]
            .clone()
    };
    let snap =
        |app: &TestApp| app.call("get_billing_snapshot", json!({"user_id": uid, "promo_until": expiry}))[2].clone();
    assert_eq!(auth(&app), expected);
    assert_eq!(snap(&app), expected);

    // A later purchase must not inherit the earlier promo source.
    expire_now();
    let second = order(&app, uid, "http://localhost:8000");
    settle(&app, &second, "cs_test_current_pass", "pi_test_current_pass");
    let renewed = status(&app, uid);
    assert_eq!(head2(&renewed), (json!("pro"), json!("paid")));
    assert!(renewed[2].as_i64().unwrap() > expiry);
    assert_eq!(auth(&app), renewed);
    assert_eq!(snap(&app), renewed);
}

#[test]
fn test_closed_uncreated_checkout_does_not_accept_new_session() {
    let app = TestApp::new();
    let uid = create_user(&app, "checkout_cancelled");
    let id = order(&app, uid, "http://localhost:8000");
    assert_eq!(app.call("close_uncreated_billing_order", json!({"order_id": id})), json!(true));
    let err =
        app.try_call("attach_billing_session", json!({"order_id": id, "session_id": "cs_test_closed"})).unwrap_err();
    assert!(err.to_string().contains("checkout_closed"), "{err}");
    let closed = app.call("get_billing_order", json!({"user_id": uid, "order_id": id}));
    assert!(closed["status"] == "closed" && closed["stripe_session_id"].is_null());
}

#[test]
fn test_settlement_never_fails_when_a_higher_pass_appears_after_checkout() {
    let app = TestApp::new();
    let user_id = create_user(&app, "paying_user");
    let id = order(&app, user_id, "http://localhost:3000");
    // An owner grants Business by hand while PromptPay is pending.
    app.sql()
        .execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'business', ?)",
            (user_id, now() + 3 * 86400),
        )
        .unwrap();
    settle(&app, &id, "cs_test_late", "pi_late");
    let summary = app.call("billing_summary", json!({"user_id": user_id}));
    let (active, orders) = (&summary[0], summary[1].as_array().unwrap());
    let paid = orders.iter().find(|o| o["id"] == id.as_str()).unwrap();
    assert_eq!(paid["status"], "paid");
    assert_eq!(active["tier"], "business");
    // At least what was paid for.
    assert_eq!(active["expires_at"].as_i64().unwrap(), paid["paid_at"].as_i64().unwrap() + 30 * 86400);
}

#[test]
fn test_buying_a_group_pass_frees_the_old_seat_in_another_group() {
    let app = TestApp::new();
    let (owner, member, friend) =
        (create_user(&app, "duo_owner"), create_user(&app, "duo_member"), create_user(&app, "duo_friend"));
    pay(&app, owner, "duo", 30);
    app.call("invite_team_member", json!({"owner_id": owner, "username": "duo_member"}));
    app.call("respond_to_team_invite", json!({"user_id": member, "owner_id": owner, "accept": true}));
    expire_pass(&app, owner);
    pay(&app, member, "duo", 30);
    pay(&app, owner, "duo", 30);
    // Raised team_full while the old seat was still held.
    app.call("invite_team_member", json!({"owner_id": owner, "username": "duo_friend"}));
    app.call("respond_to_team_invite", json!({"user_id": friend, "owner_id": owner, "accept": true}));
    assert_eq!(head2(&status(&app, friend)), (json!("duo"), json!("team_member")));
    assert_eq!(head2(&status(&app, member)), (json!("duo"), json!("paid")));
}

#[test]
fn test_pass_source_follows_the_paid_period_not_old_orders() {
    let app = TestApp::new();
    let uid = create_user(&app, "former_buyer");
    pay(&app, uid, "pro", 30);
    assert_eq!(status(&app, uid)[1], "paid");
    let admin_source = || {
        let stats = app.call("get_admin_stats", json!({}));
        let users = app.call("get_admin_users_report", json!({}));
        (stats["billing"]["active_passes"][0]["source"].clone(), users["users"][0]["pass_source"].clone())
    };
    assert_eq!(admin_source(), (json!("paid"), json!("paid")));
    expire_pass(&app, uid);
    // A pass granted by hand after the paid one ran out.
    app.sql().execute("UPDATE billing_passes SET expires_at = ? WHERE user_id = ?", (now() + 86400, uid)).unwrap();
    assert_eq!(status(&app, uid)[1], "manual");
    assert_eq!(admin_source(), (json!("manual"), json!("manual")));
}

// --- Saved state ---

#[test]
fn test_clear_practice_history_tombstone_is_monotonic() {
    let app = TestApp::new();
    let uid = create_user(&app, "clock_skew_user");
    let future = now() * 1000 + 3_600_000; // 1 hour ahead
    let entry = json!({
        "id": "p1", "signature": "sig1", "recordedAt": "2026-11-27T10:00:00Z", "gameNumber": 1, "gameCount": 1,
        "startingSide": "blue", "playerSide": "blue",
        "bluePicks": ["Valhein", "Krixi", "Thane", "Fennik", "Alice"],
        "redPicks": ["Violet", "Tulen", "Lumburr", "Nakroth", "Zephys"],
    });
    app.call(
        "save_user_practice_history",
        json!({"user_id": uid, "payload": {"entries": [entry], "updatedAt": future}, "updated_at": future}),
    );
    let saved = app.call("get_user_practice_history", json!({"user_id": uid}))["updatedAt"].as_i64().unwrap();
    // An hour ahead is past the allowed skew: the server stored its own time instead.
    assert!(saved < future && saved <= now() * 1000 + rov_db::MAX_CLOCK_SKEW_MS, "{saved}");
    let tomb = app.call("clear_user_practice_history", json!({"user_id": uid})).as_i64().unwrap();
    assert!(tomb > saved);
    let stored = app.call("get_user_practice_history", json!({"user_id": uid}));
    assert_eq!(
        (&stored["updatedAt"], &stored["clearedAt"], &stored["entries"]),
        (&json!(tomb), &json!(tomb), &json!([]))
    );
}

#[test]
fn test_stale_shared_hero_pool_save_is_refused() {
    let app = TestApp::new();
    let uid = create_user(&app, "pool_owner");
    let upsert = |lanes: Value, extra: Value| {
        let mut args = json!({"user_id": uid, "scope": "personal", "team_name": "Buriram", "lanes": lanes});
        for (k, v) in extra.as_object().unwrap() {
            args[k] = v.clone();
        }
        app.try_call("upsert_hero_pool", args)
    };
    let first = upsert(json!({"Mid": ["Liliana"]}), json!({"create_only": true})).unwrap();
    let base = json!({"pool_id": first["id"], "base_updated_at": first["updated_at"]});
    let second = upsert(json!({"Mid": ["Liliana", "Tulen"]}), base.clone()).unwrap();
    // Even when both saves land in the same second.
    assert!(second["updated_at"].as_i64().unwrap() > first["updated_at"].as_i64().unwrap());
    let err = upsert(json!({"Mid": ["Yena"]}), base).unwrap_err();
    assert!(err.to_string().contains("stale_hero_pool"), "{err}");
    let mid =
        |app: &TestApp| app.call("list_hero_pools", json!({"user_id": uid}))["personal"][0]["lanes"]["Mid"].clone();
    assert_eq!(mid(&app), json!(["Liliana", "Tulen"]));
    // Bundles from before this field still save.
    upsert(json!({"Mid": ["Yena"]}), json!({"pool_id": first["id"]})).unwrap();
    assert_eq!(mid(&app), json!(["Yena"]));
}

// --- Usage counters, visits and admin reports ---

#[test]
fn test_predict_before_visit_preserves_first_seen_and_device_count() {
    let app = TestApp::new();
    let cid = "guest_client_123456";
    app.call(
        "record_daily_visit",
        json!({"client_id": cid, "user_id": null, "device_type": "mobile", "visit_date_override": "2026-11-20"}),
    );
    // On a later day, predict telemetry runs before visit telemetry.
    app.call("record_predict_telemetry", json!({"user_id": null, "client_id": cid, "elapsed_ms": 12}));
    let today = app.call("record_daily_visit", json!({"client_id": cid, "user_id": null, "device_type": "mobile"}));
    let today = today.as_str().unwrap();
    let conn = app.sql();
    let (first_seen, device): (String, String) = conn
        .query_row(
            "SELECT first_seen_date, device_type FROM daily_visits WHERE client_id = ? AND visit_date = ?",
            (cid, today),
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let count: i64 = conn
        .query_row(
            "SELECT count FROM site_events_daily WHERE event_date = ? AND metric_key = 'device_mobile'",
            [today],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!((first_seen.as_str(), device.as_str()), ("2026-11-20", "mobile"));
    assert_eq!(count, 1);
}

#[test]
fn test_user_game_counters_are_capped_per_day() {
    let app = TestApp::new();
    let user_id = create_user(&app, "counter_user");
    for _ in 0..80 {
        app.call(
            "record_user_usage",
            json!({"user_id": user_id, "practice_complete_delta": 50, "rank_game_delta": 50}),
        );
    }
    let row: (i64, i64) = app
        .sql()
        .query_row(
            "SELECT practice_complete_count, rank_game_count FROM user_usage_daily WHERE user_id = ?",
            [user_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(row, (USER_DAILY_CAP, USER_DAILY_CAP));
}

#[test]
fn test_page_visits_count_each_member_on_a_shared_browser_and_migrate() {
    let dir = temp_dir("pages");
    let path = dir.join("pages.db");
    let (first, second) = {
        let db = open_db(&path);
        let reg = |name: &str| {
            call_on(&db, "register_user", json!({"username": name, "password": "secret1234"}))["id"].as_i64().unwrap()
        };
        (reg("first_member"), reg("second_member"))
    };
    // Rebuild the table in its pre-migration shape with one legacy row, then reopen to migrate it.
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "DROP TABLE page_visits_daily;
             CREATE TABLE page_visits_daily (
                 client_id TEXT NOT NULL, visit_date TEXT NOT NULL, page TEXT NOT NULL,
                 user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                 PRIMARY KEY (client_id, visit_date, page)
             );",
        )
        .unwrap();
        conn.execute("INSERT INTO page_visits_daily VALUES ('legacy-client', '2026-12-01', 'rank', ?)", [first])
            .unwrap();
    }
    let db = open_db(&path);
    for user_id in [Some(first), Some(second), None, Some(first)] {
        call_on(&db, "record_page_visit", json!({"client_id": "shared-browser", "user_id": user_id, "page": "rank"}));
    }
    let rows: Vec<(String, Option<i64>, i64)> = {
        let conn = rusqlite::Connection::open(&path).unwrap();
        let mut stmt = conn
            .prepare("SELECT client_id, user_id, user_key FROM page_visits_daily ORDER BY client_id, user_key")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect()
    };
    assert!(rows.contains(&("legacy-client".into(), Some(first), first)), "{rows:?}");
    let mut keys: Vec<i64> = rows.iter().filter(|r| r.0 == "shared-browser").map(|r| r.2).collect();
    keys.sort();
    let mut want = vec![0, first, second];
    want.sort();
    assert_eq!(keys, want);
    let report = call_on(&db, "get_admin_growth_report", json!({}));
    let rank = report["pages_7d"]["pages"].as_array().unwrap().iter().find(|p| p["page"] == "rank").unwrap().clone();
    assert_eq!((&rank["members"], &rank["clients"]), (&json!(2), &json!(1)));
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn test_page_visits_migration_failure_restores_the_original_table() {
    let dir = temp_dir("failed_migration");
    let path = dir.join("failed_migration.db");
    call_on(&open_db(&path), "ensure_schema", json!({}));
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        // Legacy shape without NOT NULL, holding a row the new table rejects: the copy step fails mid-migration.
        conn.execute_batch(
            "DROP TABLE page_visits_daily;
             CREATE TABLE page_visits_daily (client_id TEXT, visit_date TEXT, page TEXT, user_id INTEGER);
             INSERT INTO page_visits_daily VALUES ('kept-client', '2026-12-01', 'rank', NULL);
             INSERT INTO page_visits_daily VALUES ('bad-client', '2026-12-01', NULL, NULL);",
        )
        .unwrap();
    }
    {
        let db = open_db(&path);
        let failed = try_call_on(&db, "ensure_schema", json!({})).unwrap_err();
        assert!(failed["error"] == "sqlite" && failed["msg"].as_str().unwrap().contains("NOT NULL"), "{failed}");
    }
    let conn = rusqlite::Connection::open(&path).unwrap();
    let cols: Vec<String> = {
        let mut stmt = conn.prepare("PRAGMA table_info(page_visits_daily)").unwrap();
        stmt.query_map([], |r| r.get(1)).unwrap().map(Result::unwrap).collect()
    };
    let tables: Vec<String> = {
        let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").unwrap();
        stmt.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
    };
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM page_visits_daily", [], |r| r.get(0)).unwrap();
    drop(conn);
    assert!(!cols.iter().any(|c| c == "user_key"));
    assert!(!tables.iter().any(|t| t == "page_visits_daily_previous"));
    assert_eq!(count, 2);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn test_growth_report_leaves_out_browsers_admins_signed_in_on() {
    let app = TestApp::new();
    let owner = create_user(&app, "owner_admin");
    let member = create_user(&app, "regular_member");
    let visit = |cid: &str, uid: Option<i64>, device: &str| {
        app.call("record_daily_visit", json!({"client_id": cid, "user_id": uid, "device_type": device}));
    };
    visit("owner-browser", Some(owner), "desktop");
    visit("owner-phone", None, "mobile");
    app.call("record_page_visit", json!({"client_id": "owner-phone", "user_id": owner, "page": "rank"}));
    visit("member-browser", Some(member), "desktop");
    visit("guest-browser", None, "mobile");
    let report = app.call("get_admin_growth_report", json!({"admin_usernames": ["owner_admin"]}));
    let trend = report["trend"].as_array().unwrap();
    assert_eq!(trend.last().unwrap()["dau"], json!(2));
    assert_eq!(report["funnel"]["visitor_clients"], json!(2));
    for p in report["pages_7d"]["pages"].as_array().unwrap().iter().filter(|p| p["page"] == "rank") {
        assert_eq!(p["clients"], json!(0));
    }
}

#[test]
fn test_growth_report_reads_legacy_second_ranked_pool_stamps() {
    let app = TestApp::new();
    let (legacy, current, stale) =
        (create_user(&app, "legacy_secs"), create_user(&app, "current_ms"), create_user(&app, "stale_secs"));
    let t = now();
    let conn = app.sql();
    for (user_id, stamp) in [(legacy, t - 86400), (current, (t - 86400) * 1000), (stale, t - 30 * 86400)] {
        conn.execute(
            "INSERT INTO user_ranked_pools (user_id, lanes_json, updated_at) VALUES (?, ?, ?)",
            (user_id, r#"{"Mid": ["Tulen"]}"#, stamp),
        )
        .unwrap();
    }
    let ranked = app.call("get_admin_growth_report", json!({}))["ranked"].clone();
    assert_eq!((&ranked["pool_users"], &ranked["pool_users_updated_7d"]), (&json!(3), &json!(2)));
}

#[test]
fn test_owner_accounts_are_left_out_of_every_admin_figure() {
    let app = TestApp::new();
    let (owner, member) = (create_user(&app, "the_owner"), create_user(&app, "a_member"));
    let admins = json!(["The_Owner"]);
    for (uid, client) in [(owner, "owner_browser"), (member, "member_browser")] {
        app.call("record_daily_visit", json!({"client_id": client, "user_id": uid}));
        app.call("save_user_draft_state", json!({"user_id": uid, "payload": {"stepIndex": 1}, "updated_at": 1}));
    }
    let conn = app.sql();
    for (uid, client) in
        [(Some(owner), None), (None, Some("owner_browser")), (Some(member), None), (None, Some("guest_browser"))]
    {
        let guest = i64::from(uid.is_none());
        conn.execute(
            "INSERT INTO pricing_survey_responses (user_id, client_id, choice, is_guest, created_at, updated_at) \
             VALUES (?, ?, 'willing', ?, 1, 1)",
            (uid, client, guest),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO user_feedback (user_id, client_id, message, is_guest, created_at) VALUES (?, ?, 'hi', ?, ?)",
            (uid, client, guest, now()),
        )
        .unwrap();
    }
    let stats = app.call("get_admin_stats", json!({"admin_usernames": admins}));
    let users = &stats["users"];
    assert_eq!((&users["total"], &users["new_today"], &users["saved_draft_states"]), (&json!(1), &json!(1), &json!(1)));
    assert_eq!((&stats["survey"]["willing_member"], &stats["survey"]["willing_guest"]), (&json!(1), &json!(1)));
    assert_eq!(stats["survey"]["recent"].as_array().unwrap().len(), 2);
    assert_eq!(stats["feedback"], json!({"total": 2, "today": 2}));
    assert_eq!(
        (&stats["retention"]["today_dau"], &stats["retention"]["total_tracked_clients"]),
        (&json!(1), &json!(1))
    );
    let feedback = app.call("get_admin_feedback", json!({"admin_usernames": admins}));
    // The inbox still lists the owner's test messages; only the counts leave them out.
    assert_eq!((&feedback["total"], feedback["items"].as_array().unwrap().len()), (&json!(4), 4));
    assert_eq!(
        (&feedback["today"], &feedback["member_total"], &feedback["guest_total"]),
        (&json!(2), &json!(1), &json!(1))
    );
    let scores =
        app.call("get_admin_statistical_analytics", json!({"admin_usernames": admins}))["user_btyd_scores"].clone();
    let keys: Vec<&String> = scores.as_object().unwrap().keys().collect();
    assert_eq!(keys, [&member.to_string()]);
}

#[test]
fn test_load_forecast_uses_only_the_last_seven_full_days() {
    let app = TestApp::new();
    app.call("ensure_schema", json!({}));
    let t = now();
    // A launch peak of 40 visitors a day, then 10 a day for a week, and an unfinished today.
    let mut per_day: Vec<(i64, i64)> = (8..15).map(|d| (d, 40)).collect();
    per_day.extend((1..8).map(|d| (d, 10)));
    per_day.push((0, 1));
    let conn = app.sql();
    for (days_ago, visitors) in per_day {
        let day = bangkok_date(t - days_ago * 86400);
        for n in 0..visitors {
            conn.execute(
                "INSERT INTO daily_visits (client_id, visit_date, first_seen_date, created_at) VALUES (?, ?, ?, 1)",
                (format!("c{days_ago}_{n}"), &day, &day),
            )
            .unwrap();
        }
    }
    let forecast = app.call("get_admin_statistical_analytics", json!({}))["load_forecast"]["dau_next_day"].clone();
    assert_eq!(forecast["observed_days"], json!(7));
    let expected = forecast["expected_next_day"].as_f64().unwrap();
    assert!((9.5..=10.5).contains(&expected), "{expected}");
}

#[test]
fn test_stored_versions_from_a_fast_clock_no_longer_block_the_account() {
    // Rows saved before versions were capped can hold a version years ahead; the account must sync again.
    let app = TestApp::new();
    let uid = create_user(&app, "legacy_future_clock");
    let year_2030: i64 = 1_893_456_000_000;
    let stuck = json!({"updatedAt": year_2030, "blueBans": ["Toro"]}).to_string();
    let practice = json!({"entries": [], "updatedAt": year_2030, "clearedAt": year_2030, "deletedIds": []}).to_string();
    {
        let conn = app.sql();
        conn.execute(
            "INSERT INTO user_draft_states (user_id, payload_json, updated_at) VALUES (?, ?, ?)",
            (uid, &stuck, year_2030),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO user_practice_histories (user_id, payload_json, updated_at) VALUES (?, ?, ?)",
            (uid, &practice, year_2030),
        )
        .unwrap();
    }
    // A correct clock saves the draft session over the stuck version.
    let t = now() * 1000 + 1000;
    app.call(
        "save_user_draft_state",
        json!({"user_id": uid, "payload": {"updatedAt": t, "blueBans": ["Zip"]}, "updated_at": t, "base_updated_at": year_2030}),
    );
    let draft = app.call("get_user_draft_state", json!({"user_id": uid}));
    assert_eq!(draft["blueBans"], json!(["Zip"]));
    // A delete then gives a tombstone near the server clock, not past the stuck version.
    let tomb = app.call("clear_user_draft_state", json!({"user_id": uid})).as_i64().unwrap();
    assert!(tomb < year_2030 && tomb <= now() * 1000 + rov_db::MAX_CLOCK_SKEW_MS + 1, "{tomb}");

    // A clearedAt in 2030 says nothing about when the clear happened: it is dropped, so games are no longer hidden
    // until 2030, and a game recorded just before this save is kept.
    let recorded = (chrono::Utc::now() - chrono::Duration::seconds(10)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let entry = json!({
        "id": "p-now", "signature": "sig-now", "recordedAt": recorded, "gameNumber": 1, "gameCount": 1,
        "startingSide": "blue", "playerSide": "blue",
        "bluePicks": ["Valhein", "Krixi", "Thane", "Fennik", "Alice"],
        "redPicks": ["Violet", "Tulen", "Lumburr", "Nakroth", "Zephys"],
    });
    // The device saving it has a correct clock, so its version is a little behind the server's now.
    let correct = chrono::Utc::now().timestamp_millis() - 1000;
    let saved = app.call(
        "save_user_practice_history",
        json!({"user_id": uid, "payload": {"entries": [entry], "updatedAt": correct}, "updated_at": correct}),
    );
    assert_eq!(saved["entries"].as_array().unwrap().len(), 1, "{saved}");
    assert_eq!(saved["clearedAt"], json!(0), "{saved}");
    // The healed clear time is stored, so the next save from the same device is kept too.
    let later = json!({"id": "p-later", "signature": "sig-later", "recordedAt": recorded, "gameNumber": 2, "gameCount": 2,
        "startingSide": "red", "playerSide": "red",
        "bluePicks": ["Valhein", "Krixi", "Thane", "Fennik", "Alice"],
        "redPicks": ["Violet", "Tulen", "Lumburr", "Nakroth", "Zephys"]});
    std::thread::sleep(std::time::Duration::from_millis(5));
    let next_at = chrono::Utc::now().timestamp_millis();
    let next = app.call(
        "save_user_practice_history",
        json!({"user_id": uid, "payload": {"entries": [later], "updatedAt": next_at}, "updated_at": next_at}),
    );
    assert_eq!(next["entries"].as_array().unwrap().len(), 2, "{next}");
}

#[test]
fn test_tier_list_version_at_the_top_of_the_range_still_detects_a_stale_device() {
    // A version at MAX_EPOCH_MS made every later save the same version, so a stale device overwrote newer edits.
    let app = TestApp::new();
    let uid = create_user(&app, "tier_far_future");
    let tiers = |title: &str| json!({"lists": [{"id": "tl-1", "title": title, "rows": []}], "activeId": "tl-1"});
    let far = rov_db::MAX_EPOCH_MS;
    let first = app.call("save_user_tier_lists", json!({"user_id": uid, "payload": tiers("A"), "updated_at": far}));
    let v1 = first["updatedAt"].as_i64().unwrap();
    assert!(v1 <= (now() + 1) * 1000 + rov_db::MAX_CLOCK_SKEW_MS, "{first}");
    // Both devices load v1; device A saves, then device B saves its older copy on the same base.
    let a = app.call(
        "save_user_tier_lists",
        json!({"user_id": uid, "payload": tiers("from A"), "updated_at": far, "base_updated_at": v1}),
    );
    assert!(a["updatedAt"].as_i64().unwrap() > v1, "{a}");
    let stale = app
        .try_call(
            "save_user_tier_lists",
            json!({"user_id": uid, "payload": tiers("from B"), "updated_at": far, "base_updated_at": v1}),
        )
        .unwrap_err();
    assert_eq!(stale["error"], "DraftStateConflict");

    // A row stored at the top of the range before the cap saves again at a version near now.
    app.sql().execute("UPDATE user_tier_lists SET updated_at = ? WHERE user_id = ?", (far, uid)).unwrap();
    let healed = app.call(
        "save_user_tier_lists",
        json!({"user_id": uid, "payload": tiers("healed"), "updated_at": far, "base_updated_at": far}),
    );
    let v = healed["updatedAt"].as_i64().unwrap();
    assert!(v < far && v <= (now() + 1) * 1000 + rov_db::MAX_CLOCK_SKEW_MS, "{healed}");
    // Another device still holding the far-future version is stale now, not ahead.
    let stale = app
        .try_call(
            "save_user_tier_lists",
            json!({"user_id": uid, "payload": tiers("old copy"), "updated_at": far, "base_updated_at": far}),
        )
        .unwrap_err();
    assert_eq!(stale["error"], "DraftStateConflict");
}

#[test]
fn test_admin_billing_stats_does_not_double_count_own_pro_plus_team_seat() {
    let app = TestApp::new();
    let owner = create_user(&app, "duo_owner");
    let member = create_user(&app, "pro_and_seat");
    app.call("grant_pass", json!({"user_id": owner, "tier": "duo", "days": 30}));
    app.call("grant_pass", json!({"user_id": member, "tier": "pro", "days": 30}));
    app.sql()
        .execute("INSERT INTO team_memberships (user_id, owner_id, tier) VALUES (?, ?, 'duo')", (member, owner))
        .unwrap();

    let stats = app.call("get_admin_stats", json!({}));
    let b = &stats["billing"];
    let sum = b["active_paid_users"].as_i64().unwrap()
        + b["active_promo_users"].as_i64().unwrap()
        + b["active_gift_users"].as_i64().unwrap()
        + b["active_manual_users"].as_i64().unwrap()
        + b["active_team_members"].as_i64().unwrap();
    assert_eq!(sum, b["active_total"].as_i64().unwrap(), "{b}");
    assert_eq!(b["active_team_members"], json!(0), "{b}");
}

#[test]
fn test_admin_growth_report_clamps_non_positive_days() {
    let app = TestApp::new();
    let report = app.call("get_admin_growth_report", json!({"days": 0}));
    assert_eq!(report["trend"].as_array().unwrap().len(), 1);
    assert_eq!(report["funnel"]["window_days"], json!(1));
}

#[test]
fn test_idempotent_team_invite_accept_deletes_invite_row() {
    let app = TestApp::new();
    let owner = create_user(&app, "team_owner");
    let member = create_user(&app, "team_member");
    let exp = now() + 30 * 86400;
    app.call("grant_pass", json!({"user_id": owner, "tier": "duo", "days": 30}));
    app.sql()
        .execute("INSERT INTO team_memberships (user_id, owner_id, tier) VALUES (?, ?, 'duo')", (member, owner))
        .unwrap();
    app.sql()
        .execute(
            "INSERT INTO team_invites (owner_id, user_id, tier, expires_at) VALUES (?, ?, 'duo', ?)",
            (owner, member, exp),
        )
        .unwrap();

    app.call("respond_to_team_invite", json!({"owner_id": owner, "user_id": member, "accept": true}));
    let remaining: i64 = app
        .sql()
        .query_row("SELECT COUNT(*) FROM team_invites WHERE owner_id = ? AND user_id = ?", (owner, member), |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(remaining, 0);
}

#[test]
fn test_admin_users_predict_weekly_used_includes_practice_predict_count() {
    let app = TestApp::new();
    let uid = create_user(&app, "practice_only_user");
    // Record 3 practice predictions and 1 draft prediction this week.
    for _ in 0..3 {
        app.call(
            "record_predict_telemetry",
            json!({"user_id": uid, "client_id": "c-prac", "elapsed_ms": 10, "practice": true}),
        );
    }
    app.call(
        "record_predict_telemetry",
        json!({"user_id": uid, "client_id": "c-prac", "elapsed_ms": 10, "practice": false}),
    );
    let report = app.call("get_admin_users_report", json!({"limit": 50}));
    let row = report["users"].as_array().unwrap().iter().find(|u| u["username"] == "practice_only_user").unwrap();
    assert_eq!(row["predict_weekly_used"], json!(4), "{row}");
}
