import type { TeamId } from "../types/draft";
import type { LiveRoomConfig, LiveRoomState, RoomSeatsPublic, RoomYou, SeatId, TeamSeat } from "../types/rooms";

export type RoomSide = "blue" | "red";

export function teamSeat(team: TeamId): TeamSeat {
  return team === "A" ? "team_a" : "team_b";
}

export function sideOfSeat(seat: SeatId, state: LiveRoomState): RoomSide | null {
  if (seat === "spectator") return null;
  return seat === teamSeat(state.blue_side_team) ? "blue" : "red";
}

/** The side a team seat plays next: an accepted swap between games shows before the game starts. */
export function upcomingSideOfSeat(seat: SeatId, state: LiveRoomState): RoomSide | null {
  if (seat === "spectator") return null;
  return seat === teamSeat(state.next_blue_side_team ?? state.blue_side_team) ? "blue" : "red";
}

export function controlsSide(you: RoomYou, state: LiveRoomState, seats: RoomSeatsPublic, side: RoomSide): boolean {
  const blue = teamSeat(state.blue_side_team);
  const seat = side === "blue" ? blue : blue === "team_a" ? "team_b" : "team_a";
  return you.seat === seat || (you.is_owner && seats[seat] === null);
}

export function canOwnerAct(you: RoomYou): boolean {
  return you.is_owner;
}

export function canPause(you: RoomYou): boolean {
  return you.is_owner || you.seat !== "spectator";
}

export const canSaveHistory = canPause;

export function seriesWins(state: LiveRoomState): { winsA: number; winsB: number } {
  let winsA = 0;
  let winsB = 0;
  for (const game of state.games) {
    if (game.winner_side === null) continue;
    const aWon = (game.winner_side === "blue") === (game.blue_side_team === "A");
    if (aWon) winsA += 1;
    else winsB += 1;
  }
  return { winsA, winsB };
}

export function canAdvance(config: LiveRoomConfig, state: LiveRoomState): boolean {
  const { winsA, winsB } = seriesWins(state);
  const target = Math.floor(config.best_of / 2) + 1;
  return state.status === "game_complete" && state.game_number < config.best_of &&
    state.games.length < config.best_of && winsA < target && winsB < target;
}

export function canReady(you: RoomYou, config: LiveRoomConfig, state: LiveRoomState): boolean {
  return you.seat !== "spectator" && (state.status === "lobby" || canAdvance(config, state));
}

export function canRequestSwap(you: RoomYou, config: LiveRoomConfig, state: LiveRoomState): boolean {
  return you.seat !== "spectator" && !state.pending_swap &&
    ((state.status === "lobby" && state.game_number === 1 && state.step_index === 0) || canAdvance(config, state));
}

export function isSwapApprover(you: RoomYou, state: LiveRoomState, seats: RoomSeatsPublic): boolean {
  if (!state.pending_swap) return false;
  const opponent = teamSeat(state.pending_swap.from_team === "A" ? "B" : "A");
  return seats[opponent] ? you.seat === opponent : you.is_owner;
}

export function globalBanActive(config: LiveRoomConfig, gameNumber: number): boolean {
  return config.global_ban && !(config.best_of === 7 && gameNumber === 7);
}

export function seatReady(seat: SeatId, state: LiveRoomState): boolean {
  const side = sideOfSeat(seat, state);
  return side === "blue" ? state.blue_ready : side === "red" && state.red_ready;
}
