//! Accounts and per-user state isolation, the removed model routes, production lockdown, and profile names with
//! their shared quota.

use std::collections::BTreeSet;

use serde_json::{Value, json};

use crate::common::{Client, Resp, TestApp, repo};

/// A production app as `ROV_ENV=production` configures it.
pub fn production_app() -> TestApp {
    TestApp::with(|c| {
        c.env = "production".into();
        c.cors_origins = vec!["https://minidraft.app".into(), "https://www.minidraft.app".into()];
    })
}

const ALPHA: (&str, &str) = ("X-Expected-User", "user_alpha");

fn put(client: &mut Client, path: &str, body: Value, headers: &[(&str, &str)]) -> Resp {
    client.send_json("PUT", path, &body, headers)
}

fn ids(v: &Value) -> Vec<String> {
    v["entries"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap().to_string()).collect()
}

#[test]
fn test_multi_user_auth_and_database_isolation() {
    let app = TestApp::new();
    let (mut a, mut b) = (app.client(), app.client());

    // Combat build sync needs a sign-in.
    assert_eq!(a.get("/auth/me").json()["authenticated"], json!(false));
    assert_eq!(a.get("/combat/builds").status, 401);

    let reg = a.post(
        "/auth/register",
        json!({"username": "User_Alpha", "password": "secret-pass-a", "display_name": "Alpha"}),
    );
    assert_eq!(reg.status, 201);
    assert_eq!(reg.json()["authenticated"], json!(true));
    assert_eq!(reg.json()["user"]["username"], "user_alpha");
    // A duplicate registration is blocked, case-insensitively.
    assert_eq!(b.post("/auth/register", json!({"username": "user_alpha", "password": "other-password"})).status, 409);
    assert_eq!(b.post("/auth/register", json!({"username": "user_beta", "password": "secret-pass-b"})).status, 201);

    // User A's own draft and combat builds.
    let draft = json!({"stepIndex": 2, "bluePicks": ["Hayate"], "updatedAt": 1_761_650_001_000_i64});
    assert_eq!(a.put("/draft/session", draft).status, 200);
    let builds =
        json!({"a": {"hero": "Valhein", "level": 12, "items": ["Claves Sancti"]}, "updatedAt": 1_761_650_002_000_i64});
    assert_eq!(a.put("/combat/builds", builds).status, 200);

    // User B sees a clean state.
    let bs = b.get("/draft/session").json();
    assert_eq!((&bs["stepIndex"], &bs["bluePicks"]), (&json!(0), &json!([])));
    assert!(b.get("/combat/builds").json()["a"].is_null());
    let bdraft = json!({"stepIndex": 4, "redPicks": ["Toro"], "updatedAt": 1_761_650_003_000_i64});
    assert_eq!(b.put("/draft/session", bdraft).status, 200);

    // Both stay apart.
    assert_eq!(a.get("/draft/session").json()["bluePicks"], json!(["Hayate"]));
    assert_eq!(a.get("/combat/builds").json()["a"]["hero"], "Valhein");
    let bs = b.get("/draft/session").json();
    assert_eq!((&bs["redPicks"], &bs["bluePicks"]), (&json!(["Toro"]), &json!([])));

    // Logout and login.
    assert_eq!(a.post("/auth/logout", json!({})).json()["authenticated"], json!(false));
    assert_eq!(a.get("/combat/builds").status, 401);
    // X-Expected-User guards against silent no-op saves after expiry and cross-tab account switches.
    assert_eq!(put(&mut a, "/draft/session", json!({"stepIndex": 1}), &[ALPHA]).status, 401);
    assert_eq!(put(&mut b, "/draft/session", json!({"stepIndex": 1}), &[ALPHA]).status, 409);
    assert_eq!(a.post("/auth/login", json!({"username": "user_alpha", "password": "wrong"})).status, 401);
    let login = a.post("/auth/login", json!({"username": "USER_ALPHA", "password": "secret-pass-a"}));
    assert_eq!(login.status, 200);
    assert_eq!(login.json()["authenticated"], json!(true));
    assert_eq!(a.get("/draft/session").json()["bluePicks"], json!(["Hayate"]));
    assert_eq!(a.get("/combat/builds").json()["a"]["level"], json!(12));

    // More than 20 series games are allowed, and DELETE writes a tombstone so offline copies cannot return.
    let many: Vec<Value> = (0..25)
        .map(|i| {
            json!({"id": format!("g-{i}"), "gameNumber": (i % 7) + 1, "timestamp": "12:00:00",
                   "seriesName": format!("S{}", i / 7), "blueTeamName": "BAC", "redTeamName": "TLN",
                   "blueSideTeam": "A", "blueBans": [], "redBans": [], "bluePicks": [], "redPicks": [],
                   "blueWinRate": 50.0})
        })
        .collect();
    let body = json!({"seriesGames": many, "updatedAt": 1_761_650_004_000_i64});
    assert_eq!(put(&mut a, "/draft/session", body, &[ALPHA]).status, 200);
    assert_eq!(a.get("/draft/session").json()["seriesGames"].as_array().unwrap().len(), 25);
    assert_eq!(a.send("DELETE", "/draft/session", None, &[ALPHA]).status, 200);
    let cleared = a.get("/draft/session").json();
    assert_eq!((&cleared["stepIndex"], &cleared["seriesGames"]), (&json!(0), &json!([])));
    let cleared_at = cleared["updatedAt"].as_i64().unwrap();
    assert!(cleared_at > 0);

    // Practice history syncs apart from the draft board, guarded by X-Expected-User.
    assert_eq!(
        b.get("/draft/practice-history").json(),
        json!({"entries": [], "updatedAt": 0, "deletedIds": [], "clearedAt": 0})
    );
    let p1 = json!({
        "id": "p-1",
        "signature": "sess1|G1|blue|Valhein,Hayate,Toro,Krixi,Zuka|Tel'Annas,Yorn,Thane,Tulen,Butterfly|Murad|Florentino",
        "recordedAt": "2026-11-21T13:00:00Z", "gameNumber": 1, "gameCount": 3, "startingSide": "blue",
        "playerSide": "blue", "bluePicks": ["Valhein", "Hayate", "Toro", "Krixi", "Zuka"],
        "redPicks": ["Tel'Annas", "Yorn", "Thane", "Tulen", "Butterfly"], "blueBans": ["Murad"],
        "redBans": ["Florentino"], "playerEstimate": 54.2,
    });
    let practice = |client: &mut Client, body: Value| put(client, "/draft/practice-history", body, &[ALPHA]);
    assert_eq!(practice(&mut a, json!({"entries": [p1], "updatedAt": 1_761_650_005_000_i64})).status, 200);
    // A second device saving a newer game without p-1 merges both instead of dropping p-1.
    let mut p2 = p1.clone();
    p2["id"] = json!("p-2");
    p2["signature"] =
        json!("sess2|G1|red|Tel'Annas,Yorn,Thane,Tulen,Butterfly|Valhein,Hayate,Toro,Krixi,Zuka|Florentino|Murad");
    p2["recordedAt"] = json!("2026-11-21T14:00:00Z");
    p2["playerSide"] = json!("red");
    let merged = practice(&mut a, json!({"entries": [p2], "updatedAt": 1_761_650_006_000_i64}));
    assert_eq!(merged.status, 200);
    let got: BTreeSet<String> = ids(&merged.json()).into_iter().collect();
    assert_eq!(got, BTreeSet::from(["p-1".to_string(), "p-2".to_string()]));
    // deletedIds removes p-1 on every device and keeps p-2.
    let del = practice(&mut a, json!({"entries": [p2], "updatedAt": 1_761_650_007_000_i64, "deletedIds": ["p-1"]}));
    assert_eq!(del.status, 200);
    assert_eq!(ids(&del.json()), ["p-2"]);
    // A stale stamp neither overwrites nor brings back deleted practice games.
    let stale = practice(&mut a, json!({"entries": [p1], "updatedAt": 1_761_650_004_000_i64}));
    assert_eq!(stale.status, 200);
    assert_eq!(ids(&stale.json()), ["p-2"]);
    let read = a.send("GET", "/draft/practice-history", None, &[ALPHA]);
    assert_eq!(read.status, 200);
    assert_eq!(ids(&read.json()), ["p-2"]);
    // A stale draft PUT answers with the newer stored state instead of echoing the request.
    let (newer, older) = (cleared_at + 2000, cleared_at + 1000);
    assert_eq!(
        put(&mut a, "/draft/session", json!({"bluePicks": ["Hayate"], "updatedAt": newer}), &[ALPHA]).status,
        200
    );
    let stale_draft = put(&mut a, "/draft/session", json!({"bluePicks": ["Yorn"], "updatedAt": older}), &[ALPHA]);
    assert_eq!(stale_draft.status, 200);
    assert_eq!(
        (&stale_draft.json()["bluePicks"], &stale_draft.json()["updatedAt"]),
        (&json!(["Hayate"]), &json!(newer))
    );
    assert_eq!(b.get("/draft/practice-history").json()["entries"], json!([]));
    assert_eq!(practice(&mut b, json!({"entries": [], "updatedAt": 1})).status, 409);
    assert_eq!(a.send("DELETE", "/draft/practice-history", None, &[ALPHA]).status, 200);
    let after = a.get("/draft/practice-history").json();
    assert_eq!(after["entries"], json!([]));
    assert!(after["updatedAt"].as_i64().unwrap() > 0);
}

#[test]
fn test_sota_only_locked_endpoints_and_engine_normalization() {
    let app = TestApp::new();
    let (mut guest, mut reg) = (app.client(), app.client());
    let sample = json!({"mode": "pick", "side": "blue", "phase": 1, "top_k": 3});
    // /predict works; the other model routes are gone for every caller.
    assert_eq!(guest.post("/predict", sample.clone()).status, 200);
    assert_eq!(guest.post("/predict/matrix", sample.clone()).status, 404);
    assert_eq!(guest.post("/predict/heuristic", sample.clone()).status, 404);
    let res = reg.post("/auth/register", json!({"username": "regular_player", "password": "user-pass-123"}));
    assert_eq!(res.status, 201);
    assert!(res.json()["user"].get("can_switch_model").is_none());
    assert_eq!(reg.post("/predict/matrix", sample.clone()).status, 404);
    assert_eq!(reg.post("/predict/heuristic", sample).status, 404);
    // Any old engine value becomes sota.
    let saved = reg.put("/draft/session", json!({"engine": "matrix", "updatedAt": 1_761_650_004_000_i64}));
    assert_eq!(saved.status, 200);
    assert_eq!(saved.json()["engine"], "sota");
    assert_eq!(reg.get("/draft/session").json()["engine"], "sota");
}

#[test]
fn test_production_mode_lockdown_and_anti_scraping() {
    let app = production_app();
    let session_file = app.st.config.draft_session_path.clone();
    let mut guest = app.client();

    // 1. Docs, the OpenAPI schema, metadata, the old model routes and hidden media paths are 404 in production.
    for path in [
        "/docs",
        "/docs/",
        "/redoc",
        "/redoc/",
        "/openapi.json",
        "/openapi.json/",
        "/dataset_metadata.json",
        "//dataset_metadata.json",
        "/./dataset_metadata.json",
        "/%2e/dataset_metadata.json",
        "/foo/../dataset_metadata.json",
        "/Dataset_Metadata.json",
        "/items",
        "/items/blade.png",
        "/Items/blade.png",
        "/items%5cblade.png",
        "/enchantments/veda.png",
        "/skills/liliana.png",
        "/heroes-media/Liliana/skill/s1.jpg",
        "/HEROES-MEDIA/Liliana/skill/s1.jpg",
        "/items-media/Attack/blade.jpg",
    ] {
        assert_eq!(guest.get(path).status, 404, "{path}");
    }
    assert_eq!(guest.post("/predict/matrix", json!({"mode": "pick"})).status, 404);
    assert_eq!(guest.post("/predict/heuristic", json!({"mode": "pick"})).status, 404);

    // 2. Combat Lab and /combat/builds are 404 for guests and members in production.
    assert_eq!(guest.get("/combat/catalog").status, 404);
    assert_eq!(guest.get("/combat/builds").status, 404);
    assert_eq!(guest.put("/combat/builds", json!({"updatedAt": 123})).status, 404);
    assert_eq!(guest.delete("/combat/builds").status, 404);
    let mut reg = app.client();
    assert_eq!(
        reg.post("/auth/register", json!({"username": "prod_reg_user", "password": "user-pass-999"})).status,
        201
    );
    assert_eq!(reg.get("/combat/builds").status, 404);
    assert_eq!(reg.put("/combat/builds", json!({"updatedAt": 123})).status, 404);
    assert_eq!(reg.get("/combat/catalog").status, 404);
    assert_eq!(guest.post("/combat/stats", json!({"build": {"hero": "Liliana", "level": 15}})).status, 404);
    let duel = json!({"a": {"hero": "Liliana", "level": 15}, "b": {"hero": "Toro", "level": 15}});
    assert_eq!(guest.post("/combat/duel", duel).status, 404);
    for path in [
        "/combat/rune-recommendation?hero=Liliana",
        "/combat/hero-screenshots/Liliana",
        "/combat/item-screenshots/Claves%20Sancti",
    ] {
        assert_eq!(guest.get(path).status, 404, "{path}");
    }

    // 3. /health leaves out the architecture, val_loss and dataset metadata in production.
    let health = guest.get("/health");
    assert_eq!(health.status, 200);
    assert_eq!(health.json(), json!({"status": "healthy", "model_loaded": true}));
    assert_eq!(health.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(health.header("x-frame-options"), Some("DENY"));
    assert_eq!(health.header("cache-control"), Some("no-store"));

    // 4. /heroes leaves out pro rates and tier_reason for everyone in production.
    let want: BTreeSet<&str> =
        ["id", "name", "role", "lane", "main_pro_lane", "tier", "lane_tiers", "image_url"].into();
    for client in [&mut guest, &mut reg] {
        let heroes = client.get("/heroes").json()["hero_details"].clone();
        assert_eq!(heroes.as_array().unwrap().len(), 130);
        let keys: BTreeSet<&str> = heroes[0].as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(keys, want);
    }

    // 5. A guest /draft/session never reads or writes the shared file in production.
    let put_guest = guest.put("/draft/session", json!({"stepIndex": 3, "bluePicks": ["Liliana"], "updatedAt": 999}));
    assert_eq!(put_guest.status, 200);
    assert!(!session_file.exists());
    assert_eq!(guest.get("/draft/session").json()["bluePicks"], json!([]));

    // 6. /predict: top_k up to 50, architecture redacted, sanitized errors, global ban bounds, the body limit.
    for client in [&mut guest, &mut reg] {
        let r = client.post("/predict", json!({"mode": "pick", "side": "blue", "phase": 1, "top_k": 50}));
        assert_eq!(r.status, 200);
        assert_eq!(r.json()["recommendations"].as_array().unwrap().len(), 50);
        assert_eq!(r.json()["architecture"], "RoV Draft AI");
    }
    let pool = guest.get("/heroes").json()["heroes"].as_array().unwrap().clone();
    let r = guest.post("/predict", json!({"mode": "pick", "side": "blue", "phase": 1, "global_bans": &pool[..21]}));
    assert_eq!(r.status, 400);
    let r = guest.post(
        "/predict",
        json!({"mode": "ban", "side": "blue", "phase": 1, "global_bans": &pool[..15], "red_global_bans": &pool[15..41]}),
    );
    assert_eq!(r.status, 400);
    let bad =
        guest.post("/predict", json!({"mode": "pick", "side": "blue", "phase": 1, "ally_picks": ["NotAHeroXYZ"]}));
    assert_eq!(bad.status, 422);
    assert!(!bad.json()["detail"].to_string().contains("NotAHeroXYZ"));
    let long = "A".repeat(65);
    assert_eq!(
        guest.post("/predict", json!({"mode": "pick", "side": "blue", "phase": 1, "ally_picks": [long]})).status,
        422
    );
    let huge = format!(r#"{{"mode":"pick","pad":"{}"}}"#, "x".repeat(270 * 1024));
    assert_eq!(
        guest.send("POST", "/predict", Some(huge.into_bytes()), &[("Content-Type", "application/json")]).status,
        413
    );

    // 7. The dist-prod bundle names no internal model details.
    let dist = repo().join("src/frontend/dist-prod");
    if dist.is_dir() {
        let mut texts = vec![std::fs::read_to_string(dist.join("index.html")).unwrap()];
        for entry in std::fs::read_dir(dist.join("assets")).unwrap() {
            let p = entry.unwrap().path();
            if p.extension().is_some_and(|e| e == "js") {
                texts.push(std::fs::read_to_string(p).unwrap());
            }
        }
        let re = regex::Regex::new(
            r"(?i)predict/matrix|predict/heuristic|heuristic|bayes matrix|empirical matrix|3,512|\bgnn\b|transformer",
        )
        .unwrap();
        assert!(!re.is_match(&texts.join("\n")));
    }
}

#[test]
fn test_update_profile_only_changes_display_name() {
    let app = TestApp::new();
    let (mut owner, mut other, mut fresh) = (app.client(), app.client(), app.client());
    let (username, password) = ("profile_owner", "test-profile-password");
    let credentials = json!({"username": username, "password": password});
    let account = owner.post("/auth/register", credentials.clone()).json()["user"].clone();
    other.post("/auth/register", json!({"username": "profile_other", "password": password}));
    assert_eq!(owner.put("/draft/session", json!({"bluePicks": ["Hayate"]})).status, 200);

    let profile = json!({"user_id": account["id"], "display_name": "  ชื่อใหม่ Mini Draft  "});
    let with = |changes: Value| {
        let mut p = profile.clone();
        for (k, v) in changes.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    };
    assert_eq!(fresh.put("/auth/profile", profile.clone()).status, 401);
    assert_eq!(other.put("/auth/profile", profile.clone()).status, 409);
    assert_eq!(owner.put("/auth/profile", with(json!({"display_name": "   "}))).status, 422);
    assert_eq!(owner.put("/auth/profile", with(json!({"display_name": "x".repeat(41)}))).status, 422);
    assert_eq!(owner.put("/auth/profile", with(json!({"username": "new_username"}))).status, 422);

    let response = owner.put("/auth/profile", profile);
    assert_eq!(response.status, 200);
    let updated = response.json()["user"].clone();
    let mut want = account.clone();
    for (k, v) in [
        ("display_name", json!("ชื่อใหม่ Mini Draft")),
        ("display_name_is_custom", json!(true)),
        ("display_label", json!("ชื่อใหม่ Mini Draft")),
        ("display_name_changes_remaining", json!(2)),
    ] {
        want[k] = v;
    }
    assert_eq!(updated, want);
    assert_eq!(owner.get("/auth/me").json()["user"], updated);
    assert_eq!(fresh.post("/auth/login", credentials).json()["user"], updated);
    let session = fresh.send("GET", "/draft/session", None, &[("X-Expected-User", username)]);
    assert_eq!(session.json()["bluePicks"], json!(["Hayate"]));
    assert_eq!(other.get("/auth/me").json()["user"]["display_name"], "profile_other");
}

#[test]
fn test_display_name_quota_and_cooldown_are_shared_across_sessions() {
    // The 14-day wait itself (a set clock) is tested in rov-db/tests/accounts.rs.
    let cooldown: i64 = 14 * 24 * 60 * 60;
    let app = TestApp::new();
    let (mut first, mut second) = (app.client(), app.client());
    let credentials = json!({"username": "profile_cooldown", "password": "cooldown-test-password"});
    let account = first.post("/auth/register", credentials.clone()).json()["user"].clone();
    assert_eq!(account["display_name_changes_remaining"], json!(3));
    assert!(account["display_name_next_change_at"].is_null());
    assert_eq!(second.post("/auth/login", credentials).status, 200);
    let id = account["id"].clone();
    let change =
        |client: &mut Client, name: &str| client.put("/auth/profile", json!({"user_id": id, "display_name": name}));

    assert_eq!(change(&mut first, " @profile_cooldown ").json()["user"], account);
    assert_eq!(change(&mut first, "   ").status, 422);
    assert_eq!(change(&mut first, "First name").json()["user"]["display_name_changes_remaining"], json!(2));
    assert_eq!(change(&mut second, "Second name").json()["user"]["display_name_changes_remaining"], json!(1));

    let responses: Vec<Resp> = std::thread::scope(|s| {
        let a = s.spawn(|| change(&mut first, "Third name from first session"));
        let b = s.spawn(|| change(&mut second, "Third name from second session"));
        vec![a.join().unwrap(), b.join().unwrap()]
    });
    let mut codes: Vec<u16> = responses.iter().map(|r| r.status).collect();
    codes.sort();
    assert_eq!(codes, [200, 429]);
    let changed = responses.iter().find(|r| r.status == 200).unwrap().json()["user"].clone();
    let blocked = responses.iter().find(|r| r.status == 429).unwrap();
    let unlock = changed["display_name_next_change_at"].as_i64().unwrap();
    assert_eq!(changed["display_name_changes_remaining"], json!(0));
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    assert!((unlock - cooldown - now).abs() < 5);
    assert_eq!(blocked.json()["detail"], json!({"code": "display_name_cooldown", "available_at": unlock}));
    let retry: i64 = blocked.header("retry-after").unwrap().parse().unwrap();
    assert!(cooldown - 5 < retry && retry <= cooldown);
    assert_eq!(second.get("/auth/me").json()["user"], changed);
    assert_eq!(change(&mut first, changed["display_name"].as_str().unwrap()).json()["user"], changed);
    assert_eq!(change(&mut second, "Too early").status, 429);
}

#[test]
fn test_username_change_cooldown_and_admin_guard() {
    let cooldown: i64 = 30 * 24 * 60 * 60;
    let app = TestApp::with(|c| c.admin_usernames = vec!["owner_admin".to_string()]);
    let (mut user_client, mut other_client, mut admin_client) = (app.client(), app.client(), app.client());

    let account = user_client
        .post("/auth/register", json!({"username": "old_handle", "password": "username-test-password"}))
        .json()["user"]
        .clone();
    assert!(account["username_next_change_at"].is_null());
    let id = account["id"].clone();

    assert_eq!(
        other_client.post("/auth/register", json!({"username": "taken_handle", "password": "other-password-1"})).status,
        201
    );
    assert_eq!(
        admin_client.post("/auth/register", json!({"username": "owner_admin", "password": "admin-password-1"})).status,
        201
    );
    let admin_id = admin_client.get("/auth/me").json()["user"]["id"].clone();

    let change = |client: &mut Client, uid: &Value, name: &str| {
        client.put("/auth/username", json!({"user_id": uid, "username": name}))
    };

    // Unauthenticated & mismatched user_id
    assert_eq!(change(&mut app.client(), &id, "guest_try").status, 401);
    assert_eq!(change(&mut user_client, &admin_id, "wrong_uid").status, 409);

    // Invalid format
    assert_eq!(change(&mut user_client, &id, "ab").status, 422);
    assert_eq!(change(&mut user_client, &id, "bad name!").status, 422);

    // Admin cannot rename self; users cannot claim admin or duplicate username
    assert_eq!(change(&mut admin_client, &admin_id, "renamed_admin").status, 403);
    assert_eq!(change(&mut user_client, &id, "owner_admin").status, 409);
    assert_eq!(change(&mut user_client, &id, "taken_handle").status, 409);

    // No-op rename does not start cooldown
    let noop = change(&mut user_client, &id, "OLD_HANDLE");
    assert_eq!(noop.status, 200);
    assert!(noop.json()["user"]["username_next_change_at"].is_null());

    // Valid rename succeeds and sets 30-day cooldown
    let renamed = change(&mut user_client, &id, "New.Handle_99");
    assert_eq!(renamed.status, 200);
    let updated = renamed.json()["user"].clone();
    assert_eq!(updated["username"], "new.handle_99");
    let unlock = updated["username_next_change_at"].as_i64().unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    assert!((unlock - cooldown - now).abs() < 5);

    // Immediate second rename is blocked with 429 + retry-after
    let blocked = change(&mut user_client, &id, "second_try");
    assert_eq!(blocked.status, 429);
    assert_eq!(blocked.json()["detail"], json!({"code": "username_cooldown", "available_at": unlock}));
    let retry: i64 = blocked.header("retry-after").unwrap().parse().unwrap();
    assert!(cooldown - 5 < retry && retry <= cooldown);
}

#[test]
fn own_usage_lists_totals_and_eight_weeks_for_the_signed_in_account_only() {
    let app = TestApp::new();
    assert_eq!(app.client().get("/auth/me/usage").status, 401);

    let me = app.register("usage_me")["id"].as_i64().unwrap();
    let other = app.register("usage_other")["id"].as_i64().unwrap();
    let delta = rov_db::UsageDelta { predict: 3, draft_save: 2, practice_complete: 1, rank_game: 1 };
    app.db().record_user_usage(me, delta).unwrap();
    app.db().record_user_usage(other, rov_db::UsageDelta { predict: 50, ..delta }).unwrap();
    // A day long before the eight-week window counts toward the totals only.
    app.sql()
        .execute(
            "INSERT INTO user_usage_daily (user_id, usage_date, predict_count, draft_save_count) VALUES (?, '2001-01-01', 7, 4)",
            [me],
        )
        .unwrap();

    let usage = app.signed_in(me).get("/auth/me/usage");
    assert_eq!(usage.status, 200, "{}", usage.text());
    let usage = usage.json();
    assert_eq!(usage["totals"], json!({"predict": 10, "draft_saves": 6, "practice": 1, "ranked_games": 1}));
    let weeks = usage["weeks"].as_array().unwrap();
    assert_eq!(weeks.len(), 8);
    assert!(weeks.windows(2).all(|w| w[0]["week_start"].as_str() < w[1]["week_start"].as_str()));
    assert_eq!(
        weeks[7],
        json!({"week_start": weeks[7]["week_start"], "predict": 3, "draft_saves": 2, "practice": 1, "ranked_games": 1})
    );
    assert!(weeks[..7].iter().all(|w| w["predict"] == 0 && w["draft_saves"] == 0));
    assert_eq!(usage["game_plan_week_used"], 0);
    assert!(usage["reset_at"].as_i64().unwrap() > app.db().now());
}

#[test]
fn test_appearance_requires_paid_access_and_syncs_per_account() {
    let app = TestApp::with(|c| {
        c.stripe_secret_key = "sk_test_appearance".into();
        c.stripe_webhook_secret = "whsec_appearance".into();
        c.admin_usernames = vec!["appearance_admin".to_string()];
    });
    let (mut guest, mut free_client, mut paid_client, mut admin_client, mut other_session) =
        (app.client(), app.client(), app.client(), app.client(), app.client());

    let free_user = free_client
        .post("/auth/register", json!({"username": "free_look", "password": "appearance-pass-1"}))
        .json()["user"]
        .clone();
    assert_eq!(free_user["theme"], json!("violet"));
    assert!(free_user["name_frame_color"].is_null());
    let free_id = free_user["id"].as_i64().unwrap();

    let paid_creds = json!({"username": "paid_look", "password": "appearance-pass-1"});
    let paid_user = paid_client.post("/auth/register", paid_creds.clone()).json()["user"].clone();
    let paid_id = paid_user["id"].as_i64().unwrap();
    app.db().grant_pass(paid_id, "pro", 30).unwrap();

    let admin_user = admin_client
        .post("/auth/register", json!({"username": "appearance_admin", "password": "appearance-pass-1"}))
        .json()["user"]
        .clone();
    let admin_id = admin_user["id"].as_i64().unwrap();

    // Unauthenticated -> 401
    assert_eq!(guest.put("/auth/appearance", json!({"user_id": paid_id, "theme": "navy"})).status, 401);
    // Account mismatch -> 409
    assert_eq!(free_client.put("/auth/appearance", json!({"user_id": paid_id, "theme": "navy"})).status, 409);
    // Free user with billing enabled -> 403
    assert_eq!(free_client.put("/auth/appearance", json!({"user_id": free_id, "theme": "navy"})).status, 403);
    assert_eq!(
        free_client.put("/auth/appearance", json!({"user_id": free_id, "name_frame_color": "#3b9eff"})).status,
        403
    );
    // Validation errors -> 422
    assert_eq!(paid_client.put("/auth/appearance", json!({"user_id": paid_id, "theme": "neon"})).status, 422);
    assert_eq!(
        paid_client.put("/auth/appearance", json!({"user_id": paid_id, "name_frame_color": "blue"})).status,
        422
    );
    assert_eq!(
        paid_client.put("/auth/appearance", json!({"user_id": paid_id, "name_frame_color": "#12345"})).status,
        422
    );
    assert_eq!(paid_client.put("/auth/appearance", json!({"user_id": paid_id, "extra": 1})).status, 422);

    // Paid user updates theme and frame color (uppercase hex normalized to lowercase).
    let r1 = paid_client
        .put("/auth/appearance", json!({"user_id": paid_id, "theme": "navy", "name_frame_color": "#3B9EFF"}));
    assert_eq!(r1.status, 200, "{}", r1.text());
    assert_eq!(r1.json()["user"]["theme"], json!("navy"));
    assert_eq!(r1.json()["user"]["name_frame_color"], json!("#3b9eff"));

    // Updating only theme keeps name_frame_color intact.
    let r2 = paid_client.put("/auth/appearance", json!({"user_id": paid_id, "theme": "crimson"}));
    assert_eq!(r2.status, 200, "{}", r2.text());
    assert_eq!(r2.json()["user"]["theme"], json!("crimson"));
    assert_eq!(r2.json()["user"]["name_frame_color"], json!("#3b9eff"));

    // Fresh session for the same account sees the synced preferences; free account is unaffected.
    let synced = other_session.post("/auth/login", paid_creds).json()["user"].clone();
    assert_eq!(synced["theme"], json!("crimson"));
    assert_eq!(synced["name_frame_color"], json!("#3b9eff"));
    assert_eq!(free_client.get("/auth/me").json()["user"]["theme"], json!("violet"));
    assert!(free_client.get("/auth/me").json()["user"]["name_frame_color"].is_null());

    // Reset name_frame_color to null explicitly while keeping theme.
    let r3 = other_session.put("/auth/appearance", json!({"user_id": paid_id, "name_frame_color": null}));
    assert_eq!(r3.status, 200, "{}", r3.text());
    assert_eq!(r3.json()["user"]["theme"], json!("crimson"));
    assert!(r3.json()["user"]["name_frame_color"].is_null());

    // Admin can customize even without a separate pass row.
    let r4 = admin_client
        .put("/auth/appearance", json!({"user_id": admin_id, "theme": "onyx", "name_frame_color": "#C084FC"}));
    assert_eq!(r4.status, 200, "{}", r4.text());
    assert_eq!(r4.json()["user"]["theme"], json!("onyx"));
    assert_eq!(r4.json()["user"]["name_frame_color"], json!("#c084fc"));
}
