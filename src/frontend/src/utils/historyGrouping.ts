import type { RecordedDraftGame, TournamentRef } from "../types/draft";
import { getGameSeriesGroup, getGameSeriesKey } from "./draft";

export interface HistoryGroup<T> {
  key: string;
  name: string;
  commonGameName: string | null;
  tournament: TournamentRef | null;
  items: T[];
  count: number;
  aWins: number;
  bWins: number;
  latestTimestamp: string;
}

export interface HistoryTournamentBucket<T> {
  id: string;
  tournament: TournamentRef | null;
  groups: T[];
  gameCount: number;
}

export function groupHistoryEntries<T>(
  entries: readonly T[],
  getGame: (entry: T) => RecordedDraftGame,
): HistoryGroup<T>[] {
  const groups = new Map<string, HistoryGroup<T>>();
  for (const entry of entries) {
    const game = getGame(entry);
    const key = getGameSeriesKey(game);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        name: getGameSeriesGroup(game),
        commonGameName: game.gameName ?? "",
        tournament: game.tournament ?? null,
        items: [],
        count: 0,
        aWins: 0,
        bWins: 0,
        latestTimestamp: game.timestamp,
      };
      groups.set(key, group);
    }
    group.items.push(entry);
    group.count += 1;
    if (game.winner === "A") group.aWins += 1;
    else if (game.winner === "B") group.bWins += 1;
    if (group.commonGameName !== (game.gameName ?? "")) group.commonGameName = null;
  }
  return [...groups.values()];
}

export function groupByTournament<
  T extends {
    tournament: TournamentRef | null;
    count?: number;
    items: readonly unknown[];
    visibleItems?: readonly unknown[];
  },
>(groups: readonly T[]): HistoryTournamentBucket<T>[] {
  const buckets = new Map<string, HistoryTournamentBucket<T>>();
  for (const group of groups) {
    const id = group.tournament?.id ?? "";
    const gameCount = group.visibleItems ? group.visibleItems.length : (group.count ?? group.items.length);
    const existing = buckets.get(id);
    if (existing) {
      existing.groups.push(group);
      existing.gameCount += gameCount;
    } else {
      buckets.set(id, {
        id,
        tournament: group.tournament,
        groups: [group],
        gameCount,
      });
    }
  }
  return [...buckets.values()].sort((a, b) => {
    if (a.id === "" && b.id !== "") return 1;
    if (a.id !== "" && b.id === "") return -1;
    return (a.tournament?.name ?? "").localeCompare(b.tournament?.name ?? "");
  });
}
