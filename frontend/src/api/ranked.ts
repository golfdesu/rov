import type { LaneKey } from "../types/draft";
import { postJson } from "./client";

export type RankedPoolMode = "off" | "boost" | "only";
export type RankedReason = "safe_first" | "comfort_pool" | "counter_enemy" | "survives_lane" | "combo_ally"
  | "comp_magic" | "comp_physical" | "comp_frontline" | "anti_threat" | "fits_position";

export interface RankedRecommendation {
  rank: number;
  hero_name: string;
  score: number;
  early_safety_pct: number;
  matchup_delta_pct: number;
  synergy_delta_pct: number;
  in_pool: boolean;
  is_flex_pick: boolean;
  reason_code: RankedReason;
  reason_heroes: string[];
}

export interface RankedPrediction {
  recommendations: RankedRecommendation[];
  open_enemy_lanes: LaneKey[];
  needs_magic_damage: boolean;
  needs_frontline: boolean;
}

export function predictRanked(payload: {
  position: LaneKey;
  enemy_picks: readonly string[];
  enemy_pick_lanes: Readonly<Record<string, LaneKey>>;
  ally_picks: readonly string[];
  excluded_heroes: readonly string[];
  pool_heroes: readonly string[];
  pool_mode: RankedPoolMode;
}, signal: AbortSignal) {
  return postJson<RankedPrediction>("/predict/ranked", payload, signal);
}
