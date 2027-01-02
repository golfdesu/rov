//! Read-only routes on one shared app: health, /predict scenarios, static UI and SEO files, heroes, tiers and the
//! combat routes.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::LazyLock;

use serde_json::{Value, json};

use crate::common::{Resp, TestApp, repo, with_query};

static APP: LazyLock<TestApp> = LazyLock::new(|| TestApp::shared("api_predict"));

pub fn get(path: &str) -> Resp {
    APP.client().get(path)
}

pub fn post(path: &str, body: Value) -> Resp {
    APP.client().post(path, body)
}

pub fn predict(body: Value) -> Value {
    let r = post("/predict", body);
    assert_eq!(r.status, 200, "{}", r.text());
    r.json()
}

pub fn recs_by_name(data: &Value) -> HashMap<String, Value> {
    data["recommendations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["hero_name"].as_str().unwrap().into(), r.clone()))
        .collect()
}

fn rank(recs: &HashMap<String, Value>, hero: &str) -> i64 {
    recs[hero]["rank"].as_i64().unwrap()
}

fn flex_has(recs: &HashMap<String, Value>, hero: &str, lane: &str) -> bool {
    recs[hero]["flex_lanes"].as_array().unwrap().iter().any(|l| l == lane)
}

/// The tier thresholds (S+ 45, S 25, A 12, B 4; also checked in rov-core).
fn tier_for(presence_pct: f64) -> &'static str {
    for (floor, tier) in [(45.0, "S+"), (25.0, "S"), (12.0, "A"), (4.0, "B")] {
        if presence_pct >= floor {
            return tier;
        }
    }
    "C"
}

/// data/hero_draft_stats.csv as rows of column -> text (no quoted fields in this file).
fn draft_stats() -> HashMap<String, HashMap<String, String>> {
    let text = std::fs::read_to_string(repo().join("data/hero_draft_stats.csv")).unwrap();
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    let header: Vec<&str> = lines.next().unwrap().split(',').collect();
    lines
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            assert!(!l.contains('"'), "quoted CSV field: {l}");
            let row: HashMap<String, String> =
                header.iter().zip(l.split(',')).map(|(k, v)| (k.to_string(), v.to_string())).collect();
            (row["name"].clone(), row)
        })
        .collect()
}

const LANE_COLUMNS: [(&str, &str); 5] = [
    ("DS_Lane", "ds_lane_picks"),
    ("Jungle", "jungle_picks"),
    ("Mid", "mid_picks"),
    ("Dragon_Lane", "dragon_lane_picks"),
    ("Roam", "roam_picks"),
];

fn num(row: &HashMap<String, String>, col: &str) -> f64 {
    row[col].parse().unwrap()
}

#[test]
fn test_health_endpoint() {
    let response = get("/health");
    assert_eq!(response.status, 200);
    let p = response.json();
    assert_eq!(p["status"], "healthy");
    assert_eq!(p["model_loaded"], json!(true));
    assert_eq!(p["num_heroes"], json!(130));
    assert!(!p["dataset_metadata"].is_null());
    assert!(p["dataset_metadata"]["total_matches"].as_i64().unwrap() >= 4000);
    assert_eq!(p["dataset_metadata"]["total_heroes"], json!(130));
}

fn phase1_board() -> Value {
    json!({
        "mode": "pick", "side": "blue", "phase": 1,
        "ally_picks": ["Rouie", "Billow"], "enemy_picks": ["TeeMee", "Hayate"],
        "ally_bans": ["Goverra", "Dyadia"], "enemy_bans": ["Heino", "Dolia"],
        "global_bans": ["Marja"], "top_k": 5,
    })
}

#[test]
fn test_predict_endpoint() {
    let data = predict(phase1_board());
    assert_eq!(data["mode"], "pick");
    assert_eq!(data["recommendations"].as_array().unwrap().len(), 5);
    let names = recs_by_name(&data);
    assert!(!names.contains_key("Marja") && !names.contains_key("Rouie"));
    assert_eq!(data["blue_next_picks"].as_array().unwrap().len(), 2);
    assert_eq!(data["red_next_picks"].as_array().unwrap().len(), 2);
}

#[test]
fn test_predict_dragon_lane_flex_after_marksman_global_bans() {
    let payload = json!({
        "mode": "pick", "side": "red", "phase": 2,
        "ally_picks": ["Florentino", "Billow", "Lorion", "Dolia"],
        "enemy_picks": ["Yena", "Aoi", "Liliana", "Capheny", "TeeMee"],
        "ally_pick_lanes": {"Florentino": "DS_Lane", "Billow": "Jungle", "Lorion": "Mid", "Dolia": "Roam"},
        "ally_bans": ["Goverra", "Dyadia", "Heino", "Sinestrea"],
        "enemy_bans": ["Rouie", "Zata", "Bijan", "Zip"],
        "top_k": 60,
    });
    let open = predict(payload.clone());
    assert!(open["recommendations"].as_array().unwrap()[..5].iter().all(|r| r["primary_role"] == "Carry"));

    let global_bans = [
        "Violet",
        "Valhein",
        "Hayate",
        "Stuart",
        "Flowborn (Marksman)",
        "Slimz",
        "Elsu",
        "Laville",
        "Teeri",
        "Celica",
        "Moren",
        "Yorn",
        "Wisp",
        "Tel'Annas",
        "Thorne",
        "Fennik",
        "Eland'orr",
        "Erin",
    ];
    let mut body = payload;
    body["red_global_bans"] = json!(global_bans);
    let data = predict(body);
    assert_eq!(data["missing_ally_lanes"], json!(["Dragon_Lane (แครี่)"]));
    let recs = recs_by_name(&data);
    assert!(global_bans.iter().all(|h| !recs.contains_key(*h)));
    let remaining_marksman_rank = rank(&recs, "Lindis").min(rank(&recs, "Bright"));
    for hero in ["Maloch", "Edras", "Bolt Baron", "Taara", "Murad"] {
        assert!(flex_has(&recs, hero, "Dragon_Lane"), "{hero}");
        assert!(rank(&recs, hero) < remaining_marksman_rank, "{hero}");
        if hero != "Bolt Baron" {
            assert_ne!(recs[hero]["primary_lane"], "Dragon_Lane", "{hero}");
        }
    }
    assert!(flex_has(&recs, "Ryoma", "Dragon_Lane"));
    assert_ne!(recs["Ryoma"]["primary_lane"], "Dragon_Lane");
    assert!(rank(&recs, "Ryoma") <= 12);
    assert!(rank(&recs, "Maloch") <= 5);
    if let Some(allain) = recs.get("Allain") {
        assert_eq!(allain["flex_lanes"], json!(["DS_Lane"]));
    }
    assert!(!flex_has(&recs, "Tulen", "Dragon_Lane"));
}

#[test]
fn test_flex_three_tier_feasible_lanes_and_board_flex_badges() {
    // B1 Zanis (Established Flex: Jungle 66.8% / DS_Lane 30.2%) keeps both lanes open until locked or resolved.
    let b1 = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1,
        "ally_picks": ["Zanis"], "enemy_picks": ["Iggy", "Dolia"], "top_k": 30,
    }));
    let missing_b1: Vec<&str> =
        b1["missing_ally_lanes"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
    assert!(missing_b1.iter().any(|l| l.starts_with("Jungle")), "Zanis unlocked keeps Jungle open: {missing_b1:?}");
    assert!(missing_b1.iter().any(|l| l.starts_with("DS_Lane")), "Zanis unlocked keeps DS_Lane open: {missing_b1:?}");
    assert_eq!(b1["blue_pick_flex_lanes"]["Zanis"], json!(["Jungle", "DS_Lane"]));

    // Manual lock on Zanis -> Jungle closes Jungle and clears the flex badge.
    let locked = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1,
        "ally_picks": ["Zanis"], "ally_pick_lanes": {"Zanis": "Jungle"},
        "enemy_picks": ["Iggy", "Dolia"], "top_k": 30,
    }));
    let missing_locked: Vec<&str> =
        locked["missing_ally_lanes"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
    assert!(!missing_locked.iter().any(|l| l.starts_with("Jungle")), "Locked Zanis closes Jungle");
    assert!(locked.get("blue_pick_flex_lanes").and_then(|v| v.get("Zanis")).is_none());

    // Picking a pure Jungler (Aoi) next forces Zanis to DS_Lane, closing both Jungle and DS_Lane.
    let resolved = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1,
        "ally_picks": ["Zanis", "Aoi"], "enemy_picks": ["Iggy", "Dolia"], "top_k": 30,
    }));
    assert_eq!(resolved["blue_pick_lanes"]["Zanis"], json!("DS_Lane"));
    assert_eq!(resolved["blue_pick_lanes"]["Aoi"], json!("Jungle"));
    let missing_res: Vec<&str> =
        resolved["missing_ally_lanes"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
    assert!(!missing_res.iter().any(|l| l.starts_with("Jungle")));
    assert!(!missing_res.iter().any(|l| l.starts_with("DS_Lane")));
    assert!(resolved.get("blue_pick_flex_lanes").and_then(|v| v.get("Zanis")).is_none());

    // 0-pick role fallback heroes (e.g. Lindis, Lauriel) must not advertise unplayed flex lanes.
    let all = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1,
        "ally_picks": [], "enemy_picks": [], "ally_pool": ["Lindis", "Lauriel"], "pool_mode": "high", "top_k": 10,
    }));
    let recs = recs_by_name(&all);
    assert_eq!(recs["Lindis"]["flex_lanes"].as_array().unwrap().len(), 1);
    assert_eq!(recs["Lauriel"]["flex_lanes"].as_array().unwrap().len(), 1);
}

#[test]
fn test_predict_dragon_lane_flex_with_game_one_marksman_jungle() {
    type Case<'a> = (&'a str, [&'a str; 4], [&'a str; 4], &'a [&'a str]);
    let cases: [Case; 2] = [
        (
            "Eland'orr",
            ["Marja", "Eland'orr", "Iggy", "Dolia"],
            ["Qi", "Billow", "Liliana", "Toro"],
            &["Edras", "Maloch"],
        ),
        (
            "Fennik",
            ["Skud", "Fennik", "Zata", "TeeMee"],
            ["Yena", "Billow", "Iggy", "Dolia"],
            &["Edras", "Bolt Baron", "Maloch"],
        ),
    ];
    for (jungler, ally, enemy, expected_flex) in cases {
        let data = predict(json!({
            "mode": "pick", "side": "blue", "phase": 2, "ally_picks": ally, "ally_pick_lanes": {jungler: "Jungle"},
            "enemy_picks": enemy, "global_bans": [], "top_k": 50,
        }));
        assert_eq!(data["missing_ally_lanes"], json!(["Dragon_Lane (แครี่)"]), "{jungler}");
        let recs = recs_by_name(&data);
        for hero in expected_flex {
            assert!(flex_has(&recs, hero, "Dragon_Lane"), "{jungler} {hero}");
            assert!(rank(&recs, hero) <= 12, "{jungler} {hero}");
        }
        assert!(flex_has(&recs, "Ryoma", "Dragon_Lane"));
        assert!(rank(&recs, "Ryoma") <= 20);
        let superman = recs.get("Superman").map(|r| r["rank"].as_i64().unwrap()).unwrap_or(999);
        assert!(rank(&recs, "Ryoma") < superman, "{jungler}");
    }
}

#[test]
fn test_predict_game_one_dragon_lane_still_prefers_carries_without_marksman() {
    let data = predict(json!({
        "mode": "pick", "side": "blue", "phase": 2,
        "ally_picks": ["Qi", "Billow", "Iggy", "Dolia"], "enemy_picks": ["Yena", "Nakroth", "Liliana", "Toro"],
        "top_k": 5,
    }));
    assert_eq!(data["missing_ally_lanes"], json!(["Dragon_Lane (แครี่)"]));
    let recs = data["recommendations"].as_array().unwrap();
    assert_eq!(recs.len(), 5);
    assert!(recs.iter().all(|r| r["primary_role"] == "Carry"));
}

#[test]
fn test_matrix_and_heuristic_routes_removed() {
    assert_eq!(post("/predict/matrix", phase1_board()).status, 404);
    assert_eq!(post("/predict/heuristic", phase1_board()).status, 404);
}

#[test]
fn test_predict_next_picks_ghost_forecast() {
    let data = predict(json!({
        "mode": "pick", "side": "red", "phase": 1, "ally_picks": [], "enemy_picks": ["Butterfly"],
        "ally_bans": ["Goverra", "Dyadia"], "enemy_bans": ["Heino", "Billow"], "top_k": 5,
    }));
    assert_eq!(data["blue_next_picks"].as_array().unwrap().len(), 2);
    assert_eq!(data["red_next_picks"].as_array().unwrap().len(), 2);
    let blue = data["blue_next_picks"].as_array().unwrap();
    let names: BTreeSet<&str> = blue.iter().map(|r| r["hero_name"].as_str().unwrap()).collect();
    assert_eq!(names.len(), 2);
    assert!(!names.contains("Butterfly"));
    assert_ne!(blue[0]["primary_lane"], blue[1]["primary_lane"]);
}

#[test]
fn test_ban_pick_bidirectional_intelligence() {
    // Direction 1: Ban Mina + Florentino -> predicts/unlocks Omen.
    let request = json!({"side": "blue", "phase": 1, "ally_bans": ["Mina", "Florentino"], "top_k": 5});
    let mut ban = request.clone();
    ban["mode"] = json!("ban");
    let during_bans = predict(ban);
    let forecast = &during_bans["blue_next_picks"][0];
    assert_eq!(forecast["hero_name"], "Omen");
    let triggered: BTreeSet<&str> =
        forecast["triggered_by"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert_eq!(triggered, BTreeSet::from(["Mina", "Florentino"]));
    // On Blue's own pick turn the ghost follows the #1 recommendation; the unlock stays in its own list.
    let mut pick = request;
    pick["mode"] = json!("pick");
    let d1 = predict(pick);
    assert_eq!(d1["blue_next_picks"][0]["hero_name"], d1["recommendations"][0]["hero_name"]);
    assert_eq!(d1["ban_unlocked_heroes"][0]["hero_name"], "Omen");

    // Direction 2: Pick Omen -> predicts Phase 2 bans Mina & Florentino.
    let d2 = predict(json!({
        "mode": "ban", "side": "blue", "phase": 2, "ally_picks": ["Omen"], "ally_bans": ["Billow", "Dolia"], "top_k": 5,
    }));
    let next: Vec<&Value> = d2["blue_next_bans"].as_array().unwrap().iter().map(|b| &b["hero_name"]).collect();
    assert_eq!(next, [&json!("Mina"), &json!("Florentino")]);
    assert_eq!(d2["blue_next_bans"][0]["triggered_by"], json!(["Omen"]));
}

#[test]
fn test_web_ui_served() {
    let r = get("/");
    assert_eq!(r.status, 200);
    let text = r.text();
    assert!(
        text.contains("<title>MiniDraft")
            && text.contains(r#"property="og:title""#)
            && text.contains(r#"rel="canonical""#)
    );
}

#[test]
fn test_seo_robots_and_sitemap_served() {
    let robots = get("/robots.txt");
    assert_eq!(robots.status, 200);
    assert!(robots.header("content-type").unwrap().contains("text/plain"));
    assert!(robots.text().contains("Sitemap: https://minidraft.app/sitemap.xml"));
    assert!(robots.text().contains("Disallow: /auth/"));
    let sitemap = get("/sitemap.xml");
    assert_eq!(sitemap.status, 200);
    assert!(sitemap.header("content-type").unwrap().contains("xml"));
    assert!(sitemap.text().contains("<loc>https://minidraft.app/</loc>"));
    assert!(sitemap.text().contains("<loc>https://minidraft.app/privacy</loc>"));
}

#[test]
fn test_web_static_assets_served() {
    for path in ["/manifest.webmanifest", "/favicon.svg", "/avatars/Airi.jpg"] {
        assert_eq!(get(path).status, 200, "{path}");
    }
}

#[test]
fn test_api_routes_not_shadowed_by_static_mount() {
    assert_eq!(get("/health").json()["status"], "healthy");
    assert_eq!(get("/heroes").json()["heroes"].as_array().unwrap().len(), 130);
}

#[test]
fn test_hero_images_served() {
    let r = get("/hero_images.json");
    assert_eq!(r.status, 200);
    let images = r.json();
    let images = images.as_object().unwrap();
    assert!(images.len() > 100);
    assert!(images.values().all(|u| {
        let u = u.as_str().unwrap();
        u.starts_with("/avatars/") || u.starts_with("https://")
    }));
}

#[test]
fn test_draft_steps_endpoint() {
    let r = get("/draft/steps");
    assert_eq!(r.status, 200);
    let steps = r.json()["steps"].clone();
    assert_eq!(steps.as_array().unwrap().len(), 18);
    assert_eq!((&steps[0]["action"], &steps[0]["side"]), (&json!("ban"), &json!("blue")));
}

#[test]
fn test_hero_lanes_come_from_the_table_that_ships() {
    // Localhost once read exports/, which the VM does not have, and listed Fennik (also a jungler) as carry only.
    let stats = draft_stats();
    for hero in get("/heroes").json()["hero_details"].as_array().unwrap() {
        let name = hero["name"].as_str().unwrap();
        let row = &stats[name];
        if row["main_pro_lane"] == "Unpicked" {
            continue;
        }
        let total: f64 = LANE_COLUMNS.iter().map(|(_, c)| num(row, c)).sum();
        let mut played: BTreeSet<String> = LANE_COLUMNS
            .iter()
            .filter(|(_, c)| total != 0.0 && num(row, c) / total >= 0.15)
            .map(|(l, _)| l.to_string())
            .collect();
        played.insert(row["main_pro_lane"].clone());
        assert_eq!(hero["main_pro_lane"], row["main_pro_lane"].as_str(), "{name}");
        let lanes: BTreeSet<String> = hero["lane"].as_str().unwrap().split(", ").map(String::from).collect();
        assert_eq!(lanes, played, "{name}");
    }
}

#[test]
fn test_tiers_follow_the_weighted_draft_stats() {
    // Every tier comes from the recency-weighted table; Eland'orr's jungle does not inherit the tier of his carry.
    let stats = draft_stats();
    let column: HashMap<&str, &str> = LANE_COLUMNS.into_iter().collect();
    for hero in get("/heroes").json()["hero_details"].as_array().unwrap() {
        let name = hero["name"].as_str().unwrap();
        let row = &stats[name];
        let presence = num(row, "eligible_presence_pct");
        let total: f64 = LANE_COLUMNS.iter().map(|(_, c)| num(row, c)).sum();
        let lanes: Vec<&str> = hero["lane"].as_str().unwrap().split(", ").collect();
        assert_eq!(hero["tier"], tier_for(presence), "{name}");
        let mut want = serde_json::Map::new();
        want.insert(lanes[0].into(), hero["tier"].clone());
        for lane in &lanes[1..] {
            want.insert((*lane).into(), json!(tier_for(presence * num(row, column[lane]) / total)));
        }
        let got: BTreeMap<String, Value> =
            hero["lane_tiers"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        let want: BTreeMap<String, Value> = want.into_iter().collect();
        assert_eq!(got, want, "{name}");
    }
}

#[test]
fn test_heroes_rich_details() {
    let r = get("/heroes");
    assert_eq!(r.status, 200);
    let data = r.json();
    let details = data["hero_details"].as_array().unwrap();
    assert_eq!(details.len(), 130);
    for key in ["role", "lane", "tier"] {
        assert!(details[0].get(key).is_some(), "{key}");
    }
    let by_name: HashMap<&str, &Value> = details.iter().map(|h| (h["name"].as_str().unwrap(), h)).collect();
    let find = |a: &str, b: &str| *by_name.get(a).or_else(|| by_name.get(b)).unwrap();
    // Celica (Brunhilda) must resolve to Carry, not fall back to Fighter.
    let celica = find("Celica", "Brunhilda");
    assert_eq!(celica["role"], "Carry");
    assert!(celica["lane"].as_str().unwrap().contains("Dragon_Lane"));
    assert_eq!(find("Mortos", "Arthur")["role"], "Fighter");
    assert_eq!(find("Riktor", "Richter")["role"], "Fighter");
}

#[test]
fn test_combat_catalog() {
    let data = get("/combat/catalog").json();
    let len = |k: &str| data[k].as_array().map(Vec::len).or_else(|| data[k].as_object().map(|m| m.len())).unwrap();
    assert_eq!((len("heroes"), len("arcana"), len("enchantments")), (130, 30, 33));
}

#[test]
fn test_combat_duel_endpoint() {
    let r = post(
        "/combat/duel",
        json!({
            "a": {"hero": "Valhein", "level": 12, "items": ["Fenrir's Tooth"], "arcana": {"Excalibur": 10}},
            "b": {"hero": "Toro", "level": 12, "items": ["Mail of Pain"]},
        }),
    );
    assert_eq!(r.status, 200);
    let winner = r.json()["simulation"]["winner"].clone();
    assert!(["a", "b", "draw", "timeout"].contains(&winner.as_str().unwrap()));
}

#[test]
fn test_combat_rune_recommendation_endpoint() {
    let path = with_query(
        "/combat/rune-recommendation",
        &[("my_hero", "Omen"), ("enemy_hero", "Biron"), ("lane", "DS_Lane"), ("level", "2")],
    );
    let r = get(&path);
    assert_eq!(r.status, 200);
    let data = r.json();
    assert_eq!((&data["my_hero"], &data["enemy_hero"]), (&json!("Omen"), &json!("Biron")));
    assert!(data.get("recommended_preset").is_some() && data.get("trade_verdict").is_some());
    assert!(data["detailed_runes"].as_array().unwrap().len() >= 3);
    // An invalid hero or lane is a 422.
    let bad_hero =
        with_query("/combat/rune-recommendation", &[("my_hero", "NonExistentHero"), ("enemy_hero", "Biron")]);
    assert_eq!(get(&bad_hero).status, 422);
    let bad_lane = with_query(
        "/combat/rune-recommendation",
        &[("my_hero", "Omen"), ("enemy_hero", "Biron"), ("lane", "InvalidLane")],
    );
    assert_eq!(get(&bad_lane).status, 422);
}

#[test]
fn test_combat_stats_rejects_bad_build() {
    assert_eq!(post("/combat/stats", json!({"build": {"hero": "Valhein", "items": ["Not An Item"]}})).status, 422);
    assert_eq!(post("/combat/stats", json!({"build": {"hero": "Valhein", "arcana": {"Onslaught": true}}})).status, 422);
    // A valid target includes burst and procs; the duel accepts enable_actives=false; the Rankbreaker alias resolves.
    let stats = post(
        "/combat/stats",
        json!({"build": {"hero": "Tulen", "level": 15, "items": ["Hecate's Diadem"]}, "target": {"hero": "Toro", "level": 15}}),
    );
    assert_eq!(stats.status, 200);
    let data = stats.json();
    assert!(data["burst"].as_f64().unwrap() > 0.0 && data.get("procs").is_some());
    let duel = post(
        "/combat/duel",
        json!({
            "a": {"hero": "Toro", "level": 15, "items": ["Rock Shield", "Mail of Pain"], "enable_actives": false},
            "b": {"hero": "Hayate", "level": 15, "items": ["Fafnir's Talon"], "enable_kiting": true},
        }),
    );
    assert_eq!(duel.status, 200);
    assert!(duel.json()["simulation"]["a"]["kiting"]["interval_multiplier"].as_f64().unwrap() > 1.0);
    let alias = get("/combat/item-screenshots/Rankbreaker");
    assert_eq!(alias.status, 200);
    assert_eq!(alias.json()["folder"], "Broken Spears");
    if repo().join("item/Broken Spears").is_dir() {
        assert!(!alias.json()["screenshots"].as_array().unwrap().is_empty());
    }
}

#[test]
fn test_replay_review_endpoint_and_paid_gate() {
    let body = json!({
        "blue_bans": ["Goverra", "Dyadia", "Mina", "Florentino"],
        "red_bans": ["Heino", "Billow", "Riktor", "Yena"],
        "blue_picks": ["Omen", "Nakroth", "Iggy", "Violet", "Toro"],
        "red_picks": ["Qi", "Krixi", "Hayate", "Thane", "Aoi"],
        "league": "RPL",
    });
    let res = post("/draft/replay-review", body.clone());
    assert_eq!(res.status, 200, "{}", res.text());
    let data = res.json();
    let steps = data["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 18);
    assert!(data["final_blue_win_rate_pct"].is_number());
    assert!(data["turning_points"].as_array().unwrap().len() <= 3);
    assert_eq!(steps[0]["side"], "blue");
    assert_eq!(steps[0]["action"], "ban");
    assert_eq!(steps[0]["actual_hero"], "Goverra");

    // Overlapping pick/ban must be rejected with 422.
    let bad = json!({
        "blue_bans": ["Goverra"],
        "red_bans": [],
        "blue_picks": ["Goverra"],
        "red_picks": [],
        "league": "GLOBAL",
    });
    assert_eq!(post("/draft/replay-review", bad).status, 422);

    // Unknown R5 hero must return 422 instead of silently falling back to 200.
    let bad_r5 = json!({
        "blue_bans": ["Goverra", "Dyadia", "Mina", "Florentino"],
        "red_bans": ["Heino", "Billow", "Riktor", "Yena"],
        "blue_picks": ["Omen", "Nakroth", "Iggy", "Violet", "Toro"],
        "red_picks": ["Qi", "Krixi", "Hayate", "Thane", "NotARealHero"],
        "league": "GLOBAL",
    });
    assert_eq!(post("/draft/replay-review", bad_r5).status, 422);

    // best_alternative should be the highest win-rate non-actual recommendation, with explanation fields forwarded.
    for step in steps {
        for rec in step["recommendations"].as_array().unwrap() {
            assert!(rec["primary_lane"].is_string());
            assert!(rec["synergy_edge_pct"].is_number());
            assert!(rec["counter_edge_pct"].is_number());
            assert!(rec["triggered_by"].is_array());
        }
        if let Some(best) = step["best_alternative"].as_object() {
            let best_wr = best["predicted_win_rate_pct"].as_f64().unwrap();
            let actual = step["actual_hero"].as_str().unwrap_or("");
            for rec in step["recommendations"].as_array().unwrap() {
                if rec["hero_name"].as_str().unwrap_or("") != actual {
                    assert!(best_wr + 1e-6 >= rec["predicted_win_rate_pct"].as_f64().unwrap());
                }
            }
        }
    }
}

#[test]
fn test_replay_review_fast_path_differential_parity_and_skipped_bans() {
    use rov_core::draft_steps::DRAFT_STEPS;
    use rov_core::predictor::types::DraftStateRequest;

    let round1 = |v: f64| (v * 10.0).round() / 10.0;

    // Reference implementation calling full `Predictor::predict()` at every step + final_req.
    let reference_replay = |body: &Value| -> (Vec<(f64, f64, Vec<String>)>, f64) {
        let to_vec = |k: &str| -> Vec<String> {
            body.get(k)
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default()
        };
        let (full_bb, full_rb, full_bp, full_rp) =
            (to_vec("blue_bans"), to_vec("red_bans"), to_vec("blue_picks"), to_vec("red_picks"));
        let (gb, bgb, rgb) = (to_vec("global_bans"), to_vec("blue_global_bans"), to_vec("red_global_bans"));
        let league = body.get("league").and_then(Value::as_str).unwrap_or("GLOBAL").to_string();

        let (mut cur_bp, mut cur_rp, mut cur_bb, mut cur_rb) =
            (Vec::<String>::new(), Vec::<String>::new(), Vec::<String>::new(), Vec::<String>::new());
        let mut cursor = [0usize; 4];
        let mut befores = Vec::with_capacity(18);
        let mut rec_names = Vec::with_capacity(18);

        for ds in DRAFT_STEPS {
            let is_blue = ds.side == 0;
            let req = DraftStateRequest {
                mode: if ds.action == 1 { "pick" } else { "ban" }.into(),
                side: if is_blue { "blue" } else { "red" }.into(),
                phase: ds.phase,
                ally_picks: if is_blue { cur_bp.clone() } else { cur_rp.clone() },
                enemy_picks: if is_blue { cur_rp.clone() } else { cur_bp.clone() },
                ally_bans: if is_blue { cur_bb.clone() } else { cur_rb.clone() },
                enemy_bans: if is_blue { cur_rb.clone() } else { cur_bb.clone() },
                global_bans: gb.clone(),
                blue_global_bans: bgb.clone(),
                red_global_bans: rgb.clone(),
                top_k: 3,
                league: league.clone(),
                skip_forecasts: true,
                ..Default::default()
            };
            let ans = APP.st.predictor.predict(&req).unwrap();
            befores.push(ans.board_win_rate_pct);
            rec_names.push(ans.recommendations.into_iter().map(|r| r.hero_name).collect::<Vec<_>>());
            let slot = ds.list_slot();
            let idx = cursor[slot];
            cursor[slot] += 1;
            let src = match slot {
                0 => &full_bp,
                1 => &full_rp,
                2 => &full_bb,
                _ => &full_rb,
            };
            if let Some(hero) = src.get(idx).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                match slot {
                    0 => cur_bp.push(hero),
                    1 => cur_rp.push(hero),
                    2 => cur_bb.push(hero),
                    _ => cur_rb.push(hero),
                }
            }
        }
        let final_req = DraftStateRequest {
            mode: "ban".into(),
            side: "blue".into(),
            phase: 2,
            ally_picks: cur_bp,
            enemy_picks: cur_rp,
            ally_bans: cur_bb,
            enemy_bans: cur_rb,
            global_bans: gb,
            blue_global_bans: bgb,
            red_global_bans: rgb,
            top_k: 1,
            league,
            skip_forecasts: true,
            ..Default::default()
        };
        let final_wr = APP.st.predictor.predict(&final_req).unwrap().board_win_rate_pct;
        let steps = (0..18)
            .map(|i| {
                let after = if i + 1 < 18 { befores[i + 1] } else { final_wr };
                (round1(befores[i]), round1(after), rec_names[i].clone())
            })
            .collect();
        (steps, round1(final_wr))
    };

    let cases = [
        // Complete 18-step draft with asymmetric global bans (exercises single-row fast path).
        json!({
            "blue_bans": ["Goverra", "Dyadia", "Mina", "Florentino"],
            "red_bans": ["Heino", "Billow", "Riktor", "Yena"],
            "blue_picks": ["Omen", "Nakroth", "Iggy", "Violet", "Toro"],
            "red_picks": ["Qi", "Krixi", "Hayate", "Thane", "Aoi"],
            "global_bans": ["Marja"],
            "blue_global_bans": ["Tulen", "Murad"],
            "red_global_bans": ["Lauriel"],
            "league": "RPL",
        }),
        // Empty draft.
        json!({ "league": "GLOBAL" }),
        // Partial picks-only draft (no bans -> nearest-step fallback).
        json!({
            "blue_picks": ["Omen", "Nakroth", "Iggy"],
            "red_picks": ["Qi", "Krixi"],
            "league": "GLOBAL",
        }),
        // Tournament-mode skipped bans ("") preserving chronological ban slots.
        json!({
            "blue_bans": ["", "Dyadia", "Mina", "Florentino"],
            "red_bans": ["Heino", "", "Riktor", "Yena"],
            "blue_picks": ["Omen", "Nakroth", "Iggy", "Violet", "Toro"],
            "red_picks": ["Qi", "Krixi", "Hayate", "Thane", "Aoi"],
            "league": "RPL",
        }),
    ];

    for (case_idx, body) in cases.iter().enumerate() {
        let res = post("/draft/replay-review", body.clone());
        assert_eq!(res.status, 200, "case {case_idx}: {}", res.text());
        let data = res.json();
        let (expected_steps, expected_final) = reference_replay(body);
        assert_eq!(data["final_blue_win_rate_pct"].as_f64().unwrap(), expected_final, "case {case_idx} final WR");
        let got_steps = data["steps"].as_array().unwrap();
        assert_eq!(got_steps.len(), 18);
        for (i, got) in got_steps.iter().enumerate() {
            let (exp_before, exp_after, ref exp_recs) = expected_steps[i];
            assert_eq!(got["blue_win_rate_before"].as_f64().unwrap(), exp_before, "case {case_idx} step {i} before");
            assert_eq!(got["blue_win_rate_after"].as_f64().unwrap(), exp_after, "case {case_idx} step {i} after");
            let got_recs: Vec<String> = got["recommendations"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r["hero_name"].as_str().unwrap().to_string())
                .collect();
            assert_eq!(&got_recs, exp_recs, "case {case_idx} step {i} recs");
        }
        if case_idx == 3 {
            assert!(got_steps[0]["actual_hero"].is_null());
            assert_eq!(got_steps[2]["actual_hero"], "Dyadia");
            assert!(got_steps[3]["actual_hero"].is_null());
        }
    }

    // HTTP /draft/game-plan also accepts Tournament-mode skipped bans ("") cleanly.
    let gp_res = post(
        "/draft/game-plan",
        json!({
            "blue_picks": ["Omen", "Nakroth", "Iggy", "Violet", "Toro"],
            "red_picks": ["Qi", "Krixi", "Hayate", "Thane", "Aoi"],
            "blue_bans": ["", "Dyadia", "Mina", "Florentino"],
            "red_bans": ["Heino", "", "Riktor", "Yena"],
            "perspective": "blue",
            "lang": "en",
        }),
    );
    assert_eq!(gp_res.status, 200, "{}", gp_res.text());
}
