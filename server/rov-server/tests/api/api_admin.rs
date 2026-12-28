//! The pricing survey, feedback inbox, visit telemetry with retention figures, owner reports, and practice
//! history sync across devices.

use std::collections::{BTreeSet, HashMap};

use serde_json::{Value, json};

use crate::common::{Client, TestApp};

fn admins(names: &[&str]) -> impl FnOnce(&mut rov_server::config::Config) {
    let names: Vec<String> = names.iter().map(|s| s.to_string()).collect();
    move |c| c.admin_usernames = names
}

/// A client of `app` with the cookies of `old` (the same browser after a server restart).
fn same_cookies<'a>(app: &'a TestApp, old: &Client) -> Client<'a> {
    let mut client = app.client();
    client.cookies = old.cookies.clone();
    client
}

fn register(client: &mut Client, username: &str, password: &str) -> Value {
    let r = client.post("/auth/register", json!({"username": username, "password": password}));
    assert_eq!(r.status, 201, "{}", r.text());
    r.json()
}

/// `YYYY-MM-DD` in Bangkok, `days_ago` days back.
fn bangkok_day(days_ago: i64) -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let z = (secs - days_ago * 86400 + 7 * 3600).div_euclid(86400) + 719_468;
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

#[test]
fn test_pricing_survey_endpoint_and_deduplication() {
    let first_start = TestApp::new();
    let mut guest = first_start.client();
    // A bad choice or client_id is rejected.
    assert_eq!(guest.post("/survey/pricing", json!({"choice": "maybe", "client_id": "cid_12345678"})).status, 422);
    assert_eq!(guest.post("/survey/pricing", json!({"choice": "willing", "client_id": "bad$id"})).status, 422);
    // A guest answer is kept once per client_id.
    let r = guest.post("/survey/pricing", json!({"choice": "not_willing", "client_id": "cid_guest_001"}));
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"recorded": true, "choice": "not_willing"}));
    assert!(r.header("cache-control").unwrap_or_default().to_lowercase().contains("no-store"));
    assert_eq!(guest.post("/survey/pricing", json!({"choice": "willing", "client_id": "cid_guest_001"})).status, 200);

    // User A signs up, has not answered, then answers from the same browser.
    let mut user_a = first_start.client();
    let reg_a = register(&mut user_a, "survey_user_a", "secret-pass-a");
    assert_eq!(reg_a["pricing_survey_answered"], json!(false));
    assert!(reg_a["pricing_survey_choice"].is_null());
    assert_eq!(user_a.post("/survey/pricing", json!({"choice": "willing", "client_id": "cid_guest_001"})).status, 200);
    let me_a = user_a.get("/auth/me").json();
    assert_eq!((&me_a["pricing_survey_answered"], &me_a["pricing_survey_choice"]), (&json!(true), &json!("willing")));

    // User B on the same browser client_id gets its own row.
    let mut user_b = first_start.client();
    register(&mut user_b, "survey_user_b", "secret-pass-b");
    assert_eq!(
        user_b.post("/survey/pricing", json!({"choice": "not_willing", "client_id": "cid_guest_001"})).status,
        200
    );
    let me_b = user_b.get("/auth/me").json();
    assert_eq!(
        (&me_b["pricing_survey_answered"], &me_b["pricing_survey_choice"]),
        (&json!(true), &json!("not_willing"))
    );

    let rows: Vec<(Option<i64>, Option<String>, String, i64)> = {
        let conn = first_start.sql();
        let mut stmt = conn
            .prepare("SELECT user_id, client_id, choice, is_guest FROM pricing_survey_responses ORDER BY id ASC")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(Result::unwrap).collect()
    };
    assert_eq!(rows.len(), 2);
    assert_eq!((rows[0].2.as_str(), rows[0].3), ("willing", 0));
    assert!(rows[1].1.is_none());
    assert_eq!((rows[1].2.as_str(), rows[1].3), ("not_willing", 0));

    // Guests and members get 404 on the owner pages, and is_admin is false.
    for client in [&mut guest, &mut user_a] {
        for path in ["/admin/stats", "/admin/users", "/admin/analytics"] {
            assert_eq!(client.get(path).status, 404, "{path}");
        }
    }
    assert_eq!(me_a["is_admin"], json!(false));
    // Fail-closed: even "chayanin5392" has no admin rights unless the config names it.
    let mut owner = first_start.client();
    assert_eq!(register(&mut owner, "chayanin5392", "owner-secret-pass")["is_admin"], json!(false));
    for path in ["/admin/stats", "/admin/users", "/admin/analytics"] {
        assert_eq!(owner.get(path).status, 404, "{path}");
    }

    // Named in the config, the owner is an admin (a restart on the same database; browsers keep their cookies).
    let app = TestApp::at(first_start.dir.clone(), admins(&["chayanin5392"]));
    let (mut guest, mut user_a, mut owner) =
        (same_cookies(&app, &guest), same_cookies(&app, &user_a), same_cookies(&app, &owner));
    assert_eq!(owner.get("/auth/me").json()["is_admin"], json!(true));
    assert_eq!(user_a.put("/draft/session", json!({"bluePicks": ["Hayate"], "updatedAt": 123456})).status, 200);
    let board = |hero: &str| json!({"mode": "pick", "side": "blue", "phase": 1, "ally_picks": [hero]});
    assert_eq!(user_a.post("/predict", board("Hayate")).status, 200);
    let r = guest.send_json("POST", "/predict", &board("Toro"), &[("X-Client-Id", "cid_guest_001")]);
    assert_eq!(r.status, 200);
    let events = json!({
        "draft_started": 2, "draft_completed_18": 1, "practice_started": 3, "ai_adopt_top1": 2, "league_RPL": 1,
        "tab_analytics": 4, "tab_plans": 2, "tab_room": 1, "feat_scouting_pdf": 1, "feat_hero_pools": 1, "feat_global_ban": 1,
        "auth_skip_guest": 2,
    });
    assert_eq!(guest.post("/telemetry/event", json!({"events": events, "client_id": "cid_guest_001"})).status, 200);
    assert_eq!(guest.post("/telemetry/event", json!({"events": {"draft_completed_18": 999}})).status, 422);

    let stats = owner.get("/admin/stats");
    assert_eq!(stats.status, 200);
    let s = stats.json();
    assert_eq!(s["users"]["total"], json!(2)); // the owner is not a customer
    let survey = &s["survey"];
    assert_eq!(
        (&survey["total"], &survey["willing_total"], &survey["not_willing_total"]),
        (&json!(2), &json!(1), &json!(1))
    );
    assert_eq!(survey["willing_pct"].as_f64(), Some(50.0));

    let users = owner.get("/admin/users");
    assert_eq!(users.status, 200);
    let body = users.json();
    assert_eq!(body["total_users"], json!(3));
    let by_name: HashMap<&str, &Value> =
        body["users"].as_array().unwrap().iter().map(|u| (u["username"].as_str().unwrap(), u)).collect();
    let a = by_name["survey_user_a"];
    assert_eq!(
        (&a["predict_calls"], &a["draft_save_calls"], &a["survey_choice"]),
        (&json!(1), &json!(1), &json!("willing"))
    );
    assert_eq!(by_name["survey_user_b"]["survey_choice"], "not_willing");

    let analytics = owner.get("/admin/analytics");
    assert_eq!(analytics.status, 200);
    let an = analytics.json();
    assert_eq!(
        (&an["guest_vs_member_predicts"]["member"], &an["guest_vs_member_predicts"]["guest"]),
        (&json!(1), &json!(1))
    );
    let fu = &an["feature_usage"];
    for (value, want) in [
        (&fu["draft_started"], 2),
        (&fu["draft_completed_18"], 1),
        (&fu["practice_started"], 3),
        (&fu["tabs"]["analytics"], 4),
        (&fu["tabs"]["plans"], 2),
        (&fu["funnel"]["auth_skip_guest"], 2),
        (&fu["tools"]["scouting_pdf"], 1),
        (&fu["tools"]["hero_pools"], 1),
        (&fu["tools"]["global_ban"], 1),
        (&fu["leagues"]["RPL"], 1),
        (&an["ai_trust"]["top1_count"], 2),
        (&an["latency"]["total_requests"], 2),
    ] {
        assert_eq!(value, &json!(want));
    }
    let gini = an["usage_distribution"]["gini_coefficient"].as_f64().unwrap();
    assert!((0.0..=1.0).contains(&gini));
    assert!(an["markov_retention"].get("transitions").is_some());
    assert_eq!(an["markov_retention"]["matrix_3x3"].as_array().unwrap().len(), 3);
    assert!(an["bayesian_wtp"].get("engaged").is_some() && an["bayesian_wtp"].get("casual").is_some());
    assert!(an["kaplan_meier_survival"].get("overall").is_some());
    assert!(an["btyd_alive"].get("segments").is_some() && an["btyd_alive"].get("expected_alive_clients").is_some());
    assert!(
        an["behavioral_signals"]
            .as_array()
            .map(Vec::len)
            .or_else(|| an["behavioral_signals"].as_object().map(|m| m.len()))
            .unwrap()
            >= 5
    );
    assert!(an["experiment_guardrails"].get("latency_sla").is_some());
    let scores = &an["user_btyd_scores"];
    assert_eq!(scores.as_object().map(|m| m.len()).or_else(|| scores.as_array().map(Vec::len)), Some(2));
}

#[test]
fn test_user_feedback_submission_and_admin_inbox() {
    let app = TestApp::with(admins(&["chayanin5392"]));
    let (mut guest, mut member, mut owner) = (app.client(), app.client(), app.client());
    for body in [
        json!({"message": " ", "client_id": "cid_guest_fb1"}),
        json!({"message": "a", "client_id": "cid_guest_fb1"}),
        json!({"message": "ดีครับ", "client_id": "bad$id"}),
    ] {
        assert_eq!(guest.post("/feedback", body.clone()).status, 422, "{body}");
    }
    let r = guest.post(
        "/feedback",
        json!({"message": "  ขอโหมดวิเคราะห์ดราฟต์เพิ่มครับ  ", "client_id": "cid_guest_fb1", "page_context": "draft"}),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["recorded"], json!(true));
    assert!(r.header("cache-control").unwrap_or_default().to_lowercase().contains("no-store"));
    register(&mut member, "fb_member", "secret-pass-fb");
    let r = member.post(
        "/feedback",
        json!({"message": "Scouting PDF สวยมาก!", "client_id": "cid_member_fb2", "page_context": "analytics"}),
    );
    assert_eq!(r.status, 200);
    assert_eq!(r.json()["recorded"], json!(true));
    // Fail-closed for guests and members.
    assert_eq!(guest.get("/admin/feedback").status, 404);
    assert_eq!(member.get("/admin/feedback").status, 404);

    register(&mut owner, "chayanin5392", "owner-secret-fb");
    let inbox = owner.get("/admin/feedback");
    assert_eq!(inbox.status, 200);
    let body = inbox.json();
    assert_eq!(
        (&body["total"], &body["today"], &body["member_total"], &body["guest_total"]),
        (&json!(2), &json!(2), &json!(1), &json!(1))
    );
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    // Newest first.
    assert_eq!((&items[0]["username"], &items[0]["is_guest"]), (&json!("fb_member"), &json!(false)));
    assert_eq!(
        (&items[0]["message"], &items[0]["page_context"]),
        (&json!("Scouting PDF สวยมาก!"), &json!("analytics"))
    );
    assert_eq!((&items[1]["username"], &items[1]["is_guest"]), (&Value::Null, &json!(true)));
    assert_eq!(items[1]["message"], "ขอโหมดวิเคราะห์ดราฟต์เพิ่มครับ");
    let stats = owner.get("/admin/stats");
    assert_eq!(stats.status, 200);
    assert_eq!(stats.json()["feedback"], json!({"total": 2, "today": 2}));
}

#[test]
fn test_daily_visit_telemetry_and_retention_stats() {
    let app = TestApp::with(admins(&["chayanin5392"]));
    let mut guest = app.client();
    assert_eq!(guest.post("/telemetry/visit", json!({"client_id": "bad$id"})).status, 422);
    // The same client_id twice today counts once.
    let r1 = guest.post("/telemetry/visit", json!({"client_id": "cid_today_only", "device_type": "desktop"}));
    let r2 = guest.post("/telemetry/visit", json!({"client_id": "cid_today_only", "device_type": "desktop"}));
    assert_eq!((r1.status, r2.status), (200, 200));
    assert_eq!(r1.json()["recorded"], json!(true));
    let today = r1.json()["visit_date"].clone();
    // An old tab without device_type gets 200 (recorded false) and adds no visit.
    let stale = guest.post("/telemetry/visit", json!({"client_id": "cid_stale_bundle"}));
    assert_eq!(stale.status, 200);
    assert_eq!(stale.json(), json!({"recorded": false, "visit_date": today}));

    // Yesterday's visits, a 3-day regular and a client dormant for more than 7 days.
    let visit = |cid: &str, days_ago: i64| {
        app.call(
            "record_daily_visit",
            json!({"client_id": cid, "user_id": null, "visit_date_override": bangkok_day(days_ago)}),
        );
    };
    visit("cid_returning", 1);
    visit("cid_one_day", 1);
    for offset in [3, 2, 1] {
        visit("cid_regular_3d", offset);
    }
    for offset in [15, 14] {
        visit("cid_dormant_old", offset);
    }
    let (mut owner, mut member) = (app.client(), app.client());
    register(&mut owner, "chayanin5392", "owner-secret-pass");
    register(&mut member, "returning_member", "member-pass");
    // The owner's own browser is owner testing: it moves no figure below.
    visit("cid_owner_pc", 0);
    let r = owner.post("/telemetry/visit", json!({"client_id": "cid_owner_pc", "device_type": "desktop"}));
    assert!((200..300).contains(&r.status));
    // A guest visit that becomes a member visit must not count twice or remain in the guest total.
    visit("cid_returning", 0);
    assert_eq!(
        member.post("/telemetry/visit", json!({"client_id": "cid_returning", "device_type": "mobile"})).status,
        200
    );
    let stale_rows: i64 = app
        .sql()
        .query_row("SELECT COUNT(*) FROM daily_visits WHERE client_id = 'cid_stale_bundle'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(stale_rows, 0);

    let stats = owner.get("/admin/stats");
    assert_eq!(stats.status, 200);
    let ret = stats.json()["retention"].clone();
    for (key, want) in [
        ("today_dau", json!(2)),
        ("today_guest_clients", json!(1)),
        ("today_new", json!(1)),
        ("today_returning", json!(1)),
        ("total_tracked_clients", json!(5)),
        ("returning_clients", json!(3)),
        ("active_returning_7d", json!(2)),
        ("active_repeat_3plus_7d", json!(1)),
        ("active_returned_once_7d", json!(1)),
        ("dormant_returning", json!(1)),
        ("d1_eligible", json!(4)),
        ("d1_retained", json!(3)),
    ] {
        assert_eq!(ret[key], want, "{key}");
    }
    for (key, want) in [("returning_pct", 60.0), ("active_returning_7d_pct", 40.0), ("d1_pct", 75.0)] {
        assert_eq!(ret[key].as_f64(), Some(want), "{key}");
    }
    let days = ret["daily_breakdown"].as_array().unwrap();
    assert_eq!(days.len(), 6);
    assert_eq!((&days[0]["date"], &days[0]["new"], &days[0]["returning"]), (&today, &json!(1), &json!(1)));

    // The auth_sessions lookup uses the (user_id, created_at) index, not a full scan.
    let conn = app.sql();
    let mut stmt = conn
        .prepare(
            "EXPLAIN QUERY PLAN SELECT token_hash FROM auth_sessions WHERE user_id = ? \
             ORDER BY created_at DESC, rowid DESC LIMIT 9",
        )
        .unwrap();
    let plan: Vec<String> = stmt.query_map([1], |r| r.get::<_, String>(3)).unwrap().map(Result::unwrap).collect();
    let plan = plan.join(" ").to_uppercase();
    assert!(plan.contains("IDX_AUTH_SESSIONS_USER_CREATED"), "{plan}");
    assert!(!plan.contains("USE TEMP B-TREE"), "{plan}");
}

fn practice_game(id: &str, signature: &str, recorded_at: &str, side: &str, estimate: f64) -> Value {
    json!({
        "id": id, "signature": signature, "recordedAt": recorded_at, "gameNumber": 1, "gameCount": 1,
        "startingSide": "blue", "playerSide": side, "bluePicks": ["Valhein", "Hayate", "Toro", "Krixi", "Zuka"],
        "redPicks": ["Tel'Annas", "Yorn", "Thane", "Tulen", "Butterfly"], "blueBans": ["Murad"],
        "redBans": ["Florentino"], "playerEstimate": estimate,
    })
}

fn entry_ids(v: &Value) -> Vec<String> {
    v["entries"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap().to_string()).collect()
}

#[test]
fn test_practice_clear_prevents_old_offline_resurrection_after_new_game() {
    // Clearing history then playing a new game must stop an offline device's pre-clear game from coming back.
    let app = TestApp::new();
    let (mut a, mut b) = (app.client(), app.client());
    let creds = json!({"username": "clear_sync_user", "password": "secret-pass-123"});
    assert_eq!(a.post("/auth/register", creds.clone()).status, 201);
    assert_eq!(b.post("/auth/login", creds).status, 200);
    let old = practice_game(
        "p-old",
        "old|G1|blue|Valhein,Hayate,Toro,Krixi,Zuka|Tel'Annas,Yorn,Thane,Tulen,Butterfly|Murad|Florentino",
        "2020-01-01T10:00:00Z",
        "blue",
        50.0,
    );
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    assert_eq!(a.put("/draft/practice-history", json!({"entries": [old], "updatedAt": ms - 5000})).status, 200);
    // Device A clears, then records a new game.
    let del = a.delete("/draft/practice-history");
    assert_eq!(del.status, 200);
    let cleared_at = del.json()["clearedAt"].as_i64().unwrap();
    assert!(cleared_at > 0);
    let new = practice_game(
        "p-new",
        "new|G1|red|Tel'Annas,Yorn,Thane,Tulen,Butterfly|Valhein,Hayate,Toro,Krixi,Zuka|Florentino|Murad",
        "2099-01-01T10:00:00Z",
        "red",
        50.0,
    );
    let put_new = a.put("/draft/practice-history", json!({"entries": [new], "updatedAt": cleared_at + 100}));
    assert_eq!(put_new.status, 200);
    assert_eq!(put_new.json()["clearedAt"], json!(cleared_at));
    assert_eq!(entry_ids(&put_new.json()), ["p-new"]);
    // Device B comes back online and pushes its stale cache [p-old] with a newer wall clock.
    let res_b = b.put("/draft/practice-history", json!({"entries": [old], "updatedAt": cleared_at + 500}));
    assert_eq!(res_b.status, 200);
    assert_eq!(res_b.json()["clearedAt"], json!(cleared_at));
    assert_eq!(entry_ids(&res_b.json()), ["p-new"]);
    assert_eq!(entry_ids(&a.get("/draft/practice-history").json()), ["p-new"]);
}

#[test]
fn test_practice_merge_older_client_clock_bumps_server_revision() {
    // Merging a new game with an older client updatedAt raises the stored updatedAt.
    let app = TestApp::new();
    let user =
        app.call("register_user", json!({"username": "sync_merge_user", "password": "secret-pass-123"}))["id"].clone();
    let a = practice_game(
        "p-a",
        "sA|G1|blue|Valhein,Hayate,Toro,Krixi,Zuka|Tel'Annas,Yorn,Thane,Tulen,Butterfly|Murad|Florentino",
        "2026-11-22T10:00:00Z",
        "blue",
        52.0,
    );
    // Real clocks: versions more than a few minutes ahead of the server are not trusted.
    let t1: i64 = chrono::Utc::now().timestamp_millis();
    let first = app.call(
        "save_user_practice_history",
        json!({"user_id": user, "payload": {"entries": [a], "updatedAt": t1}, "updated_at": t1}),
    );
    assert_eq!(first["updatedAt"], json!(t1));
    // A second device sends p-b with an older client clock.
    let mut b = a.clone();
    b["id"] = json!("p-b");
    b["signature"] =
        json!("sB|G1|red|Tel'Annas,Yorn,Thane,Tulen,Butterfly|Valhein,Hayate,Toro,Krixi,Zuka|Florentino|Murad");
    b["recordedAt"] = json!("2026-11-22T10:05:00Z");
    let t0: i64 = t1 - 3_600_000;
    let merged = app.call(
        "save_user_practice_history",
        json!({"user_id": user, "payload": {"entries": [b], "updatedAt": t0}, "updated_at": t0}),
    );
    let got: BTreeSet<String> = entry_ids(&merged).into_iter().collect();
    assert_eq!(got, BTreeSet::from(["p-a".to_string(), "p-b".to_string()]));
    assert!(merged["updatedAt"].as_i64().unwrap() > t1);
}

#[test]
fn test_expanded_telemetry_and_server_events() {
    let app = TestApp::with(admins(&["chayanin5392"]));
    let (mut owner, mut user) = (app.client(), app.client());
    register(&mut owner, "chayanin5392", "owner-secret-pass");
    let me = register(&mut user, "telemetry_user", "secret-pass-123");
    let user_id = me["user"]["id"].as_i64().unwrap();

    // New tracked pages: meta and counter.
    for page in ["meta", "counter"] {
        let r = user.post("/telemetry/page", json!({"client_id": "cid_tel_user1", "page": page}));
        assert_eq!(r.status, 200, "{page}: {}", r.text());
    }

    // New client telemetry events.
    let events = json!({
        "tab_tier": 2,
        "tab_room": 3,
        "tab_rank": 4,
        "feat_tier_custom": 1,
        "feat_meta_explorer": 2,
        "feat_replay_open": 3,
        "feat_opponent_prep": 2,
        "feat_scouting_report": 1,
        "feat_history_export": 2,
        "feat_history_import": 1,
        "feat_practice_review": 4,
        "game_plan_vote_up": 3,
        "game_plan_vote_down": 2,
    });
    let r = user.post("/telemetry/event", json!({"events": events, "client_id": "cid_tel_user1"}));
    assert_eq!(r.status, 200, "{}", r.text());

    let events2 = json!({
        "draft_save_limit_blocked": 2,
        "plans_cta_shown": 5,
        "plans_cta_clicked": 2,
        "rank_upgrade_toast_shown": 4,
        "rank_upgrade_cta_clicked": 1,
        "rank_engaged": 3,
        "rank_inspect_opened": 6,
        "rank_results_failed": 1,
        "feat_share_card": 2,
        "feat_share_scrim_card": 1,
        "ui_error_boundary": 1,
        "client_runtime_error": 2,
    });
    let r2 = user.post("/telemetry/event", json!({"events": events2, "client_id": "cid_tel_user1"}));
    assert_eq!(r2.status, 200, "{}", r2.text());

    // Server-side authoritative events for non-admin user.
    let gp = user.post(
        "/draft/game-plan",
        json!({
            "side": "blue",
            "blue_picks": ["Hayate", "Toro", "Krixi", "Zuka", "Nakroth"],
            "red_picks": ["Tel'Annas", "Thane", "Tulen", "Florentino", "Murad"],
        }),
    );
    assert_eq!(gp.status, 200, "{}", gp.text());

    let rk = user.post(
        "/predict/ranked",
        json!({
            "position": "DS_Lane",
            "mode": "boost",
            "ally_picks": [],
            "enemy_picks": [],
            "bans": [],
        }),
    );
    assert_eq!(rk.status, 200, "{}", rk.text());

    let rm = user.post("/rooms", json!({"best_of": 3, "global_ban": true}));
    assert_eq!(rm.status, 201, "{}", rm.text());

    let tl = user.put("/tier-lists", json!({"lists": [], "activeId": "", "updatedAt": 123456}));
    assert_eq!(tl.status, 200, "{}", tl.text());

    let ap = user.put("/auth/appearance", json!({"user_id": user_id, "theme": "navy", "name_frame_color": "#38bdf8"}));
    assert_eq!(ap.status, 200, "{}", ap.text());

    let an = owner.get("/admin/analytics");
    assert_eq!(an.status, 200, "{}", an.text());
    let fu = &an.json()["feature_usage"];
    for (value, want, label) in [
        (&fu["tabs"]["rank"], 4, "tabs.rank"),
        (&fu["tabs"]["room"], 3, "tabs.room"),
        (&fu["tabs"]["tier"], 2, "tabs.tier"),
        (&fu["tools"]["tier_custom"], 1, "tools.tier_custom"),
        (&fu["tools"]["meta_explorer"], 2, "tools.meta_explorer"),
        (&fu["tools"]["replay_open"], 3, "tools.replay_open"),
        (&fu["tools"]["opponent_prep"], 2, "tools.opponent_prep"),
        (&fu["tools"]["scouting_report"], 1, "tools.scouting_report"),
        (&fu["tools"]["history_export"], 2, "tools.history_export"),
        (&fu["tools"]["history_import"], 1, "tools.history_import"),
        (&fu["tools"]["practice_review"], 4, "tools.practice_review"),
        (&fu["tools"]["game_plan"], 1, "tools.game_plan"),
        (&fu["tools"]["predict_ranked"], 1, "tools.predict_ranked"),
        (&fu["tools"]["room_created"], 1, "tools.room_created"),
        (&fu["tools"]["tier_list_save"], 1, "tools.tier_list_save"),
        (&fu["tools"]["appearance_save"], 1, "tools.appearance_save"),
        (&fu["tools"]["game_plan_vote_up"], 3, "tools.game_plan_vote_up"),
        (&fu["tools"]["game_plan_vote_down"], 2, "tools.game_plan_vote_down"),
        (&fu["tools"]["draft_save_limit_blocked"], 2, "tools.draft_save_limit_blocked"),
        (&fu["tools"]["plans_cta_shown"], 5, "tools.plans_cta_shown"),
        (&fu["tools"]["plans_cta_clicked"], 2, "tools.plans_cta_clicked"),
        (&fu["tools"]["rank_upgrade_toast_shown"], 4, "tools.rank_upgrade_toast_shown"),
        (&fu["tools"]["rank_upgrade_cta_clicked"], 1, "tools.rank_upgrade_cta_clicked"),
        (&fu["tools"]["rank_engaged"], 3, "tools.rank_engaged"),
        (&fu["tools"]["rank_inspect_opened"], 6, "tools.rank_inspect_opened"),
        (&fu["tools"]["rank_results_failed"], 1, "tools.rank_results_failed"),
        (&fu["tools"]["feat_share_card"], 2, "tools.feat_share_card"),
        (&fu["tools"]["feat_share_scrim_card"], 1, "tools.feat_share_scrim_card"),
        (&fu["tools"]["ui_error_boundary"], 1, "tools.ui_error_boundary"),
        (&fu["tools"]["client_runtime_error"], 2, "tools.client_runtime_error"),
    ] {
        assert_eq!(value, &json!(want), "{label}");
    }
}

#[test]
fn test_admin_users_windowed_usage_filters_and_aggregates_by_date() {
    let app = TestApp::with(admins(&["chayanin5392"]));
    let (mut owner, mut old_user, mut recent_user) = (app.client(), app.client(), app.client());
    register(&mut owner, "chayanin5392", "owner-secret-pass");
    let old_id = register(&mut old_user, "old_active", "secret-pass-123")["user"]["id"].as_i64().unwrap();
    let recent_id = register(&mut recent_user, "recent_active", "secret-pass-123")["user"]["id"].as_i64().unwrap();

    let conn = app.sql();
    conn.execute(
        "INSERT INTO daily_visits (client_id, visit_date, user_id, first_seen_date, created_at) VALUES (?, ?, ?, ?, 1)",
        ("c_old", "2026-11-10", old_id, "2026-11-10"),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, draft_save_count, practice_complete_count, rank_game_count, last_seen_at) VALUES (?, ?, 12, 3, 2, 1, 1)",
        (old_id, "2026-11-10"),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO daily_visits (client_id, visit_date, user_id, first_seen_date, created_at) VALUES (?, ?, ?, ?, 1)",
        ("c_rec", "2026-12-22", recent_id, "2026-12-22"),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, draft_save_count, practice_complete_count, rank_game_count, last_seen_at) VALUES (?, ?, 7, 2, 1, 4, 1)",
        (recent_id, "2026-12-22"),
    )
    .unwrap();
    conn.execute(
        "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, draft_save_count, practice_complete_count, rank_game_count, last_seen_at) VALUES (?, ?, 50, 5, 3, 2, 1)",
        (recent_id, "2026-12-01"),
    )
    .unwrap();

    let r = owner.get("/admin/users?from=2026-12-21&to=2026-12-27");
    assert_eq!(r.status, 200, "{}", r.text());
    let users = r.json()["users"].as_array().unwrap().clone();
    assert_eq!(users.len(), 1, "{users:?}");
    let u = &users[0];
    assert_eq!(u["username"], json!("recent_active"));
    assert_eq!(u["active_days"], json!(1));
    assert_eq!(u["predict_calls"], json!(7));
    assert_eq!(u["draft_save_calls"], json!(2));
    assert_eq!(u["practice_games"], json!(1));
    assert_eq!(u["rank_games"], json!(4));

    // All-time call without query params keeps full cumulative totals and all accounts.
    let all = owner.get("/admin/users");
    assert_eq!(all.status, 200, "{}", all.text());
    let all_users = all.json()["users"].as_array().unwrap().clone();
    let rec_all = all_users.iter().find(|x| x["username"] == "recent_active").unwrap();
    assert_eq!(rec_all["predict_calls"], json!(57));
    assert!(all_users.iter().any(|x| x["username"] == "old_active"));
}

#[test]
fn test_admin_notifications_access_triggers_and_read_flow() {
    use crate::billing_checkout::{ORIGIN, Sandbox, completed, merged};

    let future_promo = (crate::billing_checkout::now() + 7 * 86_400).to_string();
    let sb = Sandbox::with(move |c| {
        c.admin_usernames = vec!["chayanin5392".into()];
        c.free_promo_until = future_promo;
    });
    let mut owner = sb.app.client();
    let owner_reg = register(&mut owner, "chayanin5392", "owner-secret-pass");
    let owner_id = owner_reg["user"]["id"].as_i64().unwrap();

    // Non-admin and anonymous requests are hidden with 404.
    let mut anon = sb.app.client();
    assert_eq!(anon.get("/admin/notifications").status, 404);
    assert_eq!(anon.post("/admin/notifications/read", json!({})).status, 404);

    let mut customer = sb.app.client();
    let cust_reg = register(&mut customer, "notif_customer", "secret-pass-123");
    let cust_id = cust_reg["user"]["id"].as_i64().unwrap();
    assert_eq!(customer.get("/admin/notifications").status, 404);
    assert_eq!(customer.post("/admin/notifications/read", json!({})).status, 404);

    // Owner's own feedback and pricing survey never generate admin notifications.
    assert_eq!(
        owner.post("/feedback", json!({"message": "owner internal note", "client_id": "cid_owner_01"})).status,
        200
    );
    assert_eq!(owner.post("/survey/pricing", json!({"choice": "willing", "client_id": "cid_owner_01"})).status, 200);

    // Customer actions across feedback, pricing survey, promo claim, gift claim, and Stripe payment.
    assert_eq!(
        customer
            .post(
                "/feedback",
                json!({"message": "Great draft tool!", "client_id": "cid_cust_01", "page_context": "draft"}),
            )
            .status,
        200
    );
    // Pricing survey: first answer notifies; identical repeat does not; changed choice notifies.
    assert_eq!(customer.post("/survey/pricing", json!({"choice": "willing", "client_id": "cid_cust_01"})).status, 200);
    assert_eq!(customer.post("/survey/pricing", json!({"choice": "willing", "client_id": "cid_cust_01"})).status, 200);
    assert_eq!(
        customer.post("/survey/pricing", json!({"choice": "not_willing", "client_id": "cid_cust_01"})).status,
        200
    );

    // Claim free Pro promo as a second customer so gift/checkout don't conflict with active promo.
    let mut promo_user = sb.app.client();
    register(&mut promo_user, "notif_promo_user", "secret-pass-123");
    assert_eq!(
        promo_user
            .send_json("POST", "/billing/promo/claim", &json!({"expected_username": "notif_promo_user"}), &[ORIGIN])
            .status,
        200
    );

    // Claim a personal gift pass as a third customer.
    let mut gift_user = sb.app.client();
    let gift_uid = register(&mut gift_user, "notif_gift_user", "secret-pass-123")["user"]["id"].as_i64().unwrap();
    let gift = sb.app.call(
        "create_pass_gift",
        json!({
            "created_by_user_id": owner_id,
            "target_user_id": gift_uid,
            "tier": "pro",
            "days": 7,
            "reason": "thanks",
        }),
    );
    let gift_id = gift["id"].as_i64().unwrap();
    assert_eq!(
        gift_user
            .send_json(
                "POST",
                "/billing/gift/claim",
                &json!({"gift_id": gift_id}),
                &[ORIGIN, ("X-Expected-User", "notif_gift_user")],
            )
            .status,
        200
    );

    // Campaign bulk gift claim succeeds but must NOT flood admin_notifications.
    let mut camp_user = sb.app.client();
    let camp_uid = register(&mut camp_user, "notif_camp_user", "secret-pass-123")["user"]["id"].as_i64().unwrap();
    sb.app
        .db()
        .create_campaign_pass_gifts(
            "celebration_notif_test",
            7,
            sb.app.db().now() + 5 * 86_400,
            "Campaign test",
            None,
            None,
        )
        .unwrap();
    let camp_gift = sb.app.db().pending_pass_gift(camp_uid, sb.app.db().now()).unwrap().unwrap();
    assert_eq!(
        camp_user
            .send_json(
                "POST",
                "/billing/gift/claim",
                &json!({"gift_id": camp_gift["id"]}),
                &[ORIGIN, ("X-Expected-User", "notif_camp_user")],
            )
            .status,
        200
    );

    // Paid PromptPay subscription via Stripe webhook + replay dedupe.
    let start = customer.send_json(
        "POST",
        "/billing/checkout",
        &json!({"tier": "pro", "days": 30, "expected_username": "notif_customer"}),
        &[ORIGIN],
    );
    assert_eq!(start.status, 200, "{}", start.text());
    let sid = sb.stripe.state().by_id.keys().next().unwrap().clone();
    let paid_session = merged(
        &sb.session(&sid),
        json!({"status": "complete", "payment_status": "paid", "payment_intent": "pi_notif_1"}),
    );
    assert_eq!(completed(&mut anon, &paid_session).status, 204);
    assert_eq!(completed(&mut anon, &paid_session).status, 204);

    let feed = owner.get("/admin/notifications");
    assert_eq!(feed.status, 200, "{}", feed.text());
    let body = feed.json();
    let items = body["notifications"].as_array().unwrap();
    let unread = body["unread_count"].as_i64().unwrap();
    assert_eq!(unread as usize, items.len());

    // Expected notifications:
    // - 4 signups (notif_customer, notif_promo_user, notif_gift_user, notif_camp_user; owner excluded)
    // - 1 feedback
    // - 2 survey notifications (first + changed; identical repeat skipped)
    // - 1 promo
    // - 1 gift (ordinary gift only; bulk campaign gift claim suppressed)
    // - 1 subscription (webhook replay deduplicated)
    let count_kind = |k: &str| items.iter().filter(|n| n["kind"] == k).count();
    assert_eq!(count_kind("signup"), 4, "{items:?}");
    assert_eq!(count_kind("feedback"), 1, "{items:?}");
    assert_eq!(count_kind("survey"), 2, "{items:?}");
    assert_eq!(count_kind("promo"), 1, "{items:?}");
    assert_eq!(count_kind("gift"), 1, "{items:?}");
    assert_eq!(count_kind("subscription"), 1, "{items:?}");
    assert!(!items.iter().any(|n| n["actor_username"] == "chayanin5392"));

    let sub = items.iter().find(|n| n["kind"] == "subscription").unwrap();
    assert_eq!(sub["target_section"], json!("revenue"));
    assert_eq!(sub["actor_username"], json!("notif_customer"));
    assert!(sub["body_th"].as_str().unwrap().contains("@notif_customer"));
    assert!(cust_id > 0);

    // Mark one notification read, then mark all remaining read.
    let first_id = items[0]["id"].as_i64().unwrap();
    assert_eq!(owner.post("/admin/notifications/read", json!({"notification_ids": [first_id]})).status, 204);
    let after_one = owner.get("/admin/notifications").json();
    assert_eq!(after_one["unread_count"].as_i64().unwrap(), unread - 1);
    assert_eq!(after_one["notifications"][0]["is_read"], json!(true));

    assert_eq!(owner.post("/admin/notifications/read", json!({})).status, 204);
    let after_all = owner.get("/admin/notifications").json();
    assert_eq!(after_all["unread_count"].as_i64().unwrap(), 0);
    assert!(after_all["notifications"].as_array().unwrap().iter().all(|n| n["is_read"] == json!(true)));
}
