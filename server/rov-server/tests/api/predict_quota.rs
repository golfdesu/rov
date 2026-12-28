//! AI prediction quota, deduplication, IP guards, and reporting regressions.

use serde_json::{Value, json};

use crate::billing_checkout::{Sandbox, new_user};

fn prediction_board(hero: &str) -> Value {
    json!({"mode": "ban", "side": "red", "phase": 1, "enemy_bans": [hero]})
}

fn predict_quota_sandbox() -> Sandbox {
    // Tuesday 2026-12-22 12:00 Bangkok, after the usage limits start (Monday 2026-12-21).
    Sandbox::with_clock(|_| {}, std::sync::Arc::new(rov_db::TestClock::new(1797915600.0)))
}

/// Before `QUOTA_START_DATE` nothing is charged or locked: guests go past 36 a day, Free accounts past their weekly
/// AI suggestions, and guests get the full Game Plan; usage statistics are still recorded.
#[test]
fn test_no_usage_limits_before_the_start_date() {
    // Sunday 2026-12-20 12:00 Bangkok.
    let sb = Sandbox::with_clock(|_| {}, std::sync::Arc::new(rov_db::TestClock::new(1797742800.0)));
    assert!(!rov_db::quotas_active(sb.app.db().now()));
    let mut guest = sb.app.client().header("X-Client-Id", "early_guest");
    // 60 distinct boards, past the 36-a-day guest limit.
    for n in 0..60 {
        let side = if n < 30 { "red" } else { "blue" };
        let board = json!({"mode": "ban", "side": side, "phase": 1, "enemy_bans": ["Florentino"], "top_k": n % 30 + 1});
        let res = guest.post("/predict", board);
        assert_eq!(res.status, 200, "{}", res.text());
        assert!(res.json().get("quota").is_none());
    }
    let blue = ["Airi", "Nakroth", "Krixi", "Violet", "Lumburr"];
    let red = ["Maloch", "Kriknak", "Aleister", "Hayate", "Helen"];
    let lanes = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
    let pick_lanes: serde_json::Map<String, Value> =
        blue.iter().chain(&red).zip(lanes.iter().chain(&lanes)).map(|(h, l)| ((*h).to_string(), json!(l))).collect();
    let plan = guest
        .post(
            "/draft/game-plan",
            json!({"blue_picks": blue, "red_picks": red, "pick_lanes": pick_lanes, "perspective": "blue"}),
        )
        .json();
    assert!(plan["locked"].is_null() && !plan["lanes"].as_array().unwrap().is_empty());
    let db = sb.app.sql();
    let (today, _) = rov_db::predict_daily_window(sb.app.db().now());
    db.execute(
        "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, last_seen_at) VALUES (?, ?, 5000, 0)",
        rusqlite::params![sb.user, today],
    )
    .unwrap();
    let mut client = sb.client();
    let res = client.post("/predict", prediction_board("Omen"));
    assert_eq!(res.status, 200);
    assert!(res.json().get("quota").is_none());
    let me = client.get("/auth/me").json()["user"].clone();
    assert!(me["predict_weekly_limit"].is_null() && me["practice_weekly_limit"].is_null());
    let counted: i64 = db
        .query_row(
            "SELECT predict_count FROM user_usage_daily WHERE user_id = ? AND usage_date = ?",
            rusqlite::params![sb.user, today],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(counted, 5001);
}

#[test]
fn test_predict_weekly_quota_and_dedupe() {
    let sb = predict_quota_sandbox();
    let mut client = sb.client();
    let db = sb.app.sql();
    let (today, _) = rov_db::predict_daily_window(sb.app.db().now());
    db.execute(
        "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, last_seen_at) VALUES (?, ?, 179, 0)",
        rusqlite::params![sb.user, today],
    )
    .unwrap();
    let board = prediction_board("Florentino");
    let answer = client.post("/predict", board.clone());
    assert_eq!(answer.status, 200, "{}", answer.text());
    assert_eq!(answer.json()["quota"]["used"], 180);
    assert_eq!(client.get("/auth/me").json()["user"]["predict_weekly_used"], 180);
    assert_eq!(client.post("/predict", prediction_board("not-a-hero")).status, 422);
    let blocked = client.post("/predict", prediction_board("Omen"));
    assert_eq!(blocked.status, 403, "{}", blocked.text());
    assert_eq!(blocked.json()["detail"], "predict_quota_exhausted");
    assert_eq!(blocked.json()["scope"], "week");
    assert_eq!(blocked.json()["used"], 180);
    assert_eq!(client.post("/predict", board).json()["quota"]["used"], 180);
    assert_eq!(client.post("/predict", json!({})).json()["quota"]["used"], 180);
    sb.pay(sb.user, "pro", 7, 19, "cs_test_quota", "pi_quota");
    let paid = client.post("/predict", prediction_board("Omen"));
    assert_eq!(paid.status, 200);
    assert!(paid.json().get("quota").is_none());
    assert!(client.get("/auth/me").json()["user"]["predict_weekly_limit"].is_null());
}

#[test]
fn test_practice_predict_weekly_quota() {
    let sb = predict_quota_sandbox();
    let mut client = sb.client();
    let (today, _) = rov_db::predict_daily_window(sb.app.db().now());
    // Draft Board and Draft vs AI share the Free weekly 180-prediction pool.
    sb.app.sql().execute(
        "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, practice_quota_count, practice_predict_count, last_seen_at) VALUES (?, ?, 100, 2, 79, 0)",
        rusqlite::params![sb.user, today],
    ).unwrap();
    let answer = client.post("/practice/predict", prediction_board("Florentino"));
    assert_eq!(answer.status, 200, "{}", answer.text());
    assert_eq!(answer.json()["quota"]["limit"], 180);
    assert_eq!(answer.json()["quota"]["used"], 180);
    let blocked_practice = client.post("/practice/predict", prediction_board("Omen"));
    assert_eq!(blocked_practice.status, 403);
    assert_eq!(blocked_practice.json()["detail"], "predict_quota_exhausted");
    let blocked_draft = client.post("/predict", prediction_board("Omen"));
    assert_eq!(blocked_draft.status, 403);
    assert_eq!(blocked_draft.json()["detail"], "predict_quota_exhausted");
    assert_eq!(client.get("/auth/me").json()["user"]["predict_weekly_used"], 180);
}

#[test]
fn test_guest_predict_quota_combines_practice_and_draft() {
    let sb = predict_quota_sandbox();
    let mut guest = sb.app.client().header("X-Client-Id", "guest_quota");
    let (today, _) = rov_db::predict_daily_window(sb.app.db().now());
    sb.app.sql().execute(
        "INSERT INTO daily_visits (client_id, visit_date, first_seen_date, created_at, predict_count) VALUES ('guest_quota', ?, ?, 0, 35)",
        rusqlite::params![today, today],
    ).unwrap();
    let answer = guest.post("/practice/predict", prediction_board("Florentino"));
    assert_eq!(answer.status, 200, "{}", answer.text());
    assert_eq!(answer.json()["quota"]["used"], 36);
    assert_eq!(answer.json()["quota"]["limit"], 36);
    assert_eq!(
        sb.app
            .sql()
            .query_row("SELECT predict_count FROM daily_visits WHERE client_id = 'guest_quota'", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        35
    );
    let blocked = guest.post("/predict", prediction_board("Omen"));
    assert_eq!(blocked.status, 403);
    assert_eq!(blocked.json()["detail"], "predict_quota_exhausted");
    assert_eq!(blocked.json()["scope"], "day");
    assert_eq!(blocked.json()["sign_in"], true);
    assert_eq!(guest.post("/practice/predict", prediction_board("Florentino")).status, 200);
    assert_eq!(guest.post("/predict", json!({})).status, 200);
}

#[test]
fn test_guest_predict_ip_guard() {
    let sb = predict_quota_sandbox();
    // Distinct IPv6 privacy addresses share the same /64. The prediction answer itself is cached.
    for n in 0..269 {
        let mut client = sb
            .app
            .client()
            .header("X-Client-Id", &format!("guest_ip_{n}"))
            .header("CF-Connecting-IP", "2001:db8:1:2::a");
        assert_eq!(client.post("/predict", prediction_board("Florentino")).status, 200);
    }
    let mut first =
        sb.app.client().header("X-Client-Id", "guest_ip_last1").header("CF-Connecting-IP", "2001:db8:1:2::b");
    let mut second =
        sb.app.client().header("X-Client-Id", "guest_ip_last2").header("CF-Connecting-IP", "2001:db8:1:2::c");
    let mut statuses = std::thread::scope(|scope| {
        let request = scope.spawn(|| first.post("/predict", prediction_board("Omen")).status);
        let other = second.post("/practice/predict", prediction_board("Omen")).status;
        [request.join().unwrap(), other]
    });
    statuses.sort();
    assert_eq!(statuses, [200, 403]);
    let blocked = sb
        .app
        .client()
        .header("CF-Connecting-IP", "2001:db8:1:2::d")
        .post("/practice/predict", prediction_board("Omen"));
    assert_eq!(blocked.status, 403);
    assert_eq!(blocked.json()["limit"], 270);
    assert_eq!(blocked.json()["used"], 270);
    assert_eq!(
        sb.app
            .client()
            .header("X-Client-Id", "guest_ip_0")
            .header("CF-Connecting-IP", "2001:db8:1:2::e")
            .post("/predict", prediction_board("Florentino"))
            .status,
        200
    );
    assert_eq!(
        sb.app
            .client()
            .header("CF-Connecting-IP", "2001:db8:1:3::1")
            .post("/predict", prediction_board("Florentino"))
            .status,
        200
    );
}

#[test]
fn test_guest_without_valid_client_id_shares_36_call_prefix_quota() {
    let sb = predict_quota_sandbox();
    let mut guest = sb.app.client().header("CF-Connecting-IP", "2001:db8:2:3::a");
    let mut invalid = sb.app.client().header("X-Client-Id", "bad!").header("CF-Connecting-IP", "2001:db8:2:3::b");
    for n in 1..=18 {
        let mut board = prediction_board("Florentino");
        board["top_k"] = json!(n);
        assert_eq!(guest.post("/predict", board.clone()).json()["quota"]["used"], 2 * n - 1);
        assert_eq!(invalid.post("/practice/predict", board).json()["quota"]["used"], 2 * n);
    }
    let blocked = invalid.post("/predict", prediction_board("Omen"));
    assert_eq!(blocked.status, 403);
    assert_eq!(blocked.json()["limit"], 36);
    assert_eq!(blocked.json()["used"], 36);
    let allowed = sb
        .app
        .client()
        .header("CF-Connecting-IP", "2001:db8:2:3::c")
        .header("X-Client-Id", "real_browser")
        .post("/predict", prediction_board("Omen"));
    assert_eq!(allowed.status, 200);
    assert_eq!(allowed.json()["quota"]["used"], 1);
    assert_eq!(sb.app.sql().query_row("SELECT COUNT(*) FROM daily_visits", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
}

#[test]
fn test_excluded_predict_activity_charges_quota_without_reporting_stats() {
    let sb = Sandbox::with_clock(
        |c| {
            c.admin_usernames = vec!["quota_owner".into()];
            c.test_usernames = vec!["quota_demo".into()];
        },
        std::sync::Arc::new(rov_db::TestClock::new(1797915600.0)),
    );
    let owner = new_user(&sb.app, "quota_owner", None);
    let demo = new_user(&sb.app, "quota_demo", None);
    sb.app.db().record_daily_visit("owner_browser", Some(owner), None, None).unwrap();
    let mut guest = sb.app.client().header("X-Client-Id", "owner_browser");
    let board = prediction_board("Florentino");
    let answer = guest.post("/predict", board.clone());
    assert_eq!(answer.json()["quota"]["used"], 1);
    assert_eq!(guest.post("/practice/predict", board.clone()).json()["quota"]["used"], 2);
    let mut demo_client = sb.app.signed_in(demo);
    assert_eq!(demo_client.post("/predict", board.clone()).json()["quota"]["used"], 1);
    let mut member_on_owner_device = sb.client().header("X-Client-Id", "owner_browser");
    assert_eq!(member_on_owner_device.post("/predict", board).json()["quota"]["used"], 1);
    let db = sb.app.sql();
    assert_eq!(
        db.query_row("SELECT predict_count FROM daily_visits WHERE client_id = 'owner_browser'", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(db.query_row("SELECT COUNT(*) FROM site_events_daily", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    assert_eq!(
        db.query_row("SELECT COALESCE(SUM(predict_count), 0) FROM user_usage_daily", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn test_predict_quota_concurrent_requests_only_charge_one() {
    let sb = predict_quota_sandbox();
    let (today, _) = rov_db::predict_daily_window(sb.app.db().now());
    sb.app
        .sql()
        .execute(
            "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, last_seen_at) VALUES (?, ?, 179, 0)",
            rusqlite::params![sb.user, today],
        )
        .unwrap();
    let mut first = sb.client();
    let mut second = sb.client();
    let mut statuses = std::thread::scope(|scope| {
        let request = scope.spawn(|| first.post("/predict", prediction_board("Florentino")).status);
        let other = second.post("/predict", prediction_board("Omen")).status;
        [request.join().unwrap(), other]
    });
    statuses.sort();
    assert_eq!(statuses, [200, 403]);
    assert_eq!(sb.app.db().predict_quota(Some(sb.user), None, false).unwrap().used, 180);
}
