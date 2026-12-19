//! Hero pool limits and sharing, and the Business team history: tournaments, renames, series edits, legacy games
//! and batch copies (moved from the old tests/test_billing.py).

use std::collections::BTreeMap;

use serde_json::{Value, json};

use crate::billing_checkout::{ORIGIN, Sandbox, draft_game, invite_and_accept, merged, new_user};
use crate::common::{Client, Resp};

const TEAM_HISTORY_LIMIT: usize = 500;

fn put_pool(client: &mut Client, body: Value) -> Resp {
    client.send_json("PUT", "/billing/hero-pools", &body, &[ORIGIN])
}

fn post(client: &mut Client, path: &str, body: &Value) -> Resp {
    client.send_json("POST", path, body, &[ORIGIN])
}

fn put(client: &mut Client, path: &str, body: &Value) -> Resp {
    client.send_json("PUT", path, body, &[ORIGIN])
}

/// The shared history by game id.
fn history(client: &mut Client) -> BTreeMap<String, Value> {
    let rows = client.get("/billing/team/history").json();
    rows.as_array().unwrap().iter().map(|r| (r["game"]["id"].as_str().unwrap().to_string(), r.clone())).collect()
}

/// A Business owner (the sandbox user) with one accepted member.
fn business(sb: &Sandbox, session: &str, member_name: &str) -> i64 {
    sb.pay(sb.user, "business", 30, 23900, session, &session.replace("cs_test", "pi"));
    let member = new_user(&sb.app, member_name, Some("Member"));
    invite_and_accept(&sb.app, sb.user, member, member_name);
    member
}

#[test]
fn test_hero_pools_limits_and_team_sharing() {
    let sb = Sandbox::new();
    let mut client = sb.client();
    let member = new_user(&sb.app, "pool_member", Some("Pool Member"));
    let free = put_pool(
        &mut client,
        json!({"scope": "personal", "team_name": "BRU", "lanes": {"Jungle": ["Nakroth", "Nakroth", "Aoi"]}}),
    );
    assert_eq!(free.status, 200);
    assert_eq!(free.json()["lanes"]["Jungle"], json!(["Nakroth", "Aoi"]));
    // Updating the same team pool in another case stays inside the Free limit.
    let upd = put_pool(&mut client, json!({"scope": "personal", "team_name": "bru", "lanes": {"Mid": ["Liliana"]}}));
    assert!(upd.status == 200 && upd.json()["id"] == free.json()["id"]);
    // A second team pool fits the Free limit of 2; a third is blocked.
    assert_eq!(
        put_pool(&mut client, json!({"scope": "personal", "team_name": "FS", "lanes": {"Mid": ["Krixi"]}})).status,
        200
    );
    let third = put_pool(&mut client, json!({"scope": "personal", "team_name": "HD", "lanes": {"Mid": ["Tulen"]}}));
    assert!(third.status == 409 && third.json()["detail"] == "pool_limit_reached");
    assert_eq!(
        put_pool(&mut client, json!({"scope": "team", "team_name": "BRU", "lanes": {"Mid": ["Krixi"]}})).status,
        403
    );

    // Duo owner with a member: 50 personal pools each, no shared team pools.
    sb.pay(sb.user, "duo", 30, 10900, "cs_test_duo_pool", "pi_duo_pool");
    invite_and_accept(&sb.app, sb.user, member, "pool_member");
    assert_eq!(client.get("/auth/me").json()["user"]["is_paid"], json!(true));
    let overview = client.get("/billing/hero-pools").json();
    assert_eq!((&overview["personal_limit"], &overview["team_limit"]), (&json!(50), &json!(0)));
    assert!(overview["team_tier"].is_null());
    assert_eq!(
        put_pool(&mut client, json!({"scope": "personal", "team_name": "FS", "lanes": {"Roam": ["Toro"]}})).status,
        200
    );
    assert_eq!(
        put_pool(&mut client, json!({"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Florentino"]}}))
            .status,
        403
    );
    sb.sign_in(&mut client, member);
    assert_eq!(client.get("/billing/hero-pools").json()["personal_limit"], json!(50));
    assert_eq!(client.get("/billing/hero-pools").json()["team_limit"], json!(0));
    assert_eq!(
        put_pool(&mut client, json!({"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Omen"]}})).status,
        403
    );

    // Business gives 50 shared team pools across the owner and accepted members.
    let team_owner = new_user(&sb.app, "team_pool_owner", Some("Team Owner"));
    let team_member = new_user(&sb.app, "team_pool_member", Some("Team Member"));
    sb.pay(team_owner, "business", 30, 23900, "cs_test_team_pool", "pi_team_pool");
    invite_and_accept(&sb.app, team_owner, team_member, "team_pool_member");
    sb.sign_in(&mut client, team_owner);
    assert_eq!(
        put_pool(&mut client, json!({"scope": "personal", "team_name": "FS", "lanes": {"Roam": ["Toro"]}})).status,
        200
    );
    let overview = client.get("/billing/hero-pools").json();
    assert_eq!((&overview["personal_limit"], &overview["team_limit"]), (&json!(50), &json!(50)));
    assert_eq!(overview["team_tier"], "business");
    let shared =
        put_pool(&mut client, json!({"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Florentino"]}}));
    assert_eq!(shared.status, 200);
    let pool_id = shared.json()["id"].clone();

    // A new pool whose name matches another in any case fails without overwriting it.
    let dup = put_pool(
        &mut client,
        json!({"scope": "team", "team_name": "team a", "lanes": {"DS_Lane": ["Omen"]}, "create_only": true}),
    );
    assert!(dup.status == 409 && dup.json()["detail"] == "duplicate_team_name");
    assert_eq!(client.get("/billing/hero-pools").json()["team"][0]["lanes"]["DS_Lane"], json!(["Florentino"]));

    // Renaming a personal pool by pool_id changes it in place.
    let personal = client.get("/billing/hero-pools").json()["personal"].as_array().unwrap().clone();
    let fs_pool = personal.iter().find(|p| p["team_name"] == "FS").unwrap().clone();
    let renamed = put_pool(
        &mut client,
        json!({"scope": "personal", "team_name": "FS2", "lanes": {"Roam": ["Toro", "Zip"]}, "pool_id": fs_pool["id"]}),
    );
    assert_eq!(renamed.status, 200);
    assert_eq!((&renamed.json()["id"], &renamed.json()["team_name"]), (&fs_pool["id"], &json!("FS2")));
    let after = client.get("/billing/hero-pools").json()["personal"].as_array().unwrap().clone();
    assert_eq!(after.len(), personal.len());
    assert!(after.iter().all(|p| p["team_name"] != "FS"));

    // Renaming onto another pool's name in the same scope is a 409.
    let other = put_pool(
        &mut client,
        json!({"scope": "personal", "team_name": "BAC", "lanes": {"Mid": ["Liliana"]}, "create_only": true}),
    );
    assert_eq!(other.status, 200);
    let conflict = put_pool(
        &mut client,
        json!({"scope": "personal", "team_name": "bac", "lanes": {"Roam": ["Toro"]}, "pool_id": fs_pool["id"]}),
    );
    assert!(conflict.status == 409 && conflict.json()["detail"] == "duplicate_team_name");

    // A member reads and changes the shared pool, and loses it when removed.
    sb.sign_in(&mut client, team_member);
    assert_eq!(client.get("/billing/hero-pools").json()["team"][0]["team_name"], "Team A");
    assert_eq!(
        put_pool(&mut client, json!({"scope": "team", "team_name": "Team A", "lanes": {"DS_Lane": ["Omen"]}})).status,
        200
    );
    sb.app
        .call("manage_team_member", json!({"owner_id": team_owner, "member_id": team_member, "revoke_invite": false}));
    assert_eq!(client.get("/billing/hero-pools").json()["team"], json!([]));
    assert_eq!(client.send("DELETE", &format!("/billing/hero-pools/{pool_id}"), None, &[ORIGIN]).status, 403);
}

#[test]
fn test_tournament_assignment_preserves_series_identity_and_team_permissions() {
    let sb = Sandbox::new();
    let owner = sb.user;
    let member = business(&sb, "cs_test_tournament", "tournament_friend");
    let mut client = sb.client();
    let cup = json!({"id": "cup-one", "name": "MiniDraft Cup"});
    let legacy = merged(&draft_game("before-tournaments"), json!({"seriesName": "Shared matchup", "winner": "A"}));
    let first =
        merged(&draft_game("first-series-game"), json!({"seriesName": "Shared matchup", "seriesId": "series-one"}));
    let second = merged(
        &draft_game("second-series-game"),
        json!({"seriesName": "Shared matchup", "seriesId": "series-two", "tournament": cup}),
    );
    assert_eq!(client.put("/draft/session", json!({"seriesGames": [legacy, first, second]})).status, 200);
    let personal = client.get("/draft/session").json()["seriesGames"].clone();
    assert!(personal[0]["seriesId"].is_null() && personal[0]["tournament"].is_null());
    assert!(personal[2]["seriesId"] == second["seriesId"] && personal[2]["tournament"] == cup);

    let team = json!({"owner_id": owner, "tier": "business"});
    let ids: Vec<Value> = personal.as_array().unwrap().iter().map(|g| g["id"].clone()).collect();
    assert_eq!(
        post(&mut client, "/billing/team/history/batch", &merged(&team, json!({"source_ids": ids}))).status,
        200
    );
    let entries = history(&mut client);
    let id_of = |game: &Value| entries[game["id"].as_str().unwrap()]["id"].clone();
    assert_eq!(entries["second-series-game"]["game"]["tournament"], cup);
    let assign = |c: &mut Client, id: &Value, t: Value| {
        put(c, &format!("/billing/team/history/{id}/tournament"), &json!({"tournament": t}))
    };

    sb.sign_in(&mut client, member);
    assert_eq!(assign(&mut client, &id_of(&legacy), cup.clone()).status, 403);
    sb.sign_in(&mut client, owner);
    assert_eq!(assign(&mut client, &id_of(&legacy), cup.clone()).status, 204);
    assert_eq!(assign(&mut client, &id_of(&first), json!({"id": "bad id", "name": "Invalid"})).status, 422);

    // A later unassigned save in the legacy series takes on its shared tournament.
    let another = merged(&legacy, json!({"id": "another-legacy", "gameNumber": 2}));
    let save = merged(&team, json!({"source_id": another["id"], "game": another}));
    assert_eq!(post(&mut client, "/billing/team/history", &save).status, 204);
    let games = |c: &mut Client| -> BTreeMap<String, Value> {
        history(c).into_iter().map(|(k, v)| (k, v["game"].clone())).collect()
    };
    let shared = games(&mut client);
    assert_eq!(shared["before-tournaments"]["winner"], "A");
    assert!(shared["before-tournaments"]["tournament"] == cup && shared["another-legacy"]["tournament"] == cup);
    assert!(shared["first-series-game"]["tournament"].is_null());
    assert_eq!(shared["second-series-game"]["tournament"], cup);
    assert_eq!(assign(&mut client, &id_of(&legacy), Value::Null).status, 204);
    let shared = games(&mut client);
    assert!(shared["before-tournaments"]["tournament"].is_null() && shared["another-legacy"]["tournament"].is_null());
    assert_eq!(shared["second-series-game"]["tournament"], cup);

    let member_game = merged(&draft_game("member-tournament-game"), json!({"seriesId": "member-series"}));
    sb.sign_in(&mut client, member);
    let save = merged(&team, json!({"source_id": member_game["id"], "game": member_game}));
    assert_eq!(post(&mut client, "/billing/team/history", &save).status, 204);
    let rows_list = client.get("/billing/team/history").json();
    let rows = history(&mut client);
    let anchors = json!([rows["member-tournament-game"]["id"], rows["before-tournaments"]["id"]]);
    let retrospective = json!({"id": "old-cup", "name": "Old Cup"});
    let endpoint = "/billing/team/history/tournament";
    let params = json!({"game_ids": anchors, "tournament": retrospective});
    assert_eq!(put(&mut client, endpoint, &params).status, 403);
    assert_eq!(client.get("/billing/team/history").json(), rows_list);
    sb.sign_in(&mut client, owner);
    let mut with_missing = anchors.as_array().unwrap().clone();
    with_missing.push(json!(99999));
    assert_eq!(put(&mut client, endpoint, &merged(&params, json!({"game_ids": with_missing}))).status, 404);
    assert_eq!(client.get("/billing/team/history").json(), rows_list);
    assert_eq!(put(&mut client, endpoint, &merged(&params, json!({"game_ids": []}))).status, 422);
    assert_eq!(put(&mut client, endpoint, &params).status, 204);
    let after = history(&mut client);
    for id in ["member-tournament-game", "before-tournaments", "another-legacy"] {
        let original = &rows[id];
        let want = merged(original, json!({"game": merged(&original["game"], json!({"tournament": retrospective}))}));
        assert_eq!(after[id], want, "{id}");
    }
    assert!(
        after["first-series-game"] == rows["first-series-game"]
            && after["second-series-game"] == rows["second-series-game"]
    );
    assert_eq!(client.get("/draft/session").json()["seriesGames"], personal);
}

#[test]
fn test_team_history_rename_keeps_group_identity_and_scope() {
    let sb = Sandbox::new();
    let owner = sb.user;
    let member = business(&sb, "cs_test_rename", "rename_member");
    let mut client = sb.client();
    let cup = json!({"id": "cup-one", "name": "Old Cup"});
    let legacy = merged(
        &draft_game("old-rename-game"),
        json!({"seriesName": "Original name", "tournament": cup, "winner": "A"}),
    );
    let rematch = merged(
        &draft_game("other-rename-game"),
        json!({"seriesName": "Final", "seriesId": "other-match", "tournament": cup}),
    );
    let team = json!({"owner_id": owner, "tier": "business"});
    assert_eq!(client.put("/draft/session", json!({"seriesGames": [legacy, rematch]})).status, 200);
    let personal = client.get("/draft/session").json()["seriesGames"].clone();
    let add = |c: &mut Client, game: &Value| {
        post(c, "/billing/team/history", &merged(&team, json!({"source_id": game["id"], "game": game})))
    };
    let rename = |c: &mut Client, id: &Value, target: &str, name: Value| {
        put(c, &format!("/billing/team/history/{id}/name"), &json!({"target": target, "name": name}))
    };

    assert_eq!(add(&mut client, &legacy).status, 204);
    assert_eq!(add(&mut client, &rematch).status, 204);
    let legacy_next = merged(&legacy, json!({"id": "old-rename-g2", "gameNumber": 2}));
    sb.sign_in(&mut client, member);
    assert_eq!(add(&mut client, &legacy_next).status, 204);
    let before = history(&mut client);
    let member_row = before["old-rename-g2"]["id"].clone();
    let owner_row = before["old-rename-game"]["id"].clone();
    assert_eq!(rename(&mut client, &member_row, "series", json!("Final")).status, 403);
    assert_eq!(rename(&mut client, &member_row, "tournament", json!("New Cup")).status, 403);
    assert_eq!(rename(&mut client, &member_row, "game", json!("Rematch notes")).status, 403);
    assert_eq!(rename(&mut client, &owner_row, "game", json!("Opening")).status, 403);
    assert_eq!(history(&mut client), before);

    sb.sign_in(&mut client, owner);
    assert_eq!(rename(&mut client, &owner_row, "series", Value::Null).status, 422);
    assert_eq!(rename(&mut client, &owner_row, "game", json!("x".repeat(65))).status, 422);
    assert_eq!(rename(&mut client, &owner_row, "tournament", json!("New Cup")).status, 204);
    assert_eq!(rename(&mut client, &owner_row, "series", json!("Final")).status, 204);
    assert_eq!(rename(&mut client, &owner_row, "game", json!("  Opening  ")).status, 204);
    let names = merged(&cup, json!({"name": "New Cup"}));
    let after = history(&mut client);
    let renamed = json!({"tournament": names, "seriesTitle": "Final", "gameName": "Opening", "gameNameShared": true});
    for id in ["old-rename-game", "old-rename-g2"] {
        assert_eq!(after[id]["game"], merged(&before[id]["game"], renamed.clone()), "{id}");
    }
    assert_eq!(
        after["other-rename-game"]["game"],
        merged(&before["other-rename-game"]["game"], json!({"tournament": names}))
    );
    assert_eq!(client.get("/draft/session").json()["seriesGames"], personal);

    let stale = merged(&legacy, json!({"id": "old-rename-g3", "gameNumber": 3}));
    let another_series = merged(&legacy, json!({"id": "new-rename-match", "seriesId": "more-match"}));
    assert_eq!(add(&mut client, &stale).status, 204);
    assert_eq!(add(&mut client, &another_series).status, 204);
    let current = history(&mut client);
    assert_eq!(current["old-rename-g3"]["game"]["seriesTitle"], "Final");
    assert_eq!(current["old-rename-g3"]["game"]["gameName"], "Opening");
    assert_eq!(current["new-rename-match"]["game"]["tournament"], names);
    assert!(current["new-rename-match"]["game"]["gameName"].is_null());

    assert_eq!(rename(&mut client, &owner_row, "game", Value::Null).status, 204);
    let g4 = merged(
        &legacy,
        json!({"id": "old-rename-g4", "gameNumber": 4, "gameName": "Stale name", "gameNameShared": true}),
    );
    assert_eq!(add(&mut client, &g4).status, 204);
    let current = history(&mut client);
    for id in ["old-rename-game", "old-rename-g2", "old-rename-g3", "old-rename-g4"] {
        assert!(current[id]["game"]["gameName"].is_null(), "{id}");
        assert_eq!(current[id]["game"]["gameNameShared"], json!(true), "{id}");
    }
}

#[test]
fn test_team_history_series_edit_keeps_side_mapping_and_legacy_identity() {
    let sb = Sandbox::new();
    let owner = sb.user;
    let member = business(&sb, "cs_test_series_edit", "series_editor");
    let mut client = sb.client();
    let group = json!({"owner_id": owner, "tier": "business"});
    let g1 = merged(
        &draft_game("legacy-side-g1"),
        json!({"seriesName": "", "blueTeamName": "Owls", "redTeamName": "Falcons", "blueSideTeam": "A", "winner": "A"}),
    );
    let g2 = merged(
        &g1,
        json!({"id": "legacy-side-g2", "gameNumber": 2, "blueTeamName": "Falcons", "redTeamName": "Owls", "blueSideTeam": "B", "winner": "B"}),
    );
    let tournament = json!({"id": "winter-cup", "name": "Winter Cup"});
    let rematch =
        merged(&g1, json!({"id": "side-rematch", "seriesId": "same-teams-new-series", "tournament": tournament}));
    let share = |c: &mut Client, game: &Value| {
        post(c, "/billing/team/history", &merged(&group, json!({"source_id": game["id"], "game": game})))
    };

    assert_eq!(share(&mut client, &g1).status, 204);
    assert_eq!(share(&mut client, &rematch).status, 204);
    sb.sign_in(&mut client, member);
    assert_eq!(share(&mut client, &g2).status, 204);
    let before = history(&mut client);
    let endpoint = format!("/billing/team/history/{}/series", before["legacy-side-g2"]["id"]);
    let edits = json!({
        "seriesTitle": "  Decider  ", "gameName": "Finals",
        "teams": {"teamAName": "New Owls", "teamBName": "New Falcons"},
        "tournament": merged(&tournament, json!({"name": "Stale name"})),
    });
    assert_eq!(put(&mut client, &endpoint, &edits).status, 403);
    assert_eq!(history(&mut client), before);
    sb.sign_in(&mut client, owner);
    assert_eq!(put(&mut client, &endpoint, &json!({"teams": {"teamAName": "Incomplete"}})).status, 422);
    assert_eq!(put(&mut client, &endpoint, &edits).status, 204);
    let after = history(&mut client);
    for game in [&g1, &g2] {
        let id = game["id"].as_str().unwrap();
        let (blue, red) =
            if game["blueSideTeam"] == "A" { ("New Owls", "New Falcons") } else { ("New Falcons", "New Owls") };
        let want = merged(
            &before[id]["game"],
            json!({
                "seriesName": "Owls vs Falcons", "seriesTitle": "Decider", "gameName": "Finals", "gameNameShared": true,
                "teamNamesShared": true, "blueTeamName": blue, "redTeamName": red, "tournament": tournament,
            }),
        );
        assert_eq!(after[id]["game"], want, "{id}");
    }
    assert_eq!(after["side-rematch"], before["side-rematch"]);

    let g3 = merged(&g2, json!({"id": "legacy-side-g3", "gameNumber": 3}));
    assert_eq!(share(&mut client, &g3).status, 204);
    let new_game = history(&mut client)["legacy-side-g3"]["game"].clone();
    assert!(new_game["blueTeamName"] == "New Falcons" && new_game["redTeamName"] == "New Owls");
    assert!(new_game["seriesName"] == "Owls vs Falcons" && new_game["gameName"] == "Finals");
    assert_eq!(new_game["tournament"], tournament);
    assert_eq!(put(&mut client, &endpoint, &json!({"seriesTitle": "Decider 2"})).status, 204);
    assert_eq!(history(&mut client)["legacy-side-g3"]["game"]["gameName"], "Finals");
    assert_eq!(history(&mut client)["legacy-side-g3"]["game"]["tournament"], tournament);

    assert_eq!(put(&mut client, &endpoint, &json!({"tournament": null})).status, 204);
    let last = history(&mut client);
    assert!(
        ["legacy-side-g1", "legacy-side-g2", "legacy-side-g3"]
            .iter()
            .all(|id| last[*id]["game"]["tournament"].is_null())
    );
    assert_eq!(last["side-rematch"], before["side-rematch"]);
}

#[test]
fn test_draft_sync_keeps_legacy_duplicate_heroes_without_sharing_invalid_games() {
    let sb = Sandbox::new();
    let owner = sb.user;
    let mut client = sb.client();
    let legacy = merged(
        &draft_game("legacy-duplicate"),
        json!({"seriesName": "Older series", "blueBans": ["Toro"], "bluePicks": ["Toro"], "gameNumber": 4, "winner": "A", "pickLanes": {"Toro": "Roam"}}),
    );
    let edited = merged(&draft_game("continued-series"), json!({"seriesId": "next-series", "seriesName": "Scrim"}));
    sb.app.call(
        "save_user_draft_state",
        json!({"user_id": owner, "payload": {"updatedAt": 100, "seriesGames": [edited, legacy]}, "updated_at": 100}),
    );
    let loaded = client.get("/draft/session");
    assert_eq!(loaded.status, 200);
    let games = loaded.json()["seriesGames"].clone();
    let (existing, previous) = (games[0].clone(), games[1].clone());
    assert!(previous["blueBans"] == json!(["Toro"]) && previous["bluePicks"] == json!(["Toro"]));

    let saved = client.put(
        "/draft/session",
        json!({
            "updatedAt": 200, "blueBans": ["Zip"],
            "globalBans": {"seriesId": "next-series", "seriesTitle": "Renamed scrim", "gameNumber": 2},
            "seriesGames": [merged(&existing, json!({"seriesTitle": "Renamed scrim"})), previous],
        }),
    );
    assert_eq!(saved.status, 200);
    let reloaded = client.get("/draft/session").json();
    assert_eq!(reloaded["seriesGames"][1], previous);
    assert_eq!(reloaded["seriesGames"][0]["seriesTitle"], "Renamed scrim");
    assert!(reloaded["blueBans"] == json!(["Zip"]) && reloaded["globalBans"]["gameNumber"] == 2);

    sb.pay(owner, "business", 30, 23900, "cs_test_legacy_draft", "pi_legacy_draft");
    let team = json!({"owner_id": owner, "tier": "business"});
    let batch = merged(&team, json!({"source_ids": [edited["id"], legacy["id"]]}));
    let rejected = post(&mut client, "/billing/team/history/batch", &batch);
    assert!(rejected.status == 422 && rejected.json()["detail"] == "invalid_team_game");
    let rejected = post(&mut client, "/billing/team/history", &merged(&team, json!({"source_id": legacy["id"]})));
    assert!(rejected.status == 422 && rejected.json()["detail"] == "invalid_team_game");
    assert_eq!(client.get("/billing/team/history").json(), json!([]));
}

#[test]
fn test_team_history_batch_series_copy_idempotent_and_atomic() {
    let sb = Sandbox::new();
    let owner = sb.user;
    sb.pay(owner, "business", 30, 23900, "cs_test_batch", "pi_batch");
    let mut client = sb.client();
    let g: Vec<Value> =
        (1..=6).map(|n| merged(&draft_game(&format!("series-g{n}")), json!({"gameNumber": n}))).collect();
    let id = |n: usize| g[n - 1]["id"].clone();
    assert_eq!(client.put("/draft/session", json!({"seriesGames": g[..4], "updatedAt": 1})).status, 200);
    let batch = |c: &mut Client, ids: Value, games: Option<Value>| {
        let mut body = json!({"owner_id": owner, "tier": "business", "source_ids": ids});
        if let Some(games) = games {
            body["games"] = games;
        }
        post(c, "/billing/team/history/batch", &body)
    };
    let count = |c: &mut Client| c.get("/billing/team/history").json().as_array().unwrap().len();

    // Three games of the series in order.
    let r = batch(&mut client, json!([id(1), id(2), id(3)]), None);
    assert_eq!(r.status, 200);
    assert_eq!(r.json(), json!({"copied": 3, "skipped": 0}));
    let order: Vec<Value> = client
        .get("/billing/team/history")
        .json()
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["game"]["id"].clone())
        .collect();
    assert_eq!(order, [id(3), id(2), id(1)]);
    // Copying them again changes nothing.
    let r = batch(&mut client, json!([id(1), id(2), id(3)]), None);
    assert_eq!((r.status, r.json()), (200, json!({"copied": 0, "skipped": 3})));
    // g3 is there already, g4 is new.
    let r = batch(&mut client, json!([id(3), id(4)]), None);
    assert_eq!((r.status, r.json()), (200, json!({"copied": 1, "skipped": 1})));
    assert_eq!(count(&mut client), 4);

    // All or nothing on history_full: one slot left, two new games fail with 409 and add nothing.
    let filler: Vec<Value> = (0..TEAM_HISTORY_LIMIT - 5).map(|n| draft_game(&format!("filler-{n}"))).collect();
    let ids: Vec<Value> = filler.iter().map(|x| x["id"].clone()).collect();
    sb.app.call(
        "save_team_games",
        json!({"user_id": owner, "owner_id": owner, "tier": "business", "game_ids": ids, "games": filler}),
    );
    assert_eq!(client.put("/draft/session", json!({"seriesGames": g, "updatedAt": 2})).status, 200);
    let full = batch(&mut client, json!([id(5), id(6)]), None);
    assert!(full.status == 409 && full.json()["detail"] == "history_full");
    assert_eq!(count(&mut client), TEAM_HISTORY_LIMIT - 1);

    // All or nothing on game_not_found: one real and one missing game add nothing, with room for both.
    let filler_entry = history(&mut client)["filler-0"]["id"].clone();
    assert_eq!(client.send("DELETE", &format!("/billing/team/history/{filler_entry}"), None, &[ORIGIN]).status, 204);
    let missing = batch(&mut client, json!([id(5), "nonexistent-game"]), None);
    assert!(missing.status == 404 && missing.json()["detail"] == "game_not_found");
    assert_eq!(count(&mut client), TEAM_HISTORY_LIMIT - 2);

    // A game sent along in the request works before PUT /draft/session has synced it.
    let g7 = merged(&draft_game("series-g7-unsynced"), json!({"gameNumber": 7}));
    let r = batch(&mut client, json!([g7["id"]]), Some(json!([g7])));
    assert_eq!((r.status, r.json()), (200, json!({"copied": 1, "skipped": 0})));
    assert_eq!(count(&mut client), TEAM_HISTORY_LIMIT - 1);

    // A game with a hero on both sides or more than 5 picks is refused.
    let dup_hero = merged(&draft_game("dup-hero-game"), json!({"bluePicks": ["Violet"], "redPicks": ["Violet"]}));
    assert_eq!(batch(&mut client, json!([dup_hero["id"]]), Some(json!([dup_hero]))).status, 422);
    let too_many = merged(
        &draft_game("too-many-picks"),
        json!({"bluePicks": ["Violet", "Tulen", "Thane", "Aoi", "Omen", "Florentino"]}),
    );
    assert_eq!(batch(&mut client, json!([too_many["id"]]), Some(json!([too_many]))).status, 422);
}

#[test]
fn test_team_and_personal_game_notes_and_tags() {
    let sb = Sandbox::new();
    let owner = sb.user;
    let member1 = business(&sb, "cs_test_notes", "notes_m1");
    let member2 = new_user(&sb.app, "notes_m2", Some("Member 2"));
    invite_and_accept(&sb.app, owner, member2, "notes_m2");

    let mut client = sb.client();

    // Personal draft session preserves notes and dedupes tags case-insensitively.
    let g = merged(
        &draft_game("notes-g1"),
        json!({
            "notes": "  Lost dragon lane early  ",
            "tags": ["Scrim", "scrim", "Tournament", "  "]
        }),
    );
    // Blank tag is rejected by min=1 after strip.
    assert_eq!(client.put("/draft/session", json!({"seriesGames": [g], "updatedAt": 1})).status, 422);

    let g = merged(
        &draft_game("notes-g1"),
        json!({
            "notes": "  Lost dragon lane early  ",
            "tags": ["Scrim", "scrim", "Tournament"]
        }),
    );
    assert_eq!(client.put("/draft/session", json!({"seriesGames": [g], "updatedAt": 1})).status, 200);
    let saved_personal = client.get("/draft/session").json()["seriesGames"][0].clone();
    assert_eq!(saved_personal["notes"], "Lost dragon lane early");
    assert_eq!(saved_personal["tags"], json!(["Scrim", "Tournament"]));

    // Member 1 shares a game to team history, updates own notes/tags, Member 2 is forbidden, Owner can edit.
    sb.sign_in(&mut client, member1);
    let m1_game = merged(&draft_game("notes-m1-g1"), json!({"notes": "Initial", "tags": ["Tryout"]}));
    assert_eq!(
        post(
            &mut client,
            "/billing/team/history",
            &json!({"owner_id": owner, "tier": "business", "source_id": "notes-m1-g1", "game": m1_game}),
        )
        .status,
        204
    );
    let entry_id = history(&mut client)["notes-m1-g1"]["id"].as_i64().unwrap();
    let endpoint = format!("/billing/team/history/{entry_id}/notes");

    // Author can edit.
    assert_eq!(
        put(&mut client, &endpoint, &json!({"notes": "  Updated by author ", "tags": ["Scrim", "SCRIM", "Bo3"]}))
            .status,
        204
    );
    let after_author = history(&mut client)["notes-m1-g1"]["game"].clone();
    assert_eq!(after_author["notes"], "Updated by author");
    assert_eq!(after_author["tags"], json!(["Scrim", "Bo3"]));

    // Other non-owner member is forbidden.
    sb.sign_in(&mut client, member2);
    let forbidden = put(&mut client, &endpoint, &json!({"notes": "nope"}));
    assert!(forbidden.status == 403 && forbidden.json()["detail"] == "owner_required");

    // Owner can edit and partial update preserves omitted fields.
    sb.sign_in(&mut client, owner);
    assert_eq!(put(&mut client, &endpoint, &json!({"tags": ["Tournament"]})).status, 204);
    let after_owner = history(&mut client)["notes-m1-g1"]["game"].clone();
    assert_eq!(after_owner["notes"], "Updated by author");
    assert_eq!(after_owner["tags"], json!(["Tournament"]));

    // Validation bounds: note > 500 chars or > 8 tags -> 422.
    assert_eq!(put(&mut client, &endpoint, &json!({"notes": "a".repeat(501)})).status, 422);
    let nine_tags: Vec<String> = (1..=9).map(|i| format!("tag{i}")).collect();
    assert_eq!(put(&mut client, &endpoint, &json!({"tags": nine_tags})).status, 422);
}
