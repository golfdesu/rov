use std::collections::HashSet;

use rov_core::draft_room::{RoomActionError, RoomConfig, RoomRole, RoomState, RoomStatus, TeamId, TimeoutMode};
use rov_core::draft_steps::DRAFT_STEPS;

const NOW: i64 = 1_000_000;

fn hero(index: usize) -> String {
    format!("Hero{index:02}")
}

fn heroes() -> HashSet<String> {
    (0..60).map(hero).collect()
}

fn started(cfg: &RoomConfig) -> RoomState {
    let mut state = RoomState::new(cfg);
    state.start_draft(cfg, RoomRole::Host, NOW).unwrap();
    state
}

fn lock_steps(state: &mut RoomState, cfg: &RoomConfig, valid: &HashSet<String>, until: usize, offset: usize) {
    while state.step_index < until {
        let index = state.step_index;
        state.lock_hero(cfg, RoomRole::Host, &hero(offset + index), state.rev, valid, NOW).unwrap();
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

    state.set_ready(&cfg, RoomRole::Blue, true, NOW).unwrap();
    assert!(state.blue_ready);
    assert!(!state.red_ready);
    assert_eq!(state.status, RoomStatus::Lobby);
    state.set_ready(&cfg, RoomRole::Red, true, NOW + 1).unwrap();
    assert!(state.blue_ready && state.red_ready);
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.turn_deadline_ms, Some(NOW + 45_001));

    let starting_rev = state.rev;
    for (index, step) in DRAFT_STEPS.iter().enumerate() {
        let role = if step.side == 0 { RoomRole::Blue } else { RoomRole::Red };
        assert_eq!(state.step_index, index);
        assert_eq!(state.current_step(), Some(*step));
        assert_eq!(state.active_side(), Some(role));
        let name = hero(index);
        state.set_hover(&cfg, role, Some(name.clone()), &valid).unwrap();
        state.lock_hero(&cfg, role, &name, state.rev, &valid, NOW + index as i64 + 2).unwrap();
        assert_eq!(state.rev, starting_rev + index as u64 + 1);
        assert_eq!(state.step_index, index + 1);
        assert_eq!((state.blue_hover.as_ref(), state.red_hover.as_ref()), (None, None));
        if index < 17 {
            assert_eq!(state.status, RoomStatus::Drafting);
            assert_eq!(state.turn_deadline_ms, Some(NOW + index as i64 + 45_002));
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
    assert!(state.games.is_empty());
}

#[test]
fn global_bans_follow_teams_across_side_swap_and_allow_banning_used_heroes() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    let a_picks = state.blue_picks.clone();
    let b_picks = state.red_picks.clone();
    state.finish_game(&cfg, RoomRole::Host, "blue", NOW).unwrap();
    assert_eq!(state.global_bans.team_a_used, a_picks);
    assert_eq!(state.global_bans.team_b_used, b_picks);
    assert_eq!(state.series_score(), (1, 0));

    state.global_bans.universal_bans.push(hero(50));
    let pools = state.global_bans.clone();
    state.next_game(&cfg, RoomRole::Host, true).unwrap();
    assert_eq!(state.status, RoomStatus::Lobby);
    assert_eq!(state.game_number, 2);
    assert_eq!(state.blue_side_team, TeamId::B);
    assert_eq!(state.global_bans, pools);
    assert_eq!(state.step_index, 0);
    assert!(state.blue_picks.is_empty() && state.red_picks.is_empty());
    assert!(state.blue_bans.is_empty() && state.red_bans.is_empty());
    state.start_draft(&cfg, RoomRole::Host, NOW).unwrap();

    // Both sides may ban a hero Team A used, even when Team A is now Red.
    state.lock_hero(&cfg, RoomRole::Blue, &a_picks[0], state.rev, &valid, NOW).unwrap();
    state.lock_hero(&cfg, RoomRole::Red, &a_picks[1], state.rev, &valid, NOW).unwrap();
    lock_steps(&mut state, &cfg, &valid, 4, 20);

    let before = state.clone();
    assert_eq!(
        state.lock_hero(&cfg, RoomRole::Blue, &hero(50), state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(hero(50)))
    );
    assert_eq!(
        state.lock_hero(&cfg, RoomRole::Blue, &b_picks[0], state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(b_picks[0].clone()))
    );
    assert_eq!(state, before);
    state.lock_hero(&cfg, RoomRole::Blue, &a_picks[2], state.rev, &valid, NOW).unwrap();

    let before = state.clone();
    assert_eq!(
        state.lock_hero(&cfg, RoomRole::Red, &a_picks[3], state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(a_picks[3].clone()))
    );
    assert_eq!(
        state.lock_hero(&cfg, RoomRole::Red, &hero(50), state.rev, &valid, NOW),
        Err(RoomActionError::HeroUnavailable(hero(50)))
    );
    assert_eq!(state, before);
    state.lock_hero(&cfg, RoomRole::Red, &b_picks[0], state.rev, &valid, NOW).unwrap();
}

#[test]
fn hover_does_not_change_revision_and_simultaneous_locks_conflict() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    let rev = state.rev;
    state.set_hover(&cfg, RoomRole::Blue, Some(hero(0)), &valid).unwrap();
    assert_eq!(state.blue_hover, Some(hero(0)));
    state.set_hover(&cfg, RoomRole::Blue, Some(hero(1)), &valid).unwrap();
    assert_eq!(state.blue_hover, Some(hero(1)));
    assert_eq!(state.rev, rev);
    state.lock_hero(&cfg, RoomRole::Blue, &hero(1), rev, &valid, NOW).unwrap();
    let before = state.clone();
    assert_eq!(
        state.lock_hero(&cfg, RoomRole::Host, &hero(2), rev, &valid, NOW),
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
    let spectator = RoomRole::Spectator;
    let host = RoomRole::Host;
    let before = state.clone();
    assert_eq!(state.set_ready(&cfg, spectator, true, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state.start_draft(&cfg, spectator, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.start_draft(&cfg, host, NOW).unwrap();

    let before = state.clone();
    assert_eq!(state.set_hover(&cfg, spectator, Some(hero(0)), &valid), Err(RoomActionError::Forbidden));
    assert_eq!(state.lock_hero(&cfg, spectator, &hero(0), state.rev, &valid, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state.pause(spectator, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state.undo(&cfg, spectator, NOW), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.pause(host, NOW + 5_000).unwrap();
    assert_eq!(state.status, RoomStatus::Paused);
    assert_eq!(state.paused_remaining_ms, Some(40_000));
    assert_eq!(state.turn_deadline_ms, None);
    assert_eq!(state.resume(&cfg, spectator, NOW), Err(RoomActionError::Forbidden));
    state.resume(&cfg, host, NOW + 20_000).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.turn_deadline_ms, Some(NOW + 60_000));
    state.lock_hero(&cfg, host, &hero(0), state.rev, &valid, NOW).unwrap();
    assert_eq!(state.active_side(), Some(RoomRole::Red));
    assert_eq!(
        state.lock_hero(&cfg, RoomRole::Blue, &hero(1), state.rev, &valid, NOW),
        Err(RoomActionError::Forbidden)
    );
    state.undo(&cfg, host, NOW).unwrap();
    assert_eq!(state.step_index, 0);
    lock_steps(&mut state, &cfg, &valid, 6, 0);

    let before = state.clone();
    assert_eq!(state.assign_lane(spectator, &hero(5), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state.assign_lane(RoomRole::Blue, &hero(5), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.assign_lane(host, &hero(5), "Mid").unwrap();
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    assert_eq!(state.finish_game(&cfg, spectator, "blue", NOW), Err(RoomActionError::Forbidden));
    state.finish_game(&cfg, host, "blue", NOW).unwrap();
    assert_eq!(state.next_game(&cfg, spectator, false), Err(RoomActionError::Forbidden));
    state.next_game(&cfg, host, false).unwrap();
    assert_eq!(state.status, RoomStatus::Lobby);
}

#[test]
fn hover_or_pause_timeout_locks_valid_hover_then_pauses_without_one() {
    let cfg = RoomConfig { timeout_mode: TimeoutMode::HoverOrPause, ..RoomConfig::default() };
    let mut state = started(&cfg);
    let names: Vec<_> = (0..60).map(hero).collect();
    let valid = heroes();
    state.set_hover(&cfg, RoomRole::Blue, Some(hero(5)), &valid).unwrap();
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
    state.lock_hero(&cfg, RoomRole::Blue, &hero(0), state.rev, &valid, NOW).unwrap();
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
    assert!(matches!(state.undo(&cfg, RoomRole::Host, NOW), Err(RoomActionError::InvalidState(_))));
    lock_steps(&mut state, &cfg, &valid, 5, 0);
    let before = state.clone();
    assert_eq!(
        state.assign_lane(RoomRole::Blue, &hero(4), "invalid"),
        Err(RoomActionError::InvalidLane("invalid".into()))
    );
    assert_eq!(state.assign_lane(RoomRole::Host, &hero(0), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state.assign_lane(RoomRole::Host, &hero(59), "Mid"), Err(RoomActionError::Forbidden));
    assert_eq!(state, before);
    state.assign_lane(RoomRole::Blue, &hero(4), "Jungle").unwrap();
    assert_eq!(state.pick_lanes.get(&hero(4)).map(String::as_str), Some("Jungle"));
    assert_eq!(state.rev, before.rev + 1);
    state.undo(&cfg, RoomRole::Host, NOW).unwrap();
    assert_eq!(state.step_index, 4);
    assert_eq!(state.active_side(), Some(RoomRole::Blue));
    assert!(state.blue_picks.is_empty());
    assert!(state.pick_lanes.is_empty());
    assert_eq!(state.turn_deadline_ms, Some(NOW + 45_000));

    lock_steps(&mut state, &cfg, &valid, 18, 0);
    state.assign_lane(RoomRole::Red, &hero(17), "Roam").unwrap();
    state.undo(&cfg, RoomRole::Host, NOW).unwrap();
    assert_eq!(state.status, RoomStatus::Drafting);
    assert_eq!(state.step_index, 17);
    assert_eq!(state.red_picks.len(), 4);
    assert!(state.pick_lanes.is_empty());
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    state.finish_game(&cfg, RoomRole::Host, "blue", NOW).unwrap();
    let before = state.clone();
    assert!(matches!(state.undo(&cfg, RoomRole::Host, NOW), Err(RoomActionError::InvalidState(_))));
    assert_eq!(state, before);
}

#[test]
fn best_of_three_completes_at_two_team_wins_and_rejects_duplicate_results() {
    let cfg = RoomConfig::default();
    let valid = heroes();
    let mut state = started(&cfg);
    lock_steps(&mut state, &cfg, &valid, 18, 0);
    assert!(state.next_game(&cfg, RoomRole::Host, true).is_err());
    assert!(state.finish_game(&cfg, RoomRole::Host, "invalid", NOW).is_err());
    assert!(state.games.is_empty());
    state.finish_game(&cfg, RoomRole::Host, "blue", NOW).unwrap();
    assert_eq!(state.status, RoomStatus::GameComplete);
    assert_eq!(state.series_score(), (1, 0));
    let before = state.clone();
    assert!(matches!(state.finish_game(&cfg, RoomRole::Host, "red", NOW), Err(RoomActionError::InvalidState(_))));
    assert_eq!(state, before);
    assert_eq!(state.games[0].blue_picks, state.blue_picks);
    assert_eq!(state.games[0].winner_side.as_deref(), Some("blue"));

    state.next_game(&cfg, RoomRole::Host, true).unwrap();
    assert_eq!(state.blue_side_team, TeamId::B);
    assert!(!state.blue_ready && !state.red_ready);
    state.start_draft(&cfg, RoomRole::Host, NOW).unwrap();
    lock_steps(&mut state, &cfg, &valid, 18, 20);
    state.finish_game(&cfg, RoomRole::Host, "red", NOW + 1).unwrap();
    assert_eq!(state.series_score(), (2, 0));
    assert_eq!(state.status, RoomStatus::SeriesComplete);
    assert_eq!(state.games.len(), 2);
    assert_eq!(state.games[1].game_number, 2);
    assert_eq!(state.games[1].blue_side_team, TeamId::B);
    assert_eq!(state.games[1].winner_side.as_deref(), Some("red"));
    let before = state.clone();
    assert!(state.finish_game(&cfg, RoomRole::Host, "red", NOW).is_err());
    assert!(state.next_game(&cfg, RoomRole::Host, true).is_err());
    assert_eq!(state, before);
}
