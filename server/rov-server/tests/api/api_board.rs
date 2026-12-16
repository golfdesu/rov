//! /predict board scenarios on the shared read-only app: lane filtering, the step-17 matchup, open lanes,
//! trigger reasons, series boosts, lane quotas, leagues and hero-name validation (moved from the old tests/test_api.py).

use std::collections::BTreeSet;

use serde_json::{Value, json};

use crate::api_predict::{post, predict};

fn names(list: &Value) -> Vec<String> {
    list.as_array().unwrap().iter().map(|r| r["hero_name"].as_str().unwrap().to_string()).collect()
}

fn lanes_all(list: &Value, ok: impl Fn(&str) -> bool) -> bool {
    list.as_array().unwrap().iter().all(|r| ok(r["primary_lane"].as_str().unwrap()))
}

#[test]
fn test_phase1_and_phase2_lane_filtering_prevents_overlap() {
    // Phase 1 pick: Blue already picked Liliana (Mid), so no Mid hero in recommendations, next picks or bans.
    let p1 = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1, "ally_picks": ["Liliana"], "enemy_picks": ["Hayate", "Toro"],
        "ally_bans": ["Billow", "Dolia"], "enemy_bans": ["Rouie", "TeeMee"], "top_k": 5,
    }));
    for key in ["recommendations", "blue_next_picks", "ban_unlocked_heroes", "red_next_bans"] {
        assert!(lanes_all(&p1[key], |l| l != "Mid"), "{key}");
    }
    // Phase 2 ban (FPL vs SGP game 6): Red picked Liliana (Mid), Zephys (Jungle), Flowborn (Dragon_Lane). Blue's
    // bans and the ghost ban must target Red's open lanes (DS_Lane / Roam), never Mid (Mganga).
    let p2 = predict(json!({
        "mode": "ban", "side": "blue", "phase": 2, "ally_picks": ["Hayate", "Marja", "Lorion"],
        "enemy_picks": ["Liliana", "Zephys", "Flowborn (Marksman)"], "ally_bans": ["Eland'orr", "Y'bneth", "Murad"],
        "enemy_bans": ["Lumburr", "Helen", "Rouie", "Riktor"], "top_k": 5,
    }));
    for key in ["recommendations", "blue_next_bans", "ban_unlocked_heroes"] {
        assert!(lanes_all(&p2[key], |l| l == "DS_Lane" || l == "Roam"), "{key}");
    }
    assert!(!names(&p2["blue_next_bans"]).contains(&"Mganga".to_string()));
    assert_eq!(p2["blue_next_bans"][0]["hero_name"], p2["recommendations"][0]["hero_name"]);
}

#[test]
fn test_next_picks_anchored_on_sota_model_not_2024_lifts() {
    let d = predict(json!({
        "mode": "pick", "side": "red", "phase": 1, "ally_picks": [], "enemy_picks": ["TeeMee"],
        "ally_bans": ["Valhein", "Rouie"], "enemy_bans": ["Lorion", "Tamyn"],
        "blue_global_bans": ["Dolia", "Zata", "Eland'orr", "Astrid", "Marja", "Billow", "Wiro", "Violet", "Evita",
                             "Biron", "Sinestrea", "Lorion", "Capheny", "Toro", "Yena"],
        "red_global_bans": ["Mganga", "Butterfly", "Stuart", "Krizzix", "Mina", "Thane", "Astrid", "Valhein", "Iggy",
                            "Maloch", "Y'bneth", "Billow", "Eland'orr", "Riktor", "Ignis"],
        "top_k": 5,
    }));
    let next = names(&d["red_next_picks"]);
    assert!(!next.contains(&"Erin".into()) && !next.contains(&"Zill".into()));
    assert_eq!(d["red_next_picks"][0]["hero_name"], d["recommendations"][0]["hero_name"]);
}

#[test]
fn test_completed_5v5_draft_evaluates_exact_step17_matchup_win_rate() {
    let blue_picks = ["Yena", "Aoi", "Liliana", "Hayate", "Thane"];
    let red_picks_4 = ["Florentino", "Keera", "Krixi", "Capheny"];
    let blue_bans = ["Rouie", "Billow", "Dolia", "Toro"];
    let red_bans = ["TeeMee", "Marja", "Heino", "Goverra"];
    let step17 = predict(json!({
        "mode": "pick", "side": "red", "phase": 2, "ally_picks": red_picks_4, "enemy_picks": blue_picks,
        "ally_bans": red_bans, "enemy_bans": blue_bans, "top_k": 20,
    }));
    let recs = step17["recommendations"].as_array().unwrap();
    assert!(!recs.is_empty());
    let chosen = recs[0]["hero_name"].as_str().unwrap();
    let chosen_win =
        recs.iter().find(|r| r["hero_name"] == chosen).unwrap()["predicted_win_rate_pct"].as_f64().unwrap();
    let mut red5: Vec<&str> = red_picks_4.to_vec();
    red5.push(chosen);
    let step18 = predict(json!({
        "mode": "pick", "side": "blue", "phase": 2, "ally_picks": blue_picks, "enemy_picks": red5,
        "ally_bans": blue_bans, "enemy_bans": red_bans, "top_k": 1,
    }));
    let blue_final = step18["recommendations"][0]["predicted_win_rate_pct"].as_f64().unwrap();
    let expected = ((100.0 - chosen_win) * 100.0).round() / 100.0;
    assert!((blue_final - expected).abs() <= 0.02, "{blue_final} vs {expected}");
}

fn late_board(top_k: i64) -> Value {
    json!({
        "mode": "pick", "side": "blue", "phase": 2, "ally_picks": ["Yena", "Aoi", "Liliana", "Hayate"],
        "enemy_picks": ["Florentino", "Keera", "Krixi", "Capheny"], "ally_bans": ["Rouie", "Billow", "Dolia", "Toro"],
        "enemy_bans": ["TeeMee", "Marja", "Heino", "Goverra"], "top_k": top_k,
    })
}

#[test]
fn test_predict_respects_open_lane_constraints() {
    let data = predict(late_board(20));
    let top5 = &data["recommendations"].as_array().unwrap()[..5];
    assert!(top5.iter().all(|r| r["flex_lanes"].as_array().unwrap().iter().any(|l| l == "Roam")));
    assert!(top5.iter().filter(|r| r["primary_lane"] == "Roam").count() >= 4);
}

#[test]
fn test_recommendations_counter_and_combo_trigger_reasons() {
    // Enemy picked Hayate: picks that counter Hayate carry trigger_reason 'counter'.
    let data = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1, "ally_picks": [], "enemy_picks": ["Hayate"],
        "ally_bans": ["Rouie", "Billow"], "enemy_bans": ["Dolia", "TeeMee"], "top_k": 10,
    }));
    let counters: Vec<&Value> = data["recommendations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r.get("trigger_reason") == Some(&json!("counter")))
        .collect();
    assert!(!counters.is_empty());
    assert!(counters.iter().all(|r| r["triggered_by"].as_array().unwrap().contains(&json!("Hayate"))));
}

#[test]
fn test_series_winning_heroes_adaptation_boost() {
    let base_payload = json!({
        "mode": "pick", "side": "blue", "phase": 1, "ally_picks": [], "enemy_picks": [],
        "ally_bans": ["Rouie", "Billow"], "enemy_bans": ["Dolia", "TeeMee"], "top_k": 10,
    });
    let base = predict(base_payload.clone());
    let target = base["recommendations"][0]["hero_name"].clone();
    let base_prob = base["recommendations"][0]["probability_pct"].as_f64().unwrap();
    let base_forecast = base["blue_next_picks"][0]["probability_pct"].as_f64().unwrap();
    let mut body = base_payload;
    body["series_winning_heroes"] = json!([target]);
    let boost = predict(body);
    let boosted = boost["recommendations"].as_array().unwrap().iter().find(|r| r["hero_name"] == target).unwrap();
    assert!(boosted["probability_pct"].as_f64().unwrap() > base_prob);
    assert_eq!(boost["blue_next_picks"][0]["hero_name"], target);
    assert!(boost["blue_next_picks"][0]["probability_pct"].as_f64().unwrap() > base_forecast);
}

#[test]
fn test_per_lane_quota_in_sota_mode() {
    let data = predict(late_board(50));
    let recs = data["recommendations"].as_array().unwrap();
    assert_eq!(recs.len(), 50);
    for lane in ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"] {
        let lane_recs: Vec<&Value> = recs.iter().filter(|r| r["primary_lane"] == lane).collect();
        assert!(lane_recs.len() >= 5, "SOTA returned <5 heroes for {lane}");
        assert!(lane_recs[0]["probability_pct"].as_f64().unwrap() > 0.0, "{lane}");
    }
}

#[test]
fn test_apl_and_aic_league_presets_succeed() {
    for league in ["APL", "AIC"] {
        let data = predict(json!({
            "mode": "pick", "side": "blue", "phase": 1, "ally_picks": ["Rouie"], "enemy_picks": ["TeeMee"],
            "league": league, "top_k": 5,
        }));
        assert_eq!(data["recommendations"].as_array().unwrap().len(), 5, "{league}");
    }
}

#[test]
fn test_heroes_endpoint_returns_nonzero_presence_rate() {
    let res = crate::api_predict::get("/heroes");
    assert_eq!(res.status, 200);
    let data = res.json();
    let heroes = data["hero_details"].as_array().unwrap();
    assert_eq!(heroes.len(), 130);
    assert!(heroes.iter().filter(|h| h["presence_rate"].as_f64().unwrap() > 0.0).count() >= 50);
}

#[test]
fn test_predict_rejects_duplicate_alias_and_cross_team_heroes() {
    for extra in [
        json!({"ally_picks": ["Nakroth", "Nakroth"]}),
        json!({"ally_picks": ["Arthur", "Mortos"]}),
        json!({"ally_picks": ["Arthur"], "enemy_picks": ["Mortos"]}),
        json!({"ally_picks": ["Arthur"], "enemy_bans": ["Mortos"]}),
    ] {
        let mut body = json!({"mode": "pick", "side": "blue", "phase": 1});
        for (k, v) in extra.as_object().unwrap() {
            body[k] = v.clone();
        }
        assert_eq!(post("/predict", body).status, 422, "{extra}");
    }
}

#[test]
fn test_drive_relative_and_alphanumeric_alias_handling() {
    let get = crate::api_predict::get;
    assert_eq!(get("/combat/hero-screenshots/C:").status, 400);
    assert_eq!(get("/combat/item-screenshots/C:").status, 400);
    assert!([400, 404].contains(&get("/combat/hero-screenshots/.").status));
    assert!([400, 404].contains(&get("/combat/item-screenshots/.").status));
    let data = predict(json!({
        "mode": "pick", "side": "blue", "phase": 1, "ally_picks": ["TheJoker", "FlowbornMM"], "top_k": 3,
    }));
    let recs: BTreeSet<String> = names(&data["recommendations"]).into_iter().collect();
    assert!(!recs.contains("Stuart") && !recs.contains("Flowborn (Marksman)"));
}
