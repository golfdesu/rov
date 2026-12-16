//! Lane assignment rules for picks (moved from the old `tests/test_predictor_golden.py`) and hero name aliases and manual
//! lane locks (from `tests/test_model_pipeline.py`).

use indexmap::IndexMap;
use rov_core::predictor::{LaneSet, Paths, Predictor};

fn repo() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn map(pairs: &[(&str, &str)]) -> IndexMap<String, String> {
    pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

fn pool(pairs: &[(&str, &str)]) -> IndexMap<String, LaneSet> {
    pairs.iter().map(|(k, v)| (k.to_string(), LaneSet::from([v.to_string()]))).collect()
}

#[test]
fn pick_lanes_follow_manual_lanes_pools_and_fit() {
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let assign = |picks: &[&str], explicit: &[(&str, &str)], pools: Option<&IndexMap<String, LaneSet>>| {
        p.assign_pick_lanes(&strs(picks), &map(explicit), pools)
    };
    // A lane set by hand wins even over an earlier pick.
    assert_eq!(
        assign(&["Taara", "Murad"], &[("Murad", "DS_Lane")], None),
        map(&[("Taara", "Jungle"), ("Murad", "DS_Lane")])
    );
    // The team's own Hero Pool decides the lane before statistics do.
    assert_eq!(assign(&["Murad"], &[], Some(&pool(&[("Murad", "Jungle")]))), map(&[("Murad", "Jungle")]));
    // Florentino only plays DSL, so Taara makes room for him.
    assert_eq!(assign(&["Taara", "Florentino"], &[], None), map(&[("Taara", "Jungle"), ("Florentino", "DS_Lane")]));
    // Two mid-only heroes cannot both fit: the second one is left out and the board warns about it.
    assert_eq!(assign(&["Liliana", "Yue"], &[], None), map(&[("Liliana", "Mid")]));
    // Murad and Nakroth are both pooled as junglers; Murad can also play DSL, so one of them moves.
    let both = assign(&["Murad", "Nakroth"], &[], Some(&pool(&[("Murad", "Jungle"), ("Nakroth", "Jungle")])));
    let lanes: LaneSet = both.values().cloned().collect();
    assert!(both.len() == 2 && lanes.contains("Jungle") && lanes.len() == 2, "{both:?}");
}

#[test]
fn saved_game_lanes_match_the_board_and_skip_broken_slots() {
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let picks = strs(&["Baldum", "Edras", "Annette", "Taara", "Murad"]);
    let manual = map(&[("Edras", "Dragon_Lane")]);
    assert_eq!(p.saved_game_lanes(&picks, &manual), p.assign_pick_lanes(&picks, &manual, None));
    // Saves from before a rename keep their names; empty slots and removed heroes are skipped.
    assert_eq!(p.saved_game_lanes(&strs(&["Arthur", "", "Nobody"]), &map(&[])), map(&[("Arthur", "Roam")]));
    // A second mid-only hero shows its main lane, like the board.
    assert_eq!(p.saved_game_lanes(&strs(&["Liliana", "Yue"]), &map(&[])), map(&[("Liliana", "Mid"), ("Yue", "Mid")]));
}

#[test]
fn aliases_resolve_and_a_lane_is_locked_once() {
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let resolve = |names: &[&str]| p.resolve_heroes(&strs(names)).unwrap();
    assert_eq!(
        resolve(&["Batman", "The Joker", "Payna", "Kilgrooth"]),
        strs(&["Kaine", "Stuart", "Helen", "Kil'Groth"])
    );
    assert_eq!(resolve(&["TheJoker", "FlowbornMM"]), strs(&["Stuart", "Flowborn (Marksman)"]));
    // A second hero on a lane that is already locked does not lock it again.
    let locked = p.resolve_pick_lanes(&map(&[("Tamyn", "Jungle"), ("Edras", "Jungle")]), &strs(&["Tamyn", "Edras"]));
    assert_eq!(locked.unwrap(), map(&[("Tamyn", "Jungle")]));
}
