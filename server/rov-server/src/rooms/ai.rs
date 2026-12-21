//! The Live Room's private AI: the server builds the request from the room itself, so it predicts only the live
//! draft, and the room owner's plan covers it (no per-player quota).

use rov_core::draft_room::{
    Actor, AiMode, RoomActionError, RoomConfig, RoomRole, RoomState, RoomStatus, global_ban_active,
};
use serde_json::{Value, json};

/// The side this participant's private AI speaks for: their team's side, or the side an unseated owner acts for.
fn ai_side(state: &RoomState, actor: Actor, step_side: u8) -> Option<u8> {
    match actor.seat.map(|team| state.side_of_team(team)) {
        Some(RoomRole::Blue) => Some(0),
        Some(RoomRole::Red) => Some(1),
        _ => state.controls_side(actor, step_side).then_some(step_side),
    }
}

/// A `/predict` request body for `actor`'s side at the room's current step.
pub(crate) fn private_ai_request(
    state: &RoomState,
    config: &RoomConfig,
    actor: Actor,
) -> Result<Value, RoomActionError> {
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
    let (ally_bans, enemy_bans) =
        if blue { (&state.blue_bans, &state.red_bans) } else { (&state.red_bans, &state.blue_bans) };
    let lanes = |picks: &[String]| -> Value {
        picks.iter().filter_map(|h| state.pick_lanes.get(h).map(|lane| (h.clone(), json!(lane)))).collect()
    };
    let pools = &state.global_bans;
    let (blue_used, red_used) = if state.blue_side_team == rov_core::draft_room::TeamId::A {
        (&pools.team_a_used, &pools.team_b_used)
    } else {
        (&pools.team_b_used, &pools.team_a_used)
    };
    let global = global_ban_active(config, state.game_number);
    let none: Vec<String> = Vec::new();
    Ok(json!({
        "mode": if step.action == 0 { "ban" } else { "pick" },
        "side": if blue { "blue" } else { "red" },
        "phase": step.phase,
        "ally_picks": ally_picks,
        "enemy_picks": enemy_picks,
        "ally_bans": ally_bans,
        "enemy_bans": enemy_bans,
        "global_bans": if global { &pools.universal_bans } else { &none },
        "blue_global_bans": if global { blue_used } else { &none },
        "red_global_bans": if global { red_used } else { &none },
        "ally_pick_lanes": lanes(ally_picks),
        "enemy_pick_lanes": lanes(enemy_picks),
        "league": config.league,
        "top_k": 5,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rov_core::draft_room::TeamId;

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
        assert_eq!(req["side"], "red");
        assert_eq!(req["mode"], "ban");
        assert_eq!(req["blue_global_bans"], json!(["Aoi"]));
        assert_eq!(req["red_global_bans"], json!(["Krixi"]));
        assert_eq!(req["global_bans"], json!(["Marja"]));
    }

    #[test]
    fn the_decider_drops_pools_and_others_are_refused() {
        let cfg = RoomConfig { ai_mode: AiMode::Private, best_of: 7, ..RoomConfig::default() };
        let mut state = drafting(&cfg);
        state.game_number = 7;
        let team_a = Actor { is_owner: false, seat: Some(TeamId::A) };
        let req = private_ai_request(&state, &cfg, team_a).unwrap();
        assert_eq!(req["global_bans"], json!([]));
        assert_eq!(req["blue_global_bans"], json!([]));
        let spectator = Actor { is_owner: false, seat: None };
        assert_eq!(private_ai_request(&state, &cfg, spectator), Err(RoomActionError::Forbidden));
        let off = RoomConfig { ai_mode: AiMode::Off, ..cfg };
        assert_eq!(private_ai_request(&state, &off, team_a), Err(RoomActionError::Forbidden));
    }
}
