use std::collections::HashSet;

use rov_core::draft_room::{
    Actor, RoomActionError, RoomConfig, RoomRole, RoomState, RoomStatus, START_COUNTDOWN_MS, SeatHolder, SeatId,
    TeamId, TimeoutMode, global_ban_active, step_timer_seconds,
};
use rov_core::draft_steps::DRAFT_STEPS;

const NOW: i64 = 1_000_000;
/// Start time whose countdown ends exactly at `NOW`.
const STARTS: i64 = NOW - START_COUNTDOWN_MS;
const OWNER: Actor = Actor { is_owner: true, seat: None };
const A: Actor = Actor { is_owner: false, seat: Some(TeamId::A) };
const B: Actor = Actor { is_owner: false, seat: Some(TeamId::B) };
const SPECTATOR: Actor = Actor { is_owner: false, seat: None };

fn holder(key: &str) -> SeatHolder {
    SeatHolder { client_key: key.into(), display_name: key.into(), is_owner: false, ephemeral: false }
}

fn fill_seats(state: &mut RoomState) {
    state.claim_seat(SeatId::TeamA, holder("a")).unwrap();
    state.claim_seat(SeatId::TeamB, holder("b")).unwrap();
}

fn hero(index: usize) -> String {
    format!("Hero{index:02}")
}

fn heroes() -> HashSet<String> {
    (0..60).map(hero).collect()
}

/// Starts the draft so its countdown ends exactly at `NOW`.
fn started(cfg: &RoomConfig) -> RoomState {
    let mut state = RoomState::new(cfg);
    state.start_draft(cfg, OWNER, STARTS).unwrap();
    state
}

fn lock_steps(state: &mut RoomState, cfg: &RoomConfig, valid: &HashSet<String>, until: usize, offset: usize) {
    while state.step_index < until {
        let index = state.step_index;
        state.lock_hero(cfg, OWNER, &hero(offset + index), state.rev, valid, NOW).unwrap();
    }
}

/// Locks the remaining steps as the seated coach of whichever team acts next.
fn lock_seated(state: &mut RoomState, cfg: &RoomConfig, valid: &HashSet<String>, offset: usize) {
    while let Some(step) = state.current_step() {
        let actor = Actor { is_owner: false, seat: Some(state.team_on_side(step.side)) };
        let index = state.step_index;
        state.lock_hero(cfg, actor, &hero(offset + index), state.rev, valid, NOW).unwrap();
    }
}

#[test]
fn both_ready_and_all_eighteen_steps_complete_the_game() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = RoomState::new(&cfg);
    assert_eq!(state.status, RoomStatus::Lobby);
    assert_eq!(state.game_number, 1);
    assert_eq!(state.active_side(), None);
    assert_eq!(state.turn_deadline_ms, None);

    fill_seats(&mut state);
    state.set_ready(&cfg, A, true, NOW).unwrap();
    assert!(state.blue_ready);
    assert!(!state.red_ready);
    assert_eq!(state.status, RoomStatus::Lobby);
    state.set_ready(&cfg, B, true, STARTS + 1).unwrap();
    assert!(state.blue_ready && state.red_ready);
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.countdown_until_ms, Some(NOW + 1));
    assert_eq!(state.turn_deadline_ms, Some(NOW + 40_001));

    let starting_rev = state.rev;
    for (index, step) in DRAFT_STEPS.iter().enumerate() {
        let role = if step.side == 0 { A } else { B };
        assert_eq!(state.step_index, index);
        assert_eq!(state.current_step(), Some(*step));
        assert_eq!(state.active_side(), Some(if step.side == 0 { RoomRole::Blue } else { RoomRole::Red }));
        let name = hero(index);
        state.set_hover(&cfg, role, Some(name.clone()), &valid).unwrap();
        state.lock_hero(&cfg, role, &name, state.rev, &valid, NOW + index as i64 + 2).unwrap();
        assert_eq!(state.rev, starting_rev + index as u64 + 1);
        assert_eq!(state.step_index, index + 1);
        assert_eq!((state.blue_hover.as_ref(), state.red_hover.as_ref()), (None, None));
        if index < 17 {
            assert_eq!(state.status, RoomStatus::Drafting);
            assert_eq!(
                state.turn_deadline_ms,
                Some(NOW + index as i64 + 2 + i64::from(step_timer_seconds(&cfg, index + 1).unwrap()) * 1000)
            );
        }
    }
    assert_eq!(state.status, RoomStatus::GameComplete);
    assert_eq!(state.current_step(), None);
    assert_eq!(state.active_side(), None);
    assert_eq!(state.turn_deadline_ms, None);
    assert_eq!(state.blue_bans, [0, 2, 11, 13].map(hero));
    assert_eq!(state.red_bans, [1, 3, 10, 12].map(hero));
    assert_eq!(state.blue_picks, [4, 7, 8, 15, 16].map(hero));
    assert_eq!(state.red_picks, [5, 6, 9, 14, 17].map(hero));
    assert_eq!(state.games.len(), 1);
    assert_eq!(state.games[0].winner_side, None);
    assert_eq!(state.global_bans.team_a_used, state.blue_picks);
    assert_eq!(state.global_bans.team_b_used, state.red_picks);
}

#[test]
fn global_bans_follow_teams_across_side_swap_and_allow_banning_used_heroes() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    let a_picks = state.blue_picks.clone();
    let b_picks = state.red_picks.clone();
    state.set_winner(&cfg, OWNER, Some("blue")).unwrap();
    assert_eq!(state.global_bans.team_a_used, a_picks);
    assert_eq!(state.global_bans.team_b_used, b_picks);
    assert_eq!(state.series_score(), (1, 0));

    state.global_bans.universal_bans.push(hero(50));
    let pools = state.global_bans.clone();
    state.force_next_game(&cfg, OWNER, true, STARTS).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.game_number, 2);
    assert_eq!(state.blue_side_team, TeamId::B);
    assert_eq!(state.global_bans, pools);
    assert_eq!(state.step_index, 0);
    assert!(state.blue_picks.is_empty() && state.red_picks.is_empty());
    assert!(state.blue_bans.is_empty() && state.red_bans.is_empty());

    // Both sides may ban a hero Team A used, even when Team A is now Red.
    state.lock_hero(&cfg, B, &a_picks[0], state.rev, &valid, NOW).unwrap();
    state.lock_hero(&cfg, A, &a_picks[1], state.rev, &valid, NOW).unwrap();
    lock_steps(&mut state, &cfg, &valid, 4, 20);

    let before = state.clone();
    assert_eq!(
        state.lock_hero(&cfg, B, &hero(50), state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(hero(50)))
    );
    assert_eq!(
        state.lock_hero(&cfg, B, &b_picks[0], state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(b_picks[0].clone()))
    );
    assert_eq!(state, before);
    state.lock_hero(&cfg, B, &a_picks[2], state.rev, &valid, NOW).unwrap();

    let before = state.clone();
    assert_eq!(
        state.lock_hero(&cfg, A, &a_picks[3], state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(a_picks[3].clone()))
    );
    assert_eq!(
        state.lock_hero(&cfg, A, &hero(50), state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(hero(50)))
    );
    assert_eq!(state, before);
    state.lock_hero(&cfg, A, &b_picks[0], state.rev, &valid, NOW).unwrap();
}

#[test]
fn hover_does_not_change_revision_and_simultaneous_locks_conflict() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    let rev = state.rev;
    state.set_hover(&cfg, A, Some(hero(0)), &valid).unwrap();
    assert_eq!(state.blue_hover, Some(hero(0)));
    state.set_hover(&cfg, A, Some(hero(1)), &valid).unwrap();
    assert_eq!(state.blue_hover, Some(hero(1)));
    assert_eq!(state.rev, rev);
    state.lock_hero(&cfg, A, &hero(1), rev, &valid, NOW).unwrap();
    let before = state.clone();
    assert_eq!(
        state.lock_hero(&cfg, OWNER, &hero(2), rev, &valid, NOW),
        Err(RoomActionError::RevConflict { expected: rev, actual: rev + 1 })
    );
    assert_eq!(state, before);
    assert_eq!(state.blue_bans, [hero(1)]);
    assert_eq!(state.step_index, 1);
}

#[test]
fn roles_enforce_permissions_and_host_controls_the_draft() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = RoomState::new(&cfg);
    let spectator = SPECTATOR;
    let host = OWNER;
    let before = state.clone();
    assert_eq!(state.set_ready(&cfg, spectator, true, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state.start_draft(&cfg, spectator, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.start_draft(&cfg, host, STARTS).unwrap();

    let before = state.clone();
    assert_eq!(state.set_hover(&cfg, spectator, Some(hero(0)), &valid), Err(RoomActionError::Forbidden));
    assert_eq!(state.lock_hero(&cfg, spectator, &hero(0), state.rev, &valid, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state.pause(spectator, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state.undo(&cfg, spectator, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.pause(host, NOW + 5_000).unwrap();
    assert_eq!(state.status, RoomStatus::Paused);
    assert_eq!(state.paused_remaining_ms, Some(35_000));
    assert_eq!(state.turn_deadline_ms, None);
    assert_eq!(state.resume(&cfg, spectator, NOW), Err(RoomActionError::Forbidden));
    state.resume(&cfg, host, NOW + 20_000).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.turn_deadline_ms, Some(NOW + 55_000));
    state.lock_hero(&cfg, host, &hero(0), state.rev, &valid, NOW).unwrap();
    assert_eq!(state.active_side(), Some(RoomRole::Red));
    assert_eq!(state.lock_hero(&cfg, A, &hero(1), state.rev, &valid, NOW), Err(RoomActionError::Forbidden));
    state.undo(&cfg, host, NOW).unwrap();
    assert_eq!(state.step_index, 0);
    lock_steps(&mut state, &cfg, &valid, 6, 0);

    let before = state.clone();
    assert_eq!(state.assign_lane(spectator, &hero(5), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state.assign_lane(A, &hero(5), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.assign_lane(host, &hero(5), "Mid").unwrap();
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    assert_eq!(state.set_winner(&cfg, spectator, Some("blue")), Err(RoomActionError::Forbidden));
    state.set_winner(&cfg, host, Some("blue")).unwrap();
    assert_eq!(state.force_next_game(&cfg, spectator, false, NOW), Err(RoomActionError::Forbidden));
    state.force_next_game(&cfg, host, false, STARTS).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
}

#[test]
fn hover_or_pause_timeout_locks_valid_hover_then_pauses_without_one() {
    let cfg = RoomConfig { timeout_mode: TimeoutMode::HoverOrPause, ..RoomConfig::default() };
    let mut state = started(&cfg);
    let names: Vec<_> = (0..60).map(hero).collect();
    let valid = heroes();
    state.set_hover(&cfg, A, Some(hero(5)), &valid).unwrap();
    let deadline = state.turn_deadline_ms.unwrap();
    let before = state.clone();
    assert!(!state.on_timeout(&cfg, &names, &valid, deadline - 1, 0).unwrap());
    assert_eq!(state, before);
    assert!(state.on_timeout(&cfg, &names, &valid, deadline, 0).unwrap());
    assert_eq!(state.blue_bans, [hero(5)]);
    assert_eq!(state.step_index, 1);
    assert_eq!(state.rev, before.rev + 1);
    assert_eq!(state.status, RoomStatus::Drafting);
    assert!(state.blue_hover.is_none());

    let before = state.clone();
    assert!(state.on_timeout(&cfg, &names, &valid, state.turn_deadline_ms.unwrap(), 0).unwrap());
    assert_eq!(state.status, RoomStatus::Paused);
    assert_eq!(state.paused_remaining_ms, Some(0));
    assert_eq!(state.turn_deadline_ms, None);
    assert_eq!(state.step_index, before.step_index);
    assert_eq!(state.rev, before.rev + 1);
}

#[test]
fn tournament_timeout_skips_bans_and_selects_deterministic_available_pick() {
    let cfg = RoomConfig { timeout_mode: TimeoutMode::Tournament, ..RoomConfig::default() };
    let names: Vec<_> = (0..60).map(hero).collect();
    let valid = heroes();
    let mut state = started(&cfg);
    state.lock_hero(&cfg, A, &hero(0), state.rev, &valid, NOW).unwrap();
    for index in 1..4 {
        assert!(state.on_timeout(&cfg, &names, &valid, state.turn_deadline_ms.unwrap(), 0).unwrap());
        assert_eq!(state.step_index, index + 1);
    }
    assert_eq!(state.blue_bans, [hero(0), String::new()]);
    assert_eq!(state.red_bans, ["", ""]);
    state.global_bans.team_a_used.push(hero(1));
    state.global_bans.universal_bans.push(hero(2));
    let mut replay = state.clone();
    let deadline = state.turn_deadline_ms.unwrap();
    // Sorted fixture pool excludes 0 (banned), 1 (team used) and 2 (universal).
    let seed = 59;
    assert!(state.on_timeout(&cfg, &names, &valid, deadline, seed).unwrap());
    assert!(replay.on_timeout(&cfg, &names, &valid, deadline, seed).unwrap());
    assert_eq!(state, replay);
    assert_eq!(state.blue_picks, [hero(5)]);
    assert!(valid.contains(&state.blue_picks[0]));
    assert_eq!(state.step_index, 5);
}

#[test]
fn lane_validation_and_undo_clear_removed_pick_and_reopen_completed_draft() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    assert!(matches!(state.undo(&cfg, OWNER, NOW), Err(RoomActionError::InvalidState(_))));
    lock_steps(&mut state, &cfg, &valid, 5, 0);
    let before = state.clone();
    assert_eq!(state.assign_lane(A, &hero(4), "invalid"), Err(RoomActionError::InvalidLane("invalid".into())));
    assert_eq!(state.assign_lane(OWNER, &hero(0), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state.assign_lane(OWNER, &hero(59), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.assign_lane(A, &hero(4), "Jungle").unwrap();
    assert_eq!(state.pick_lanes.get(&hero(4)).map(String::as_str), Some("Jungle"));
    assert_eq!(state.rev, before.rev + 1);
    state.undo(&cfg, OWNER, NOW).unwrap();
    assert_eq!(state.step_index, 4);
    assert_eq!(state.active_side(), Some(RoomRole::Blue));
    assert!(state.blue_picks.is_empty());
    assert!(state.pick_lanes.is_empty());
    assert_eq!(state.turn_deadline_ms, Some(NOW + 60_000));

    lock_steps(&mut state, &cfg, &valid, 18, 0);
    state.assign_lane(B, &hero(17), "Roam").unwrap();
    assert_eq!(state.games[0].pick_lanes.get(&hero(17)).map(String::as_str), Some("Roam"));
    state.undo(&cfg, OWNER, NOW).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.step_index, 17);
    assert_eq!(state.red_picks.len(), 4);
    assert!(state.pick_lanes.is_empty());
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    state.set_winner(&cfg, OWNER, Some("blue")).unwrap();
    state.undo(&cfg, OWNER, NOW).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert!(state.games.is_empty());
    assert!(state.global_bans.team_a_used.is_empty());
    assert!(state.global_bans.team_b_used.is_empty());
}

#[test]
fn winner_changes_can_reopen_a_decided_series() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    assert!(state.set_winner(&cfg, OWNER, Some("invalid")).is_err());
    state.set_winner(&cfg, OWNER, Some("blue")).unwrap();
    assert_eq!(state.series_score(), (1, 0));
    state.force_next_game(&cfg, OWNER, false, STARTS).unwrap();
    lock_steps(&mut state, &cfg, &valid, 18, 20);
    state.set_winner(&cfg, OWNER, Some("blue")).unwrap();
    assert_eq!(state.series_score(), (2, 0));
    assert_eq!(state.status, RoomStatus::SeriesComplete);
    assert!(state.force_next_game(&cfg, OWNER, false, STARTS).is_err());
    state.set_winner(&cfg, OWNER, None).unwrap();
    assert_eq!(state.series_score(), (1, 0));
    assert_eq!(state.status, RoomStatus::GameComplete);
    state.set_winner(&cfg, OWNER, Some("red")).unwrap();
    assert_eq!(state.series_score(), (1, 1));
    assert_eq!(state.status, RoomStatus::GameComplete);
    assert_eq!(state.games.len(), 2);
}

#[test]
fn best_of_three_ends_with_all_winners_unset() {
    let cfg = RoomConfig::default();
    let mut state = started(&cfg);
    for game in 0..3 {
        lock_steps(&mut state, &cfg, &heroes(), 18, game * 20);
        if game < 2 {
            state.force_next_game(&cfg, OWNER, false, STARTS).unwrap();
        }
    }
    assert_eq!(state.status, RoomStatus::SeriesComplete);
    assert_eq!(state.series_score(), (0, 0));
    assert!(state.games.iter().all(|g| g.winner_side.is_none()));
    assert_eq!(state.games.len(), 3);
    state.undo(&cfg, OWNER, NOW).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.games.len(), 2);
    assert_eq!(state.global_bans.team_a_used.len(), 10);
    assert_eq!(state.global_bans.team_b_used.len(), 10);
}

#[test]
fn legacy_unrecorded_complete_game_normalizes_once() {
    let cfg = RoomConfig::default();
    let mut state = started(&cfg);
    lock_steps(&mut state, &cfg, &heroes(), 18, 0);
    let mut legacy = serde_json::to_value(&state).unwrap();
    for key in ["seats", "pending_swap", "next_blue_side_team"] {
        legacy.as_object_mut().unwrap().remove(key);
    }
    legacy["games"] = serde_json::json!([]);
    let mut restored: RoomState = serde_json::from_value(legacy).unwrap();
    assert_eq!(restored.seats, Default::default());
    assert_eq!(restored.pending_swap, None);
    restored.normalize_legacy();
    restored.normalize_legacy();
    assert_eq!(restored.games.len(), 1);
    assert_eq!(restored.games[0].winner_side, None);
    assert_eq!(restored.games[0].blue_picks, state.blue_picks);
}

#[test]
fn timer_uses_action_duration_and_paused_undo_restores_it() {
    let cfg = RoomConfig { timer_seconds: Some(15), ..RoomConfig::default() };
    let valid = heroes();
    let mut state = started(&cfg);
    assert_eq!(state.turn_deadline_ms, Some(NOW + 40_000));
    lock_steps(&mut state, &cfg, &valid, 4, 0);
    assert_eq!(state.turn_deadline_ms, Some(NOW + 60_000));
    lock_steps(&mut state, &cfg, &valid, 5, 0);
    state.pause(A, NOW).unwrap();
    state.undo(&cfg, OWNER, NOW).unwrap();
    assert_eq!(state.paused_remaining_ms, Some(60_000));
    state.undo(&cfg, OWNER, NOW).unwrap();
    assert_eq!(state.paused_remaining_ms, Some(40_000));
    let cfg = RoomConfig { timer_seconds: None, ..cfg };
    let mut state = started(&cfg);
    assert_eq!(state.turn_deadline_ms, None);
    lock_steps(&mut state, &cfg, &valid, 5, 0);
    assert_eq!(state.turn_deadline_ms, None);
    state.pause(A, NOW).unwrap();
    state.undo(&cfg, OWNER, NOW).unwrap();
    assert_eq!(state.paused_remaining_ms, None);
}

#[test]
fn controls_side_truth_table() {
    let mut state = RoomState::new(&RoomConfig::default());
    let owner_a = Actor { is_owner: true, seat: Some(TeamId::A) };
    let assert_controls = |state: &RoomState, actor, expected| {
        assert_eq!((state.controls_side(actor, 0), state.controls_side(actor, 1)), expected);
    };
    assert_controls(&state, OWNER, (true, true));
    assert_controls(&state, SPECTATOR, (false, false));
    state.claim_seat(SeatId::TeamA, holder("a")).unwrap();
    assert_controls(&state, A, (true, false));
    assert_controls(&state, owner_a, (true, true));
    assert_controls(&state, OWNER, (false, true));
    state.claim_seat(SeatId::TeamB, holder("b")).unwrap();
    assert_controls(&state, B, (false, true));
    assert_controls(&state, owner_a, (true, false));
    assert_controls(&state, OWNER, (false, false));
}

#[test]
fn swap_approval_cancellation_and_ready_next_game() {
    let cfg = RoomConfig::default();
    let mut state = RoomState::new(&cfg);
    fill_seats(&mut state);
    state.set_ready(&cfg, A, true, NOW).unwrap();
    assert_eq!(state.respond_swap(&cfg, B, true), Err(RoomActionError::NoPendingSwap));
    state.request_swap(&cfg, A, NOW).unwrap();
    assert_eq!(state.request_swap(&cfg, B, NOW), Err(RoomActionError::SwapPending));
    assert_eq!(state.respond_swap(&cfg, A, true), Err(RoomActionError::Forbidden));
    state.respond_swap(&cfg, A, false).unwrap();
    assert!(state.pending_swap.is_none() && !state.blue_ready);
    state.request_swap(&cfg, A, NOW).unwrap();
    state.respond_swap(&cfg, B, true).unwrap();
    assert_eq!(state.blue_side_team, TeamId::B);
    assert!(!state.blue_ready && !state.red_ready);
    state.start_draft(&cfg, OWNER, STARTS).unwrap();
    let valid = heroes();
    for (i, step) in DRAFT_STEPS.iter().enumerate() {
        let actor = if step.side == 0 { B } else { A };
        state.lock_hero(&cfg, actor, &hero(i), state.rev, &valid, NOW).unwrap();
    }
    state.request_swap(&cfg, B, NOW).unwrap();
    state.respond_swap(&cfg, A, true).unwrap();
    assert_eq!(state.blue_side_team, TeamId::B);
    assert_eq!(state.games[0].blue_side_team, TeamId::B);
    assert_eq!(state.next_blue_side_team, Some(TeamId::A));
    state.set_ready(&cfg, A, true, NOW).unwrap();
    assert_eq!(state.status, RoomStatus::GameComplete);
    state.set_ready(&cfg, B, true, STARTS).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.game_number, 2);
    assert_eq!(state.blue_side_team, TeamId::A);
    assert_eq!(state.next_blue_side_team, None);
    assert!(!state.blue_ready && !state.red_ready);
    assert_eq!(state.turn_deadline_ms, Some(NOW + 40_000));
    assert!(state.controls_side(A, 0) && !state.controls_side(B, 0));
}

#[test]
fn seated_owner_swaps_immediately_when_opposing_seat_empty() {
    let cfg = RoomConfig::default();
    let mut state = RoomState::new(&cfg);
    let owner = Actor { is_owner: true, seat: Some(TeamId::A) };
    state.claim_seat(SeatId::TeamA, holder("owner")).unwrap();
    state.request_swap(&cfg, owner, NOW).unwrap();
    assert_eq!(state.blue_side_team, TeamId::B);
    assert!(state.pending_swap.is_none());
    state.request_swap(&cfg, A, NOW).unwrap();
    state.respond_swap(&cfg, OWNER, true).unwrap();
    assert_eq!(state.blue_side_team, TeamId::A);
}

#[test]
fn bo7_decider_allows_used_heroes_and_does_not_extend_pools() {
    let cfg = RoomConfig { best_of: 7, ..RoomConfig::default() };
    let valid: HashSet<_> = (0..126).map(hero).collect();
    let mut state = started(&cfg);
    for game in 0..6 {
        lock_steps(&mut state, &cfg, &valid, 18, game * 18);
        state.force_next_game(&cfg, OWNER, false, STARTS).unwrap();
    }
    assert_eq!(state.game_number, 7);
    assert!(!global_ban_active(&cfg, 7));
    let pools = state.global_bans.clone();
    assert!(pools.team_a_used.contains(&hero(4)));
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    assert_eq!(state.status, RoomStatus::SeriesComplete);
    assert_eq!(state.global_bans, pools);
}

#[test]
fn changing_lobby_rules_clears_ready_and_pending_swap_without_changing_sides() {
    let mut cfg = RoomConfig::default();
    let mut state = RoomState::new(&cfg);
    fill_seats(&mut state);
    state.set_ready(&cfg, A, true, NOW).unwrap();
    state.request_swap(&cfg, B, NOW).unwrap();
    let updated =
        RoomConfig { timer_seconds: None, team_a_name: " Alpha ".into(), blue_side_team: TeamId::B, ..cfg.clone() };
    state.update_config(&mut cfg, OWNER, updated, true).unwrap();
    assert_eq!(cfg.timer_seconds, None);
    assert_eq!(cfg.blue_side_team, TeamId::A);
    assert_eq!(state.blue_side_team, TeamId::A);
    assert_eq!(cfg.team_a_name, "Alpha");
    assert!(!state.blue_ready && !state.red_ready);
    assert!(state.pending_swap.is_none());
}

#[test]
fn final_timed_pick_records_game_and_decides_single_game_series() {
    let cfg = RoomConfig { best_of: 1, timeout_mode: TimeoutMode::Tournament, ..RoomConfig::default() };
    let valid = heroes();
    let names: Vec<_> = (0..60).map(hero).collect();
    let mut state = started(&cfg);
    lock_steps(&mut state, &cfg, &valid, 17, 0);
    let deadline = state.turn_deadline_ms.unwrap();
    assert!(state.on_timeout(&cfg, &names, &valid, deadline, 0).unwrap());
    assert_eq!(state.status, RoomStatus::SeriesComplete);
    assert_eq!(state.games.len(), 1);
    assert_eq!(state.games[0].winner_side, None);
    assert_eq!(state.games[0].completed_at_ms, deadline);
    assert_eq!(state.global_bans.team_b_used, state.red_picks);
}

#[test]
fn start_countdown_delays_first_timer_and_blocks_locks_and_pauses() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = RoomState::new(&cfg);
    fill_seats(&mut state);
    state.set_ready(&cfg, A, true, NOW).unwrap();
    state.set_ready(&cfg, B, true, NOW).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.countdown_until_ms, Some(NOW + START_COUNTDOWN_MS));
    assert_eq!(state.turn_deadline_ms, Some(NOW + START_COUNTDOWN_MS + 40_000));
    assert!(state.countdown_active(NOW + START_COUNTDOWN_MS - 1));
    assert!(!state.countdown_active(NOW + START_COUNTDOWN_MS));

    let before = state.clone();
    let early = NOW + START_COUNTDOWN_MS - 1;
    assert_eq!(
        state.lock_hero(&cfg, A, &hero(0), state.rev, &valid, early),
        Err(RoomActionError::InvalidState("draft is starting"))
    );
    assert_eq!(state.pause(OWNER, early), Err(RoomActionError::InvalidState("draft is starting")));
    state.set_hover(&cfg, A, Some(hero(0)), &valid).unwrap();
    assert_eq!(state.blue_hover, Some(hero(0)));
    state.blue_hover = None;
    assert_eq!(state, before);

    state.lock_hero(&cfg, A, &hero(0), state.rev, &valid, NOW + START_COUNTDOWN_MS).unwrap();
    assert_eq!(state.countdown_until_ms, None);

    // Every later game starts with the same countdown, and undo resumes without one.
    lock_seated(&mut state, &cfg, &valid, 0);
    state.force_next_game(&cfg, OWNER, false, NOW).unwrap();
    assert_eq!(state.countdown_until_ms, Some(NOW + START_COUNTDOWN_MS));
    assert_eq!(state.turn_deadline_ms, Some(NOW + START_COUNTDOWN_MS + 40_000));
}

#[test]
fn owner_restarts_a_finished_series_in_the_lobby_with_seats_kept() {
    let cfg = RoomConfig { best_of: 1, ..RoomConfig::default() };
    let valid = heroes();
    let mut state = RoomState::new(&cfg);
    fill_seats(&mut state);
    assert_eq!(state.restart_series(&cfg, OWNER), Err(RoomActionError::InvalidState("series is not complete")));
    state.request_swap(&cfg, A, NOW).unwrap();
    state.respond_swap(&cfg, B, true).unwrap();
    state.start_draft(&cfg, OWNER, STARTS).unwrap();
    lock_seated(&mut state, &cfg, &valid, 0);
    assert_eq!(state.status, RoomStatus::SeriesComplete);
    let seats = state.seats.clone();
    let rev = state.rev;

    let before = state.clone();
    assert_eq!(state.restart_series(&cfg, A), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.restart_series(&cfg, OWNER).unwrap();
    assert_eq!(state.status, RoomStatus::Lobby);
    assert_eq!(state.game_number, 1);
    assert_eq!(state.step_index, 0);
    assert_eq!(state.blue_side_team, cfg.blue_side_team);
    assert!(state.games.is_empty());
    assert!(state.blue_picks.is_empty() && state.red_bans.is_empty());
    assert!(state.global_bans.team_a_used.is_empty() && state.global_bans.team_b_used.is_empty());
    assert_eq!((state.turn_deadline_ms, state.countdown_until_ms), (None, None));
    assert_eq!(state.seats, seats);
    assert_eq!(state.rev, rev + 1);
}

#[test]
fn assign_lane_swaps_or_clears_teammate_on_duplicate_lane_without_affecting_opponents() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    // Lock 4 bans + 4 picks so Blue has hero(4), hero(7) and Red has hero(5), hero(6).
    lock_steps(&mut state, &cfg, &valid, 8, 0);
    let b1 = hero(4);
    let b2 = hero(7);
    let r1 = hero(5);

    // Assign Red Mid and Blue Mid -> opposite sides may share the same lane name.
    state.assign_lane(OWNER, &r1, "Mid").unwrap();
    state.assign_lane(OWNER, &b1, "Mid").unwrap();
    assert_eq!(state.pick_lanes.get(&r1).map(String::as_str), Some("Mid"));
    assert_eq!(state.pick_lanes.get(&b1).map(String::as_str), Some("Mid"));

    // Assigning b2 (currently unassigned) to Blue Mid clears b1's displaced Mid entry, keeping Red Mid intact.
    state.assign_lane(OWNER, &b2, "Mid").unwrap();
    assert_eq!(state.pick_lanes.get(&b2).map(String::as_str), Some("Mid"));
    assert!(!state.pick_lanes.contains_key(&b1));
    assert_eq!(state.pick_lanes.get(&r1).map(String::as_str), Some("Mid"));

    // Assigning b1 to Jungle, then reassigning b1 to Mid swaps b2 into Jungle.
    state.assign_lane(OWNER, &b1, "Jungle").unwrap();
    state.assign_lane(OWNER, &b1, "Mid").unwrap();
    assert_eq!(state.pick_lanes.get(&b1).map(String::as_str), Some("Mid"));
    assert_eq!(state.pick_lanes.get(&b2).map(String::as_str), Some("Jungle"));
    assert_eq!(state.pick_lanes.get(&r1).map(String::as_str), Some("Mid"));
}
