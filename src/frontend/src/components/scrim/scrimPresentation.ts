import type { LaneKey } from "../../types/draft";
import { displayName } from "../../utils/heroNames";
import type { AllTeamsHeroPerf, HeroPerf } from "../../utils/scrimStats";

export type HeroSortKey = "games" | "contest" | "bayesian" | "delta" | "winRate" | "phase1";
export type LaneFilterKey = "ALL" | LaneKey;
export const LANES: readonly LaneKey[] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];
export const SCRIM_TABS = [
  ["overview", "ภาพรวม"],
  ["draft", "การดราฟต์"],
  ["heroes", "ฮีโร่ทั้งหมด"],
  ["matchups", "คอมโบและคู่ชน"],
] as const;
export type ScrimDashboardTab = (typeof SCRIM_TABS)[number][0];

export function wrPct(wins: number, decided: number): string {
  return decided > 0 ? `${((wins / decided) * 100).toFixed(1)}%` : "—";
}

export function resolveTopLane<L extends string>(
  lanes: Partial<Record<L, { games: number }>>,
  laneFilter: L | "ALL",
): L | undefined {
  if (laneFilter !== "ALL") return laneFilter;
  return Object.entries(lanes).sort(
    (a, b) => ((b[1] as { games: number } | undefined)?.games ?? 0) - ((a[1] as { games: number } | undefined)?.games ?? 0),
  )[0]?.[0] as L | undefined;
}

export function fmtSignedPct(value: number, digits = 1): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

export function filterAndSortHeroes<T extends HeroPerf>(
  list: readonly T[],
  laneFilter: LaneFilterKey,
  heroSearch: string,
  sortBy: HeroSortKey,
): T[] {
  const q = heroSearch.trim().toLowerCase();
  return list
    .flatMap((row) => {
      if (q && !row.hero.toLowerCase().includes(q) && !displayName(row.hero).toLowerCase().includes(q)) {
        return [];
      }
      if (laneFilter === "ALL") return [row];
      const lane = row.lanes[laneFilter];
      return lane ? [{ ...row, ...lane }] : [];
    })
    .sort((a, b) => {
      if (sortBy === "contest") {
        const ac = "contestCount" in a ? (a as unknown as AllTeamsHeroPerf).contestCount : a.games;
        const bc = "contestCount" in b ? (b as unknown as AllTeamsHeroPerf).contestCount : b.games;
        return bc - ac || b.games - a.games;
      }
      if (sortBy === "bayesian") {
        return b.bayesianWr - a.bayesianWr || b.games - a.games;
      }
      if (sortBy === "delta") {
        return b.bayesianDeltaPct - a.bayesianDeltaPct || b.games - a.games;
      }
      if (sortBy === "winRate") {
        const aw = a.decided > 0 ? a.wins / a.decided : -1;
        const bw = b.decided > 0 ? b.wins / b.decided : -1;
        return bw - aw || b.games - a.games;
      }
      if (sortBy === "phase1") {
        const ap = a.games > 0 ? a.phase1Count / a.games : -1;
        const bp = b.games > 0 ? b.phase1Count / b.games : -1;
        return bp - ap || b.games - a.games;
      }
      return b.games - a.games || b.wins - a.wins;
    });
}
