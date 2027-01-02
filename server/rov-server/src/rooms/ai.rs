//! The Live Room's private AI: the server builds the typed request directly from the room itself,
//! so it predicts only the live draft, and the room owner's plan covers it (no per-player quota).

use indexmap::IndexMap;
use rov_core::draft_room::{
    Actor, AiMode, RoomActionError, RoomConfig, RoomRole, RoomState, RoomStatus, TeamId, global_ban_active,
};
use rov_core::predictor::types::DraftStateRequest;

/// The side this participant's private AI speaks for: their team's side, or the side an unseated owner acts for.
fn ai_side(state: &RoomState, actor: Actor, step_side: u8) -> Option<u8> {
    match actor.seat.map(|team| state.side_of_team(team)) {
        Some(RoomRole::Blue) => Some(0),
        Some(RoomRole::Red) => Some(1),
        _ => state.controls_side(actor, step_side).then_some(step_side),
    }
}

/// A typed `/predict` request for `actor`'s side at the room's current step.
pub(crate) fn private_ai_request(
    state: &RoomState,
    config: &RoomConfig,
    actor: Actor,
) -> Result<DraftStateRequest, RoomActionError> {
    if config.ai_mode != AiMode::Private {
        return Err(RoomActionError::Forbidden);
    }
    if state.status != RoomStatus::Drafting {
        return Err(RoomActionError::InvalidState("AI is only available while drafting"));
    }
    let step = state.current_step().ok_or(RoomActionError::InvalidState("draft already finished"))?;
    let side = ai_side(state, actor, step.side).ok_or(RoomActionError::Forbidden)?;
    let blue = side == 0;
    let (ally_picks, enemy_picks) =
        if blue { (&state.blue_picks, &state.red_picks) } else { (&state.red_picks, &state.blue_picks) };
    let (ally_bans_raw, enemy_bans_raw) =
        if blue { (&state.blue_bans, &state.red_bans) } else { (&state.red_bans, &state.blue_bans) };
    // Tournament-mode ban timeouts store "" to preserve step alignment; strip them at the /predict boundary.
    fn non_empty(xs: &[String]) -> Vec<String> {
        xs.iter().filter(|h| !h.trim().is_empty()).cloned().collect()
    }
    let lanes = |picks: &[String]| -> IndexMap<String, String> {
        picks.iter().filter_map(|h| state.pick_lanes.get(h).map(|lane| (h.clone(), lane.clone()))).collect()
    };
    let pools = &state.global_bans;
    let (blue_used, red_used) = if state.blue_side_team == TeamId::A {
        (&pools.team_a_used, &pools.team_b_used)
    } else {
        (&pools.team_b_used, &pools.team_a_used)
    };
    let global = global_ban_active(config, state.game_number);
    Ok(DraftStateRequest {
        mode: if step.action == 0 { "ban".into() } else { "pick".into() },
        side: if blue { "blue".into() } else { "red".into() },
        phase: step.phase,
        ally_picks: ally_picks.clone(),
        enemy_picks: enemy_picks.clone(),
        ally_bans: non_empty(ally_bans_raw),
        enemy_bans: non_empty(enemy_bans_raw),
        global_bans: if global { pools.universal_bans.clone() } else { Vec::new() },
        blue_global_bans: if global { blue_used.clone() } else { Vec::new() },
        red_global_bans: if global { red_used.clone() } else { Vec::new() },
        ally_pick_lanes: lanes(ally_picks),
        enemy_pick_lanes: lanes(enemy_picks),
        league: config.league.clone(),
        top_k: 5,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drafting(cfg: &RoomConfig) -> RoomState {
        let mut state = RoomState::new(cfg);
        state.status = RoomStatus::Drafting;
        state.global_bans.team_a_used = vec!["Krixi".into()];
        state.global_bans.team_b_used = vec!["Aoi".into()];
        state.global_bans.universal_bans = vec!["Marja".into()];
        state
    }

    #[test]
    fn the_request_follows_the_team_seat_and_its_global_ban_pools() {
        let cfg = RoomConfig { ai_mode: AiMode::Private, ..RoomConfig::default() };
        let mut state = drafting(&cfg);
        state.blue_side_team = TeamId::B;
        let team_a = Actor { is_owner: false, seat: Some(TeamId::A) };
        let req = private_ai_request(&state, &cfg, team_a).unwrap();
        assert_eq!(req.side, "red");
        assert_eq!(req.mode, "ban");
        assert_eq!(req.blue_global_bans, vec!["Aoi"]);
        assert_eq!(req.red_global_bans, vec!["Krixi"]);
        assert_eq!(req.global_bans, vec!["Marja"]);
    }

    #[test]
    fn the_decider_drops_pools_and_others_are_refused() {
        let cfg = RoomConfig { ai_mode: AiMode::Private, best_of: 7, ..RoomConfig::default() };
        let mut state = drafting(&cfg);
        state.game_number = 7;
        let team_a = Actor { is_owner: false, seat: Some(TeamId::A) };
        let req = private_ai_request(&state, &cfg, team_a).unwrap();
        assert!(req.global_bans.is_empty());
        assert!(req.blue_global_bans.is_empty());
        let spectator = Actor { is_owner: false, seat: None };
        assert_eq!(private_ai_request(&state, &cfg, spectator).unwrap_err(), RoomActionError::Forbidden);
        let off = RoomConfig { ai_mode: AiMode::Off, ..cfg };
        assert_eq!(private_ai_request(&state, &off, team_a).unwrap_err(), RoomActionError::Forbidden);
    }

    #[test]
    fn skipped_tournament_bans_are_filtered_from_private_ai_request() {
        let cfg = RoomConfig { ai_mode: AiMode::Private, ..RoomConfig::default() };
        let mut state = drafting(&cfg);
        state.blue_bans = vec![String::new(), "Lauriel".into()];
        state.red_bans = vec!["Aya".into(), String::new()];
        state.step_index = 4;
        let team_a = Actor { is_owner: false, seat: Some(TeamId::A) };
        let req = private_ai_request(&state, &cfg, team_a).unwrap();
        assert_eq!(req.ally_bans, vec!["Lauriel"]);
        assert_eq!(req.enemy_bans, vec!["Aya"]);
    }
}
