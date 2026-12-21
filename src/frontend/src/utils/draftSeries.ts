import type { GlobalBanState, RecordedDraftGame, SeriesTeamNames, TournamentRef } from "../types/draft";

export function resolveSeriesBaseName(gb: GlobalBanState): string {
  if (gb.seriesName && gb.seriesName.trim()) {
    return gb.seriesName.trim();
  }
  const a = gb.teamAName?.trim() || "TEAM A";
  const b = gb.teamBName?.trim() || "TEAM B";
  return `${a} vs ${b}`;
}

export function getGameSeriesBaseName(game: RecordedDraftGame): string {
  if (game.seriesName && game.seriesName.trim()) {
    return game.seriesName.trim();
  }
  const b = game.blueTeamName?.trim() || "BLUE";
  const r = game.redTeamName?.trim() || "RED";
  if (game.blueSideTeam === "A") {
    return `${b} vs ${r}`;
  }
  if (game.blueSideTeam === "B") {
    return `${r} vs ${b}`;
  }
  const sorted = [b, r].sort((x, y) => x.localeCompare(y));
  return `${sorted[0]} vs ${sorted[1]}`;
}

export function getRecordedTeamNames(game: RecordedDraftGame): SeriesTeamNames {
  return game.blueSideTeam === "B"
    ? { teamAName: game.redTeamName, teamBName: game.blueTeamName }
    : { teamAName: game.blueTeamName, teamBName: game.redTeamName };
}

export function setRecordedTeamNames(game: RecordedDraftGame, teams: SeriesTeamNames): RecordedDraftGame {
  const { teamAName, teamBName } = teams;
  return {
    ...game,
    seriesName: game.seriesId ? game.seriesName : getGameSeriesBaseName(game),
    blueTeamName: game.blueSideTeam === "B" ? teamBName : teamAName,
    redTeamName: game.blueSideTeam === "B" ? teamAName : teamBName,
    teamNamesShared: true,
  };
}

export const TEAM_NAME_MAX_LENGTH = 32;
export const HISTORY_NAME_MAX_LENGTH = 64;
export const MAX_SERIES_ANCHOR_LENGTH = 132;
export const DRAFT_GROUP_ID = /^[a-zA-Z0-9_-]{1,64}$/;

export function normalizeHistoryName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length && name.length <= HISTORY_NAME_MAX_LENGTH ? name : null;
}

export function resolveSeriesName(gb: GlobalBanState): string {
  return gb.seriesTitle?.trim() || resolveSeriesBaseName(gb);
}

export function getGameSeriesGroup(game: RecordedDraftGame): string {
  return game.seriesTitle?.trim() || getGameSeriesBaseName(game);
}

export function createDraftGroupId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function normalizeTournament(value: unknown): TournamentRef | null {
  if (!value || typeof value !== "object" || !("id" in value) || !("name" in value)) return null;
  const { id, name } = value;
  if (typeof id !== "string" || !DRAFT_GROUP_ID.test(id) || typeof name !== "string" || name.length > 64) return null;
  return name.trim() ? { id, name: name.trim() } : null;
}

export function findDuplicateTournament(
  value: TournamentRef | null,
  options: readonly TournamentRef[],
): TournamentRef | undefined {
  if (!value || options.some(({ id }) => id === value.id)) return undefined;
  const name = value.name.trim().toLowerCase();
  return name ? options.find((option) => option.name.trim().toLowerCase() === name) : undefined;
}

export function getGameSeriesKey(game: RecordedDraftGame): string {
  return game.seriesId ? `id:${game.seriesId}` : `name:${getGameSeriesBaseName(game)}`;
}

export function resolveSeriesKey(globalBans: GlobalBanState): string {
  return globalBans.seriesId ? `id:${globalBans.seriesId}` : `name:${resolveSeriesBaseName(globalBans)}`;
}

export function listTournaments(games: readonly RecordedDraftGame[]): TournamentRef[] {
  const tournaments = new Map<string, TournamentRef>();
  for (const { tournament } of games) {
    if (tournament && !tournaments.has(tournament.id)) tournaments.set(tournament.id, tournament);
  }
  return [...tournaments.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Computes the series win count for Team A and Team B in the specified series group.
 */
export function getSeriesScore(
  seriesGames: RecordedDraftGame[],
  groupName: string,
): { aWins: number; bWins: number } {
  let aWins = 0;
  let bWins = 0;
  for (const g of seriesGames) {
    if (getGameSeriesKey(g) !== groupName) continue;
    if (g.winner === "A") aWins++;
    else if (g.winner === "B") bWins++;
  }
  return { aWins, bWins };
}

/**
 * Extracts all heroes picked by the winning team in earlier games (gameNumber < currentGameNumber)
 * of the active series group for in-series winner adaptation (steal-pick / target-ban boost).
 */
export function getSeriesWinningHeroes(
  seriesGames: RecordedDraftGame[],
  groupName: string,
  currentGameNumber: number,
): string[] {
  const winners = new Set<string>();
  for (const g of seriesGames) {
    if (getGameSeriesKey(g) !== groupName || g.gameNumber >= currentGameNumber || !g.winner) continue;
    const winningPicks =
      g.winner === g.blueSideTeam ? g.bluePicks : g.redPicks;
    for (const h of winningPicks) {
      winners.add(h);
    }
  }
  return Array.from(winners);
}

/**
 * Returns a map from hero name to the game number (G1..G6) in which each team picked it
 * within the specified series group.
 */
export function heroOriginGameMap(
  seriesGames: RecordedDraftGame[],
  groupName: string,
): { teamAGameByHero: Record<string, number>; teamBGameByHero: Record<string, number> } {
  const teamAGameByHero: Record<string, number> = {};
  const teamBGameByHero: Record<string, number> = {};
  const groupGames = seriesGames
    .filter((g) => getGameSeriesKey(g) === groupName)
    .sort((a, b) => a.gameNumber - b.gameNumber);

  for (const g of groupGames) {
    const aPicks = g.blueSideTeam === "A" ? g.bluePicks : g.redPicks;
    const bPicks = g.blueSideTeam === "A" ? g.redPicks : g.bluePicks;
    for (const h of aPicks) {
      if (teamAGameByHero[h] === undefined) teamAGameByHero[h] = g.gameNumber;
    }
    for (const h of bPicks) {
      if (teamBGameByHero[h] === undefined) teamBGameByHero[h] = g.gameNumber;
    }
  }
  return { teamAGameByHero, teamBGameByHero };
}

/**
 * Result of checking whether a game in a series is unlocked for draft navigation.
 */
export interface GameUnlockStatus {
  isUnlocked: boolean;
  requiredCount: number;
  aCount: number;
  bCount: number;
  missingGames: number[];
}

/**
 * Checks whether a given game number (1..7) is unlocked.
 * Game 1 is always unlocked.
 * A game is unlocked if:
 * 1) All preceding games 1..(targetGame - 1) exist in seriesGames history as completed drafts (5v5), OR
 * 2) Both Team A and Team B have at least 5 * (targetGame - 1) effective heroes in global ban
 *    (e.g. 5 per side for G2, 10 per side for G3, 15 per side for G4), OR
 * 3) The targetGame itself is already recorded as a completed game in series history.
 */
export function getGameUnlockStatus(
  targetGame: number,
  globalBans: GlobalBanState,
  seriesGames: RecordedDraftGame[],
  groupOverride?: string,
): GameUnlockStatus {
  const currentGroup = groupOverride ?? resolveSeriesKey(globalBans);
  const completedNumbers = new Set(
    seriesGames
      .filter((g) => getGameSeriesKey(g) === currentGroup && g.bluePicks.length >= 5 && g.redPicks.length >= 5)
      .map((g) => g.gameNumber),
  );

  const syncedForTarget = syncSeriesGlobalBans(globalBans, seriesGames, targetGame, [], currentGroup);
  const aCount = syncedForTarget.teamAUsed.length;
  const bCount = syncedForTarget.teamBUsed.length;
  const requiredCount = Math.max(0, 5 * (targetGame - 1));

  // Game 1 or already completed games in this series are always accessible
  if (targetGame <= 1 || completedNumbers.has(targetGame)) {
    return {
      isUnlocked: true,
      requiredCount,
      aCount,
      bCount,
      missingGames: [],
    };
  }

  // Check if all preceding games 1..(targetGame - 1) have been completed (5v5)
  const missingGames: number[] = [];
  for (let g = 1; g < targetGame; g++) {
    if (!completedNumbers.has(g)) {
      missingGames.push(g);
    }
  }

  if (missingGames.length === 0) {
    return {
      isUnlocked: true,
      requiredCount,
      aCount,
      bCount,
      missingGames: [],
    };
  }

  // Fast-forward condition: requires 5 * (targetGame - 1) heroes per team in Global Ban
  const isUnlocked = aCount >= requiredCount && bCount >= requiredCount;

  return { isUnlocked, requiredCount, aCount, bCount, missingGames };
}

/**
 * Returns the highest game number (1..7) that currently satisfies unlock conditions.
 */
export function getMaxUnlockedGame(
  globalBans: GlobalBanState,
  seriesGames: RecordedDraftGame[],
  groupOverride?: string,
): number {
  for (let g = 7; g >= 1; g--) {
    if (getGameUnlockStatus(g, globalBans, seriesGames, groupOverride).isUnlocked) {
      return g;
    }
  }
  return 1;
}

/**
 * Reconciles `teamAUsed` and `teamBUsed` against recorded games of the active series up to
 * `targetGameNumber` (exclusive), removing heroes from deleted/overwritten/future games while
 * preserving manually toggled heroes.
 */
export function syncSeriesGlobalBans(
  prev: GlobalBanState,
  nextSeriesGames: RecordedDraftGame[],
  targetGameNumber: number,
  removedGames: RecordedDraftGame[] = [],
  groupOverride?: string,
): { teamAUsed: string[]; teamBUsed: string[] } {
  const currentGroup = groupOverride ?? resolveSeriesKey(prev);
  const groupGames = nextSeriesGames
    .filter((g) => getGameSeriesKey(g) === currentGroup)
    .sort((a, b) => a.gameNumber - b.gameNumber);

  const removedA = new Set<string>();
  const removedB = new Set<string>();
  for (const g of [...removedGames, ...groupGames.filter((x) => x.gameNumber >= targetGameNumber)]) {
    const aPicks = g.blueSideTeam === "A" ? g.bluePicks : g.redPicks;
    const bPicks = g.blueSideTeam === "A" ? g.redPicks : g.bluePicks;
    aPicks.forEach((h) => removedA.add(h));
    bPicks.forEach((h) => removedB.add(h));
  }

  const recordedA = new Set<string>();
  const recordedB = new Set<string>();
  for (const g of groupGames) {
    if (g.gameNumber < targetGameNumber) {
      const aPicks = g.blueSideTeam === "A" ? g.bluePicks : g.redPicks;
      const bPicks = g.blueSideTeam === "A" ? g.redPicks : g.bluePicks;
      aPicks.forEach((h) => recordedA.add(h));
      bPicks.forEach((h) => recordedB.add(h));
    }
  }

  const manualA = prev.teamAUsed.filter((h) => !removedA.has(h));
  const manualB = prev.teamBUsed.filter((h) => !removedB.has(h));

  return {
    teamAUsed: Array.from(new Set([...manualA, ...recordedA])),
    teamBUsed: Array.from(new Set([...manualB, ...recordedB])),
  };
}
