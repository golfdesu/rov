import { getJson } from "./client";

export type MetaLeagueCode = "ALL" | "RPL" | "GCS" | "AOG" | "INTL";

export interface MetaHeroRow {
  hero: string;
  picks: number;
  bans: number;
  wins: number;
  pick_rate_pct: number;
  ban_rate_pct: number;
  presence_pct: number;
  win_rate_pct: number | null;
  lanes: Partial<Record<string, number>>;
  flex_lanes: string[];
}

export interface MetaDuoRow {
  hero_a: string;
  hero_b: string;
  lane_pair: string;
  games: number;
  wins: number;
  win_rate_pct: number;
  lift_pct: number;
  mechanism: string;
}

export interface MetaCounterRow {
  counter_hero: string;
  target_hero: string;
  games: number;
  wins: number;
  win_rate_pct: number;
  lift_pct: number;
  same_lane_games: number;
  same_lane_wr_pct: number | null;
  mechanism: string;
}

export interface MetaExplorerResponse {
  league: MetaLeagueCode;
  total_games: number;
  lane_sample_games?: number;
  years: [number, number];
  available_leagues: MetaLeagueCode[];
  heroes: MetaHeroRow[];
  flex_picks: MetaHeroRow[];
  duos: MetaDuoRow[];
  counters: MetaCounterRow[];
}

const cache = new Map<MetaLeagueCode, MetaExplorerResponse>();

export function getCachedMetaExplorer(league: MetaLeagueCode): MetaExplorerResponse | null {
  return cache.get(league) ?? null;
}

export async function fetchMetaExplorer(
  league: MetaLeagueCode,
  signal?: AbortSignal,
): Promise<MetaExplorerResponse> {
  const cached = cache.get(league);
  if (cached) return cached;
  const query = league === "ALL" ? "" : `?league=${encodeURIComponent(league)}`;
  const data = await getJson<MetaExplorerResponse>(`/meta/explorer${query}`, signal);
  cache.set(league, data);
  return data;
}
