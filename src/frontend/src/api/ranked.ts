import type { LaneKey } from "../types/draft";
import { getJson, postJson, putJson } from "./client";
import type { components } from "./generated";

export type RankedPoolMode = "off" | "boost" | "only";
export type RankedStageVerdict = "advantage" | "even" | "disadvantage";
export type RankedReason = "safe_first" | "comfort_pool" | "counter_enemy" | "survives_lane" | "anti_phys_burst"
  | "anti_cc" | "combo_ally" | "comp_magic" | "comp_physical" | "comp_frontline" | "anti_threat" | "fits_position";

export type RankedCounterItem = components["schemas"]["RankedCounterItem"];

export interface RankedPowerCurve {
  lv4: RankedStageVerdict;
  lv10: RankedStageVerdict;
  lv15: RankedStageVerdict;
  focus_opponent?: string | null;
}

export interface RankedEnemyMatchup {
  opponent: string;
  lv4: RankedStageVerdict;
  lv10: RankedStageVerdict;
  lv15: RankedStageVerdict;
  same_lane?: boolean;
  counter_item?: RankedCounterItem | null;
  reasons?: string[];
}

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
  strong_against?: string[];
  lane_strong_against?: string[];
  watch_out?: string[];
  synergizes_with?: string[];
  strong_against_on_board?: boolean;
  watch_out_on_board?: boolean;
  synergizes_with_on_board?: boolean;
  power_curve?: RankedPowerCurve | null;
  counter_items?: RankedCounterItem[];
  enemy_matchups?: RankedEnemyMatchup[];
  team_power_curve?: RankedPowerCurve | null;
  has_pro_matchup_tips?: boolean;
}

export interface RankedPrediction {
  recommendations: RankedRecommendation[];
  open_enemy_lanes: LaneKey[];
  needs_magic_damage: boolean;
  needs_physical_damage?: boolean;
  needs_frontline: boolean;
}

export interface RankedPoolPayload {
  position: LaneKey;
  mode: RankedPoolMode;
  lanes: Partial<Record<LaneKey, string[]>>;
  updated_at?: number;
  /** Version this client last loaded; the server rejects older writes with 409. */
  base_updated_at?: number;
}

export function getRankedPool(signal?: AbortSignal) {
  return getJson<RankedPoolPayload>("/draft/ranked-pool", signal);
}

export function saveRankedPool(payload: RankedPoolPayload) {
  return putJson<RankedPoolPayload>("/draft/ranked-pool", payload);
}

export function predictRanked(payload: {
  position: LaneKey;
  enemy_picks: readonly string[];
  enemy_pick_lanes: Readonly<Record<string, LaneKey>>;
  ally_picks: readonly string[];
  ally_pick_lanes?: Readonly<Record<string, LaneKey>>;
  excluded_heroes: readonly string[];
  pool_heroes: readonly string[];
  pool_mode: RankedPoolMode;
  top_k?: number;
}, signal: AbortSignal) {
  return postJson<RankedPrediction>("/predict/ranked", payload, signal);
}
