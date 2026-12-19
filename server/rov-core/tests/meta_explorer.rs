use std::path::PathBuf;

use rov_core::meta::{build_meta_explorer, normalize_meta_league};

fn data_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../data")
}

#[test]
fn meta_explorer_normalizes_leagues_and_aggregates_data() {
    assert_eq!(normalize_meta_league(None), Some("ALL"));
    assert_eq!(normalize_meta_league(Some("rpl")), Some("RPL"));
    assert_eq!(normalize_meta_league(Some("APL")), Some("INTL"));
    assert_eq!(normalize_meta_league(Some("bogus")), None);

    let all = build_meta_explorer(&data_dir(), "ALL").expect("ALL meta payload");
    assert_eq!(all["league"], "ALL");
    let all_games = all["total_games"].as_u64().unwrap();
    let lane_sample = all["lane_sample_games"].as_u64().unwrap();
    assert!(all_games > 1000);
    assert!(lane_sample > 0 && lane_sample <= all_games);
    assert!(!all["heroes"].as_array().unwrap().is_empty());
    assert!(!all["duos"].as_array().unwrap().is_empty());
    assert!(!all["counters"].as_array().unwrap().is_empty());
    assert!(all["duos"].as_array().unwrap().len() <= 120);

    let rpl = build_meta_explorer(&data_dir(), "RPL").expect("RPL meta payload");
    assert_eq!(rpl["league"], "RPL");
    assert!(rpl["total_games"].as_u64().unwrap() < all["total_games"].as_u64().unwrap());
    assert!(!rpl["heroes"].as_array().unwrap().is_empty());
}
