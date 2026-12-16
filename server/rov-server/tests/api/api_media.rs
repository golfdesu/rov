//! The guest draft session file and the hero and item screenshot routes, with mock media folders (moved from
//! the old tests/test_api.py).

use std::fs;
use std::path::Path;

use serde_json::{Value, json};

use crate::api_predict::get;
use crate::common::{TestApp, repo};

fn last_parts(list: &Value) -> Vec<String> {
    list.as_array().unwrap().iter().map(|p| p.as_str().unwrap().rsplit('/').next().unwrap().to_string()).collect()
}

fn touch(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, "fake").unwrap();
}

#[test]
fn test_draft_session_persistence_endpoints() {
    let app = TestApp::new(); // its own guest draft file
    let file = app.st.config.draft_session_path.clone();
    let mut client = app.client();

    // 1. The first GET returns a clean default state.
    let init = client.get("/draft/session");
    assert_eq!(init.status, 200);
    let init = init.json();
    assert_eq!(
        (&init["stepIndex"], &init["bluePicks"], &init["fromTeamHistory"]),
        (&json!(0), &json!([]), &json!(false))
    );

    // 2. PUT saves the board, global bans and recorded series games to disk.
    let mut payload = json!({
        "stepIndex": 5, "bluePicks": ["Rouie"], "redPicks": [], "blueBans": ["Florentino", "Liliana"],
        "redBans": ["Billow", "Dolia"], "pickLanes": {"Rouie": "Mid"},
        "history": [{"stepIndex": 4, "bluePicks": [], "redPicks": [], "blueBans": ["Florentino", "Liliana"],
                     "redBans": ["Billow", "Dolia"]}],
        "winHistory": [50.0, 51.2, 49.8, 52.1, 54.5], "blueWinRate": 54.5, "fromTeamHistory": true,
        "globalBans": {"seriesName": "BAC vs BRU", "teamAName": "BAC", "teamBName": "BRU", "teamAUsed": ["Toro", "Hayate"],
                       "teamBUsed": ["Thane", "Capheny"], "universalBans": [], "blueSideTeam": "A", "gameNumber": 2},
        "seriesGames": [{
            "id": "g1-test", "gameNumber": 1, "timestamp": "18:00:00", "seriesName": "BAC vs BRU",
            "blueTeamName": "BRU", "redTeamName": "BAC", "blueSideTeam": "B",
            "blueBans": ["Marja", "Keera", "Aoi", "Stuart"], "redBans": ["Eland'orr", "TeeMee", "Riktor", "Yena"],
            "bluePicks": ["Thane", "Capheny", "Krixi", "Nakroth", "Skud"],
            "redPicks": ["Toro", "Hayate", "Raz", "Biron", "Kriknak"],
            "pickLanes": {"Thane": "Roam", "Toro": "Roam", "Krixi": "Mid"}, "blueWinRate": 47.8,
        }],
        "updatedAt": 1_761_650_000_000_i64,
    });
    assert_eq!(client.put("/draft/session", payload.clone()).status, 200);
    assert!(file.exists());

    // 3. A later GET reads the state back from disk (a host restart).
    let saved = client.get("/draft/session").json();
    assert_eq!(saved["stepIndex"], json!(5));
    assert_eq!(saved["bluePicks"], json!(["Rouie"]));
    assert_eq!(saved["fromTeamHistory"], json!(true));
    assert_eq!(saved["pickLanes"], json!({"Rouie": "Mid"}));
    let gb = &saved["globalBans"];
    assert_eq!(
        (&gb["teamAName"], &gb["seriesName"], &gb["gameNumber"]),
        (&json!("BAC"), &json!("BAC vs BRU"), &json!(2))
    );
    let games = saved["seriesGames"].as_array().unwrap();
    assert_eq!(games.len(), 1);
    assert_eq!((&games[0]["seriesName"], &games[0]["blueTeamName"]), (&json!("BAC vs BRU"), &json!("BRU")));
    assert_eq!(games[0]["pickLanes"], json!({"Thane": "Roam", "Toro": "Roam", "Krixi": "Mid"}));
    assert_eq!(saved["updatedAt"], json!(1_761_650_000_000_i64));

    // 4. Old records load with automatic lanes and keep their recorded picks.
    payload["seriesGames"][0].as_object_mut().unwrap().shift_remove("pickLanes");
    payload.as_object_mut().unwrap().shift_remove("fromTeamHistory");
    fs::write(&file, serde_json::to_string(&payload).unwrap()).unwrap();
    let legacy = client.get("/draft/session").json();
    assert_eq!(legacy["fromTeamHistory"], json!(false));
    assert_eq!(legacy["seriesGames"][0]["pickLanes"], json!({}));
    assert_eq!(legacy["seriesGames"][0]["bluePicks"], payload["seriesGames"][0]["bluePicks"]);

    // 5. DELETE clears the saved session.
    assert_eq!(client.delete("/draft/session").status, 200);
    assert!(!file.exists());
    assert_eq!(client.get("/draft/session").json()["stepIndex"], json!(0));
}

#[test]
fn test_hero_screenshots_endpoint() {
    let has_heroes = repo().join("heroes").is_dir();
    // 1. The canonical hero Omen.
    let omen = get("/combat/hero-screenshots/Omen");
    assert_eq!(omen.status, 200);
    let omen = omen.json();
    assert_eq!(omen["hero"], "Omen");
    // Where the gitignored heroes/ folder exists, check the real files.
    if has_heroes {
        let skills = omen["skill_screenshots"].as_array().unwrap();
        assert!(skills.len() >= 4 && !omen["status_screenshots"].as_array().unwrap().is_empty());
        assert!(skills.iter().all(|s| s.as_str().unwrap().starts_with("/heroes-media/Omen/skill/")));
    }
    // 2. The alias Mortos -> Arthur.
    let mortos = get("/combat/hero-screenshots/Mortos");
    assert_eq!(mortos.status, 200);
    assert_eq!(mortos.json()["folder"], "Arthur");
    if has_heroes {
        assert!(mortos.json()["skill_screenshots"].as_array().unwrap().len() >= 4);
    }
    // 3. A hero that does not exist.
    let none = get("/combat/hero-screenshots/NonExistentHero");
    assert_eq!(none.status, 200);
    assert_eq!(none.json()["skill_screenshots"], json!([]));

    // 4. A mock folder, so the parsing is checked without the gitignored files.
    let mock = std::env::temp_dir().join(format!("rov_api_mock_heroes_{}", std::process::id()));
    let _ = fs::remove_dir_all(&mock);
    touch(&mock.join("Omen/skill/skill1.jpg"));
    touch(&mock.join("Omen/status/status_lv1.jpg"));
    touch(&mock.join("Arthur/skill/skill1.jpg"));
    let dir = mock.clone();
    let app = TestApp::with(move |c| c.heroes_dir = dir);
    let mut client = app.client();
    let m = client.get("/combat/hero-screenshots/Omen").json();
    assert_eq!(m["skill_screenshots"], json!(["/heroes-media/Omen/skill/skill1.jpg"]));
    assert_eq!(m["status_screenshots"], json!(["/heroes-media/Omen/status/status_lv1.jpg"]));
    let m = client.get("/combat/hero-screenshots/Mortos").json();
    assert_eq!(m["folder"], "Arthur");
    assert_eq!(m["skill_screenshots"], json!(["/heroes-media/Arthur/skill/skill1.jpg"]));

    // 5. Path traversal is blocked by the handler or the route matcher.
    assert_eq!(client.get("/combat/hero-screenshots/..%5C..%5CWindows").status, 400);
    assert!([400, 404].contains(&client.get("/combat/hero-screenshots/..%2F..%2Fetc").status));

    // 6. Natural and canonical skill slot order.
    for name in [
        "skill4.jpg",
        "ultimate.jpg",
        "skill2_v2.jpg",
        "skill2.jpg",
        "skill1_cannon.jpg",
        "skill1_rapid.jpg",
        "passive.jpg",
        "passive_awakened.jpg",
    ] {
        touch(&mock.join("Veres/skill").join(name));
    }
    let veres = client.get("/combat/hero-screenshots/Veres").json();
    assert_eq!(
        last_parts(&veres["skill_screenshots"]),
        [
            "passive.jpg",
            "skill1_rapid.jpg",
            "skill1_cannon.jpg",
            "skill2.jpg",
            "skill2_v2.jpg",
            "ultimate.jpg",
            "skill4.jpg",
            "passive_awakened.jpg",
        ]
    );
    drop(client);
    drop(app);
    let _ = fs::remove_dir_all(&mock);
}

#[test]
fn test_item_screenshots_endpoint() {
    let has_items = repo().join("item").is_dir();
    // 1. A single-card item.
    let amulet = get("/combat/item-screenshots/Amulet%20of%20Longevity");
    assert_eq!(amulet.status, 200);
    let amulet = amulet.json();
    assert_eq!(amulet["item"], "Amulet of Longevity");
    if has_items {
        let shots = amulet["screenshots"].as_array().unwrap();
        assert!(shots.len() == 1 && shots[0].as_str().unwrap().ends_with("item_card.jpg"));
    }
    assert_eq!(amulet["details"]["category"], "defense");
    // 2. A multi-card item (jungle / support).
    let aqua = get("/combat/item-screenshots/Aquaflame%20-%20Accelerate").json();
    assert_eq!(aqua["item"], "Aquaflame - Accelerate");
    let pages = ["item_card_1.jpg", "item_card_2.jpg", "item_card_3.jpg", "item_card_4.jpg"];
    if has_items {
        assert_eq!(last_parts(&aqua["screenshots"]), pages);
    }
    assert_eq!(aqua["pages_info"].as_array().unwrap().len(), 4);
    // 3. An item that does not exist has no screenshots.
    let fake = get("/combat/item-screenshots/NonExistentItem999");
    assert_eq!(fake.status, 200);
    assert_eq!(fake.json()["screenshots"], json!([]));
    // 4. Traversal protection.
    assert_eq!(get("/combat/item-screenshots/..%5C..%5Cwindows").status, 400);
    assert!([400, 404].contains(&get("/combat/item-screenshots/..%2F..%2Fetc").status));
    // 5. Item aliases and shorthands.
    for (path, folder) in [("Troy's%20Medallion", "Medallion of Troy"), ("Fafnir", "Fafnir's Talon")] {
        let r = get(&format!("/combat/item-screenshots/{path}"));
        assert_eq!(r.status, 200);
        assert_eq!(r.json()["folder"], folder);
        if has_items {
            assert_eq!(r.json()["screenshots"].as_array().unwrap().len(), 1, "{path}");
        }
    }

    // 6. A mock items folder: file listing, natural page order and aliases without the gitignored item/.
    let mock = std::env::temp_dir().join(format!("rov_api_mock_items_{}", std::process::id()));
    let _ = fs::remove_dir_all(&mock);
    touch(&mock.join("Amulet of Longevity/item_card.jpg"));
    for page in [4, 1, 3, 2] {
        touch(&mock.join(format!("Aquaflame - Accelerate/item_card_{page}.jpg")));
    }
    for folder in ["Broken Spears", "Medallion of Troy", "Fafnir's Talon"] {
        touch(&mock.join(folder).join("item_card.jpg"));
    }
    let dir = mock.clone();
    let app = TestApp::with(move |c| c.items_dir = dir);
    let mut client = app.client();
    let mut shots = |path: &str| client.get(&format!("/combat/item-screenshots/{path}")).json()["screenshots"].clone();
    assert_eq!(shots("Amulet%20of%20Longevity"), json!(["/items-media/Amulet of Longevity/item_card.jpg"]));
    assert_eq!(last_parts(&shots("Aquaflame%20-%20Accelerate")), pages);
    assert_eq!(shots("Rankbreaker"), json!(["/items-media/Broken Spears/item_card.jpg"]));
    assert_eq!(shots("Troy's%20Medallion"), json!(["/items-media/Medallion of Troy/item_card.jpg"]));
    assert_eq!(shots("Fafnir"), json!(["/items-media/Fafnir's Talon/item_card.jpg"]));
    drop(app);
    let _ = fs::remove_dir_all(&mock);
}
