//! Regression tests for request validation, stale writes, Ranked Assistant gating, telemetry and sign-in (the
//! database-only rules are in bugfix_db.rs). Rules that need a settable
//! clock or a small user cap live in rov-db/tests/billing_rules.rs; duel stasis, matchup runes and wall edges in
//! rov-core/tests/combat_rules.rs.

use std::sync::LazyLock;

use serde_json::{Value, json};

use crate::common::{Client, Resp, TestApp, fresh_ip, with_query};

pub const ORIGIN: (&str, &str) = ("Origin", "http://localhost:8000");
const MAX_EPOCH_MS: i64 = 32_503_680_000_000;
const FREE_RANK_HIDE_ALLOWANCE: usize = 2;
const FREE_RANKED_POOL_LANE_LIMIT: usize = 5;
const RANKED_POOL_LANE_LIMIT: usize = 10;
const ADMINS: [&str; 2] = ["ranked_admin", "owner_admin"];

/// One app with billing on and two admin accounts (the Python module-scoped `backend`).
static BACKEND: LazyLock<TestApp> = LazyLock::new(|| {
    TestApp::with(|c| {
        c.admin_usernames = ADMINS.iter().map(|s| s.to_string()).collect();
        c.stripe_secret_key = "sk_test_fixture".into();
        c.stripe_webhook_secret = "whsec_fixture".into();
    })
});

pub fn create_user(app: &TestApp, name: &str) -> i64 {
    app.call("register_user", json!({"username": name, "password": "secret1234"}))["id"].as_i64().unwrap()
}

pub fn pay(app: &TestApp, user_id: i64, tier: &str, days: i64) {
    let order = app.call(
        "reserve_billing_order",
        json!({"user_id": user_id, "tier": tier, "days": days, "amount": 5900, "origin": "http://localhost:3000"}),
    );
    let id = order["id"].as_str().unwrap();
    app.call(
        "settle_billing_order",
        json!({"order_id": id, "session_id": format!("cs_{id}"), "amount": 5900, "payment_id": format!("pi_{id}")}),
    );
}

/// A client signed in as a new account (with a paid pass of `tier`), from its own address.
fn signed_in<'a>(app: &'a TestApp, name: &str, tier: Option<&str>) -> (Client<'a>, i64) {
    let user_id = create_user(app, name);
    if let Some(tier) = tier {
        pay(app, user_id, tier, 30);
    }
    (app.signed_in(user_id).with_fresh_ip(), user_id)
}

/// Sends JSON text as is, NaN and Infinity included.
fn raw(client: &mut Client, method: &str, path: &str, body: &str) -> Resp {
    client.send(method, path, Some(body.as_bytes().to_vec()), &[("Content-Type", "application/json"), ORIGIN])
}

fn send(client: &mut Client, method: &str, path: &str, body: Value) -> Resp {
    client.send_json(method, path, &body, &[ORIGIN])
}

// --- Request validation ---

#[test]
fn test_sync_schemas_reject_updated_at_above_max_epoch_ms() {
    let (mut client, _) = signed_in(&BACKEND, "epoch_bounds", Some("pro"));
    let huge = i64::MAX;
    for (method, path, body) in [
        ("PUT", "/draft/session", json!({"updatedAt": huge})),
        ("PUT", "/combat/builds", json!({"updatedAt": huge})),
        ("PUT", "/draft/practice-history", json!({"updatedAt": huge})),
        ("PUT", "/draft/practice-history", json!({"clearedAt": huge})),
        ("PUT", "/draft/ranked-pool", json!({"updated_at": huge})),
    ] {
        assert_eq!(send(&mut client, method, path, body.clone()).status, 422, "{path} {body}");
    }
    assert_eq!(send(&mut client, "PUT", "/draft/session", json!({"updatedAt": MAX_EPOCH_MS})).status, 200);
}

#[test]
fn test_a_fast_device_clock_cannot_block_later_saves_from_other_devices() {
    let (mut fast, uid) = signed_in(&BACKEND, "fast_clock_owner", None);
    let mut correct = BACKEND.signed_in(uid).with_fresh_ip();
    let year_2030: i64 = 1_893_456_000_000;
    let now_ms = || chrono::Utc::now().timestamp_millis();

    // Draft session: the fast phone saves first, then a device with a correct clock saves over it.
    let put = send(&mut fast, "PUT", "/draft/session", json!({"blueBans": ["Toro"], "updatedAt": year_2030}));
    assert_eq!(put.status, 200);
    let version = put.json()["updatedAt"].as_i64().unwrap();
    assert!(version <= now_ms() + rov_db::MAX_CLOCK_SKEW_MS, "{version}");
    let later = json!({"blueBans": ["Zip"], "baseUpdatedAt": version, "updatedAt": now_ms().max(version)});
    assert_eq!(send(&mut correct, "PUT", "/draft/session", later).status, 200);
    assert_eq!(correct.get("/draft/session").json()["blueBans"], json!(["Zip"]));

    // Practice history: a clearedAt in 2030 must not hide games recorded now.
    let entry = |id: &str| {
        json!({
            "id": id, "signature": format!("sig-{id}"), "recordedAt": chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
            "gameNumber": 1, "gameCount": 1, "startingSide": "blue", "playerSide": "blue",
            "bluePicks": ["Valhein", "Krixi", "Thane", "Fennik", "Alice"],
            "redPicks": ["Violet", "Tulen", "Lumburr", "Nakroth", "Zephys"],
        })
    };
    let cleared = send(
        &mut fast,
        "PUT",
        "/draft/practice-history",
        json!({"entries": [], "clearedAt": year_2030, "updatedAt": year_2030}),
    );
    assert_eq!(cleared.status, 200);
    std::thread::sleep(std::time::Duration::from_millis(1100)); // the next game is recorded after the clear
    let saved = send(
        &mut correct,
        "PUT",
        "/draft/practice-history",
        json!({"entries": [entry("after-clear")], "updatedAt": now_ms()}),
    );
    assert_eq!(saved.status, 200);
    let ids: Vec<Value> = saved.json()["entries"].as_array().unwrap().iter().map(|e| e["id"].clone()).collect();
    assert_eq!(ids, [json!("after-clear")]);
}

#[test]
fn test_combat_and_billing_input_bounds_reject_nan_and_oversized() {
    let (mut client, _) = signed_in(&BACKEND, "input_bounds", Some("pro"));
    for build in [
        r#"{"hero": "Yena", "skill_charges": {"Skill 3": NaN}}"#,
        r#"{"hero": "Yena", "arcana": {"Onslaught": -1}}"#,
        r#"{"hero": "Yena", "skill_levels": {"Skill 1": 11}}"#,
        r#"{"hero": "Yena", "skill_hits": {"Skill 1": 0}}"#,
    ] {
        assert_eq!(
            raw(&mut client, "POST", "/combat/stats", &format!(r#"{{"build": {build}}}"#)).status,
            422,
            "{build}"
        );
    }
    let pool = json!({"scope": "personal", "team_name": "Team", "lanes": {"Mid": ["x".repeat(65)]}});
    assert_eq!(send(&mut client, "PUT", "/billing/hero-pools", pool).status, 422);
    assert_eq!(send(&mut client, "POST", "/billing/promo/claim", json!({"expected_username": "a"})).status, 422);
    assert_eq!(raw(&mut client, "POST", "/combat/stats", r#"{"build": {"hero": "Yena"}}"#).status, 200);
}

#[test]
fn test_combat_scenario_and_restore_bounds() {
    let (mut client, _) = signed_in(&BACKEND, "scenario_bounds", Some("pro"));
    let duel = r#""a": {"hero": "Yena"}, "b": {"hero": "Toro"}"#;
    for scenario in
        [r#"{"walls": [{"x_min": NaN, "y_min": 0.0, "x_max": 1.0, "y_max": 1.0}]}"#, r#"{"pos_a": [Infinity, 0.0]}"#]
    {
        let body = format!(r#"{{{duel}, "scenario": {scenario}}}"#);
        assert_eq!(raw(&mut client, "POST", "/combat/duel", &body).status, 422, "{scenario}");
    }
    let restore = r#"{"scope": "personal", "ids": [9223372036854775808]}"#;
    assert_eq!(raw(&mut client, "PUT", "/draft/session/trash", restore).status, 422);
}

#[test]
fn test_draft_session_retains_explicit_undo_lane_overrides() {
    let (mut client, _) = signed_in(&BACKEND, "undo_lanes", None);
    let history = json!([
        {"stepIndex": 5, "bluePicks": ["Violet"]},
        {"stepIndex": 5, "bluePicks": ["Violet"], "pickLanes": {}},
        {"stepIndex": 5, "bluePicks": ["Violet"], "pickLanes": {"Violet": "Mid"}},
    ]);
    assert_eq!(send(&mut client, "PUT", "/draft/session", json!({"history": history, "updatedAt": 1})).status, 200);
    let restored = client.get("/draft/session").json()["history"].clone();
    let lanes: Vec<Value> =
        restored.as_array().unwrap().iter().map(|e| e.get("pickLanes").cloned().unwrap_or(Value::Null)).collect();
    assert_eq!(lanes, [Value::Null, json!({}), json!({"Violet": "Mid"})]);
}

#[test]
fn test_validation_error_with_a_broken_character_is_a_422() {
    let mut client = BACKEND.client().with_fresh_ip();
    let body = br#"{"mode": "pick", "side": "\ud800", "phase": 1}"#.to_vec();
    let response = client.send("POST", "/predict", Some(body), &[("Content-Type", "application/json")]);
    // Python failed while printing the lone surrogate back (a 500); here the body is not valid JSON text at all.
    assert_eq!(response.status, 422);
    assert!(response.json()["detail"].is_array());
}

#[test]
fn test_deeply_nested_body_is_a_400_and_the_server_stays_up() {
    let mut client = BACKEND.client().with_fresh_ip();
    let headers = [("Content-Type", "application/json")];
    // Once overflowed the worker's stack and killed the process; FastAPI answered 400 here.
    let response = client.send("POST", "/predict", Some(vec![b'['; 200_000]), &headers);
    assert_eq!(response.status, 400);
    assert_eq!(response.json(), json!({"detail": "There was an error parsing the body"}));
    assert_eq!(client.send("POST", "/predict", Some(vec![b'['; 50]), &headers).status, 422);
    assert_eq!(client.get("/health").status, 200);
}

#[test]
fn test_over_64bit_ids_return_422_not_500_on_sqlite_endpoints() {
    let (mut client, _) = signed_in(&BACKEND, "owner_admin", Some("duo")); // an admin, so the inbox route is reached
    let too_big = "9223372036854775808";
    for (method, path) in [
        ("DELETE", format!("/billing/team/history/{too_big}")),
        ("POST", format!("/billing/team/remove/{too_big}")),
        ("DELETE", format!("/billing/hero-pools/{too_big}")),
        ("DELETE", format!("/admin/inbox/messages/{too_big}")),
    ] {
        assert_eq!(client.send(method, &path, None, &[ORIGIN]).status, 422, "{path}");
    }
    let pool = format!(r#"{{"scope": "personal", "team_name": "Main", "lanes": {{}}, "pool_id": {too_big}}}"#);
    assert_eq!(raw(&mut client, "PUT", "/billing/hero-pools", &pool).status, 422);
    let game = format!(r#"{{"owner_id": {too_big}, "tier": "duo", "source_id": "g1"}}"#);
    assert_eq!(raw(&mut client, "POST", "/billing/team/history", &game).status, 422);
}

// --- Saved state over HTTP ---

#[test]
fn test_tier_list_sync_optimistic_lock_clock_skew_and_no_store() {
    let (mut client, uid) = signed_in(&BACKEND, "tier_subscriber", Some("pro"));
    let row = json!({"id": "s", "label": "S", "color": "gold", "heroes": ["Zanis"]});
    let v1 = json!({
        "lists": [{"id": "tl-1", "title": "V1", "subtitle": "", "rows": [row], "updatedAt": 5000}],
        "activeId": "tl-1",
        "updatedAt": 5000,
    });
    let saved = BACKEND.call("save_user_tier_lists", json!({"user_id": uid, "payload": v1, "updated_at": 5000}));
    assert_eq!(saved["updatedAt"], json!(5000));
    // A save without base_updated_at over an existing row fails closed.
    let conflict = BACKEND
        .try_call(
            "save_user_tier_lists",
            json!({"user_id": uid, "payload": v1, "updated_at": 6000, "base_updated_at": null}),
        )
        .unwrap_err();
    assert_eq!(conflict["error"], "DraftStateConflict");
    // A lagging client clock still saves, and the stored stamp keeps increasing.
    let mut lagging = v1.clone();
    lagging["updatedAt"] = json!(4000);
    let v2 = BACKEND.call(
        "save_user_tier_lists",
        json!({"user_id": uid, "payload": lagging, "updated_at": 4000, "base_updated_at": 5000}),
    );
    assert!(v2["updatedAt"].as_i64().unwrap() > 5000);
    assert_eq!(BACKEND.call("get_user_tier_lists", json!({"user_id": uid}))["updatedAt"], v2["updatedAt"]);
    let res = client.get("/tier-lists");
    assert_eq!(res.status, 200);
    assert!(res.header("cache-control").unwrap_or_default().contains("no-store"));
}

fn save_draft(client: &mut Client, hero: &str, updated_at: i64, extra: Value) -> Resp {
    let mut body = json!({"blueBans": [hero], "updatedAt": updated_at});
    for (k, v) in extra.as_object().unwrap() {
        body[k] = v.clone();
    }
    send(client, "PUT", "/draft/session", body)
}

#[test]
fn test_stale_draft_session_write_is_refused_and_returns_the_stored_version() {
    let (mut c, _) = signed_in(&BACKEND, "two_devices", None);
    assert_eq!(save_draft(&mut c, "Keera", 1000, json!({"baseUpdatedAt": 0})).status, 200);
    assert_eq!(save_draft(&mut c, "Aoi", 2000, json!({"baseUpdatedAt": 1000})).status, 200);
    let stale = save_draft(&mut c, "Yena", 3000, json!({"baseUpdatedAt": 1000}));
    assert_eq!(stale.status, 409);
    let detail = stale.json()["detail"].clone();
    assert_eq!(detail["code"], "stale_draft_session");
    assert_eq!((&detail["current"]["blueBans"], &detail["current"]["updatedAt"]), (&json!(["Aoi"]), &json!(2000)));
    assert_eq!(c.get("/draft/session").json()["blueBans"], json!(["Aoi"]));
    assert_eq!(save_draft(&mut c, "Yena", 3000, json!({"baseUpdatedAt": 2000})).status, 200);
    // Bundles from before this field keep last-write-wins, and the field itself is never stored.
    assert_eq!(save_draft(&mut c, "Tulen", 4000, json!({})).status, 200);
    let stored = c.get("/draft/session").json();
    assert_eq!(stored["blueBans"], json!(["Tulen"]));
    assert!(stored.get("baseUpdatedAt").is_none());

    // Quick picks drop the reply of the save before: the browser's own save is not a conflict.
    let cases = [
        ("Aoi", 5000, json!({"baseUpdatedAt": 4000, "sentVersions": [5000]}), 200),
        ("Yena", 6000, json!({"baseUpdatedAt": 4000, "sentVersions": [5000, 6000]}), 200),
        // That older save arriving late, a save from another device, and a cleared board still are.
        ("Aoi", 5000, json!({"baseUpdatedAt": 4000, "sentVersions": [5000]}), 409),
        ("Keera", 6500, json!({"baseUpdatedAt": 6000, "sentVersions": [6500]}), 200),
        ("Tulen", 7000, json!({"baseUpdatedAt": 4000, "sentVersions": [5000, 6000, 7000]}), 409),
    ];
    for (hero, at, extra, want) in cases {
        assert_eq!(save_draft(&mut c, hero, at, extra).status, want, "{hero} {at}");
    }
    let deleted = c.send("DELETE", "/draft/session", None, &[ORIGIN]).status;
    assert!((200..300).contains(&deleted));
    assert_eq!(save_draft(&mut c, "Tulen", 8000, json!({"baseUpdatedAt": 6500, "sentVersions": [8000]})).status, 409);
    let stored = c.get("/draft/session").json();
    assert_eq!(stored["blueBans"], json!([]));
    assert!(stored.get("sentVersions").is_none());
    let many: Vec<i64> = (0..21).collect();
    assert_eq!(save_draft(&mut c, "Tulen", 9000, json!({"sentVersions": many})).status, 422);
}

#[test]
fn test_quick_draft_saves_from_a_fast_clock_recognize_their_own_versions() {
    let (mut c, uid) = signed_in(&BACKEND, "fast_clock_quick", None);
    let base = 1000;
    let fast = chrono::Utc::now().timestamp_millis() + 86_400_000;
    assert_eq!(save_draft(&mut c, "Keera", base, json!({"baseUpdatedAt": 0})).status, 200);
    let first = save_draft(&mut c, "Aoi", fast, json!({"baseUpdatedAt": base, "sentVersions": [fast]}));
    assert_eq!(first.status, 200);
    let stored = first.json()["updatedAt"].as_i64().unwrap();
    assert!(stored < fast);
    // The first response may be aborted after the server commits, so this request knows only its original version.
    let second = save_draft(&mut c, "Yena", fast + 1, json!({"baseUpdatedAt": base, "sentVersions": [fast, fast + 1]}));
    assert_eq!(second.status, 200, "{}", second.text());
    assert_eq!(second.json()["blueBans"], json!(["Yena"]));
    let version = second.json()["updatedAt"].as_i64().unwrap();
    assert!(version > stored && version < fast);
    let late = save_draft(&mut c, "Aoi", fast, json!({"baseUpdatedAt": base, "sentVersions": [fast]}));
    assert_eq!(late.status, 409);
    // A genuine save from another device still invalidates the fast device's unacknowledged versions.
    let mut other = BACKEND.signed_in(uid).with_fresh_ip();
    assert_eq!(save_draft(&mut other, "Toro", version + 1, json!({"baseUpdatedAt": version})).status, 200);
    let conflict = save_draft(
        &mut c,
        "Tulen",
        fast + 2,
        json!({"baseUpdatedAt": base, "sentVersions": [fast, fast + 1, fast + 2]}),
    );
    assert_eq!(conflict.status, 409);
    assert_eq!(other.get("/draft/session").json()["blueBans"], json!(["Toro"]));
}

// --- Ranked Assistant gating ---

fn ranked_payload() -> Value {
    json!({
        "position": "Mid",
        "enemy_picks": ["Bonnie"],
        "enemy_pick_lanes": {"Bonnie": "Mid"},
        "ally_picks": [],
        "excluded_heroes": [],
        "pool_heroes": [],
        "pool_mode": "boost",
        "top_k": 5,
    })
}

fn patched(patch: Value) -> Value {
    let mut body = ranked_payload();
    for (k, v) in patch.as_object().unwrap() {
        body[k] = v.clone();
    }
    body
}

fn is_locked(rec: &Value) -> bool {
    rec["hero_name"].as_str().unwrap().starts_with("__PRO_LOCKED_")
}

fn names(recs: &[Value]) -> Vec<String> {
    recs.iter().filter(|r| !is_locked(r)).map(|r| r["hero_name"].as_str().unwrap().to_string()).collect()
}

/// The free and admin accounts the ranked tests share (the module-scoped `ranked` fixture).
static RANKED: LazyLock<(i64, i64)> =
    LazyLock::new(|| (create_user(&BACKEND, "ranked_free_user"), create_user(&BACKEND, "ranked_admin")));

fn free_client() -> Client<'static> {
    BACKEND.signed_in(RANKED.0).with_fresh_ip()
}

fn admin_client() -> Client<'static> {
    BACKEND.signed_in(RANKED.1).with_fresh_ip()
}

/// Recommendations for a body, from a fresh address each time.
fn ranked_recs(client: &mut Client, body: Value) -> Vec<Value> {
    let (k, ip) = fresh_ip();
    let response = client.send_json("POST", "/predict/ranked", &body, &[(k, &ip)]);
    assert_eq!(response.status, 200, "{}", response.text());
    response.json()["recommendations"].as_array().unwrap().clone()
}

/// The ungated ranking an admin sees.
fn ranking(patch: Value) -> Vec<Value> {
    ranked_recs(&mut admin_client(), patched(patch))
}

#[test]
fn test_ranked_free_tier_hides_promote_only_within_allowance() {
    let mut free = free_client();
    let full = names(&ranking(json!({})));
    let base = ranked_recs(&mut free, ranked_payload());
    let top: Vec<&str> = base[..3].iter().map(|r| r["hero_name"].as_str().unwrap()).collect();
    assert_eq!(top, full[..3]);
    assert!(base[3..].iter().all(is_locked));
    let mut visible = |hidden: &[String]| names(&ranked_recs(&mut free, patched(json!({"excluded_heroes": hidden}))));
    // Hides within the allowance promote the next picks, so free users still see 3.
    for hidden in [&full[..1], &full[..FREE_RANK_HIDE_ALLOWANCE]] {
        let want: Vec<String> = names(&ranking(json!({"excluded_heroes": hidden})))[..3].to_vec();
        assert_eq!(visible(hidden), want);
    }
    // Further hides never reveal anything beyond the allowance window (the picks shown after two hides).
    let allowed_top3: std::collections::BTreeSet<String> =
        names(&ranking(json!({"excluded_heroes": &full[..2]})))[..3].iter().cloned().collect();
    for hidden in [&full[..3], &full[..5]] {
        let got: std::collections::BTreeSet<String> = visible(hidden).into_iter().collect();
        let want = allowed_top3.iter().filter(|h| !hidden.contains(h)).cloned().collect();
        assert_eq!(got, want);
    }
}

#[test]
fn test_ranked_unlocks_everything_for_admins_and_when_billing_is_off() {
    let recs = ranked_recs(&mut admin_client(), ranked_payload());
    assert!(!recs.iter().any(is_locked));
    let billing_off = TestApp::new();
    let recs = ranked_recs(&mut billing_off.client(), ranked_payload());
    assert!(!recs.iter().any(is_locked));
}

#[test]
fn test_ranked_free_tier_comfort_pool_cannot_reveal_locked_picks() {
    // A free 'comfort pool' covering the whole lane must not surface the locked #4+ picks.
    let mut free = free_client();
    let full = names(&ranking(json!({"top_k": 12})));
    let heroes = BACKEND.client().get("/heroes").json()["heroes"].clone();
    let mut hero_names: Vec<String> = match &heroes {
        Value::Object(m) => m.keys().cloned().collect(),
        Value::Array(a) => a.iter().map(|h| h.as_str().unwrap().to_string()).collect(),
        other => panic!("{other}"),
    };
    hero_names.sort();
    let mut lane_pool: Vec<String> = Vec::new();
    for n in full[3..].iter().chain(&hero_names) {
        if !full[..3].contains(n) && !lane_pool.contains(n) {
            lane_pool.push(n.clone());
        }
    }
    lane_pool.truncate(60);
    for mode in ["only", "boost"] {
        let recs = ranked_recs(&mut free, patched(json!({"pool_heroes": lane_pool, "pool_mode": mode})));
        // Only the first FREE_RANKED_POOL_LANE_LIMIT pool heroes may influence a free answer.
        for hero in names(&recs) {
            let allowed = full[..3].contains(&hero) || lane_pool[..FREE_RANKED_POOL_LANE_LIMIT].contains(&hero);
            assert!(allowed, "{mode}: {hero}");
            assert!(!lane_pool[FREE_RANKED_POOL_LANE_LIMIT..].contains(&hero), "{mode}: {hero}");
        }
    }
}

#[test]
fn test_ranked_comfort_pool_free_uses_5_per_lane_and_pro_uses_10() {
    let mut free = free_client();
    let full = names(&ranking(json!({"top_k": 12})));
    let pool: Vec<String> = full[2..2 + RANKED_POOL_LANE_LIMIT].to_vec(); // 10 lane-fit heroes outside the free top 2
    let patch = json!({"pool_heroes": pool, "pool_mode": "only", "top_k": 12});
    let free_names = names(&ranked_recs(&mut free, patched(patch.clone())));
    let mut five = patch.clone();
    five["pool_heroes"] = json!(&pool[..FREE_RANKED_POOL_LANE_LIMIT]);
    assert_eq!(free_names, names(&ranking(five))[..3]);
    assert!(free_names.iter().all(|h| pool[..FREE_RANKED_POOL_LANE_LIMIT].contains(h)));
    let pro_names = names(&ranking(patch));
    assert!(pro_names.iter().any(|h| pool[FREE_RANKED_POOL_LANE_LIMIT..].contains(h))); // picks 6-10 count for Pro
}

#[test]
fn test_auth_me_reports_admin_as_paid_like_predict_ranked() {
    assert_eq!(free_client().get("/auth/me").json()["user"]["is_paid"], json!(false));
    assert_eq!(admin_client().get("/auth/me").json()["user"]["is_paid"], json!(true));
}

#[test]
fn test_ranked_matchups_do_not_depend_on_enemy_entry_order() {
    // The ranked cache ignores enemy order, so the focus opponent and matchup list must too.
    assert_eq!(
        ranking(json!({"enemy_picks": ["Valhein", "Bonnie"], "enemy_pick_lanes": {}})),
        ranking(json!({"enemy_picks": ["Bonnie", "Valhein"], "enemy_pick_lanes": {}}))
    );
}

#[test]
fn test_ranked_matchup_tips_resolve_enemy_name_aliases() {
    let canonical = ranking(json!({}));
    let aliased = ranking(json!({"enemy_picks": ["bonnie"], "enemy_pick_lanes": {"bonnie": "Mid"}}));
    let curve = |recs: &[Value]| -> Vec<Value> {
        recs.iter().map(|r| r.get("power_curve").cloned().unwrap_or(Value::Null)).collect()
    };
    assert!(curve(&canonical).iter().any(|c| !c.is_null()));
    assert_eq!(curve(&aliased), curve(&canonical));
}

#[test]
fn test_ranked_pool_rejects_stale_writes() {
    // An old tab (or old bundle without base_updated_at) must not overwrite a newer pool.
    let mut free = free_client();
    let first =
        free.put("/draft/ranked-pool", json!({"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi"]}}));
    assert_eq!(first.status, 200, "{}", first.text());
    let v1 = first.json()["updated_at"].as_i64().unwrap();
    let newer = free.put(
        "/draft/ranked-pool",
        json!({"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi", "Liliana"]}, "base_updated_at": v1}),
    );
    assert_eq!(newer.status, 200);
    let v2 = newer.json()["updated_at"].as_i64().unwrap();
    assert!(v2 > v1 && v1 > 1_000_000_000_000); // strictly increasing milliseconds
    for stale in [json!({"base_updated_at": v1}), json!({})] {
        let mut body = json!({"position": "Mid", "mode": "boost", "lanes": {"Mid": ["Krixi"]}});
        for (k, v) in stale.as_object().unwrap() {
            body[k] = v.clone();
        }
        let resp = free.put("/draft/ranked-pool", body);
        assert_eq!(resp.status, 409);
        let detail = resp.json()["detail"].clone();
        assert_eq!(detail["code"], "stale_ranked_pool");
        assert_eq!(
            (&detail["current"]["lanes"]["Mid"], &detail["current"]["updated_at"]),
            (&json!(["Krixi", "Liliana"]), &json!(v2))
        );
    }
    assert_eq!(free.get("/draft/ranked-pool").json()["lanes"]["Mid"], json!(["Krixi", "Liliana"]));
}

// --- Owner reports and telemetry over HTTP ---

#[test]
fn test_demo_account_is_left_out_of_owner_reports_without_admin_rights() {
    let app = TestApp::with(|c| c.admin_usernames = vec!["the_owner".into()]);
    let names = ["the_owner", "MiniDraft", "a_member"];
    let uid: Vec<i64> = names.iter().map(|n| create_user(&app, n)).collect();
    for (name, id) in names.iter().zip(&uid) {
        pay(&app, *id, "pro", 7);
        app.call("record_daily_visit", json!({"client_id": format!("{name}_browser"), "user_id": id}));
    }
    let stats = app.call("get_admin_stats", json!({"admin_usernames": ["the_owner"], "test_usernames": ["minidraft"]}));
    let billing = &stats["billing"];
    assert_eq!(stats["users"]["total"], json!(1));
    assert_eq!(stats["retention"]["today_dau"], json!(1));
    assert_eq!(
        (&billing["active_total"], &billing["active_paid_users"], &billing["total_paid_orders"]),
        (&json!(1), &json!(1), &json!(1))
    );
    // The owner's own pass and order stay listed and marked; the demo account's are not listed at all.
    assert_eq!((&billing["active_admin_passes"], &billing["admin_test_orders"]), (&json!(1), &json!(1)));
    for key in ["active_passes", "recent_orders"] {
        let rows: std::collections::BTreeMap<String, Value> = billing[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["username"].as_str().unwrap().to_lowercase(), r["is_admin"].clone()))
            .collect();
        let want: std::collections::BTreeMap<String, Value> =
            [("a_member".to_string(), json!(false)), ("the_owner".to_string(), json!(true))].into();
        assert_eq!(rows, want, "{key}");
    }
    let mut demo = app.signed_in(uid[1]);
    for path in ["/admin/stats", "/admin/users", "/admin/growth", "/admin/analytics", "/admin/feedback"] {
        assert_eq!(demo.get(path).status, 404, "{path}");
    }
    let body = app.signed_in(uid[0]).get("/admin/stats").json();
    assert_eq!((&body["users"]["total"], body["billing"]["active_passes"].as_array().unwrap().len()), (&json!(1), 2));
}

fn event_total(app: &TestApp, metric: &str) -> i64 {
    app.sql()
        .query_row("SELECT COALESCE(SUM(count), 0) FROM site_events_daily WHERE metric_key = ?", [metric], |r| r.get(0))
        .unwrap()
}

#[test]
fn test_telemetry_events_from_admins_and_their_browsers_are_dropped() {
    let app = TestApp::with(|c| c.admin_usernames = vec!["owner_admin".into()]);
    let owner = create_user(&app, "owner_admin");
    app.call("record_daily_visit", json!({"client_id": "owner-phone-01", "user_id": owner, "device_type": "mobile"}));
    let mut client = app.client();
    for cid in ["owner-phone-01", "guest-browser-01"] {
        let r = client.post("/telemetry/event", json!({"events": {"rank_game_started": 1}, "client_id": cid}));
        assert_eq!(r.status, 200);
    }
    assert_eq!(event_total(&app, "rank_game_started"), 1); // only the guest browser's event is counted
}

#[test]
fn test_demo_account_excluded_from_site_events_telemetry() {
    let app = TestApp::with(|c| c.admin_usernames = vec!["the_owner".into()]);
    let (demo_id, member_id) = (create_user(&app, "MiniDraft"), create_user(&app, "a_member"));
    app.call("record_daily_visit", json!({"client_id": "demo-browser", "user_id": demo_id}));
    // The demo account, a guest on a browser it signed in on, and a regular member.
    for (mut client, cid, count) in [
        (app.signed_in(demo_id), "other-browser", 1),
        (app.client(), "demo-browser", 2),
        (app.signed_in(member_id), "member-browser", 1),
    ] {
        let r = client.post("/telemetry/event", json!({"client_id": cid, "events": {"draft_started": count}}));
        assert_eq!(r.status, 200);
    }
    assert_eq!(event_total(&app, "draft_started"), 1);
}

#[test]
fn test_tier_page_telemetry_recorded_and_reported_in_admin_growth() {
    let app = TestApp::with(|c| c.admin_usernames = vec!["owner_admin".into()]);
    create_user(&app, "owner_admin");
    let res = app.client().send_json(
        "POST",
        "/telemetry/page",
        &json!({"client_id": "client_tier_1234", "page": "tier"}),
        &[ORIGIN],
    );
    assert_eq!(res.status, 200);
    assert_eq!(res.json()["recorded"], json!(true));
    let report = app.call("get_admin_growth_report", json!({}));
    let tier = report["pages_7d"]["pages"].as_array().unwrap().iter().find(|p| p["page"] == "tier").unwrap().clone();
    assert_eq!(tier["clients"], json!(1));
}

// --- Sign-in ---

#[test]
fn test_oauth_callback_rejects_non_ascii_state_and_cookie_without_a_server_error() {
    for provider in ["google", "discord"] {
        let app = TestApp::with(|c| {
            c.google_client_id = "fixture-client_id".into();
            c.google_client_secret = "fixture-client_secret".into();
            c.discord_client_id = "fixture-client_id".into();
            c.discord_client_secret = "fixture-client_secret".into();
        });
        let mut client = app.client();
        client.get(&format!("/auth/{provider}/login"));
        let signed = client.cookies["rov_oauth_state"].clone();
        for (cookie, state) in [(signed.as_str(), "é"), ("abc.é", "abc"), ("é.abc", "abc")] {
            let path = with_query(&format!("/auth/{provider}/callback"), &[("code", "x"), ("state", state)]);
            let cookie = format!("rov_oauth_state={cookie}");
            let response = app.client().send("GET", &path, None, &[("Cookie", &cookie)]);
            assert_eq!(response.status, 302, "{provider} {cookie}");
            assert!(response.header("location").unwrap().contains("invalid_state"), "{provider} {cookie}");
        }
    }
}

#[test]
fn test_heroes_precomputed_etag_and_304() {
    let app = TestApp::new();
    let first = app.client().get("/heroes");
    assert_eq!(first.status, 200);
    let etag = first.header("etag").expect("etag header").to_owned();
    assert!(etag.starts_with("W/\""), "{etag}");
    let cached = app.client().send("GET", "/heroes", None, &[("If-None-Match", &etag)]);
    assert_eq!(cached.status, 304);
    assert!(cached.body.is_empty());
}

#[test]
fn test_draft_session_removed_games_rejects_oversized_key() {
    let app = TestApp::new();
    let uid = create_user(&app, "long_key_user");
    let mut client = app.signed_in(uid);
    let long_key = "k".repeat(129);
    let r = client.put("/draft/session", json!({"updatedAt": 1, "removedGames": { long_key: "game" }}));
    assert_eq!(r.status, 422, "{}", r.text());
}

#[test]
fn test_replay_review_carries_no_store_header() {
    let app = TestApp::new();
    let r = app.client().post("/draft/replay-review", json!({}));
    assert_eq!(r.header("cache-control"), Some("no-store"));
}

#[test]
fn test_replay_review_validates_all_heroes_before_permit_and_returns_503_when_saturated() {
    let app = TestApp::with(|c| {
        c.free_promo_until = "off".into();
        c.stripe_secret_key = "sk_test_fixture".into();
    });
    let (mut client, _) = signed_in(&app, "replay_validator", Some("pro"));

    // Hold all replay-review permits so any call that tries to acquire a permit hits 503.
    let permits = crate::common::RT.block_on(async {
        let p1 = app.st.replay_review_permits.clone().acquire_owned().await.unwrap();
        let p2 = app.st.replay_review_permits.clone().acquire_owned().await.unwrap();
        (p1, p2)
    });

    // Unknown hero in the final pick slot must fail immediately with 422 BEFORE waiting for a permit.
    let bad_body = json!({
        "blue_bans": ["Toro", "Zip", "Rouie", "Helen"],
        "red_bans": ["Aya", "Dolia", "Krixi", "Tulen"],
        "blue_picks": ["Valhein", "Violet", "Thane", "Fennik", "Alice"],
        "red_picks": ["Lumburr", "Nakroth", "Zephys", "Yena", "DefinitelyNotAHero"],
        "league": "GLOBAL",
    });
    let started = std::time::Instant::now();
    let invalid = send(&mut client, "POST", "/draft/replay-review", bad_body);
    assert_eq!(invalid.status, 422, "{}", invalid.text());
    assert!(started.elapsed() < std::time::Duration::from_millis(1500), "should reject before 2s permit wait");

    // Valid hero names while both permits are held hit the 2s saturation timeout with 503.
    let valid_body = json!({
        "blue_bans": ["Toro", "Zip", "Rouie", "Helen"],
        "red_bans": ["Aya", "Dolia", "Krixi", "Tulen"],
        "blue_picks": ["Valhein", "Violet", "Thane", "Fennik", "Alice"],
        "red_picks": ["Lumburr", "Nakroth", "Zephys", "Yena", "Murad"],
        "league": "GLOBAL",
    });
    let busy = send(&mut client, "POST", "/draft/replay-review", valid_body);
    assert_eq!(busy.status, 503, "{}", busy.text());
    drop(permits);
}

#[test]
fn test_practice_start_and_draft_lanes_carry_no_store_header() {
    let app = TestApp::new();
    let r_practice = app.client().post("/practice/start", json!({"session_id": "s1"}));
    assert_eq!(r_practice.header("cache-control"), Some("no-store"));
    let r_lanes = app
        .client()
        .post("/draft/lanes", json!({"games": [{"blue_picks": ["Omen"], "red_picks": ["Qi"], "pick_lanes": {}}]}));
    assert_eq!(r_lanes.status, 200, "{}", r_lanes.text());
    assert_eq!(r_lanes.header("cache-control"), Some("no-store"));
}

#[test]
fn test_spa_index_cache_preserves_http_semantics_and_invalidates() {
    let dist_dir = std::env::temp_dir().join(format!("rov_spa_cache_test_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dist_dir);
    let dist_sub = dist_dir.join("src/frontend/dist");
    std::fs::create_dir_all(&dist_sub).unwrap();
    let index_path = dist_sub.join("index.html");
    std::fs::write(&index_path, "<!doctype html><title>v1</title>").unwrap();

    let app = TestApp::with(|c| {
        c.frontend_dist_override = Some(dist_sub.clone());
    });

    // GET /practice populates cache with ETag, Last-Modified, and Cache-Control: no-cache.
    let first = app.client().get("/practice");
    assert_eq!(first.status, 200);
    assert_eq!(first.text(), "<!doctype html><title>v1</title>");
    assert_eq!(first.header("cache-control"), Some("no-cache"));
    let etag = first.header("etag").unwrap().to_string();
    let last_modified = first.header("last-modified").unwrap().to_string();

    // Weak comma-separated If-None-Match hits 304 with no body and keeps Cache-Control.
    let not_mod = app.client().header("if-none-match", &format!("\"other\", W/{etag}")).get("/practice");
    assert_eq!(not_mod.status, 304);
    assert!(not_mod.body.is_empty());
    assert_eq!(not_mod.header("cache-control"), Some("no-cache"));

    // If-Modified-Since without If-None-Match also returns 304.
    let ims = app.client().header("if-modified-since", &last_modified).get("/practice");
    assert_eq!(ims.status, 304);

    // HEAD returns 200 with ETag and empty body; /room returns no-store + X-Robots-Tag.
    let head = app.client().send("HEAD", "/practice", None, &[]);
    assert_eq!(head.status, 200);
    assert!(head.body.is_empty());
    assert_eq!(head.header("etag"), Some(etag.as_str()));

    let room = app.client().get("/room");
    assert_eq!(room.status, 200);
    assert_eq!(room.header("cache-control"), Some("no-store"));
    assert_eq!(room.header("x-robots-tag"), Some("noindex, nofollow"));

    // Modifying index.html (different length) invalidates the cache immediately.
    std::fs::write(&index_path, "<!doctype html><title>version-2-updated</title>").unwrap();
    let updated = app.client().get("/practice");
    assert_eq!(updated.status, 200);
    assert_eq!(updated.text(), "<!doctype html><title>version-2-updated</title>");
    assert_ne!(updated.header("etag"), Some(etag.as_str()));

    // Removing index.html returns 404 instead of serving stale cached HTML.
    std::fs::remove_file(&index_path).unwrap();
    let missing = app.client().get("/practice");
    assert_eq!(missing.status, 404);

    let _ = std::fs::remove_dir_all(&dist_dir);
}

#[test]
fn test_non_object_json_bodies_are_rejected_with_422_and_do_not_mutate_state() {
    let app = TestApp::new();
    let user = app.db().register_user("inbox_arr_user", "secret123", None).unwrap();
    app.db().create_inbox_message(None, "direct", "Unread title", "Unread body", Some(user.id), None, None).unwrap();
    let mut client = app.signed_in(user.id);

    // Arrays, scalars, and null must be rejected as model_attributes_type (never coerced as positional struct fields).
    for bad_body in ["[]", "[[1]]", "null", "123", "\"hello\""] {
        let resp = raw(&mut client, "POST", "/inbox/read", bad_body);
        assert_eq!(resp.status, 422, "body {bad_body} unexpectedly returned {}: {}", resp.status, resp.text());
        assert_eq!(resp.json()["detail"][0]["type"], "model_attributes_type");
    }
    // Malformed non-object JSON must still report json_invalid.
    let malformed = raw(&mut client, "POST", "/inbox/read", "[bad");
    assert_eq!(malformed.status, 422);
    assert_eq!(malformed.json()["detail"][0]["type"], "json_invalid");

    // The unread message must remain untouched.
    let inbox = client.get("/inbox");
    assert_eq!(inbox.status, 200);
    assert_eq!(inbox.json()["unread_count"], 1);
}
