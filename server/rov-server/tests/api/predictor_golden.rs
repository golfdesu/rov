//! `/predict` pinned on 36 replayed pro-game states (`tests/fixtures/predict_golden.json`), the answer cache, next-pick
//! forecasts and pick lanes. After a deliberate predictor change,
//! `UPDATE_SNAPSHOTS=1 cargo test --release -p rov-server --test api predictor_golden` rewrites the fixture.
//! Lane rules called directly are in rov-core/tests/lanes.rs.

use std::sync::LazyLock;

use serde_json::{Map, Value, json};

use crate::common::{TestApp, golden_payloads, repo};

/// Cross-platform CPU BLAS tolerance (Linux glibc/OneDNN vs Windows CRT float32 rounding).
const FLOAT_TOL: f64 = 0.05;

static APP: LazyLock<TestApp> = LazyLock::new(|| TestApp::shared("golden"));

fn predict(payload: &Value) -> Value {
    let r = APP.client().with_fresh_ip().post("/predict", payload.clone());
    assert_eq!(r.status, 200, "{}", r.text());
    r.json()
}

fn lanes(picks: Value, manual: Value) -> Map<String, Value> {
    let body = json!({"games": [{"blue_picks": picks, "pick_lanes": manual}]});
    let r = APP.client().with_fresh_ip().post("/draft/lanes", body);
    assert_eq!(r.status, 200, "{}", r.text());
    r.json()["lanes"][0].as_object().unwrap().clone()
}

fn assert_same(expected: &Value, actual: &Value, path: &str) {
    match (expected, actual) {
        (Value::Object(e), Value::Object(a)) => {
            let mut a = a.clone();
            if e.contains_key("hero_name") && !e.contains_key("flex_lanes") {
                // Keep the original scores and rankings pinned. New lane metadata has its own API test.
                a.shift_remove("flex_lanes");
            }
            let (ek, ak): (Vec<_>, Vec<_>) = (e.keys().collect(), a.keys().collect());
            let (mut es, mut as_) = (ek.clone(), ak.clone());
            es.sort();
            as_.sort();
            assert_eq!(es, as_, "{path}");
            for (k, v) in e {
                assert_same(v, &a[k], &format!("{path}.{k}"));
            }
        }
        (Value::Array(e), Value::Array(a)) => {
            assert_eq!(e.len(), a.len(), "{path}: length {} != {}", e.len(), a.len());
            for (i, (x, y)) in e.iter().zip(a).enumerate() {
                assert_same(x, y, &format!("{path}[{i}]"));
            }
        }
        (Value::Number(e), _) if e.is_f64() => {
            let (x, y) = (e.as_f64().unwrap(), actual.as_f64().unwrap_or(f64::NAN));
            assert!((x - y).abs() <= FLOAT_TOL, "{path}: {y} != approx {x}");
        }
        _ => assert_eq!(expected, actual, "{path}"),
    }
}

fn lane_names(labels: &Value) -> Vec<String> {
    labels.as_array().unwrap().iter().map(|l| l.as_str().unwrap().split(' ').next().unwrap().to_string()).collect()
}

/// Lane on a recommendation card, like `matchingHeroLane` in draftLanes.ts.
fn card_lane(rec: &Value, missing_ally_lanes: &Value) -> Option<String> {
    let missing = lane_names(missing_ally_lanes);
    rec["flex_lanes"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .find(|l| missing.iter().any(|m| m == l))
        .map(String::from)
}

#[test]
fn test_predict_matches_golden() {
    let path = repo().join("tests/fixtures/predict_golden.json");
    if std::env::var_os("UPDATE_SNAPSHOTS").is_some() {
        let gold: Map<String, Value> = golden_payloads().iter().map(|(name, p)| (name.clone(), predict(p))).collect();
        let mut out = Vec::new();
        let fmt = serde_json::ser::PrettyFormatter::with_indent(b" ");
        serde::Serialize::serialize(&gold, &mut serde_json::Serializer::with_formatter(&mut out, fmt)).unwrap();
        std::fs::write(&path, out).unwrap();
        return;
    }
    let gold: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    for (name, payload) in golden_payloads() {
        assert_same(&gold[&name], &predict(&payload), &name);
    }
}

#[test]
fn test_a_repeated_board_gets_the_cached_answer_unchanged() {
    // rov-server keeps recent answers (server/rov-server/src/answer_cache.rs); field order must not matter.
    for (_name, payload) in golden_payloads().into_iter().take(8) {
        let first = predict(&payload);
        let reversed: Map<String, Value> =
            payload.as_object().unwrap().iter().rev().map(|(k, v)| (k.clone(), v.clone())).collect();
        assert_eq!(predict(&Value::Object(reversed)), first);
        assert_eq!(predict(&payload), first);
    }
}

#[test]
fn test_next_pick_forecasts_agree_with_the_recommendations_and_each_other() {
    for (name, request) in golden_payloads() {
        let result = predict(&request);
        let side = request["side"].as_str().unwrap();
        let own = result[format!("{side}_next_picks")].as_array().unwrap();
        if request["mode"] == "pick" && !own.is_empty() {
            assert_eq!(own[0]["hero_name"], result["recommendations"][0]["hero_name"], "{name}");
        }
        let mut heroes = Vec::new();
        for team in ["blue", "red"] {
            let recs = result[format!("{team}_next_picks")].as_array().unwrap();
            heroes.extend(recs.iter().map(|r| r["hero_name"].clone()));
            if recs.len() >= 2 {
                fn lanes_of(r: &Value) -> Vec<&str> {
                    r["flex_lanes"]
                        .as_array()
                        .map(|a| a.iter().filter_map(Value::as_str).collect())
                        .filter(|v: &Vec<&str>| !v.is_empty())
                        .unwrap_or_else(|| r["primary_lane"].as_str().into_iter().collect())
                }
                let (l0, l1) = (lanes_of(&recs[0]), lanes_of(&recs[1]));
                let distinct_possible = l0.iter().any(|a| l1.iter().any(|b| a != b));
                assert!(distinct_possible, "{name}: both forecast picks can only play the same lane");
            }
        }
        for (i, h) in heroes.iter().enumerate() {
            assert!(!heroes[..i].contains(h), "{name}: one hero is forecast twice");
        }
    }
}

#[test]
fn test_a_pick_keeps_the_lane_its_recommendation_named() {
    // Owner report, BRU vs FS game 2: Taara was taken as DSL, so the team missed a jungler and Murad was
    // recommended as JGL, but the board then showed him as a second DSL.
    let board = json!({
        "side": "red",
        "mode": "pick",
        "phase": 2,
        "ally_picks": ["Baldum", "Edras", "Annette", "Taara"],
        "enemy_picks": ["Y'bneth", "Sinestrea", "Hayate", "Iggy", "Airi"],
        "ally_pick_lanes": {"Edras": "Dragon_Lane"},
    });
    let before = predict(&board);
    // Taara is an unlocked Established Flex (DS_Lane / Jungle), so both lanes stay open until locked or resolved.
    assert_eq!(lane_names(&before["missing_ally_lanes"]), ["DS_Lane", "Jungle"]);
    assert_eq!(before["red_pick_flex_lanes"]["Taara"], json!(["DS_Lane", "Jungle"]));
    // Once Taara is locked to DS_Lane, Jungle is the sole missing lane and Murad's card names Jungle.
    let mut locked_board = board.clone();
    locked_board["ally_pick_lanes"] = json!({"Edras": "Dragon_Lane", "Taara": "DS_Lane"});
    let before_locked = predict(&locked_board);
    assert_eq!(lane_names(&before_locked["missing_ally_lanes"]), ["Jungle"]);
    let recs = before_locked["recommendations"].as_array().unwrap();
    let murad = recs.iter().find(|r| r["hero_name"] == "Murad").unwrap();
    assert_eq!(card_lane(murad, &before_locked["missing_ally_lanes"]).as_deref(), Some("Jungle"));
    let mut after_board = board.clone();
    after_board["ally_picks"].as_array_mut().unwrap().push(json!("Murad"));
    let after = predict(&after_board);
    let want =
        json!({"Baldum": "Roam", "Edras": "Dragon_Lane", "Annette": "Mid", "Taara": "DS_Lane", "Murad": "Jungle"});
    assert_eq!(after["red_pick_lanes"], want);
    assert!(after.get("red_pick_flex_lanes").is_none());
    let mut without_murad = after["red_pick_lanes"].as_object().unwrap().clone();
    without_murad.shift_remove("Murad");
    assert_eq!(before["red_pick_lanes"], Value::Object(without_murad));
}

#[test]
fn test_every_recommended_pick_gets_its_card_lane() {
    let mut checked = 0;
    for (name, request) in golden_payloads() {
        let ally = request["ally_picks"].as_array().unwrap();
        if request["mode"] != "pick" || ally.len() >= 5 {
            continue;
        }
        let result = predict(&request);
        for rec in result["recommendations"].as_array().unwrap().iter().take(5) {
            if let Some(lane) = card_lane(rec, &result["missing_ally_lanes"]) {
                checked += 1;
                let mut picks = ally.clone();
                picks.push(rec["hero_name"].clone());
                let got = lanes(Value::Array(picks), json!({}));
                assert_eq!(got[rec["hero_name"].as_str().unwrap()], json!(lane), "{name}: {}", rec["hero_name"]);
            }
        }
    }
    assert!(checked > 50, "{checked}");
}

#[test]
fn test_saved_game_lanes_endpoint() {
    let game = json!({"blue_picks": ["Taara", "Murad"], "red_picks": ["Liliana"], "pick_lanes": {"Murad": "DS_Lane"}});
    let r = APP.client().with_fresh_ip().post("/draft/lanes", json!({"games": [game, {}]}));
    assert_eq!(r.status, 200, "{}", r.text());
    assert_eq!(r.json(), json!({"lanes": [{"Taara": "Jungle", "Murad": "DS_Lane", "Liliana": "Mid"}, {}]}));
    let many = Value::Array(vec![game; 201]);
    assert_eq!(APP.client().with_fresh_ip().post("/draft/lanes", json!({"games": many})).status, 422);
}

#[test]
fn test_a_hero_pool_lane_is_kept_and_counts_as_filled() {
    // Murad plays DSL far more often than JGL, so statistics used to pull him out of his pool lane.
    for teammate in [None, Some("Baldum"), Some("Taara"), Some("Florentino")] {
        let mut ally = vec![json!("Murad")];
        ally.extend(teammate.map(|t| json!(t)));
        let result = predict(&json!({
            "side": "blue",
            "mode": "pick",
            "phase": 1,
            "ally_picks": ally,
            "enemy_picks": ["Iggy"],
            "ally_pool_lanes": {"Jungle": ["Murad"]},
        }));
        assert_eq!(result["blue_pick_lanes"]["Murad"], "Jungle", "{teammate:?}");
        assert!(!lane_names(&result["missing_ally_lanes"]).contains(&"Jungle".to_string()), "{teammate:?}");
    }
}
