import type { LiveRoomConfig, LiveRoomState, RoomSeatsPublic, RoomYou } from "../types/rooms";

export const config: LiveRoomConfig = {
  best_of: 3, global_ban: true, timer_seconds: 40, ai_mode: "off", timeout_mode: "hover_or_pause",
  team_a_name: "Alpha", team_b_name: "Bravo", blue_side_team: "A", league: "GLOBAL", reveal_hover: false,
};

export const state: LiveRoomState = {
  status: "lobby", game_number: 1, blue_side_team: "A", step_index: 0,
  blue_picks: [], red_picks: [], blue_bans: [], red_bans: [], pick_lanes: {},
  blue_hover: null, red_hover: null, blue_ready: false, red_ready: false,
  global_bans: { team_a_used: [], team_b_used: [], universal_bans: [] }, games: [], rev: 0,
  turn_deadline_ms: null, paused_remaining_ms: null, pending_swap: null, next_blue_side_team: null,
};

export const seats: RoomSeatsPublic = {
  team_a: { display_name: "Alpha Coach", is_owner: false, connected: true },
  team_b: { display_name: "Bravo Coach", is_owner: false, connected: true },
};

export const coachA: RoomYou = { participant_id: 1, is_owner: false, seat: "team_a" };
export const coachB: RoomYou = { participant_id: 2, is_owner: false, seat: "team_b" };
export const owner: RoomYou = { participant_id: 3, is_owner: true, seat: "spectator" };

export const completed: LiveRoomState = {
  ...state, status: "game_complete", step_index: 18,
  games: [{ game_number: 1, blue_side_team: "A", blue_bans: [], red_bans: [], blue_picks: [], red_picks: [], pick_lanes: {}, winner_side: null, completed_at_ms: 0 }],
};
