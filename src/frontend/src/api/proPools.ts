import { getJson } from "./client";
import type { components } from "./generated";

export type ProPoolsResponse = components["schemas"]["ProPoolsResponse"];
export type ProPoolsTournament = components["schemas"]["ProPoolsTournament"];
export type ProPoolsTeam = components["schemas"]["ProPoolsTeam"];
export type ProPoolsTeamTournament = components["schemas"]["ProPoolsTeamTournament"];
export type ProPoolsOpponentBan = components["schemas"]["ProPoolsOpponentBan"];
export type ProPoolsPlayer = components["schemas"]["ProPoolsPlayer"];
export type ProPoolsLanePool = components["schemas"]["ProPoolsLanePool"];
export type ProPoolsHeroStat = components["schemas"]["ProPoolsHeroStat"];
export type ProPoolsLeague = "ALL" | ProPoolsTournament["league"];

let cachedProPools: ProPoolsResponse | null = null;

export function getCachedProPools(): ProPoolsResponse | null {
  return cachedProPools;
}

export function clearCachedProPoolsForTest(): void {
  cachedProPools = null;
}

export async function fetchProPools(signal?: AbortSignal): Promise<ProPoolsResponse> {
  if (cachedProPools) return cachedProPools;
  const data = await getJson<ProPoolsResponse>("/meta/pro-pools", signal);
  cachedProPools = data;
  return data;
}
