import { getJson } from "./client";
import type { components } from "./generated";

export type HeroCounters = components["schemas"]["HeroCountersResponse"];
export type HeroPairing = components["schemas"]["HeroPairingSchema"];
export type HeroItemTip = components["schemas"]["HeroItemTipSchema"];
export type DuelVerdict = components["schemas"]["HeroDuelSchema"]["verdicts"][number];

export function getHeroCounters(hero: string, signal: AbortSignal): Promise<HeroCounters> {
  return getJson<HeroCounters>(`/heroes/${encodeURIComponent(hero)}/counters`, signal);
}
