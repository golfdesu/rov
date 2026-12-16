//! Inbox, pass reminders, the game plan and coach-brief quotas (moved from the old tests/test_inbox_game_plan.py). The coach
//! brief route itself is in tests/coach.rs; macro scoring and the knowledge file in rov-core/tests/game_plan_rules.rs.

use std::sync::LazyLock;

use serde_json::{Value, json};

use crate::common::{Client, TestApp, call_on, open_db, temp_dir};

const LANES: [&str; 5] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
const COACH_BRIEF_CACHE_TTL_SECONDS: i64 = 30 * 86400;

static APP: LazyLock<TestApp> = LazyLock::new(|| TestApp::shared("game_plan"));

fn now_s() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

fn price_satang(tier: &str, days: i64) -> i64 {
    match (tier, days) {
        ("pro", 7) => 1900,
        ("pro", 30) => 5900,
        ("pro", 90) => 13900,
        ("duo", 30) => 10900,
        ("duo", 90) => 25900,
        ("team_pro", 30) => 23900,
        ("team_pro", 90) => 56900,
        _ => panic!("no price"),
    }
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

fn ids(items: &Value) -> Vec<Value> {
    items.as_array().unwrap().iter().map(|m| m["id"].clone()).collect()
}

fn messages(client: &mut Client, path: &str) -> Vec<Value> {
    client.get(path).json()["messages"].as_array().unwrap().clone()
}

fn inbox(client: &mut Client) -> Vec<Value> {
    messages(client, "/inbox")
}

/// An account and a client signed in as it, from its own address.
fn account<'a>(app: &'a TestApp, name: &str) -> (i64, Client<'a>) {
    let id = app.register(name)["id"].as_i64().unwrap();
    (id, app.signed_in(id).with_fresh_ip())
}

fn set_pass(app: &TestApp, user_id: i64, tier: &str, expires_at: i64) {
    app.sql()
        .execute(
            "INSERT INTO billing_passes (user_id, tier, expires_at) VALUES (?, ?, ?) \
             ON CONFLICT(user_id) DO UPDATE SET tier = excluded.tier, expires_at = excluded.expires_at",
            (user_id, tier, expires_at),
        )
        .unwrap();
}

fn register_over_http(client: &mut Client, username: &str) {
    let r = client.post("/auth/register", json!({"username": username, "password": "inbox-test-password"}));
    assert!(r.status < 300, "{}", r.text());
}

fn with(base: &Value, changes: Value) -> Value {
    let mut out = base.clone();
    for (k, v) in changes.as_object().unwrap() {
        out[k] = v.clone();
    }
    out
}

#[test]
fn test_inbox_broadcasts_private_replies_and_read_state() {
    let app = TestApp::with(|c| c.admin_usernames = vec!["inbox_owner".into()]);
    let mut owner = app.client().with_fresh_ip();
    let mut member = app.client().with_fresh_ip();
    let mut other = app.client().with_fresh_ip();
    let mut guest = app.client().with_fresh_ip();
    register_over_http(&mut owner, "inbox_owner");
    register_over_http(&mut member, "inbox_member");
    register_over_http(&mut other, "inbox_other");
    let member_id = member.get("/auth/me").json()["user"]["id"].clone();
    let feedback =
        member.post("/feedback", json!({"message": "Could you show a teamfight plan?"})).json()["id"].clone();
    let guest_feedback = guest.post("/feedback", json!({"message": "A guest suggestion"})).json()["id"].clone();
    let path = "/admin/inbox/messages";
    let broadcast = json!({"title": "Game plan update", "body": "Game plans are ready.", "category": "update"});

    for client in [&mut guest, &mut member, &mut other] {
        assert_eq!(client.get(path).status, 404);
        assert_eq!(client.post(path, broadcast.clone()).status, 404);
        assert_eq!(client.get("/admin/feedback").status, 404);
    }
    assert_eq!(guest.post("/inbox/read", json!({})).status, 401);
    assert_eq!(member.send("GET", "/inbox", None, &[("X-Expected-User", "inbox_other")]).status, 409);
    assert_eq!(owner.post(path, with(&broadcast, json!({"title": " "}))).status, 422);
    assert_eq!(owner.post(path, with(&broadcast, json!({"body": "x".repeat(2001)}))).status, 422);
    assert_eq!(owner.post(path, with(&broadcast, json!({"target_username": "missing_user"}))).status, 404);
    assert_eq!(owner.post(path, with(&broadcast, json!({"category": "direct"}))).status, 422);

    let sent = owner.post(path, broadcast.clone());
    assert_eq!(sent.status, 201, "{}", sent.text());
    let broadcast_id = sent.json()["id"].clone();
    let reply = json!({"title": "Reply", "body": "Thanks for the idea.", "category": "direct"});
    let to_other = with(&reply, json!({"target_username": "@inbox_other", "reply_to_feedback_id": feedback}));
    assert_eq!(owner.post(path, to_other).status, 422);
    let guest_reply = with(&reply, json!({"target_user_id": member_id, "reply_to_feedback_id": guest_feedback}));
    assert_eq!(owner.post(path, guest_reply).status, 422);
    let sent = owner.post(path, with(&reply, json!({"target_user_id": member_id, "reply_to_feedback_id": feedback})));
    assert_eq!(sent.status, 201, "{}", sent.text());
    let reply_id = sent.json()["id"].clone();
    let sent = owner.post(path, with(&reply, json!({"target_username": "@INBOX_OTHER", "title": "Private note"})));
    assert_eq!(sent.status, 201, "{}", sent.text());
    let other_id = sent.json()["id"].clone();
    assert_eq!(ids(&owner.get(path).json()), [other_id, reply_id.clone(), broadcast_id.clone()]);

    let guest_result = guest.get("/inbox");
    assert_eq!(guest_result.header("cache-control"), Some("no-store"));
    assert_eq!(ids(&guest_result.json()["messages"]), std::slice::from_ref(&broadcast_id));
    assert_eq!(ids(&member.get("/inbox?guest=true").json()["messages"]), std::slice::from_ref(&broadcast_id));
    let member_feed = member.get("/inbox").json();
    assert_eq!(member_feed["unread_count"], json!(2));
    assert_eq!(ids(&member_feed["messages"]), [reply_id.clone(), broadcast_id]);
    assert_eq!(member_feed["messages"][0]["quoted_feedback"], "Could you show a teamfight plan?");
    assert_eq!(member_feed["messages"][1]["quoted_feedback"], Value::Null);

    assert_eq!(other.post("/inbox/read", json!({"message_ids": [reply_id]})).status, 204);
    assert_eq!(other.get("/inbox").json()["unread_count"], json!(2));
    assert_eq!(other.post("/inbox/read", json!({})).status, 204);
    assert_eq!(other.get("/inbox").json()["unread_count"], json!(0));
    for _ in 0..2 {
        assert_eq!(member.post("/inbox/read", json!({"message_ids": [reply_id]})).status, 204);
    }
    let read_feed = member.get("/inbox").json();
    assert_eq!(read_feed["unread_count"], json!(1));
    assert_eq!(read_feed["messages"][0]["is_read"], json!(true));
    assert_eq!(read_feed["messages"][1]["is_read"], json!(false));
    assert_eq!(guest.get("/inbox").json()["messages"][0]["is_read"], json!(false));

    let items = owner.get("/admin/feedback").json()["items"].as_array().unwrap().clone();
    let find = |id: &Value| items.iter().find(|i| &i["id"] == id).unwrap().clone();
    let (fb, gfb) = (find(&feedback), find(&guest_feedback));
    assert_eq!(fb["user_id"], member_id);
    assert_eq!(fb["reply_count"], json!(1));
    assert_eq!(fb["last_replied_at"], member_feed["messages"][0]["created_at"]);
    assert_eq!(gfb["user_id"], Value::Null);
    assert_eq!(gfb["reply_count"], json!(0));
    assert_eq!(read_feed["messages"][0]["is_broadcast"], json!(false));
    assert_eq!(read_feed["messages"][1]["is_broadcast"], json!(true));
}

#[test]
fn test_inbox_announcement_delete_and_pre_signup_unread_cap() {
    let app = TestApp::with(|c| c.admin_usernames = vec!["ann_owner".into()]);
    let mut owner = app.client().with_fresh_ip();
    let mut member = app.client().with_fresh_ip();
    let mut late_user = app.client().with_fresh_ip();
    let mut guest = app.client().with_fresh_ip();
    register_over_http(&mut owner, "ann_owner");
    register_over_http(&mut member, "ann_member");
    let path = "/admin/inbox/messages";
    let first = owner.post(path, json!({"title": "Patch 1", "body": "Older note", "category": "update"})).json();
    let second = owner.post(path, json!({"title": "Patch 2", "body": "Latest note", "category": "promo"})).json();

    // Existing member sees both broadcasts as unread.
    let member_feed = member.get("/inbox").json();
    assert_eq!(member_feed["messages"].as_array().unwrap().len(), 2);
    assert_eq!(member_feed["unread_count"], json!(2));
    assert!(member_feed["messages"].as_array().unwrap().iter().all(|m| m["is_broadcast"] == json!(true)));

    // Guest sees both announcements but only 1 unread badge.
    let guest_feed = guest.get("/inbox").json();
    assert_eq!(guest_feed["messages"].as_array().unwrap().len(), 2);
    assert_eq!(guest_feed["unread_count"], json!(1));
    assert_eq!(
        (&guest_feed["messages"][0]["is_read"], &guest_feed["messages"][1]["is_read"]),
        (&json!(false), &json!(true))
    );

    // A user who signs up after announcements sees both pinned announcements, but unread_count is capped at 1.
    register_over_http(&mut late_user, "ann_late");
    let late_id = late_user.get("/auth/me").json()["user"]["id"].as_i64().unwrap();
    app.sql().execute("UPDATE users SET created_at = ? WHERE id = ?", (now_s() + 10, late_id)).unwrap();
    let late_feed = late_user.get("/inbox").json();
    assert_eq!(ids(&late_feed["messages"]), [second["id"].clone(), first["id"].clone()]);
    assert_eq!(late_feed["unread_count"], json!(1));
    assert_eq!(
        (&late_feed["messages"][0]["is_read"], &late_feed["messages"][1]["is_read"]),
        (&json!(false), &json!(true))
    );

    // Non-admin cannot delete; admin can delete an announcement and it disappears from everyone's inbox.
    let delete_path = format!("{path}/{}", first["id"]);
    assert_eq!(member.delete(&delete_path).status, 404);
    assert_eq!(owner.delete(&delete_path).status, 200);
    assert_eq!(owner.delete(&delete_path).status, 404);
    assert_eq!(ids(&member.get("/inbox").json()["messages"]), [second["id"].clone()]);
}

fn draft() -> Value {
    json!({
        "blue_picks": ["Airi", "Nakroth", "Krixi", "Violet", "Lumburr"],
        "red_picks": ["Maloch", "Kriknak", "Aleister", "Hayate", "Helen"],
        "blue_bans": ["Zip", "Rouie", "Paine", "Yue"],
        "red_bans": ["Bijan", "Yena", "Zata", "Florentino"],
        "pick_lanes": {
            "Airi": "DS_Lane", "Nakroth": "Jungle", "Krixi": "Mid", "Violet": "Dragon_Lane", "Lumburr": "Roam",
            "Maloch": "DS_Lane", "Kriknak": "Jungle", "Aleister": "Mid", "Hayate": "Dragon_Lane", "Helen": "Roam",
        },
    })
}

fn plan(body: Value) -> crate::common::Resp {
    APP.client().post("/draft/game-plan", body)
}

fn plan_ok(body: Value) -> Value {
    let r = plan(body);
    assert_eq!(r.status, 200, "{}", r.text());
    r.json()
}

/// The lanes of these picks in order (blue then red: DS, JG, Mid, DL, Roam each).
fn lanes_of(blue: &[&str], red: &[&str]) -> Value {
    let mut m = serde_json::Map::new();
    for (hero, lane) in blue.iter().chain(red).zip(LANES.iter().chain(&LANES)) {
        m.insert((*hero).into(), json!(lane));
    }
    Value::Object(m)
}

fn board(blue: &[&str], red: &[&str], extra: Value) -> Value {
    with(&json!({"blue_picks": blue, "red_picks": red, "pick_lanes": lanes_of(blue, red)}), extra)
}

fn call_of<'a>(plan: &'a Value, key: &str, kind: &str) -> &'a Value {
    plan[key].as_array().unwrap().iter().find(|c| c["kind"] == kind).unwrap()
}

fn alert_heroes(plan: &Value, kind: &str) -> Vec<Value> {
    plan["alerts"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a["kind"] == kind)
        .flat_map(|a| a["heroes"].as_array().unwrap().clone())
        .collect()
}

#[test]
fn test_game_plan_is_deterministic_and_flips_roles_from_final_picks() {
    let blue = plan(with(&draft(), json!({"perspective": "blue", "lang": "en"})));
    assert_eq!(blue.status, 200, "{}", blue.text());
    assert_eq!(blue.header("cache-control"), Some("no-store"));
    assert_eq!(blue.json(), plan_ok(with(&draft(), json!({"perspective": "blue", "lang": "en"}))));
    let (b, r) = (blue.json(), plan_ok(with(&draft(), json!({"perspective": "red", "lang": "th"}))));
    let phases: Vec<&Value> = b["tempo"].as_array().unwrap().iter().map(|t| &t["phase"]).collect();
    assert_eq!(phases, [&json!("early"), &json!("mid"), &json!("late")]);
    assert_eq!(b["lanes"].as_array().unwrap().len(), 5);
    assert_eq!(b["lanes"][3]["ally"], "Violet");
    assert_eq!(r["lanes"][3]["ally"], "Hayate");
    let flip = |e: &Value| match e.as_str().unwrap() {
        "strong" => "weak",
        "weak" => "strong",
        other => {
            if other == "even" {
                "even"
            } else {
                panic!("{other}")
            }
        }
    };
    for (ally, opposing) in b["lanes"].as_array().unwrap().iter().zip(r["lanes"].as_array().unwrap()) {
        assert_eq!((&ally["ally"], &ally["enemy"]), (&opposing["enemy"], &opposing["ally"]));
        assert_eq!(opposing["edge"], flip(&ally["edge"]));
    }
    assert_eq!(r["ally_archetype"], b["enemy_archetype"]);
    assert_eq!(r["enemy_archetype"], b["ally_archetype"]);
    assert!(alert_heroes(&b, "suppress").contains(&json!("Aleister")));
    assert!(alert_heroes(&b, "anti_heal").contains(&json!("Helen")));
    assert!(!alert_heroes(&b, "cleanse").contains(&json!("Aleister")));
    let combos = b["combos"].as_array().unwrap();
    assert!((1..=2).contains(&combos.len()));
    let blue_picks = draft()["blue_picks"].clone();
    for pair in combos {
        for hero in pair["heroes"].as_array().unwrap() {
            assert!(blue_picks.as_array().unwrap().contains(hero));
        }
    }
    assert!(b["teamfight_plan"].as_str().unwrap().is_ascii());
    assert!(!r["teamfight_plan"].as_str().unwrap().is_ascii());
}

#[test]
fn test_game_plan_validation_keeps_legacy_bans_and_handles_lane_conflicts() {
    let d = draft();
    let four: Vec<Value> = d["blue_picks"].as_array().unwrap()[..4].to_vec();
    assert_eq!(plan(with(&d, json!({"blue_picks": four}))).status, 422);
    let mut red = d["red_picks"].as_array().unwrap().clone();
    red[0] = json!("airi");
    assert_eq!(plan(with(&d, json!({"red_picks": red}))).status, 422);
    assert_eq!(plan(with(&d, json!({"pick_lanes": {"Zip": "Mid"}}))).status, 422);
    assert_eq!(plan(with(&d, json!({"blue_bans": ["Unknown hero"]}))).status, 422);
    let lanes = with(&d["pick_lanes"], json!({"Airi": "Mid"}));
    let res = plan_ok(with(&d, json!({"blue_bans": ["Violet"], "pick_lanes": lanes})));
    let mid = res["lanes"].as_array().unwrap().iter().find(|l| l["lane"] == "Mid").unwrap().clone();
    assert_eq!(mid, json!({"lane": "Mid", "ally": null, "enemy": "Aleister", "edge": "unassigned"}));
}

#[test]
fn test_game_plan_assigns_flex_picks_to_open_lanes_and_preserves_manual_picks() {
    let d = draft();
    let mut red_lanes = serde_json::Map::new();
    for hero in d["red_picks"].as_array().unwrap() {
        let h = hero.as_str().unwrap();
        red_lanes.insert(h.into(), d["pick_lanes"][h].clone());
    }
    let payload = with(
        &d,
        json!({"blue_picks": ["Airi", "Yena", "Krixi", "Violet", "Lumburr"], "pick_lanes": Value::Object(red_lanes)}),
    );
    // Airi and Yena both play DS_Lane first.
    let inferred = plan_ok(payload.clone());
    let by_lane: serde_json::Map<String, Value> = inferred["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["lane"].as_str().unwrap().to_string(), r["ally"].clone()))
        .collect();
    assert_eq!(
        Value::Object(by_lane),
        json!({"DS_Lane": "Yena", "Jungle": "Airi", "Mid": "Krixi", "Dragon_Lane": "Violet", "Roam": "Lumburr"})
    );
    let mut reversed = payload["blue_picks"].as_array().unwrap().clone();
    reversed.reverse();
    assert_eq!(plan_ok(with(&payload, json!({"blue_picks": reversed}))), inferred);

    let manual =
        plan_ok(with(&payload, json!({"pick_lanes": with(&payload["pick_lanes"], json!({"Airi": "DS_Lane"}))})));
    let allies: Vec<&Value> = manual["lanes"].as_array().unwrap().iter().map(|r| &r["ally"]).collect();
    assert_eq!(allies, [&json!("Airi"), &json!("Yena"), &json!("Krixi"), &json!("Violet"), &json!("Lumburr")]);
}

#[test]
fn test_early_macro_calls_flip_for_a_late_jungle_matchup() {
    let blue = ["Airi", "Ryoma", "Krixi", "Violet", "Ormarr"];
    let red = ["Maloch", "Zill", "Aleister", "Hayate", "Helen"];
    let payload = board(&blue, &red, json!({"lang": "en"}));
    let all: Vec<Value> = blue.iter().chain(&red).map(|h| json!(h)).collect();
    let kinds = ["mid_prio", "river_control", "jungle_invade", "first_objective"];
    for (side, expected) in [("blue", "advantage"), ("red", "caution")] {
        let result = plan_ok(with(&payload, json!({"perspective": side})));
        let calls = result["early_macro"].as_array().unwrap();
        let got: Vec<&str> = calls.iter().map(|c| c["kind"].as_str().unwrap()).collect();
        assert_eq!(got, kinds);
        for call in calls {
            assert!(["advantage", "caution", "even"].contains(&call["status"].as_str().unwrap()));
            assert!(!call["headline"].as_str().unwrap().is_empty() && !call["detail"].as_str().unwrap().is_empty());
            let heroes = call["heroes"].as_array().unwrap();
            assert!(!heroes.is_empty() && heroes.iter().all(|h| all.contains(h)));
        }
        for call in calls.iter().filter(|c| c["kind"] == "river_control" || c["kind"] == "jungle_invade") {
            assert_eq!(call["status"], expected, "{side}");
        }
        let want =
            if side == "blue" { json!(["Krixi", "Ryoma", "Ormarr"]) } else { json!(["Aleister", "Zill", "Helen"]) };
        assert_eq!(calls[1]["heroes"], want);
    }
    let conflicting = with(&payload, json!({"pick_lanes": with(&payload["pick_lanes"], json!({"Airi": "Mid"}))}));
    let result = plan_ok(conflicting);
    for call in result["early_macro"].as_array().unwrap() {
        assert!(call["status"] == "caution" && call["detail"].as_str().unwrap().contains("unclear lane"));
    }
}

#[test]
fn test_game_plan_avoids_false_sustain_alerts_and_includes_mid_late_macro() {
    let blue = ["Yena", "Aoi", "Ignis", "Valhein", "Rouie"];
    let red = ["Florentino", "Nakroth", "Krixi", "Hayate", "Thane"];
    let p = plan_ok(board(&blue, &red, json!({"perspective": "blue", "lang": "en"})));
    assert_ne!(p["enemy_archetype"], "hyper_sustain");
    let first_anti_heal =
        p["alerts"].as_array().unwrap().iter().find(|a| a["kind"] == "anti_heal").map(|a| a["heroes"].clone());
    assert_eq!(first_anti_heal.unwrap_or(json!([])), json!(["Florentino"]));
    let mid_late = p["mid_late_macro"].as_array().unwrap();
    let kinds: Vec<&str> = mid_late.iter().map(|c| c["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["split_push", "objective_setup", "global_pressure"]);
    for call in mid_late {
        assert!(["advantage", "caution", "even"].contains(&call["status"].as_str().unwrap()));
        assert!(!call["headline"].as_str().unwrap().is_empty() && !call["detail"].as_str().unwrap().is_empty());
    }
    let global = &mid_late[2];
    assert_eq!(global["status"], "advantage");
    assert!(global["heroes"].as_array().unwrap().contains(&json!("Rouie")));
    assert!(global["detail"].as_str().unwrap().contains("Rouie"));

    let healer_red = ["Florentino", "Nakroth", "Krixi", "Hayate", "Helen"];
    let healer = plan_ok(board(&blue, &healer_red, json!({"perspective": "blue", "lang": "en"})));
    assert_eq!(healer["enemy_archetype"], "hyper_sustain");
    let mut anti_heal: Vec<String> = healer["alerts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["kind"] == "anti_heal")
        .map(|a| a["heroes"].as_array().unwrap().iter().map(|h| h.as_str().unwrap().to_string()).collect())
        .unwrap_or_default();
    anti_heal.sort();
    anti_heal.dedup();
    assert_eq!(anti_heal, ["Florentino", "Helen"]);
}

#[test]
fn test_macro_knowledge_powers_playbooks_buff_calls_and_patch_timers() {
    let blue = ["Airi", "Ryoma", "Krixi", "Valhein", "Rouie"];
    let red = ["Maloch", "Nakroth", "Veera", "Hayate", "Alice"];
    let en = plan_ok(board(&blue, &red, json!({"perspective": "blue", "lang": "en"})));
    assert!(en["combos"].as_array().unwrap().iter().any(|c| {
        let mut heroes: Vec<&str> = c["heroes"].as_array().unwrap().iter().map(|h| h.as_str().unwrap()).collect();
        heroes.sort();
        heroes == ["Rouie", "Valhein"] && c["note"].as_str().is_some_and(|n| !n.is_empty() && n.contains("Rouie"))
    }));
    let invade = call_of(&en, "early_macro", "jungle_invade");
    assert!(invade["status"] == "advantage" && invade["detail"].as_str().unwrap().contains("Blue"));
    assert!(call_of(&en, "early_macro", "first_objective")["detail"].as_str().unwrap().contains("2:00"));
    let caution_blue = ["Ryoma", "Ormarr", "Dirak", "Valhein", "TeeMee"];
    let caution_red = ["Marja", "Murad", "Lauriel", "Hayate", "Alice"];
    let caution = plan_ok(board(&caution_blue, &caution_red, json!({"perspective": "red", "lang": "th"})));
    let obj = call_of(&caution, "early_macro", "first_objective");
    assert_eq!(obj["status"], "caution");
    let detail = obj["detail"].as_str().unwrap();
    assert!(detail.contains("4:00") && !detail.contains("3:00"));
    assert!(call_of(&en, "mid_late_macro", "objective_setup")["detail"].as_str().unwrap().contains("8:00"));

    let red_th = plan_ok(board(&blue, &red, json!({"perspective": "red", "lang": "th"})));
    let invade_th = call_of(&red_th, "early_macro", "jungle_invade");
    assert!(invade_th["status"] == "caution" && invade_th["detail"].as_str().unwrap().contains("บัฟฟ้า"));
}

#[test]
fn test_lane_tempo_and_macro_calls_flip_with_perspective() {
    let blue = ["Ryoma", "Keera", "Lorion", "Capheny", "TeeMee"];
    let red = ["Marja", "Billow", "Rouie", "Hayate", "Toro"];
    let bp = plan_ok(board(&blue, &red, json!({"perspective": "blue"})));
    let rp = plan_ok(board(&blue, &red, json!({"perspective": "red"})));
    fn edge_flip(s: &str) -> &str {
        match s {
            "strong" => "weak",
            "weak" => "strong",
            x => x,
        }
    }
    fn adv_flip(s: &str) -> &str {
        match s {
            "ally" => "enemy",
            "enemy" => "ally",
            x => x,
        }
    }
    fn macro_flip(s: &str) -> &str {
        match s {
            "advantage" => "caution",
            "caution" => "advantage",
            x => x,
        }
    }
    let col = |p: &Value, key: &str, field: &str| -> Vec<String> {
        p[key].as_array().unwrap().iter().map(|r| r[field].as_str().unwrap().to_string()).collect()
    };
    let flipped: Vec<String> = col(&bp, "lanes", "edge").iter().map(|e| edge_flip(e).to_string()).collect();
    assert_eq!(flipped, col(&rp, "lanes", "edge"));
    let flipped: Vec<String> = col(&bp, "tempo", "advantage").iter().map(|e| adv_flip(e).to_string()).collect();
    assert_eq!(flipped, col(&rp, "tempo", "advantage"));
    for key in ["early_macro", "mid_late_macro"] {
        let flipped: Vec<String> = col(&bp, key, "status").iter().map(|e| macro_flip(e).to_string()).collect();
        assert_eq!(flipped, col(&rp, key, "status"), "{key}");
    }

    // Eland'orr in Dragon Lane surfaces Roar early-trade & Dragon burn call while preserving symmetry.
    let el_blue = ["Ryoma", "Ormarr", "Dirak", "Eland'orr", "Aya"];
    let el_red = ["Marja", "Murad", "Lauriel", "Yorn", "Alice"];
    let ally = plan_ok(board(&el_blue, &el_red, json!({"perspective": "blue", "lang": "th"})));
    let enemy = plan_ok(board(&el_blue, &el_red, json!({"perspective": "red", "lang": "en"})));
    let (a, e) = (call_of(&ally, "early_macro", "first_objective"), call_of(&enemy, "early_macro", "first_objective"));
    let (ad, ed) = (a["detail"].as_str().unwrap(), e["detail"].as_str().unwrap());
    assert!(ad.contains("Eland'orr") && ad.contains("หัวร้อน"));
    assert!(ed.contains("Eland'orr") && ed.contains("Roar"));
    assert_eq!(macro_flip(a["status"].as_str().unwrap()), e["status"].as_str().unwrap());
}

#[test]
fn test_billing_settlement_sends_one_private_notice() {
    let app = TestApp::new();
    let (buyer_id, mut buyer) = account(&app, "inbox_buyer");
    let (closed_id, mut other) = account(&app, "inbox_other_buyer");
    let order = app.call(
        "reserve_billing_order",
        json!({"user_id": buyer_id, "tier": "pro", "days": 30, "amount": 4900, "origin": "http://localhost"}),
    );
    for _ in 0..3 {
        app.call(
            "settle_billing_order",
            json!({"order_id": order["id"], "session_id": "session-paid", "amount": 4900, "payment_id": "payment-paid"}),
        );
    }
    let closed = app.call(
        "reserve_billing_order",
        json!({"user_id": closed_id, "tier": "duo", "days": 90, "amount": 10000, "origin": "http://localhost"}),
    );
    app.call(
        "settle_billing_order",
        json!({"order_id": closed["id"], "session_id": "session-closed", "amount": 10000, "payment_id": null}),
    );

    let msgs = inbox(&mut buyer);
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0]["category"], "billing");
    let body = msgs[0]["body"].as_str().unwrap();
    assert!(body.contains("30-day Pro") && body.contains("UTC+7"));
    assert!(msgs[0]["title_th"].as_str().unwrap().contains("PromptPay"));
    assert_eq!(app.call("get_billing_order", json!({"user_id": buyer_id, "order_id": order["id"]}))["status"], "paid");
    assert!(inbox(&mut other).is_empty());
    assert!(inbox(&mut app.client().with_fresh_ip()).is_empty());
}

#[test]
fn test_invite_notifies_once_per_active_invite_and_can_be_resent() {
    let app = TestApp::new();
    let (owner_id, mut owner) = account(&app, "inbox_team_owner");
    let (invitee_id, mut invitee) = account(&app, "inbox_invitee");
    set_pass(&app, owner_id, "team_pro", now_s() + 5 * 86400);
    let invite = || app.call("invite_team_member", json!({"owner_id": owner_id, "username": "inbox_invitee"}));
    invite();
    invite();
    let msgs = inbox(&mut invitee);
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0]["category"], "direct");
    let body = msgs[0]["body"].as_str().unwrap();
    assert!(body.contains("@inbox_team_owner") && body.contains("Business") && body.contains("Manage Team"));
    assert!(inbox(&mut owner).is_empty());
    app.call("manage_team_member", json!({"owner_id": owner_id, "member_id": invitee_id, "revoke_invite": true}));
    assert_eq!(invitee.get("/inbox").json(), json!({"messages": [], "unread_count": 0}));
    invite();
    let resent = inbox(&mut invitee);
    assert!(resent.len() == 1 && resent[0]["id"] != msgs[0]["id"]);
    app.sql().execute("UPDATE team_invites SET expires_at = ? WHERE user_id = ?", (now_s() - 1, invitee_id)).unwrap();
    assert!(inbox(&mut invitee).is_empty());

    invite();
    app.call("respond_to_team_invite", json!({"user_id": invitee_id, "owner_id": owner_id, "accept": true}));
    assert_eq!(inbox(&mut invitee).len(), 1);
}

#[test]
fn test_expiry_reminder_window_promo_and_deduplication() {
    let app = TestApp::new();
    let (paid_id, mut paid) = account(&app, "inbox_expiring");
    let (promo_id, mut promo) = account(&app, "inbox_promo");
    let now = now_s();
    set_pass(&app, paid_id, "pro", now + 3 * 86400 + 120);
    assert!(inbox(&mut paid).is_empty());
    set_pass(&app, paid_id, "pro", now + 3 * 86400);
    app.call("claim_free_pro_promo", json!({"user_id": promo_id, "expires_at": now + 3600}));
    for (client, category) in [(&mut paid, "billing"), (&mut promo, "promo")] {
        for _ in 0..3 {
            let msgs = inbox(client);
            assert_eq!(msgs.len(), 1, "{category}");
            assert_eq!(msgs[0]["category"], category);
            assert_eq!(msgs[0]["title"], "Your pass expires soon");
        }
    }
    set_pass(&app, paid_id, "pro", now + 3 * 86400 - 60);
    assert_eq!(inbox(&mut paid).len(), 2);
    assert!(messages(&mut promo, "/inbox?guest=true").is_empty());
}

#[test]
fn test_paid_pass_reminder_shows_real_usage_prices_and_renewal_rule() {
    // The text says "after it expires" (a pass cannot be renewed early). If that rule changes, update the text.
    let app = TestApp::new();
    let real_now = now_s();
    let reminder = |name: &str, tier: &str, days: i64, games: &[(i64, i64)]| -> Value {
        let (user_id, mut client) = account(&app, name);
        let amount = price_satang(tier, days);
        let order = app.call(
            "reserve_billing_order",
            json!({"user_id": user_id, "tier": tier, "days": days, "amount": amount, "origin": "http://localhost:3000"}),
        );
        app.call(
            "settle_billing_order",
            json!({"order_id": order["id"], "session_id": format!("cs_{name}"), "amount": amount,
                   "payment_id": format!("pi_{name}")}),
        );
        let expires_at = real_now + 2 * 86400;
        let conn = app.sql();
        conn.execute(
            "UPDATE billing_passes SET expires_at = ?, paid_until = ? WHERE user_id = ?",
            (expires_at, expires_at, user_id),
        )
        .unwrap();
        for (days_ago, count) in games {
            conn.execute(
                "INSERT INTO user_usage_daily (user_id, usage_date, last_seen_at, rank_game_count) VALUES (?, ?, ?, ?)",
                (user_id, bangkok_date(real_now - days_ago * 86400), real_now, count),
            )
            .unwrap();
        }
        let found: Vec<Value> =
            inbox(&mut client).into_iter().filter(|m| m["title"].as_str().unwrap().contains("expires soon")).collect();
        assert_eq!(found.len(), 1, "{name}");
        found[0].clone()
    };

    let active = reminder("weekly_active", "pro", 7, &[(0, 5), (6, 7), (7, 90)]);
    assert_eq!(active["title_th"], "Pro ของคุณใกล้หมดอายุ");
    let (th, en) = (active["body_th"].as_str().unwrap(), active["body"].as_str().unwrap());
    for part in ["คุณใช้หน้าแรงค์ไป 12 เกม", "หลังหมดอายุ ต่อได้ที่หน้าแพ็กเกจ", "30 วัน 59 บาท", "วันละไม่เกิน 2 บาท", "7 วัน 19 บาท"]
    {
        assert!(th.contains(part), "{part}");
    }
    for part in
        ["for 12 games", "after it expires", "30 days cost 59 baht", "at most 2 baht a day", "7 days cost 19 baht"]
    {
        assert!(en.contains(part), "{part}");
    }
    let quiet = reminder("weekly_quiet", "pro", 7, &[(0, 2)]);
    let qt = quiet["body_th"].as_str().unwrap();
    assert!(!qt.contains("เกม") && qt.contains("59 บาท"));
    let monthly = reminder("monthly_buyer", "pro", 30, &[(0, 9)]);
    let mt = monthly["body_th"].as_str().unwrap();
    assert!(!mt.contains("บาท") && mt.contains("หลังหมดอายุ"));
    assert_eq!(reminder("business_buyer", "team_pro", 90, &[])["title"], "Your Business pass expires soon");
}

#[test]
fn test_team_member_gets_one_expiry_reminder_for_owners_pass() {
    let app = TestApp::new();
    let (owner_id, _owner) = account(&app, "inbox_pass_owner");
    let (member_id, mut member) = account(&app, "inbox_pass_member");
    let now = now_s();
    let categories =
        |client: &mut Client| -> Vec<Value> { inbox(client).iter().map(|m| m["category"].clone()).collect() };
    set_pass(&app, owner_id, "duo", now + 5 * 86400);
    app.call("invite_team_member", json!({"owner_id": owner_id, "username": "inbox_pass_member"}));
    app.call("respond_to_team_invite", json!({"user_id": member_id, "owner_id": owner_id, "accept": true}));
    assert_eq!(categories(&mut member), [json!("direct")]);

    set_pass(&app, owner_id, "duo", now + 3600);
    set_pass(&app, member_id, "pro", now + 5 * 86400);
    assert_eq!(categories(&mut member), [json!("direct")]);
    set_pass(&app, member_id, "pro", now - 1);
    for _ in 0..3 {
        let reminders: Vec<Value> = inbox(&mut member).into_iter().filter(|m| m["category"] == "billing").collect();
        assert_eq!(reminders.len(), 1);
        assert!(reminders[0]["body"].as_str().unwrap().contains("Duo access via @inbox_pass_owner"));
        assert!(reminders[0]["body_th"].as_str().unwrap().contains("สิทธิ์ทีม Duo จาก @inbox_pass_owner"));
    }
}

#[test]
fn test_inbox_migration_preserves_existing_messages() {
    let dir = temp_dir("inbox_migration");
    let path = dir.join("inbox-migration.db");
    {
        let db = open_db(&path);
        call_on(
            &db,
            "create_inbox_message",
            json!({"created_by_user_id": null, "category": "update", "title": "Existing", "body": "Message"}),
        );
    }
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("DROP INDEX idx_inbox_dedupe").unwrap();
        for column in ["dedupe_key", "title_th", "body_th"] {
            conn.execute_batch(&format!("ALTER TABLE inbox_messages DROP COLUMN {column}")).unwrap();
        }
    }
    let reopened = open_db(&path);
    assert_eq!(call_on(&reopened, "get_inbox_messages", json!({"user_id": null}))["messages"][0]["title"], "Existing");
    let conn = rusqlite::Connection::open(&path).unwrap();
    let mut stmt = conn.prepare("PRAGMA table_info(inbox_messages)").unwrap();
    let columns: Vec<String> =
        stmt.query_map([], |r| r.get::<_, String>("name")).unwrap().map(Result::unwrap).collect();
    for c in ["dedupe_key", "title_th", "body_th"] {
        assert!(columns.iter().any(|x| x == c), "{c}");
    }
    drop(stmt);
    drop(conn);
    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}

fn reserve(db: &rov_db::UserDatabase, user: &Value, key: &str, daily: i64, global: i64, now: i64) -> Value {
    call_on(
        db,
        "reserve_coach_brief",
        json!({"user_id": user["id"], "cache_key": key, "daily_limit": daily, "global_limit": global, "now": now}),
    )
}

fn register_on(db: &rov_db::UserDatabase, name: &str) -> Value {
    call_on(db, "register_user", json!({"username": name, "password": "worker-password"}))
}

#[test]
fn test_coach_quota_windows_reset_at_midnight_bangkok_and_keep_cooldown() {
    let dir = temp_dir("bangkok_quota");
    let db = open_db(&dir.join("bangkok-quota.db"));
    let first = register_on(&db, "bangkok_first");
    let second = register_on(&db, "bangkok_second");
    let midnight = 1_796_144_400; // 2026-12-01 17:00 UTC = midnight in Bangkok
    let last = reserve(&db, &first, "before-midnight", 1, 1, midnight - 5);
    assert_eq!(
        (&last["status"], &last["reset_at"], &last["remaining"]),
        (&json!("reserved"), &json!(midnight), &json!(0))
    );
    let quota =
        call_on(&db, "get_coach_brief_quota", json!({"user_id": first["id"], "daily_limit": 1, "now": midnight}));
    assert_eq!(quota, json!([1, midnight + 86400]));
    let cooldown = reserve(&db, &first, "after-midnight", 1, 1, midnight);
    assert_eq!((&cooldown["status"], &cooldown["retry_after"]), (&json!("cooldown"), &json!(15)));
    assert_eq!(reserve(&db, &second, "second-user", 1, 1, midnight)["status"], "reserved");
}

#[test]
fn test_coach_cache_lease_serializes_across_workers() {
    let dir = temp_dir("coach_workers");
    let path = dir.join("coach_workers.db");
    let first = open_db(&path);
    let a = register_on(&first, "coach_worker_a");
    let b = register_on(&first, "coach_worker_b");
    let second = open_db(&path);
    let now = now_s() / 86400 * 86400 + 120;
    let (sa, sb) = std::thread::scope(|s| {
        let ha = s.spawn(|| reserve(&first, &a, "same-draft", 15, 1, now)["status"].clone());
        let hb = s.spawn(|| reserve(&second, &b, "same-draft", 15, 1, now)["status"].clone());
        (ha.join().unwrap(), hb.join().unwrap())
    });
    let mut got = [sa.as_str().unwrap().to_string(), sb.as_str().unwrap().to_string()];
    got.sort();
    assert_eq!(got, ["in_progress", "reserved"]);
    assert_eq!(reserve(&first, &b, "different-draft", 15, 1, now + 20)["status"], "global_limit");
}

#[test]
fn test_coach_cache_prunes_expired_rows_at_most_hourly() {
    let dir = temp_dir("coach_cache");
    let path = dir.join("coach-cache.db");
    let db = open_db(&path);
    let user = register_on(&db, "coach_cache_owner");
    let now = now_s();
    let cutoff = now - COACH_BRIEF_CACHE_TTL_SECONDS;
    let brief = json!({
        "headline": "Fight around your timing",
        "win_condition": "Use your favorable lane to gain space.",
        "early_game": "Push the wave before moving into river.",
        "mid_late_game": "Group when key abilities are ready.",
        "teamfight_plan": "Watch for threats to your backline.",
        "counter_items": "Consider anti-heal.",
    })
    .to_string();
    let keys = |path: &std::path::Path| -> Vec<String> {
        let conn = rusqlite::Connection::open(path).unwrap();
        let mut stmt = conn.prepare("SELECT cache_key FROM coach_brief_cache").unwrap();
        let mut k: Vec<String> = stmt.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        k.sort();
        k
    };
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        for (key, skew) in [("expired", -1), ("retry", 5), ("aging", 10)] {
            conn.execute(
                "INSERT INTO coach_brief_cache (cache_key, brief_json, reserved_at) VALUES (?, ?, ?)",
                (key, &brief, cutoff + skew),
            )
            .unwrap();
        }
    }
    assert_eq!(reserve(&db, &user, "retry", 15, 500, now)["status"], "cached");
    let retry = reserve(&db, &user, "retry", 15, 500, now + 20);
    assert_eq!((&retry["status"], &retry["reserved_at"]), (&json!("reserved"), &json!(now + 20)));
    call_on(&db, "finish_coach_brief", json!({"cache_key": "retry", "reserved_at": now + 20, "brief_json": brief}));
    assert_eq!(keys(&path), ["aging", "retry"]);
    assert_eq!(reserve(&db, &user, "retry", 15, 500, now + 3600)["status"], "cached");
    assert_eq!(keys(&path), ["retry"]);
}
