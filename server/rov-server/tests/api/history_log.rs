//! Saved-game change log, 30-day copies of deleted games, the trash and the request log (moved from
//! the old tests/test_history_log.py). Restoring through `rov-cli restore-games` stays a pytest smoke test
//! (tests/test_server_smoke.py), because it drives the CLI binary.

use std::sync::atomic::{AtomicI64, Ordering};

use serde_json::{Value, json};

use crate::common::{Client, Resp, TestApp, with_query};

const BUILD: [(&str, &str); 2] = [("X-Client-Build", "abc123"), ("User-Agent", "Mozilla/5.0 (iPhone) Mobile")];
const DAY: i64 = 86_400;

fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

/// The `updatedAt` of the last save: each save is one millisecond after the one before.
static VERSION: AtomicI64 = AtomicI64::new(0);

fn game(number: i64, series: &str, id: Option<&str>, changes: Value) -> Value {
    let mut g = json!({
        "id": id.map_or_else(|| format!("{series}-{number}"), String::from),
        "gameNumber": number,
        "seriesName": series,
        "seriesId": series,
        "timestamp": "2026-12-12 13:00:00",
        "blueTeamName": "A",
        "redTeamName": "B",
        "bluePicks": ["Murad"],
        "redPicks": ["Iggy"],
    });
    for (k, v) in changes.as_object().unwrap() {
        g[k] = v.clone();
    }
    g
}

fn g(number: i64) -> Value {
    game(number, "S1", None, json!({}))
}

fn save_with(client: &mut Client, games: &[Value], extra: Value, headers: &[(&str, &str)]) -> Resp {
    let now_ms = now_s() * 1000;
    let version = VERSION.try_update(Ordering::SeqCst, Ordering::SeqCst, |v| Some(v.max(now_ms) + 1)).unwrap();
    let version = version.max(now_ms) + 1;
    let mut body = json!({"seriesGames": games, "updatedAt": version});
    for (k, v) in extra.as_object().unwrap() {
        body[k] = v.clone();
    }
    client.send_json("PUT", "/draft/session", &body, headers)
}

fn save(client: &mut Client, games: &[Value], extra: Value) -> Resp {
    save_with(client, games, extra, &BUILD)
}

fn last_version() -> i64 {
    VERSION.load(Ordering::SeqCst)
}

fn history(app: &TestApp, args: Value) -> Value {
    app.call("get_history_events", args)
}

fn events(app: &TestApp) -> Vec<(String, String, i64)> {
    let items = history(app, json!({}))["items"].as_array().unwrap().clone();
    items
        .iter()
        .rev()
        .map(|e| {
            (
                e["action"].as_str().unwrap().into(),
                e["cause"].as_str().unwrap().into(),
                e["game_count"].as_i64().unwrap(),
            )
        })
        .collect()
}

fn ev(action: &str, cause: &str, count: i64) -> (String, String, i64) {
    (action.into(), cause.into(), count)
}

fn deleted(app: &TestApp) -> Vec<Value> {
    app.call("list_deleted_games", json!({"username": "log_user"})).as_array().unwrap().clone()
}

/// The site: an account `log_user`, signed in.
struct Site {
    app: TestApp,
    user_id: i64,
}

impl Site {
    fn new(change: impl FnOnce(&mut rov_server::config::Config)) -> Self {
        let app = TestApp::with(change);
        let user_id = app.register("log_user")["id"].as_i64().unwrap();
        Self { app, user_id }
    }

    fn plain() -> Self {
        Self::new(|_| {})
    }

    /// Billing is on, as on the live site.
    fn paid() -> Self {
        Self::new(|c| {
            c.stripe_secret_key = "sk_test_fixture".into();
            c.stripe_webhook_secret = "whsec_fixture".into();
        })
    }

    fn client(&self) -> Client<'_> {
        self.app.signed_in(self.user_id)
    }

    fn give_pass(&self, user_id: i64, tier: &str) {
        self.app
            .sql()
            .execute(
                "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, ?, ?)",
                (user_id, tier, now_s() + DAY),
            )
            .unwrap();
    }

    /// The game as the server stores it (defaults filled in), saved and read back by a scratch account.
    fn stored_game(&self, number: i64) -> Value {
        let shaper = self.app.register(&format!("shaper_{number}"))["id"].as_i64().unwrap();
        let mut client = self.app.signed_in(shaper);
        assert_eq!(save(&mut client, &[g(number)], json!({})).status, 200);
        client.get("/draft/session").json()["seriesGames"][0].clone()
    }

    fn join_team(&self, owner: i64, member: &Value) {
        self.app.call("invite_team_member", json!({"owner_id": owner, "username": member["username"]}));
        self.app.call("respond_to_team_invite", json!({"user_id": member["id"], "owner_id": owner, "accept": true}));
    }
}

fn trash(client: &mut Client, scope: &str) -> Vec<Value> {
    client.get(&format!("/draft/session/trash?scope={scope}")).json().as_array().unwrap().clone()
}

fn restore(client: &mut Client, ids: Value, scope: &str) -> Resp {
    client.send_json("PUT", "/draft/session/trash", &json!({"scope": scope, "ids": ids}), &BUILD)
}

fn saved_ids(client: &mut Client) -> Vec<String> {
    let mut ids: Vec<String> = client.get("/draft/session").json()["seriesGames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["id"].as_str().unwrap().to_string())
        .collect();
    ids.sort();
    ids
}

#[test]
fn test_each_way_to_lose_a_game_has_its_own_cause() {
    let site = Site::plain();
    let mut client = site.client();
    let mut games: Vec<Value> = [1, 2, 3, 4].map(g).to_vec();
    games.extend([1, 2].map(|n| game(n, "S2", None, json!({}))));
    assert_eq!(save(&mut client, &games, json!({})).status, 200);
    // The board moved, the games did not.
    assert_eq!(save(&mut client, &games, json!({"stepIndex": 3})).status, 200);
    save(&mut client, &games[1..], json!({"removedGames": {"S1-1": "game"}}));
    save(&mut client, &games[1..4], json!({"removedGames": {"S2-1": "series", "S2-2": "series"}}));
    save(&mut client, &games[2..4], json!({}));
    save_with(&mut client, &games[3..4], json!({}), &[("User-Agent", "Mozilla/5.0")]);
    client.send("DELETE", "/draft/session", None, &BUILD);
    assert_eq!(
        events(&site.app),
        [
            ev("added", "save", 6),
            ev("removed", "delete_game", 1),
            ev("removed", "delete_series", 2),
            ev("removed", "unknown", 1),
            ev("removed", "old_client", 1),
            ev("removed", "clear_all", 1),
        ]
    );
    let report = history(&site.app, json!({"only_unknown": true}));
    assert_eq!(report["unknown_7d"], json!(1));
    let items = report["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    let event = &items[0];
    assert_eq!((&event["games_before"], &event["games_after"]), (&json!(3), &json!(2)));
    assert_eq!(
        (&event["client_build"], &event["device"], &event["username"]),
        (&json!("abc123"), &json!("mobile"), &json!("log_user"))
    );
    assert_eq!(event["games"], json!([{"id": "S1-2", "label": "S1 G2"}]));
    assert_eq!(deleted(&site.app).len(), 6);
}

#[test]
fn test_edits_and_saving_a_game_number_again_are_not_deletions() {
    let site = Site::plain();
    let mut client = site.client();
    let won = || game(1, "S1", None, json!({"winner": "A"}));
    save(&mut client, &[g(1), g(2)], json!({}));
    save(&mut client, &[won(), g(2)], json!({}));
    save(&mut client, &[won(), game(2, "S1", Some("again"), json!({}))], json!({}));
    save(&mut client, &[won(), game(2, "S1", Some("changed"), json!({"bluePicks": ["Taara"]}))], json!({}));
    assert_eq!(events(&site.app)[1..], [ev("edited", "save", 1), ev("replaced", "save", 1), ev("replaced", "save", 1)]);
    assert_eq!(history(&site.app, json!({}))["items"][2]["games"][0]["fields"], json!(["winner"]));
    // Only the version whose heroes changed is worth keeping.
    let ids: Vec<Value> = deleted(&site.app).iter().map(|r| r["source_id"].clone()).collect();
    assert_eq!(ids, [json!("again")]);
}

#[test]
fn test_a_bad_removal_note_never_blocks_the_save() {
    let site = Site::plain();
    let mut client = site.client();
    assert_eq!(save(&mut client, &[g(1)], json!({"removedGames": ["nonsense"]})).status, 200);
    assert_eq!(save(&mut client, &[], json!({"removedGames": {"S1-1": "hacked"}})).status, 200);
    assert_eq!(events(&site.app).last().unwrap(), &ev("removed", "unknown", 1));
}

#[test]
fn test_refused_saves_are_logged_once_per_ten_minutes() {
    let site = Site::plain();
    let mut client = site.client();
    save(&mut client, &[g(1), g(2)], json!({}));
    for _ in 0..3 {
        assert_eq!(save(&mut client, &[], json!({"baseUpdatedAt": 1})).status, 409);
    }
    assert_eq!(events(&site.app)[1..], [ev("rejected", "newer_version", 0)]);
    let event = history(&site.app, json!({}))["items"][0].clone();
    assert_eq!((&event["games_before"], &event["games_after"]), (&json!(2), &json!(0)));
}

#[test]
fn test_team_history_changes_are_logged_for_the_owner_with_the_actor() {
    let site = Site::plain();
    let member = site.app.register("log_member");
    let stored = site.stored_game(1);
    site.give_pass(site.user_id, "team_pro");
    site.join_team(site.user_id, &member);
    let row_id = site.app.call(
        "save_team_game",
        json!({"user_id": member["id"], "owner_id": site.user_id, "tier": "team_pro", "game_id": "S1-1", "game": stored}),
    );
    site.app.call("delete_team_game", json!({"user_id": member["id"], "game_id": row_id}));
    let items = history(&site.app, json!({"username": "log_user"}))["items"].as_array().unwrap().clone();
    let (removed, added) = (&items[0], &items[1]);
    assert_eq!(
        (&added["scope"], &added["action"], &added["games_before"], &added["games_after"]),
        (&json!("team"), &json!("added"), &json!(0), &json!(1))
    );
    assert_eq!(
        (&removed["cause"], &removed["actor"], &removed["games_after"]),
        (&json!("delete_game"), &json!("log_member"), &json!(0))
    );
    let kept = deleted(&site.app);
    assert_eq!(kept.len(), 1);
    let restored = site.app.call("restore_deleted_games", json!({"username": "log_user", "row_ids": [kept[0]["id"]]}));
    assert_eq!(restored, json!(["S1 G1"]));
    let conn = site.app.sql();
    let mut stmt = conn.prepare("SELECT author_id, source_id, game_json FROM team_history").unwrap();
    let rows: Vec<(i64, String, String)> =
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect();
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].0, rows[0].1.as_str()), (member["id"].as_i64().unwrap(), "S1-1"));
    let back: Value = serde_json::from_str(&rows[0].2).unwrap();
    assert_eq!(back["bluePicks"], json!(["Murad"]));
}

#[test]
fn test_old_rows_expire_and_deleting_the_account_removes_the_rest() {
    let site = Site::plain();
    let mut client = site.client();
    let now_ms = now_s() * 1000;
    // Rows written 31 and 91 days ago, before the server's first save of the day prunes the old ones.
    {
        let conn = site.app.sql();
        conn.execute(
            "INSERT INTO deleted_games (deleted_at, user_id, scope, source_id, cause, game_json) \
             VALUES (?, ?, 'personal', 'old', 'delete_game', '{}')",
            (now_ms - 31 * DAY * 1000, site.user_id),
        )
        .unwrap();
        for days in [31, 91] {
            conn.execute(
                "INSERT INTO history_events (created_at, user_id, scope, action, cause, game_count, games_json) \
                 VALUES (?, ?, 'personal', 'removed', 'delete_game', 0, '[]')",
                (now_ms - days * DAY * 1000, site.user_id),
            )
            .unwrap();
        }
    }
    save(&mut client, &[g(1), g(2)], json!({}));
    save(&mut client, &[g(1)], json!({"removedGames": {"S1-2": "game"}}));
    let ids: Vec<Value> = deleted(&site.app).iter().map(|r| r["source_id"].clone()).collect();
    assert_eq!(ids, [json!("S1-2")]);
    // Added, 31 days old, and the new deletion.
    assert_eq!(history(&site.app, json!({}))["items"].as_array().unwrap().len(), 3);
    let conn = site.app.sql();
    conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
    conn.execute("DELETE FROM users WHERE id = ?", [site.user_id]).unwrap();
    for table in ["history_events", "deleted_games"] {
        let n: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "{table}");
    }
}

#[test]
fn test_the_log_is_for_the_owner_only() {
    let site = Site::new(|c| c.admin_usernames = vec!["log_user".into()]);
    let mut client = site.client();
    save(&mut client, &[g(1)], json!({}));
    let other = site.app.register("not_owner")["id"].as_i64().unwrap();
    assert_eq!(site.app.signed_in(other).get("/admin/history-events").status, 404);
    let body = client.get(&with_query("/admin/history-events", &[("username", "@Log_User")])).json();
    assert_eq!(body["unknown_7d"], json!(0));
    assert_eq!(body["items"][0]["games"][0]["label"], "S1 G1");
    let bad = client.get(&with_query("/admin/history-events", &[("username", "not valid !")])).json();
    assert_eq!(bad["items"], json!([]));
}

#[test]
fn test_request_log_has_time_and_account_but_no_secrets() {
    let site = Site::plain();
    let mut client = site.client();
    client.send("GET", "/auth/me?code=secret-code", None, &[("X-Client-Build", "abc123")]);
    client.get("/health");
    client.get("/assets/index-x.js");
    client.get("/bad%0Auser=1");
    let text = std::fs::read_to_string(site.app.dir.join("logs/requests.log")).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert!(lines[0].contains("+07:00 GET /auth/me 200"), "{}", lines[0]);
    assert!(lines[0].ends_with(&format!("user={} build=abc123", site.user_id)), "{}", lines[0]);
    assert!(lines[1].contains("/bad?user=1 ") && lines[1].ends_with("user=- build=-"), "{}", lines[1]);
    let token = client.cookies["rov_session"].clone();
    let joined = lines.concat();
    assert!(!["secret-code", token.as_str(), "127.0.0.1"].iter().any(|w| joined.contains(w)));
}

#[test]
fn test_an_unwritable_log_folder_does_not_stop_the_site() {
    let probe = TestApp::new();
    let blocked = probe.dir.join("file");
    std::fs::write(&blocked, "").unwrap();
    let app = TestApp::with(|c| c.request_log_dir = Some(blocked.join("logs")));
    assert_eq!(app.client().get("/health").status, 200);
}

#[test]
fn test_free_account_sees_deleted_games_but_restores_only_lost_ones() {
    let site = Site::paid();
    let mut client = site.client();
    save(&mut client, &[g(1), g(2), g(3)], json!({}));
    save(&mut client, &[g(2), g(3)], json!({"removedGames": {"S1-1": "game"}}));
    save(&mut client, &[g(3)], json!({})); // no button: a fault lost game 2
    let rows = trash(&mut client, "personal");
    let (lost, del) = (&rows[0], &rows[1]);
    assert_eq!((&lost["game_number"], &lost["lost"], &lost["status"]), (&json!(2), &json!(true), &json!("ready")));
    assert_eq!(
        (&del["game_number"], &del["lost"], &del["status"]),
        (&json!(1), &json!(false), &json!("pass_required"))
    );
    for ids in [json!([del["id"]]), json!([lost["id"], del["id"]])] {
        let refused = restore(&mut client, ids, "personal");
        assert_eq!((refused.status, refused.json()["detail"].clone()), (403, json!("pass_required")));
    }
    assert_eq!(saved_ids(&mut client), ["S1-3"]);
    assert_eq!(restore(&mut client, json!([lost["id"]]), "personal").json()["restored"], json!(["S1-2"]));
    assert_eq!(saved_ids(&mut client), ["S1-2", "S1-3"]);
    // A pass bought within the 30 days opens the rest.
    site.give_pass(site.user_id, "pro");
    assert_eq!(restore(&mut client, json!([del["id"]]), "personal").json()["restored"], json!(["S1-1"]));
    assert!(trash(&mut client, "personal").is_empty());
}

#[test]
fn test_restore_from_trash_returns_the_new_session_and_is_logged() {
    let site = Site::paid();
    site.give_pass(site.user_id, "pro");
    let mut client = site.client();
    save(&mut client, &[game(1, "S1", None, json!({"winner": "A"})), g(2)], json!({"stepIndex": 2}));
    let original = client.get("/draft/session").json()["seriesGames"].clone();
    save(&mut client, &[], json!({"stepIndex": 2, "removedGames": {"S1-1": "series", "S1-2": "series"}}));
    let ids: Vec<Value> = trash(&mut client, "personal").iter().map(|g| g["id"].clone()).collect();
    let result = restore(&mut client, json!(ids), "personal").json();
    assert_eq!(result["skipped"], json!(0));
    assert_eq!(result["session"]["stepIndex"], json!(2));
    let mut games = result["session"]["seriesGames"].as_array().unwrap().clone();
    games.sort_by_key(|g| g["id"].as_str().unwrap().to_string());
    assert_eq!(Value::Array(games), original);
    assert!(result["session"]["updatedAt"].as_i64().unwrap() > last_version());
    let event = history(&site.app, json!({}))["items"][0].clone();
    assert_eq!(
        (&event["action"], &event["cause"], &event["actor"], &event["device"]),
        (&json!("restored"), &json!("user"), &json!("log_user"), &json!("mobile"))
    );
    assert_eq!((&event["games_before"], &event["games_after"]), (&json!(0), &json!(2)));
    let again = restore(&mut client, json!(ids), "personal").json();
    assert_eq!((&again["restored"], &again["skipped"], &again["session"]), (&json!([]), &json!(2), &Value::Null));
}

#[test]
fn test_restored_game_takes_the_current_names_and_never_doubles_a_number() {
    let site = Site::paid();
    site.give_pass(site.user_id, "pro");
    let mut client = site.client();
    let finals = || game(2, "S1", None, json!({"seriesTitle": "Finals"}));
    save(&mut client, &[g(1), g(2)], json!({}));
    save(&mut client, &[g(2)], json!({"removedGames": {"S1-1": "game"}}));
    save(&mut client, &[finals(), game(1, "S1", Some("new-1"), json!({}))], json!({}));
    let rows = trash(&mut client, "personal");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["status"], "number_taken");
    assert_eq!(
        restore(&mut client, json!([rows[0]["id"]]), "personal").json(),
        json!({"restored": [], "skipped": 1, "session": null})
    );
    // Both versions of game 1 are in the trash now; only the one deleted last comes back.
    save(&mut client, &[finals()], json!({"removedGames": {"new-1": "game"}}));
    let ids: Vec<Value> = trash(&mut client, "personal").iter().map(|r| r["id"].clone()).collect();
    let result = restore(&mut client, json!(ids), "personal").json();
    assert_eq!((&result["restored"], &result["skipped"]), (&json!(["new-1"]), &json!(1)));
    for g in result["session"]["seriesGames"].as_array().unwrap() {
        assert_eq!(g["seriesTitle"], "Finals");
    }
}

#[test]
fn test_saved_over_and_expired_games_stay_out_of_the_trash() {
    let site = Site::paid();
    site.give_pass(site.user_id, "pro");
    let mut client = site.client();
    let again = || game(1, "S1", Some("again"), json!({"bluePicks": ["Taara"]}));
    save(&mut client, &[g(1), g(2)], json!({}));
    save(&mut client, &[again(), g(2)], json!({}));
    assert!(trash(&mut client, "personal").is_empty());
    save(&mut client, &[again()], json!({"removedGames": {"S1-2": "game"}}));
    let rows = trash(&mut client, "personal");
    assert_eq!(rows.len(), 1);
    site.app.sql().execute("UPDATE deleted_games SET deleted_at = deleted_at - ?", [31 * DAY * 1000]).unwrap();
    assert!(trash(&mut client, "personal").is_empty());
    assert_eq!(restore(&mut client, json!([rows[0]["id"]]), "personal").json()["restored"], json!([]));
}

#[test]
fn test_restore_respects_the_free_limit() {
    let site = Site::paid();
    let mut client = site.client();
    let games: Vec<Value> = (1..8).map(g).collect();
    save(&mut client, &games, json!({}));
    save(&mut client, &games[1..], json!({}));
    let mut with_s2 = games[1..].to_vec();
    with_s2.push(game(1, "S2", None, json!({})));
    save(&mut client, &with_s2, json!({}));
    let rows = trash(&mut client, "personal");
    assert_eq!(rows.len(), 1);
    let full = restore(&mut client, json!([rows[0]["id"]]), "personal");
    assert_eq!((full.status, full.json()["detail"].clone()), (409, json!("history_full")));
    assert_eq!(saved_ids(&mut client).len(), 7);
    assert_eq!(trash(&mut client, "personal").len(), 1);
}

#[test]
fn test_team_trash_follows_the_delete_permissions() {
    let site = Site::paid();
    site.give_pass(site.user_id, "team_pro");
    let mut client = site.client();
    let stored = [site.stored_game(1), site.stored_game(2)];
    let mut ids = std::collections::HashMap::new();
    for name in ["member_one", "member_two", "outsider"] {
        let account = site.app.register(name);
        if name != "outsider" {
            site.join_team(site.user_id, &account);
            let number = if name == "member_one" { 1 } else { 2 };
            let row_id = site.app.call(
                "save_team_game",
                json!({"user_id": account["id"], "owner_id": site.user_id, "tier": "team_pro",
                       "game_id": format!("S1-{number}"), "game": stored[number as usize - 1]}),
            );
            site.app.call("delete_team_game", json!({"user_id": account["id"], "game_id": row_id}));
        }
        ids.insert(name, account["id"].as_i64().unwrap());
    }
    let mut one = site.app.signed_in(ids["member_one"]);
    let mut outsider = site.app.signed_in(ids["outsider"]);
    let rows = trash(&mut client, "team");
    let mut numbers: Vec<i64> = rows.iter().map(|r| r["game_number"].as_i64().unwrap()).collect();
    numbers.sort();
    assert_eq!(numbers, [1, 2]);
    let own_rows = trash(&mut one, "team");
    assert_eq!(own_rows.len(), 1);
    let own = &own_rows[0];
    assert_eq!(own["game_number"], json!(1));
    let other = rows.iter().find(|r| r["game_number"] == json!(2)).unwrap()["id"].clone();
    assert_eq!(restore(&mut one, json!([other]), "team").json()["restored"], json!([]));
    assert_eq!(restore(&mut outsider, json!([other]), "team").status, 403);
    assert_eq!(outsider.get("/draft/session/trash?scope=team").status, 403);
    assert_eq!(restore(&mut outsider, json!([other]), "personal").json()["restored"], json!([]));
    assert_eq!(restore(&mut one, json!([own["id"]]), "team").json()["restored"], json!(["S1-1"]));
    assert_eq!(restore(&mut client, json!([other]), "team").json()["restored"], json!(["S1-2"]));
    let mut authors: Vec<String> = site
        .app
        .call("team_history", json!({"user_id": site.user_id}))
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["author"].as_str().unwrap().to_string())
        .collect();
    authors.sort();
    assert_eq!(authors, ["member_one", "member_two"]);
    let event = history(&site.app, json!({}))["items"][0].clone();
    assert_eq!(
        (&event["scope"], &event["cause"], &event["games_before"], &event["games_after"]),
        (&json!("team"), &json!("user"), &json!(1), &json!(2))
    );
}

#[test]
fn test_trash_needs_a_signed_in_account() {
    let site = Site::plain();
    let mut anonymous = site.app.client();
    assert_eq!(anonymous.get("/draft/session/trash").status, 401);
    assert_eq!(restore(&mut anonymous, json!([1]), "personal").status, 401);
}
