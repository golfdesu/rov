import type { buildPredictPayload } from "../utils/draft";
import { postJson } from "./client";
import type { components } from "./generated";

export type DraftComparison = components["schemas"]["DraftCompareResponse"];
export type DraftCompareBranch = components["schemas"]["DraftCompareBranch"];
export type DraftCompareLine = components["schemas"]["DraftCompareLine"];
export type DraftCompareStep = components["schemas"]["DraftCompareStep"];

/** The board as it is sent to /predict. */
export type DraftBoardPayload = ReturnType<typeof buildPredictPayload>;

export type DraftCompareRequest = DraftBoardPayload & {
  candidate_a: string;
  candidate_b: string;
  opponent_override_picks: readonly string[];
};

export function compareDraftPicks(request: DraftCompareRequest, signal: AbortSignal): Promise<DraftComparison> {
  return postJson<DraftComparison>("/draft/compare", request, signal);
}

/** Heroes the other team cannot pick: the whole board and its own Global Bans. */
export function opponentUnavailableHeroes(board: DraftBoardPayload): Set<string> {
  return new Set([
    ...board.ally_picks,
    ...board.enemy_picks,
    ...board.ally_bans,
    ...board.enemy_bans,
    ...board.global_bans,
    ...(board.side === "blue" ? board.red_global_bans : board.blue_global_bans),
  ]);
}
