//! Scrim analytics against the expectations the TypeScript calculator also checks
//! (`tests/fixtures/scrim_parity_*.json`, shared with `src/frontend`'s parity test), plus the paging and tie rules.

use std::collections::HashMap;

use rov_core::analytics::sample::{
    SampleGame, compute_advanced_stats, compute_all_teams_analytics, compute_period_diff, compute_scrim_analytics,
};
use serde_json::{Value, json};

fn repo() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The fields in `expected` match `actual`: counts exactly, floats within 1e-9.
fn assert_matches_projection(expected: &Value, actual: &Value, path: &str) {
    match expected {
        Value::Object(map) => {
            let Value::Object(got) = actual else { panic!("{path}: not an object") };
            for (key, value) in map {
                let other = got.get(key).unwrap_or_else(|| panic!("{path}.{key}: missing"));
                assert_matches_projection(value, other, &format!("{path}.{key}"));
            }
        }
        Value::Array(items) => {
            let Value::Array(got) = actual else { panic!("{path}: not a list") };
            assert_eq!(items.len(), got.len(), "{path}: length");
            for (i, (left, right)) in items.iter().zip(got).enumerate() {
                assert_matches_projection(left, right, &format!("{path}[{i}]"));
            }
        }
        Value::Number(n) => {
            let got = actual.as_f64().unwrap_or_else(|| panic!("{path}: not a number: {actual}"));
            assert!((n.as_f64().unwrap() - got).abs() <= 1e-9, "{path}: {n} != {got}");
        }
        _ => assert_eq!(expected, actual, "{path}"),
    }
}

fn games_from(raw: &Value) -> Vec<SampleGame> {
    serde_json::from_value(raw.clone()).expect("scrim games")
}

#[test]
fn typescript_and_rust_scrim_analytics_agree() {
    let read = |name: &str| -> Value {
        serde_json::from_str(&std::fs::read_to_string(repo().join("tests/fixtures").join(name)).unwrap()).unwrap()
    };
    let fixture = read("scrim_parity_games.json");
    let expected = read("scrim_parity_expected.json");
    let owned = games_from(&fixture["games"]);
    let games: Vec<&SampleGame> = owned.iter().collect();
    let roles: HashMap<String, String> = serde_json::from_value(fixture["roles"].clone()).unwrap();

    assert_matches_projection(&expected["allTeams"], &compute_all_teams_analytics(&games), "allTeams");
    for (opponent, stats) in expected["teamScopes"].as_object().unwrap() {
        let actual = compute_scrim_analytics(&games, "Falcons", opponent);
        assert_matches_projection(stats, &actual, &format!("teamScopes.{opponent}"));
    }
    for (scope, stats) in expected["advancedScopes"].as_object().unwrap() {
        let team = if scope == "allTeams" { "" } else { scope.as_str() };
        let actual = compute_advanced_stats(&games, &roles, team, "ALL");
        assert_matches_projection(stats, &actual, &format!("advancedScopes.{scope}"));
    }
}

const LANES: [&str; 5] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];

fn wide_pool_games(count: usize) -> Vec<Value> {
    (0..count)
        .map(|i| {
            let blue: Vec<String> = LANES.iter().map(|lane| format!("B{lane}{i}")).collect();
            let red: Vec<String> = LANES.iter().map(|lane| format!("R{lane}{}", i % 3)).collect();
            let lanes: serde_json::Map<String, Value> =
                blue.iter().chain(&red).zip(LANES.iter().cycle()).map(|(h, l)| (h.clone(), json!(l))).collect();
            json!({
                "id": format!("wide-{i}"),
                "gameNumber": i % 5 + 1,
                "timestamp": format!("2026-11-{:02}", i + 1),
                "daysAgo": 30 - i,
                "seriesName": format!("Falcons vs Owls {}", i / 3),
                "blueTeamName": "Falcons",
                "redTeamName": "Owls",
                "blueSideTeam": "A",
                "blueBans": [],
                "redBans": [],
                "bluePicks": blue,
                "redPicks": red,
                "pickLanes": lanes,
                "blueWinRate": 50,
                "winner": if i % 2 == 1 { "A" } else { "B" },
            })
        })
        .collect()
}

/// The cards page through these lists, so the calculator must not cut them short.
#[test]
fn lane_pools_and_draft_slots_keep_every_hero() {
    let raw = wide_pool_games(12);
    let owned = games_from(&Value::Array(raw.clone()));
    let games: Vec<&SampleGame> = owned.iter().collect();
    let stats = compute_advanced_stats(&games, &HashMap::new(), "Falcons", "ALL");
    for pool in stats["positionalPools"].as_array().unwrap() {
        assert_eq!(pool["uniqueHeroes"], 12);
        assert_eq!(pool["topHeroes"].as_array().unwrap().len(), 12);
    }
    let mut slot_heroes: Vec<&str> = stats["draftSlots"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|slot| slot["topHeroes"].as_array().unwrap().iter().map(|h| h["hero"].as_str().unwrap()))
        .collect();
    let mut picked: Vec<&str> =
        raw.iter().flat_map(|g| g["bluePicks"].as_array().unwrap().iter().map(|h| h.as_str().unwrap())).collect();
    for list in [&mut slot_heroes, &mut picked] {
        list.sort_unstable();
        list.dedup();
    }
    assert_eq!(slot_heroes, picked);
}

/// Tied deltas list in a fixed order (by hero name), the same as the TypeScript side.
#[test]
fn period_diff_breaks_ties_by_hero_name() {
    let mut raw = wide_pool_games(4);
    let old_pool = ["Yorn", "Arum", "Lauriel", "Krixi", "Butterfly"];
    let new_pool = ["Zata", "Aleister", "Natalya", "Errol", "Mina"];
    for (i, game) in raw.iter_mut().enumerate() {
        game["bluePicks"] = json!(if i < 2 { old_pool } else { new_pool });
        game["pickLanes"] = json!({});
    }
    let owned = games_from(&Value::Array(raw));
    let games: Vec<&SampleGame> = owned.iter().collect();
    let diff = compute_period_diff(&games, "Falcons", "ALL", "split_half");
    for (key, sign, games_key) in [("risingHeroes", -1.0, "gamesB"), ("fallingHeroes", 1.0, "gamesA")] {
        let rows = diff[key].as_array().unwrap();
        assert!(!rows.is_empty(), "{key}");
        let mut expected = rows.clone();
        expected.sort_by(|a, b| {
            let ka = (sign * a["deltaPct"].as_f64().unwrap(), -a[games_key].as_i64().unwrap());
            let kb = (sign * b["deltaPct"].as_f64().unwrap(), -b[games_key].as_i64().unwrap());
            ka.partial_cmp(&kb).unwrap().then_with(|| a["hero"].as_str().cmp(&b["hero"].as_str()))
        });
        let names = |v: &[Value]| v.iter().map(|d| d["hero"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(names(rows), names(&expected), "{key}");
        let distinct: std::collections::HashSet<String> =
            rows.iter().map(|d| format!("{}|{}", d["deltaPct"], d[games_key])).collect();
        assert!(distinct.len() < rows.len(), "the fixture must contain ties");
    }
}
