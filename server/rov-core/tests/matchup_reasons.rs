//! Regression tests for evidence-first matchup reasons across Counter Page, Ranked, Draft Board, and Game Plan.

use std::collections::HashSet;
use std::path::Path;

use rov_core::matchup_reasons::{
    CAPABILITIES, REASON_CATALOG, REASON_CODE_STRINGS, ReasonCode, attach_draft_explanations, explain_draft_counter,
    explain_duel, explain_game_plan_lane, explain_pro_counter, negative_kit_reason, positive_kit_reason,
};
use rov_core::predictor::types::{DraftPredictionResponse, HeroRecommendation};
use rov_core::ranked::tips::MatchupIndex;

fn data_dir() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../data")
}

#[test]
fn capability_tables_use_only_canonical_hero_names() {
    let raw: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(data_dir().join("heroes_130_full.json")).unwrap()).unwrap();
    let valid: HashSet<String> =
        raw.as_array().unwrap().iter().filter_map(|h| h["name"].as_str().map(String::from)).collect();
    let c = &*CAPABILITIES;
    for (table, set) in [
        ("suppress_heroes", &c.suppress_heroes),
        ("phys_immune_heroes", &c.phys_immune_heroes),
        ("magic_damage_heroes", &c.magic_damage_heroes),
        ("magic_threat_heroes", &c.magic_threat_heroes),
        ("true_damage_heroes", &c.true_damage_heroes),
        ("tank_shred_heroes", &c.tank_shred_heroes),
        ("tank_or_shield_heroes", &c.tank_or_shield_heroes),
        ("cc_immune_or_dodge_heroes", &c.cc_immune_or_dodge_heroes),
        ("heavy_cc_heroes", &c.heavy_cc_heroes),
        ("mobile_diver_heroes", &c.mobile_diver_heroes),
        ("immobile_melee_heroes", &c.immobile_melee_heroes),
    ] {
        for hero in set {
            assert!(valid.contains(hero), "unknown hero {hero:?} in matchup_capabilities.json::{table}");
        }
    }
}

#[test]
fn reason_catalog_and_string_list_stay_in_lockstep() {
    let codes: Vec<&str> = REASON_CATALOG.iter().map(|(_, s, _, _)| *s).collect();
    assert_eq!(codes.as_slice(), REASON_CODE_STRINGS);
    for &(variant, s, th, en) in REASON_CATALOG {
        assert_eq!(variant.as_str(), s);
        assert!(!th.trim().is_empty());
        assert!(!en.trim().is_empty());
    }
}

#[test]
fn negative_controls_block_noisy_feature_flags() {
    // Aleister does NOT have general CC immunity or cleanse (only conditional ult interaction vs Tulen).
    assert_ne!(positive_kit_reason("Aleister", "Alice"), Some(ReasonCode::ImmuneVsCc));
    assert_ne!(positive_kit_reason("Aleister", "Krixi"), Some(ReasonCode::ImmuneVsCc));
    assert_ne!(positive_kit_reason("Aleister", "Gildur"), Some(ReasonCode::ImmuneVsCc));

    // Tulen does NOT have unconditional true damage or hero-targeting hard CC.
    assert_ne!(positive_kit_reason("Tulen", "Toro"), Some(ReasonCode::TankShred));
    assert_ne!(positive_kit_reason("Tulen", "Nakroth"), Some(ReasonCode::HeavyCcLock));

    // Butterfly true damage is mark-conditional, not unconditional anti-tank shred.
    assert_ne!(positive_kit_reason("Butterfly", "Toro"), Some(ReasonCode::TankShred));

    // Audited capability-table exclusions:
    // Tachi has no hard CC, Thane is a tank/initiator (not anti-tank shred), Baldum is heavy CC (not suppress).
    assert_ne!(positive_kit_reason("Tachi", "Nakroth"), Some(ReasonCode::HeavyCcLock));
    assert_ne!(positive_kit_reason("Thane", "Toro"), Some(ReasonCode::TankShred));
    assert_ne!(positive_kit_reason("Baldum", "Murad"), Some(ReasonCode::SuppressLock));
    assert_eq!(positive_kit_reason("Baldum", "Kriknak"), Some(ReasonCode::HeavyCcLock));

    // Valhein deals physical/hybrid marksman poke, not burst magic pierce vs Stuart.
    assert_ne!(positive_kit_reason("Valhein", "Stuart"), Some(ReasonCode::MagicPiercesPhysImmune));
    // Low-damage enchanters neither pierce Stuart with magic burst nor get shut down by physical immunity.
    assert_ne!(positive_kit_reason("Dyadia", "Stuart"), Some(ReasonCode::MagicPiercesPhysImmune));
    assert_ne!(positive_kit_reason("Stuart", "Dyadia"), Some(ReasonCode::PhysImmune));
    // Physical %HP carries (Elsu, Yorn) still get blocked by Stuart's physical immunity (not true damage).
    assert_eq!(positive_kit_reason("Stuart", "Elsu"), Some(ReasonCode::PhysImmune));
    assert_eq!(positive_kit_reason("Stuart", "Yorn"), Some(ReasonCode::PhysImmune));
}

#[test]
fn verified_kit_interactions_and_direction_reversal() {
    assert_eq!(positive_kit_reason("Aleister", "Murad"), Some(ReasonCode::SuppressLock));
    assert_eq!(negative_kit_reason("Murad", "Aleister"), Some(ReasonCode::WeakToSuppress));

    assert_eq!(positive_kit_reason("Stuart", "Violet"), Some(ReasonCode::PhysImmune));
    assert_eq!(negative_kit_reason("Violet", "Stuart"), Some(ReasonCode::WeakToPhysImmune));
    assert_eq!(positive_kit_reason("Krixi", "Stuart"), Some(ReasonCode::MagicPiercesPhysImmune));

    assert_eq!(positive_kit_reason("Florentino", "Toro"), Some(ReasonCode::TankShred));
    assert_eq!(negative_kit_reason("Toro", "Florentino"), Some(ReasonCode::WeakToTankShred));
}

#[test]
fn ryoma_marja_pro_vs_duel_disagreement_is_honest() {
    let idx = MatchupIndex::load(&data_dir());
    let reasons = explain_pro_counter("Ryoma", "Marja", false, 127, 231, &idx);
    assert!(reasons.contains(&ReasonCode::ProTeamEdge), "expected ProTeamEdge, got {reasons:?}");
    assert!(reasons.contains(&ReasonCode::DuelBehindAll), "expected DuelBehindAll, got {reasons:?}");
    assert!(
        !reasons.iter().any(|r| matches!(
            r,
            ReasonCode::DuelAheadAll
                | ReasonCode::DuelAheadEarly
                | ReasonCode::DuelAheadMid
                | ReasonCode::DuelAheadLate
        )),
        "must never fabricate positive duel reason when 1v1 is strongly behind: {reasons:?}"
    );

    // Thresholds on strongly-behind pairs: require >= 10 pro games AND strictly > 50% WR;
    // never emit a lone DuelBehind* without a positive pro/kit cause.
    let just_above = explain_pro_counter("Ryoma", "Marja", false, 10, 19, &idx);
    assert_eq!(just_above, vec![ReasonCode::ProTeamEdge, ReasonCode::DuelBehindAll]);
    let at_even = explain_pro_counter("Ryoma", "Marja", false, 10, 20, &idx);
    assert!(at_even.is_empty(), "50% WR strongly-behind pair must not emit lone DuelBehind*: {at_even:?}");
    let too_few = explain_pro_counter("Ryoma", "Marja", false, 3, 4, &idx);
    assert!(too_few.is_empty(), "low-sample strongly-behind pair must not emit lone DuelBehind*: {too_few:?}");
}

#[test]
fn protective_ban_counter_uses_is_ban_counter_signal() {
    let idx = MatchupIndex::load(&data_dir());
    let reasons = explain_pro_counter("Aleister", "Murad", true, 2, 4, &idx);
    assert_eq!(reasons, vec![ReasonCode::ProBanCounter, ReasonCode::SuppressLock]);
}

#[test]
fn duel_stage_swing_and_neutral_return_clean_reasons() {
    let falloff = explain_duel("Violet", "Celica", (44.0, -24.0, -47.0));
    assert_eq!(falloff, vec![ReasonCode::DuelEarlyToLateFalloff]);

    let comeback = explain_duel("Bright", "Violet", (-23.4, -47.2, 27.0));
    assert!(comeback.contains(&ReasonCode::DuelEarlyToLateComeback));

    let even = explain_duel("Violet", "Elsu", (3.0, -4.0, 2.0));
    assert!(even.is_empty(), "genuinely even duel should emit no forced reason: {even:?}");
}

#[test]
fn draft_explanations_keep_two_counter_opponents_distinct() {
    let idx = MatchupIndex::load(&data_dir());
    let mut res = DraftPredictionResponse {
        architecture: "test".into(),
        mode: "pick".into(),
        side: "blue".into(),
        phase: 1,
        missing_ally_lanes: vec![],
        recommendations: vec![HeroRecommendation {
            rank: 1,
            hero_name: "Aleister".into(),
            probability_pct: 25.0,
            predicted_win_rate_pct: 53.0,
            primary_lane: "Mid".into(),
            flex_lanes: vec!["Mid".into()],
            primary_role: "Mage".into(),
            synergy_edge_pct: 0.0,
            counter_edge_pct: 5.0,
            capabilities: vec![],
            triggered_by: vec!["Murad".into(), "Stuart".into()],
            trigger_reason: Some("counter".into()),
            matchup_explanations: vec![],
        }],
        board_win_rate_pct: 50.0,
        blue_pick_lanes: Default::default(),
        red_pick_lanes: Default::default(),
        blue_pick_flex_lanes: Default::default(),
        red_pick_flex_lanes: Default::default(),
        blue_next_picks: vec![],
        red_next_picks: vec![],
        blue_next_bans: vec![],
        red_next_bans: vec![],
        ban_unlocked_heroes: vec![],
    };
    attach_draft_explanations(&mut res, &idx);
    let exps = &res.recommendations[0].matchup_explanations;
    assert_eq!(exps.len(), 2);
    assert_eq!(exps[0].opponent, "Murad");
    assert!(exps[0].reasons.contains(&ReasonCode::SuppressLock));
    assert_eq!(exps[1].opponent, "Stuart");
    assert!(exps[1].reasons.contains(&ReasonCode::MagicPiercesPhysImmune));

    // Draft counter on Ryoma vs Marja never claims 1v1 advantage.
    let ryoma_reasons = explain_draft_counter("Ryoma", "Marja", &idx);
    assert!(ryoma_reasons.contains(&ReasonCode::ProTeamEdge));
    assert!(ryoma_reasons.contains(&ReasonCode::DuelBehindAll));
}

#[test]
fn game_plan_lane_reasons_respect_lane_evidence_rules() {
    let idx = MatchupIndex::load(&data_dir());
    assert!(explain_game_plan_lane("DS_Lane", "Florentino", "Toro", "unassigned", None, Some(&idx)).is_empty());

    // Jungle and Roam never emit mechanical Lv.4/10 lane claims.
    let jg = explain_game_plan_lane("Jungle", "Nakroth", "Murad", "strong", Some(0.05), Some(&idx));
    assert!(!jg.contains(&ReasonCode::LaneAheadEarlyMid));
    assert!(jg.contains(&ReasonCode::LaneProEdge));

    // DS_Lane with strong early/mid simulation emits kit + LaneAheadEarlyMid.
    let ds = explain_game_plan_lane("DS_Lane", "Florentino", "Toro", "strong", None, Some(&idx));
    assert!(ds.contains(&ReasonCode::TankShred));
}
