import { getJson } from "./client";
import type { components } from "./generated";

export type TierHeroStat = components["schemas"]["TierHeroStatSchema"];
export type TierStatsResponse = components["schemas"]["TierStatsResponse"];

let cachedTierStats: TierStatsResponse | null = null;

export function getCachedTierStats(): TierStatsResponse | null {
  return cachedTierStats;
}

export async function getTierStats(signal?: AbortSignal): Promise<TierStatsResponse> {
  if (cachedTierStats) return cachedTierStats;
  const data = await getJson<TierStatsResponse>("/tier/stats", signal);
  cachedTierStats = data;
  return data;
}
