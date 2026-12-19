import type { MetaCounterRow, MetaDuoRow, MetaHeroRow } from "../api/metaExplorer";
import { matchesHeroQuery } from "./heroNames";

export type MetaHeroSort = "presence" | "pick" | "ban" | "win";

export function filterMetaHeroes(
  heroes: readonly MetaHeroRow[],
  {
    lane = "ALL",
    query = "",
    sortBy = "presence",
  }: { lane?: string; query?: string; sortBy?: MetaHeroSort } = {},
): MetaHeroRow[] {
  const q = query.trim();
  const filtered = heroes.filter((row) => {
    if (lane !== "ALL") {
      const count = row.lanes[lane] ?? 0;
      if (count <= 0) return false;
    }
    if (q && !matchesHeroQuery(row.hero, q)) return false;
    return true;
  });
  return [...filtered].sort((a, b) => {
    if (sortBy === "pick") return b.pick_rate_pct - a.pick_rate_pct || b.picks - a.picks;
    if (sortBy === "ban") return b.ban_rate_pct - a.ban_rate_pct || b.bans - a.bans;
    if (sortBy === "win") {
      return (b.win_rate_pct ?? -1) - (a.win_rate_pct ?? -1) || b.picks - a.picks;
    }
    return b.presence_pct - a.presence_pct || b.picks - a.picks;
  });
}

export function filterMetaDuos(duos: readonly MetaDuoRow[], query: string): MetaDuoRow[] {
  const q = query.trim();
  if (!q) return [...duos];
  return duos.filter(
    (d) =>
      matchesHeroQuery(d.hero_a, q) ||
      matchesHeroQuery(d.hero_b, q) ||
      d.lane_pair.toLowerCase().includes(q.toLowerCase()),
  );
}

export function filterMetaCounters(counters: readonly MetaCounterRow[], query: string): MetaCounterRow[] {
  const q = query.trim();
  if (!q) return [...counters];
  return counters.filter(
    (c) => matchesHeroQuery(c.counter_hero, q) || matchesHeroQuery(c.target_hero, q),
  );
}
