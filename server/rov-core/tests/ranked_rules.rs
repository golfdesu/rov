//! Ranked Assistant rules (moved from tests/test_ranked_assistant.py): safe first picks, order independence,
//! lane marginals, pool handling, insight floors, matchups and rework cut-offs. ranked_parity.rs checks whole
//! responses against the Python scorer; these name the behaviour each rule protects.

use std::sync::LazyLock;

use indexmap::IndexMap;
use rov_core::dates::{match_date, rework_date};
use rov_core::predictor::tables::lane_index;
use rov_core::predictor::{Paths, Predictor};
use rov_core::ranked::scorer::RankedScorer;
use rov_core::ranked::tips::lane_marginals;
use rov_core::ranked::types::{RankedPredictRequest, RankedPredictResponse};
use serde_json::{Value, json};

fn repo() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

static P: LazyLock<Predictor> = LazyLock::new(|| Predictor::load(&Paths::under(&repo()), 1).unwrap());
static SCORER: LazyLock<RankedScorer> = LazyLock::new(|| RankedScorer::new(&P, &repo()).unwrap());

fn ranked(req: Value) -> RankedPredictResponse {
    let req: RankedPredictRequest = serde_json::from_value(req).unwrap();
    SCORER.predict(&P, &req).unwrap()
}

fn lane_p(hero: &str, lane: &str) -> f64 {
    f64::from(P.lane_probs[P.id(hero) * 5 + lane_index(lane).unwrap()])
}

fn names(r: &RankedPredictResponse) -> Vec<&str> {
    r.recommendations.iter().map(|x| x.hero_name.as_str()).collect()
}

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn first_pick_uses_safe_lane_candidates() {
    let r = ranked(json!({"position": "DS_Lane"}));
    assert_eq!((r.enemy_count, r.ally_count, r.open_enemy_lanes.len(), r.recommendations.len()), (0, 0, 5, 6));
    assert_eq!(r.recommendations.iter().map(|x| x.rank).collect::<Vec<_>>(), (1..=6).collect::<Vec<_>>());
    assert!(r.recommendations.iter().all(|x| lane_p(&x.hero_name, "DS_Lane") >= 0.04));
    assert!(r.recommendations[..3].iter().any(|x| x.reason_code == "safe_first"));
}

#[test]
fn partial_inputs_are_order_independent_and_hide_entered_heroes() {
    let r = ranked(json!({"position": "Dragon_Lane", "enemy_picks": ["Paine", "Grakk"], "ally_picks": ["Thane"]}));
    let again = ranked(json!({"position": "Dragon_Lane", "enemy_picks": ["Grakk", "Paine"], "ally_picks": ["Thane"]}));
    assert_eq!(r, again);
    assert_eq!((r.enemy_count, r.ally_count), (2, 1));
    assert!(!r.open_enemy_lanes.iter().any(|l| l == "Jungle" || l == "Roam"));
    let codes = ["anti_threat", "counter_enemy", "survives_lane"];
    assert!(r.recommendations.iter().any(|x| codes.contains(&x.reason_code.as_str())));
    assert!(!names(&r).iter().any(|n| ["Paine", "Grakk", "Thane"].contains(n)));
}

#[test]
fn last_pick_evaluates_full_lineup_and_missing_damage() {
    let enemies = ["Paine", "Grakk", "Hayate", "Riktor", "Liliana"];
    let allies = ["Nakroth", "Valhein", "Florentino", "Yorn"];
    let r = ranked(json!({"position": "Mid", "enemy_picks": enemies, "ally_picks": allies}));
    assert_eq!((r.enemy_count, r.ally_count), (5, 4));
    assert!(r.open_enemy_lanes.is_empty() && r.needs_magic_damage);
    assert!(names(&r).iter().all(|n| !enemies.contains(n) && !allies.contains(n)));
    assert!(r.recommendations.iter().all(|x| x.reason_code != "safe_first"));
}

#[test]
fn flex_lane_marginals_keep_both_lane_arrangements_possible() {
    let m = lane_marginals(&[[0.5, 0.0, 0.5, 0.0, 0.0], [0.5, 0.0, 0.0, 0.0, 0.5]], &IndexMap::new());
    for row in &m {
        assert!((row.iter().sum::<f64>() - 1.0).abs() < 1e-6);
    }
    assert!((0..5).all(|lane| m[0][lane] + m[1][lane] <= 1.0 + 1e-6));
    assert!(m[0][0] > 0.3 && m[0][2] > 0.6 && m[1][0] > 0.3 && m[1][4] > 0.6);

    let locked = lane_marginals(&[[0.5, 0.0, 0.5, 0.0, 0.0]], &IndexMap::from([(0, 2)]));
    assert!(locked[0][2] > locked[0][0] && locked[0][0] > 0.15);
    let strict = lane_marginals(&[[0.0, 0.95, 0.0, 0.0, 0.05]], &IndexMap::from([(0, 4)]));
    assert!((strict[0][4] - 1.0).abs() < 1e-6);
}

#[test]
fn explicit_slot_keeps_off_role_hero_in_the_selected_lane() {
    let r = ranked(json!({"position": "Jungle", "enemy_picks": ["Paine"], "enemy_pick_lanes": {"Paine": "Roam"}}));
    assert!(!r.open_enemy_lanes.contains(&"Roam".into()) && r.open_enemy_lanes.contains(&"Jungle".into()));
    let r = ranked(json!({"position": "Mid", "enemy_picks": ["Allain"], "enemy_pick_lanes": {"Allain": "DS_Lane"}}));
    assert!(!r.open_enemy_lanes.contains(&"DS_Lane".into()));
}

#[test]
fn position_change_and_pool_fallback_preserve_exclusions() {
    let first = ranked(
        json!({"position": "DS_Lane", "enemy_picks": ["Riktor"], "pool_heroes": ["Allain"], "pool_mode": "only"}),
    );
    assert_eq!(first.recommendations[0].hero_name, "Allain");
    assert_eq!(first.recommendations.len(), 6); // The UI has reserves to promote while the updated request runs.
    assert!(first.recommendations[1..].iter().all(|x| !x.in_pool));
    let mid = ranked(json!({
        "position": "Mid", "enemy_picks": ["Riktor"], "pool_heroes": [], "pool_mode": "only", "excluded_heroes": ["Allain"],
    }));
    assert_eq!((mid.position.as_str(), mid.enemy_count), ("Mid", 1));
    assert!(names(&mid).iter().all(|n| *n != "Allain" && *n != "Riktor"));
}

#[test]
fn pool_hero_still_shows_counter_reason_with_one_enemy() {
    let baseline = ranked(json!({"position": "Jungle", "enemy_picks": ["Billow"], "pool_mode": "off"}));
    let hero = baseline.recommendations.iter().find(|x| x.reason_code == "survives_lane").unwrap().hero_name.clone();
    let r =
        ranked(json!({"position": "Jungle", "enemy_picks": ["Billow"], "pool_heroes": [hero], "pool_mode": "boost"}));
    assert_eq!(r.recommendations.iter().find(|x| x.hero_name == hero).unwrap().reason_code, "survives_lane");
}

#[test]
fn low_sample_heroes_do_not_saturate_first_pick_safety() {
    let off_meta = ["Teeri", "Kaine", "Aleister", "Helen", "Kriknak", "Zanis"];
    for pos in ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"] {
        let r = ranked(json!({"position": pos}));
        for x in &r.recommendations[..3] {
            assert!(x.early_safety_pct < 95.0 && !off_meta.contains(&x.hero_name.as_str()), "{pos} {}", x.hero_name);
        }
    }
    let jg = ranked(json!({"position": "Jungle"}));
    assert!(names(&jg)[..3].iter().all(|n| *n != "Wukong" && *n != "Quillen"));
    assert_ne!(ranked(json!({"position": "Roam"})).recommendations[0].hero_name, "Dextra");
}

#[test]
fn off_lane_pool_heroes_do_not_leak_in_boost_mode() {
    let pool = ["Liliana", "Thane", "Paine", "Florentino", "Aoi", "Dolia", "Zip", "Aleister"];
    let r = ranked(json!({"position": "Dragon_Lane", "pool_heroes": pool, "pool_mode": "boost"}));
    assert!(names(&r).iter().all(|n| lane_p(n, "Dragon_Lane") >= 0.04 || P.draft_primary_lane(n) == "Dragon_Lane"));
    assert!(names(&r)[..3].iter().all(|n| *n != "Aleister" && *n != "Paine"));
}

#[test]
fn squishy_mages_are_not_frontline_and_deltas_have_no_negative_zero() {
    for mage in ["Aleister", "D'Arcy", "The Flash"] {
        assert!(!SCORER.frontline[P.id(mage)], "{mage}");
    }
    let r = ranked(json!({"position": "Dragon_Lane", "ally_picks": ["Krixi", "Liliana", "Iggy", "Alice"]}));
    assert!(r.needs_physical_damage);
    let text = serde_json::to_string(&r).unwrap();
    assert!(!text.contains(":-0.0,") && !text.contains(":-0.0}"));
}

#[test]
fn recommendations_include_matchup_and_synergy_insights_without_excluded_heroes() {
    let top = ranked(json!({"position": "DS_Lane"})).recommendations[0].clone();
    assert!(!top.strong_against.is_empty() && !top.watch_out.is_empty() && !top.synergizes_with.is_empty());
    let mut shown: Vec<String> =
        top.strong_against.iter().chain(&top.watch_out).chain(&top.synergizes_with).cloned().collect();
    shown.sort();
    shown.dedup();
    let filtered = ranked(json!({"position": "DS_Lane", "excluded_heroes": shown}));
    for x in &filtered.recommendations {
        assert!(x.strong_against.iter().chain(&x.watch_out).chain(&x.synergizes_with).all(|h| !shown.contains(h)));
    }
}

#[test]
fn synergies_exclude_filled_ally_lanes_and_user_position() {
    let r = ranked(json!({"position": "Roam", "ally_picks": ["Hayate"], "ally_pick_lanes": {"Hayate": "Dragon_Lane"}}));
    for x in &r.recommendations {
        if x.synergizes_with_on_board {
            assert!(x.synergizes_with.iter().all(|h| h == "Hayate"));
            continue;
        }
        for ally in &x.synergizes_with {
            assert_ne!(ally, "Violet");
            assert!(["DS_Lane", "Jungle", "Mid"].iter().any(|l| lane_p(ally, l) >= 0.15), "{ally}");
        }
    }
}

#[test]
fn no_false_counter_labels() {
    for pos in ["Dragon_Lane", "Mid", "Jungle", "Roam", "DS_Lane"] {
        let r = ranked(json!({"position": pos, "enemy_picks": ["D'Arcy"], "top_k": 5}));
        let bad = ["counter_enemy", "survives_lane", "anti_phys_burst"];
        assert!(r.recommendations.iter().all(|x| !bad.contains(&x.reason_code.as_str())), "{pos}");
    }
    let roam = ranked(json!({"position": "Roam", "enemy_picks": ["Chaugnar"], "top_k": 5}));
    if let Some(enzo) = roam.recommendations.iter().find(|x| x.hero_name == "Enzo") {
        assert!(enzo.reason_code != "counter_enemy" && enzo.reason_code != "survives_lane");
    }
    for enemy in ["Zata", "Enzo", "Keera"] {
        let adc = ranked(json!({"position": "Dragon_Lane", "enemy_picks": [enemy], "top_k": 5}));
        for x in adc.recommendations.iter().filter(|x| x.hero_name == "Capheny" || x.hero_name == "Wisp") {
            assert_ne!(x.reason_code, "counter_enemy");
        }
    }
}

#[test]
fn kit_grounded_counters_and_pairwise_insight_floors() {
    for threat in ["Aoi", "Nakroth"] {
        let adc = ranked(json!({"position": "Dragon_Lane", "enemy_picks": [threat], "top_k": 5}));
        assert!(names(&adc).contains(&"Eland'orr"));
        let stuart = adc.recommendations.iter().find(|x| x.hero_name == "Stuart").unwrap();
        assert_eq!((stuart.reason_code.as_str(), stuart.reason_heroes.clone()), ("anti_phys_burst", strs(&[threat])));
    }
    let roam = ranked(json!({"position": "Roam", "enemy_picks": ["Grakk"], "top_k": 5}));
    assert!(roam.recommendations.iter().any(|x| ["Toro", "Thane"].contains(&x.hero_name.as_str())
        && x.reason_code == "anti_cc"
        && x.reason_heroes == strs(&["Grakk"])));
    let arduin = ranked(json!({"position": "Roam", "enemy_picks": ["Arduin"], "top_k": 5}));
    assert!(arduin.recommendations.iter().any(|x| x.reason_code == "survives_lane"));

    let n = SCORER.n;
    for pos in ["DS_Lane", "Dragon_Lane"] {
        for x in &ranked(json!({"position": pos, "top_k": 5})).recommendations {
            for h in &x.lane_strong_against {
                assert!(x.strong_against.contains(h) && lane_p(h, pos) >= 0.30);
            }
            for h in x.strong_against.iter().filter(|h| lane_p(h, pos) < 0.30) {
                assert!(!x.lane_strong_against.contains(h));
            }
            let hid = P.id(&x.hero_name);
            for related in x.strong_against.iter().chain(&x.watch_out) {
                assert!(SCORER.pair_games[hid * n + P.id(related)] >= 20.0, "{} {related}", x.hero_name);
            }
        }
    }
}

#[test]
fn related_heroes_prefer_board_picks_and_flag_scope() {
    let (enemy, ally) = (strs(&["Bonnie", "Elsu", "Maloch"]), strs(&["Annette", "Violet"]));
    let r = ranked(json!({"position": "Mid", "enemy_picks": enemy, "ally_picks": ally, "top_k": 8}));
    for x in &r.recommendations {
        for (shown, on_board, board) in [
            (&x.strong_against, x.strong_against_on_board, &enemy),
            (&x.watch_out, x.watch_out_on_board, &enemy),
            (&x.synergizes_with, x.synergizes_with_on_board, &ally),
        ] {
            if on_board {
                assert!(!shown.is_empty() && shown.iter().all(|h| board.contains(h)));
            } else {
                assert!(shown.iter().all(|h| !board.contains(h)));
            }
        }
    }
    assert!(
        r.recommendations.iter().any(|x| x.strong_against_on_board || x.watch_out_on_board),
        "recs: {:?}",
        names(&r)
    );
    let blind = ranked(json!({"position": "Mid", "top_k": 5}));
    assert!(
        blind
            .recommendations
            .iter()
            .all(|x| { !(x.strong_against_on_board || x.watch_out_on_board || x.synergizes_with_on_board) })
    );
}

#[test]
fn enemy_matchups_cover_board_and_default_to_lane_opponent() {
    let enemy = ["Zata", "Murad", "Ryoma"];
    let r = ranked(json!({"position": "Mid", "enemy_picks": enemy, "enemy_pick_lanes": {"Zata": "Mid"}, "top_k": 5}));
    for x in &r.recommendations {
        let opponents: Vec<&str> = x.enemy_matchups.iter().map(|m| m.opponent.as_str()).collect();
        assert_eq!(opponents, enemy); // board order, every pair covered by the 130x130 sheet
        let zata = x.enemy_matchups.iter().find(|m| m.opponent == "Zata").unwrap();
        assert!(zata.same_lane); // explicit lane matches the user's position
        if let Some(curve) = x.power_curve.as_ref().filter(|c| c.focus_opponent.as_deref() == Some("Zata")) {
            assert_eq!((&curve.lv4, &curve.lv10, &curve.lv15), (&zata.lv4, &zata.lv10, &zata.lv15));
        }
        for m in &x.enemy_matchups {
            if let Some(item) = &m.counter_item {
                assert_eq!(item.against_hero, m.opponent);
            }
        }
        assert!(x.team_power_curve.as_ref().is_some_and(|c| c.focus_opponent.is_none()));
    }
    let solo = ranked(json!({"position": "Mid", "enemy_picks": ["Zata"], "top_k": 3}));
    assert!(solo.recommendations.iter().all(|x| x.enemy_matchups.len() == 1 && x.team_power_curve.is_none()));
    let blind = ranked(json!({"position": "Mid", "top_k": 3}));
    assert!(blind.recommendations.iter().all(|x| x.enemy_matchups.is_empty() && x.team_power_curve.is_none()));
}

/// Evita (debut 2026-10-23) is rated on post-release games, so she is not diluted in the Mid helper.
#[test]
fn new_hero_presence_is_rated_on_post_release_games() {
    let r = ranked(json!({"position": "Mid", "top_k": 12}));
    assert!(names(&r)[..8].contains(&"Evita"));
}

/// Pair game counts skip games played before a hero's rework (Zanis, Preyta).
#[test]
fn pair_games_exclude_pre_rework_games() {
    let raw = std::fs::read_to_string(repo().join("data/matches_training.json")).unwrap();
    let matches: Vec<Value> = serde_json::from_str(&raw).unwrap();
    let n = SCORER.n;
    for hero in ["Zanis", "Preyta"] {
        let cutoff = rework_date(hero).unwrap();
        let mut expected = 0.0;
        for m in &matches {
            let played = match_date(m["date"].as_str().unwrap_or(""));
            if played.is_some_and(|d| d < cutoff) {
                continue;
            }
            let picks = |side: &str| -> Vec<String> {
                m[side]
                    .as_array()
                    .map(|a| a.iter().filter_map(|h| h.as_str().map(String::from)).collect())
                    .unwrap_or_default()
            };
            let (blue, red) = (picks("blue_picks"), picks("red_picks"));
            let others = if blue.contains(&hero.to_string()) {
                red
            } else if red.contains(&hero.to_string()) {
                blue
            } else {
                continue;
            };
            let counted = |o: &String| {
                P.hero_to_id.contains_key(o) && !rework_date(o).is_some_and(|c| played.is_some_and(|d| d < c))
            };
            expected += others.iter().filter(|o| counted(o)).count() as f64;
        }
        let row: f64 = SCORER.pair_games[P.id(hero) * n..(P.id(hero) + 1) * n].iter().sum();
        assert_eq!(row, expected, "{hero}");
    }
}

#[test]
fn live_model_blend_is_order_independent_and_dampens_pro_coord() {
    let a = SCORER
        .live_model_score(&P, &strs(&["Tamyn", "Liliana"]), &strs(&["Zata", "Baldum"]), &strs(&["Rouie", "Aleister"]))
        .unwrap();
    let b = SCORER
        .live_model_score(&P, &strs(&["Liliana", "Tamyn"]), &strs(&["Baldum", "Zata"]), &strs(&["Aleister", "Rouie"]))
        .unwrap();
    assert!(a.iter().zip(&b).all(|(x, y)| (x - y).abs() <= 1e-6));
    // Rouie and Zip need a coordinated team; solo queue does not lead with them.
    let roam = ranked(json!({"position": "Roam", "top_k": 5}));
    assert!(!["Rouie", "Zip"].contains(&roam.recommendations[0].hero_name.as_str()));
}

/// Each call builds its own reply: changing one never shows up in a later identical request.
#[test]
fn replies_are_independent_of_earlier_replies() {
    let req = json!({
        "position": "Mid", "ally_picks": ["Murad", "Valhein"], "enemy_picks": ["Liliana", "Florentino"],
        "enemy_pick_lanes": {"Florentino": "DS_Lane", "Liliana": "Mid"},
        "excluded_heroes": ["Krixi", "Veera"], "pool_heroes": ["Tulen", "Zata"],
    });
    let mut first = ranked(req.clone());
    first.recommendations[0].hero_name = "MUTATED_TEST_SENTINEL".into();
    let swapped = json!({
        "position": "Mid", "ally_picks": ["Valhein", "Murad"], "enemy_picks": ["Florentino", "Liliana"],
        "enemy_pick_lanes": {"Liliana": "Mid", "Florentino": "DS_Lane"},
        "excluded_heroes": ["Veera", "Krixi"], "pool_heroes": ["Zata", "Tulen"],
    });
    assert_ne!(ranked(swapped).recommendations[0].hero_name, "MUTATED_TEST_SENTINEL");
}

/// The mechanical matchup table reads hero, opponent, three level margins and the same-lane flag; a missing file
/// gives an empty index.
#[test]
fn mechanical_matchup_index_reads_the_csv() {
    use rov_core::ranked::tips::MatchupIndex;
    let dir = std::env::temp_dir().join(format!("rov-matchups-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    assert!(MatchupIndex::load(&dir).margins.is_empty());
    let header = "hero,opponent,margin_lv4,margin_lv10,margin_lv15,same_main_lane\n";
    let csv = format!("{header}Alpha,Beta,-0.5,0.0,0.5,false\nAlpha,Gamma,0,0,0,TRUE\n");
    std::fs::write(dir.join("mechanical_matchups_130x130.csv"), csv).unwrap();
    let idx = MatchupIndex::load(&dir);
    assert_eq!(idx.margins[&("Alpha".to_string(), "Beta".to_string())], (-0.5, 0.0, 0.5, false));
    assert_eq!(idx.margins[&("Alpha".to_string(), "Gamma".to_string())], (0.0, 0.0, 0.0, true));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ranked_excludes_zero_pick_role_fallbacks_from_wrong_lanes() {
    let resp = ranked(json!({
        "position": "DS_Lane",
        "enemy_picks": ["Florentino"],
        "top_k": 130,
    }));
    let list = names(&resp);
    assert!(!list.contains(&"Lindis"), "0-pick role fallback Lindis must not appear in DS_Lane");
    assert!(!list.contains(&"Zill"), "0-pick role fallback Zill must not appear in DS_Lane");
    assert!(list.contains(&"Zanis"), "Established Flex Zanis (JG/DS) should remain eligible in DS_Lane");
}
