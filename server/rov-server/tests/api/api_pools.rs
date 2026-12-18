//! Hero pools in /predict, the sample scrim analytics, the production body limits, the draft session delete
//! stamp and predict telemetry (moved from the old tests/test_api.py).

use std::collections::BTreeSet;

use serde_json::{Value, json};

use crate::api_predict::{get, post, predict};
use crate::common::{TestApp, with_query};

fn name_set(data: &Value) -> BTreeSet<String> {
    data["recommendations"].as_array().unwrap().iter().map(|r| r["hero_name"].as_str().unwrap().to_string()).collect()
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|s| s.to_string()).collect()
}

/// JSON text as Python's `json.dumps` writes it (", " and ": " separators), so body sizes match the old test.
fn python_json(value: &Value) -> String {
    struct Spaced;
    impl serde_json::ser::Formatter for Spaced {
        fn begin_array_value<W: ?Sized + std::io::Write>(&mut self, w: &mut W, first: bool) -> std::io::Result<()> {
            if first { Ok(()) } else { w.write_all(b", ") }
        }
        fn begin_object_key<W: ?Sized + std::io::Write>(&mut self, w: &mut W, first: bool) -> std::io::Result<()> {
            if first { Ok(()) } else { w.write_all(b", ") }
        }
        fn begin_object_value<W: ?Sized + std::io::Write>(&mut self, w: &mut W) -> std::io::Result<()> {
            w.write_all(b": ")
        }
    }
    let mut out = Vec::new();
    serde::Serialize::serialize(value, &mut serde_json::Serializer::with_formatter(&mut out, Spaced)).unwrap();
    String::from_utf8(out).unwrap()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

#[test]
fn test_predict_hero_pool_boost_and_strict_filter() {
    let off_meta = ["Zanis", "Veera", "Butterfly"];
    // 1. Without a pool, the off-meta heroes are not in the top 10.
    let base = predict(json!({"mode": "pick", "side": "blue", "phase": 1, "top_k": 15}));
    let base_recs = base["recommendations"].as_array().unwrap();
    let top10: BTreeSet<String> =
        base_recs[..10].iter().map(|r| r["hero_name"].as_str().unwrap().to_string()).collect();
    assert!(top10.is_disjoint(&set(&off_meta)));
    // 2. pool_only false: the pool lifts them into the top 15 without moving the #1 meta pick.
    let boosted = predict(
        json!({"mode": "pick", "side": "blue", "phase": 1, "top_k": 15, "ally_pool": off_meta, "pool_only": false}),
    );
    assert!(set(&off_meta).is_subset(&name_set(&boosted)));
    assert_eq!(boosted["recommendations"][0]["hero_name"], base_recs[0]["hero_name"]);
    // 3. In ban mode, enemy_pool surfaces the off-meta signature picks to ban.
    let ban = predict(
        json!({"mode": "ban", "side": "blue", "phase": 1, "top_k": 15, "enemy_pool": off_meta, "pool_only": false}),
    );
    assert!(set(&off_meta).is_subset(&name_set(&ban)));
    // 4. pool_only true: only the available pool heroes, with a fallback once they are gone.
    let strict = predict(
        json!({"mode": "pick", "side": "blue", "phase": 1, "top_k": 10, "ally_pool": ["Zanis", "Veera"], "pool_only": true}),
    );
    assert_eq!(name_set(&strict), set(&["Zanis", "Veera"]));
    let exhausted = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1, "ally_bans": ["Zanis"], "enemy_bans": ["Veera"], "top_k": 5,
        "ally_pool": ["Zanis", "Veera"], "pool_only": true,
    }));
    assert_eq!(exhausted["recommendations"].as_array().unwrap().len(), 5);
}

#[test]
fn test_pool_never_recommends_filled_lanes_and_respects_pool_lanes() {
    let bru_lanes = json!({
        "DS_Lane": ["Bijan", "Bolt Baron", "Omen", "Charlotte"],
        "Jungle": ["Amily", "Sephera", "Max", "Paine"],
        "Mid": ["Aya", "Heino", "Mganga", "Natalya"],
        "Dragon_Lane": ["Moren", "Laville", "Slimz", "Celica"],
        "Roam": ["Roxie", "Omega", "Ormarr", "Helen"],
    });
    let bru_flat: Vec<Value> =
        bru_lanes.as_object().unwrap().values().flat_map(|v| v.as_array().unwrap().clone()).collect();
    let enemy = ["Hayate", "Thane", "Krixi", "Aoi", "Yena"];

    // 1. Only Roam is open and the pool has fewer than 5 Roam heroes: rank #5 is never padded with filled lanes.
    let d5 = predict(json!({
        "mode": "pick", "side": "blue", "phase": 2, "ally_picks": ["Omen", "Paine", "Heino", "Laville"],
        "enemy_picks": enemy, "top_k": 50, "ally_pool": bru_flat, "ally_pool_lanes": bru_lanes, "pool_only": true,
    }));
    assert_eq!(d5["missing_ally_lanes"], json!(["Roam (โรมมิ่ง)"]));
    assert_eq!(name_set(&d5), set(&["Roxie", "Omega", "Ormarr", "Helen"]));
    // 2. Every Roam pool hero is banned: fall back to open-lane Roam meta heroes, never filled DS or Mid.
    let exhausted = predict(json!({
        "mode": "pick", "side": "blue", "phase": 2, "ally_picks": ["Omen", "Paine", "Heino", "Laville"],
        "enemy_picks": enemy, "ally_bans": ["Roxie", "Omega"], "enemy_bans": ["Ormarr", "Helen"], "top_k": 10,
        "ally_pool": bru_flat, "ally_pool_lanes": bru_lanes, "pool_only": true,
    }));
    assert!(exhausted["recommendations"].as_array().unwrap().iter().all(|r| r["primary_lane"] == "Roam"));
    // 3. Custom pool lanes: Aya (Mid) picked with DS, ADL and Roam taken: Sephera (Jungle in the pool) still fits.
    let flex = predict(json!({
        "mode": "pick", "side": "blue", "phase": 2, "ally_picks": ["Omen", "Aya", "Laville", "Helen"],
        "enemy_picks": enemy, "top_k": 50, "ally_pool": bru_flat, "ally_pool_lanes": bru_lanes, "pool_only": true,
    }));
    assert_eq!(flex["missing_ally_lanes"], json!(["Jungle (ป่า)"]));
    assert_eq!(name_set(&flex), set(&["Amily", "Sephera", "Max", "Paine"]));
    // 4. pool_only false: a filled-lane pool hero (Veera Mid with Krixi picked) stays out of the top 5.
    let opt_a = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1, "ally_picks": ["Krixi", "Nakroth", "Hayate", "Florentino"],
        "enemy_picks": ["Omen", "Keera", "Iggy", "Violet", "Thane"], "top_k": 50,
        "ally_pool": ["Veera", "Iggy", "Raz", "Krizzix"], "pool_only": false,
    }));
    let top5: Vec<&str> =
        opt_a["recommendations"].as_array().unwrap()[..5].iter().map(|r| r["hero_name"].as_str().unwrap()).collect();
    assert!(!top5.contains(&"Veera") && !top5.contains(&"Iggy"));
    // 5. Rouie saved in the Roam pool with Krixi (Mid): both Mid and Roam count as covered.
    let rouie = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1, "ally_picks": ["Rouie", "Krixi"], "enemy_picks": ["Hayate", "Thane"],
        "top_k": 10, "ally_pool": ["Rouie", "Krixi", "Florentino", "Nakroth", "Elsu"],
        "ally_pool_lanes": {"Roam": ["Rouie"], "Mid": ["Krixi"], "DS_Lane": ["Florentino"], "Jungle": ["Nakroth"], "Dragon_Lane": ["Elsu"]},
        "pool_only": true,
    }));
    let missing: BTreeSet<String> =
        rouie["missing_ally_lanes"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert_eq!(missing, set(&["DS_Lane (ออฟเลน)", "Jungle (ป่า)", "Dragon_Lane (แครี่)"]));
    assert_eq!(name_set(&rouie), set(&["Florentino", "Nakroth", "Elsu"]));
    // 6. pool_mode 'off' gives exactly the pure meta answer, as if the pool fields were left out.
    let base_board = json!({"mode": "pick", "side": "blue", "phase": 1, "ally_picks": ["Rouie"], "enemy_picks": ["Hayate", "Thane"], "top_k": 10});
    let pure = predict(base_board.clone());
    let mut off = base_board;
    off["ally_pool"] = json!(bru_flat);
    off["ally_pool_lanes"] = bru_lanes;
    off["pool_mode"] = json!("off");
    let off = predict(off);
    assert_eq!(off["missing_ally_lanes"], pure["missing_ally_lanes"]);
    let pairs = |d: &Value| -> Vec<(Value, Value)> {
        d["recommendations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["hero_name"].clone(), r["probability_pct"].clone()))
            .collect()
    };
    assert_eq!(pairs(&off), pairs(&pure));
    // 7. pool_mode 'high' in ban mode: only the available enemy_pool heroes, with a fallback once they are gone.
    let pool = ["Toro", "Lorion", "Florentino"];
    let high = predict(
        json!({"mode": "ban", "side": "blue", "phase": 1, "top_k": 10, "enemy_pool": pool, "pool_mode": "high"}),
    );
    assert_eq!(name_set(&high), set(&pool));
    let high_exhausted = predict(json!({
        "mode": "ban", "side": "blue", "phase": 1, "ally_bans": ["Toro", "Lorion"], "enemy_bans": ["Florentino"],
        "top_k": 5, "enemy_pool": pool, "pool_mode": "high",
    }));
    assert_eq!(high_exhausted["recommendations"].as_array().unwrap().len(), 5);
}

#[test]
fn test_draft_session_delete_beats_future_client_clock() {
    let app = TestApp::new();
    let mut client = app.client();
    let reg = client.post("/auth/register", json!({"username": "skewuser", "password": "CorrectHorseBattery!99"}));
    assert_eq!(reg.status, 201);
    let future = now_ms() + 86_400_000;
    let put = client.put("/draft/session", json!({"stepIndex": 1, "blueBans": ["Toro"], "updatedAt": future}));
    assert_eq!(put.status, 200);
    assert_eq!(put.json()["blueBans"], json!(["Toro"]));
    // A clock a day ahead is not trusted: the server stores its own time as the version.
    let saved_at = put.json()["updatedAt"].as_i64().unwrap();
    assert!(saved_at < future && saved_at <= now_ms() + rov_db::MAX_CLOCK_SKEW_MS, "{saved_at}");
    let del = client.delete("/draft/session");
    assert_eq!(del.status, 200);
    let deleted_at = del.json()["updatedAt"].as_i64().unwrap();
    assert!(deleted_at > saved_at);
    let got = client.get("/draft/session");
    assert_eq!(got.status, 200);
    assert_eq!((&got.json()["blueBans"], &got.json()["updatedAt"]), (&json!([]), &json!(deleted_at)));
}

#[test]
fn test_ally_pool_lanes_inner_list_bounded() {
    let heroes: Vec<String> = (0..131).map(|i| format!("Hero{i}")).collect();
    let r = post("/predict", json!({"mode": "pick", "side": "blue", "phase": 1, "ally_pool_lanes": {"Mid": heroes}}));
    assert_eq!(r.status, 422);
}

#[test]
fn test_sample_scrim_analytics_aggregated_no_raw_leak() {
    let forbidden = ["bluePicks", "redPicks", "blueBans", "redBans", "pickLanes", "seriesGames"];
    let all = get("/analytics/sample");
    assert_eq!(all.status, 200);
    let d = all.json();
    assert_eq!(d["tournament"], json!({"id": "rpl-2026-winter", "name": "RPL 2026 Winter"}));
    let ids: Vec<&Value> = d["availableTournaments"].as_array().unwrap().iter().map(|t| &t["id"]).collect();
    assert_eq!(ids, [&json!("rpl-2026-winter"), &json!("rpl-2026-summer")]);
    assert_eq!((&d["totalGames"], &d["scopedGameCount"]), (&json!(307), &json!(307)));
    assert_eq!((&d["allStats"]["total"], &d["allStats"]["seriesCount"]), (&json!(307), &json!(76)));
    let teams: BTreeSet<String> =
        d["teamNames"].as_array().unwrap().iter().map(|t| t.as_str().unwrap().to_string()).collect();
    assert_eq!(d["teamNames"].as_array().unwrap().len(), 9);
    assert_eq!(teams, set(&["BAC", "BRU", "EA", "FS", "GJC", "HD", "KOG", "SLX", "TEN"]));
    assert!(d["stats"].is_null());
    assert_eq!(
        d["advanced"]["positionalPools"]
            .as_array()
            .map(Vec::len)
            .or_else(|| d["advanced"]["positionalPools"].as_object().map(|m| m.len())),
        Some(5)
    );
    let text = d.to_string();
    assert!(forbidden.iter().all(|f| !text.contains(f)));

    let team = get(&with_query("/analytics/sample", &[("team", "BRU"), ("date_preset", "last30")]));
    assert_eq!(team.status, 200);
    let t = team.json();
    assert_eq!(t["focusTeam"], "BRU");
    assert!(t["stats"]["total"].as_i64().unwrap() > 0);
    assert!(t["allStats"].is_null());
    assert_eq!(t["opponents"].as_array().unwrap().len(), 8);
    let text = t.to_string();
    assert!(forbidden.iter().all(|f| !text.contains(f)));

    for dataset in ["rpl-2026-summer", "sample-league-2026"] {
        let r = get(&with_query("/analytics/sample", &[("dataset", dataset), ("team", "FS")]));
        assert_eq!(r.status, 200);
        let s = r.json();
        assert_eq!(s["tournament"], json!({"id": "rpl-2026-summer", "name": "RPL 2026 Summer"}));
        assert_eq!((&s["totalGames"], &s["focusTeam"], &s["stats"]["total"]), (&json!(291), &json!("FS"), &json!(68)));
        assert!(!s.to_string().contains("VGD"));
    }
    for (k, v) in [("team", "NONEXISTENT"), ("date_preset", "custom"), ("dataset", "unknown")] {
        assert_eq!(get(&with_query("/analytics/sample", &[(k, v)])).status, 422, "{k}={v}");
    }
}

#[test]
fn test_production_body_limit_allows_large_draft_session_only() {
    let app = TestApp::with(|c| {
        c.env = "production".into();
        c.cors_origins = vec!["https://minidraft.app".into()];
        c.stripe_secret_key = "rk_live_fixture".into();
        c.stripe_webhook_secret = "whsec_local_test_fixture".into();
        c.stripe_live_enabled = true;
    });
    let origin = ("Origin", "https://minidraft.app");
    let json_headers = [origin, ("Content-Type", "application/json")];
    let mut client = app.client();
    let reg = client.send_json(
        "POST",
        "/auth/register",
        &json!({"username": "big_sync_u", "password": "secret-pass-big"}),
        &[origin],
    );
    assert_eq!(reg.status, 201);
    let uid = reg.json()["user"]["id"].as_i64().unwrap();
    let expires = now_ms() / 1000 + 86400;
    app.sql()
        .execute("INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, 'pro', ?)", (uid, expires))
        .unwrap();

    // More than 256 KB on an ordinary POST route (/feedback) is a 413.
    let feedback = json!({"message": "x".repeat(270 * 1024)}).to_string().into_bytes();
    assert_eq!(client.send("POST", "/feedback", Some(feedback), &json_headers).status, 413);

    // About 330 KB (above 256 KB, below 1 MB) of real games saves on PUT /draft/session.
    let games: Vec<Value> = (0..490)
        .map(|i| {
            json!({
                "id": format!("big-game-{i}"), "gameNumber": (i % 7) + 1, "timestamp": "2026-11-25 11:30",
                "seriesName": format!("Matchup Series #{i:03} vs Rival"), "blueTeamName": "TEAM A", "redTeamName": "TEAM B",
                "bluePicks": ["Violet", "Tulen", "Thane", "Aoi", "Omen"], "redPicks": ["Hayate", "Krixi", "Zip", "Keera", "Riktor"],
                "blueBans": ["Gildur", "Kaine", "Dolia", "Aya"], "redBans": ["Rouie", "Ybneth", "Bonnie", "Stuart"],
                "pickLanes": {"Omen": "DS_Lane", "Aoi": "Jungle", "Tulen": "Mid", "Violet": "Dragon_Lane", "Thane": "Roam",
                              "Riktor": "DS_Lane", "Keera": "Jungle", "Krixi": "Mid", "Hayate": "Dragon_Lane", "Zip": "Roam"},
                "winner": "A",
            })
        })
        .collect();
    let raw = python_json(&json!({"seriesGames": games, "updatedAt": 123456}));
    assert!(raw.len() > 256 * 1024, "{}", raw.len());
    assert_eq!(client.send("PUT", "/draft/session", Some(raw.into_bytes()), &json_headers).status, 200);
}

#[test]
fn test_predict_telemetry_skips_empty_board() {
    let app = TestApp::new();
    let mut client = app.client();
    assert_eq!(
        client.post("/auth/register", json!({"username": "active_drafter", "password": "secret-pass-123"})).status,
        201
    );
    let uid = client.get("/auth/me").json()["user"]["id"].as_i64().unwrap();
    let count = || -> i64 {
        app.sql()
            .query_row("SELECT COALESCE(SUM(predict_count), 0) FROM user_usage_daily WHERE user_id = ?", [uid], |r| {
                r.get(0)
            })
            .unwrap()
    };
    // An empty board (no bans, picks or global bans) adds no usage.
    assert_eq!(client.post("/predict", json!({"mode": "ban", "side": "blue", "phase": 1})).status, 200);
    assert_eq!(count(), 0);
    // Heroes carried over from previous games do not make the current board active.
    let global_only = json!({
        "mode": "ban", "side": "blue", "phase": 1,
        "global_bans": ["Florentino"], "blue_global_bans": ["Omen"], "red_global_bans": ["Toro"]
    });
    assert_eq!(client.post("/predict", global_only.clone()).status, 200);
    assert_eq!(client.post("/practice/predict", global_only).status, 200);
    assert_eq!(count(), 0);
    let practice_count: i64 = app
        .sql()
        .query_row(
            "SELECT COALESCE(SUM(practice_predict_count), 0) FROM user_usage_daily WHERE user_id = ?",
            [uid],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(practice_count, 0);
    // A board with at least one hero counts.
    assert_eq!(
        client.post("/predict", json!({"mode": "ban", "side": "red", "phase": 1, "enemy_bans": ["Florentino"]})).status,
        200
    );
    assert_eq!(count(), 1);
}

#[test]
fn test_predict_telemetry_deduplicates_by_actor_and_route() {
    let app = TestApp::new();
    let alice = app.register("predict_alice")["id"].as_i64().unwrap();
    let bob = app.register("predict_bob")["id"].as_i64().unwrap();
    let board = json!({"mode": "ban", "side": "red", "phase": 1, "enemy_bans": ["Florentino"]});
    let mut client = app.signed_in(alice).header("X-Client-Id", "device_alice");
    let mut other_device = app.signed_in(alice).header("X-Client-Id", "other_device");
    let mut other_user = app.signed_in(bob).header("X-Client-Id", "device_alice");
    let counts = |uid| -> (i64, i64) {
        app.sql()
            .query_row(
                "SELECT COALESCE(SUM(predict_count), 0), COALESCE(SUM(practice_predict_count), 0)
             FROM user_usage_daily WHERE user_id = ?",
                [uid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
    };

    let practice = client.post("/practice/predict", board.clone());
    assert_eq!(practice.status, 200);
    assert_eq!(counts(alice), (0, 1));
    assert_eq!(other_device.post("/practice/predict", board.clone()).status, 200);
    assert_eq!(counts(alice), (0, 1));

    let draft = client.post("/predict", board.clone());
    assert_eq!(draft.status, 200);
    assert_eq!(practice.json(), draft.json());
    assert_eq!(client.post("/predict", board.clone()).status, 200);
    // Omitted defaults, reordered fields, and a different device still describe the same request.
    assert_eq!(
        other_device.post("/predict", json!({"enemy_bans": ["Florentino"], "side": "red", "mode": "ban"})).status,
        200
    );
    assert_eq!(counts(alice), (1, 1));
    assert_eq!(other_user.post("/predict", board.clone()).status, 200);
    assert_eq!(counts(bob), (1, 0));

    let mut next = board.clone();
    next["enemy_bans"] = json!(["Omen"]);
    assert_eq!(client.post("/predict", next).status, 200);
    assert_eq!(counts(alice), (2, 1));

    let mut guest = app.client().header("X-Client-Id", "guest_device");
    for _ in 0..2 {
        assert_eq!(guest.post("/practice/predict", board.clone()).status, 200);
        assert_eq!(guest.post("/predict", board.clone()).status, 200);
    }
    let guest_count: i64 = app
        .sql()
        .query_row("SELECT predict_count FROM daily_visits WHERE client_id = 'guest_device'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(guest_count, 1);
    // Invalid and missing client IDs share the IP fallback actor.
    let mut invalid = app.client().header("X-Client-Id", "bad!");
    assert_eq!(invalid.post("/predict", board.clone()).status, 200);
    assert_eq!(app.client().post("/predict", board).status, 200);
    let event_count = |metric| -> i64 {
        app.sql()
            .query_row("SELECT COALESCE(SUM(count), 0) FROM site_events_daily WHERE metric_key = ?", [metric], |r| {
                r.get(0)
            })
            .unwrap()
    };
    assert_eq!(event_count("predict_member"), 3);
    assert_eq!(event_count("predict_guest"), 2);
    assert_eq!(event_count("predict_practice"), 2);
}
