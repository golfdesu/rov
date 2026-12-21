import type { LeagueCode, RecordedDraftGame } from "../types/draft";
import { postJson } from "./client";

export interface ReplayRecommendation {
  hero_name: string;
  probability_pct: number;
  predicted_win_rate_pct: number;
  primary_lane?: string;
  synergy_edge_pct?: number;
  counter_edge_pct?: number;
  trigger_reason?: "counter" | "combo" | "ban_unlock" | string | null;
  triggered_by?: string[];
}

export interface ReplayStepReview {
  step: number;
  side: "blue" | "red";
  action: "pick" | "ban";
  phase: 1 | 2;
  actual_hero: string | null;
  blue_win_rate_before: number;
  blue_win_rate_after: number;
  actor_delta_pct: number;
  missed_edge_pct: number;
  best_alternative: ReplayRecommendation | null;
  recommendations: ReplayRecommendation[];
}

export interface ReplayTurningPoint {
  step: number;
  side: "blue" | "red";
  action: "pick" | "ban";
  actual_hero: string;
  best_alternative: string | null;
  actor_delta_pct: number;
  missed_edge_pct: number;
}

export interface DraftReplayReviewResponse {
  steps: ReplayStepReview[];
  final_blue_win_rate_pct: number;
  turning_points: ReplayTurningPoint[];
}

const reviewCache = new Map<string, DraftReplayReviewResponse>();
const MAX_CACHE_ENTRIES = 24;

export function clearReplayReviewCache(): void {
  reviewCache.clear();
}

export function inferReplayLeague(game: RecordedDraftGame): LeagueCode {
  const hay = `${game.tournament?.name ?? ""} ${game.seriesTitle ?? ""} ${game.seriesName ?? ""}`.toUpperCase();
  if (/\bRPL\b/.test(hay)) return "RPL";
  if (/\bGCS\b/.test(hay)) return "GCS";
  if (/\bAOG\b/.test(hay)) return "AOG";
  if (/\b(APL|AIC|INTL)\b/.test(hay)) return "INTL";
  return "GLOBAL";
}

function cacheKey(game: RecordedDraftGame, league: LeagueCode, accountScope: string): string {
  const g = game.globalBans;
  const isUltimate = game.gameNumber === 7;
  return JSON.stringify([
    accountScope,
    league,
    game.gameNumber,
    game.blueSideTeam,
    game.blueBans,
    game.redBans,
    game.bluePicks,
    game.redPicks,
    isUltimate ? [] : (g?.teamAUsed ?? []),
    isUltimate ? [] : (g?.teamBUsed ?? []),
    g?.universalBans ?? [],
  ]);
}

export async function fetchDraftReplayReview(
  game: RecordedDraftGame,
  league: LeagueCode = "GLOBAL",
  signal?: AbortSignal,
  accountScope = "guest",
): Promise<DraftReplayReviewResponse> {
  const key = cacheKey(game, league, accountScope);
  const cached = reviewCache.get(key);
  if (cached) return cached;

  const isUltimate = game.gameNumber === 7;
  const blueTeamA = game.blueSideTeam === "A";
  const blueGlobal = isUltimate
    ? []
    : blueTeamA
      ? (game.globalBans?.teamAUsed ?? [])
      : (game.globalBans?.teamBUsed ?? []);
  const redGlobal = isUltimate
    ? []
    : blueTeamA
      ? (game.globalBans?.teamBUsed ?? [])
      : (game.globalBans?.teamAUsed ?? []);

  const data = await postJson<DraftReplayReviewResponse>(
    "/draft/replay-review",
    {
      blue_bans: game.blueBans,
      red_bans: game.redBans,
      blue_picks: game.bluePicks,
      red_picks: game.redPicks,
      global_bans: game.globalBans?.universalBans ?? [],
      blue_global_bans: blueGlobal,
      red_global_bans: redGlobal,
      league,
    },
    signal,
  );
  if (reviewCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = reviewCache.keys().next().value;
    if (oldest !== undefined) reviewCache.delete(oldest);
  }
  reviewCache.set(key, data);
  return data;
}
