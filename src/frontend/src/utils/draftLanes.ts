import type { Hero, HeroRecommendation, LaneKey } from "../types/draft";

/** Strips commas and Thai suffixes from backend lane labels, e.g. "DS_Lane, Roam" -> "DS_Lane". */
export function laneKey(lane?: string): string {
  if (!lane) return "";
  const first = lane.replace(/,/g, " ").trim().split(/\s+/)[0] || "";
  return first === "Unpicked" ? "" : first;
}

/** Extracts all playable lanes for a hero, handling flex lanes, e.g. "DS_Lane, Roam" -> ["DS_Lane", "Roam"]. */
export function heroLanes(lane?: string): string[] {
  if (!lane) return [];
  return lane
    .split(/,\s*/)
    .map(laneKey)
    .filter((l): l is string => Boolean(l && l !== "Unpicked"));
}

/** The lane a hero usually plays, or "" when unknown. */
export function heroMainLane(hero?: Pick<Hero, "main_pro_lane" | "lane">): string {
  return laneKey(hero?.main_pro_lane && hero.main_pro_lane !== "Unpicked" ? hero.main_pro_lane : hero?.lane);
}

export const LANE_SHORT: Record<string, { en: string; th: string }> = {
  DS_Lane: { en: "DSL", th: "ออฟเลน" },
  Jungle: { en: "JGL", th: "ป่า" },
  Mid: { en: "MID", th: "เลนกลาง" },
  Dragon_Lane: { en: "ADL", th: "เลนแครี่" },
  Roam: { en: "SUP", th: "โรมมิ่ง" },
};

/** Short lane label for a board pick slot, showing `L1 / L2` (or `L1/L2` when compact) for unlocked flex picks. */
export function formatPickLaneLabel(
  effectiveLane: string,
  flexLanes?: readonly LaneKey[],
  manualLane?: LaneKey,
  compact = false,
): string {
  if (!manualLane && flexLanes && flexLanes.length >= 2) {
    return flexLanes
      .slice(0, 2)
      .map((l) => LANE_SHORT[l]?.en ?? l)
      .join(compact ? "/" : " / ");
  }
  return `${LANE_SHORT[effectiveLane]?.en ?? effectiveLane}${manualLane ? "*" : ""}`;
}

export const LANE_CYCLE: readonly LaneKey[] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];

/** Lane keys the acting team still needs, e.g. ["Dragon_Lane", "Roam"]. */
export function missingLaneKeys(missingAllyLanes: string[]): Set<string> {
  return new Set(missingAllyLanes.map(laneKey));
}

export function buildPoolHeroLaneMap(
  lanes?: Partial<Record<LaneKey, readonly string[]>>,
): Map<string, Set<LaneKey>> {
  const map = new Map<string, Set<LaneKey>>();
  if (!lanes) return map;
  for (const lane of LANE_CYCLE) {
    for (const hero of lanes[lane] ?? []) {
      let set = map.get(hero);
      if (!set) {
        set = new Set<LaneKey>();
        map.set(hero, set);
      }
      set.add(lane);
    }
  }
  return map;
}

/**
 * Lane a recommendation fills, shown on its card. The server keeps a pick in this lane with the same rule
 * (`assign_pick_lanes` in `server/rov-core/src/predictor/lanes.rs`).
 */
export function matchingHeroLane(
  heroName: string,
  primaryLane: string | undefined,
  targetLanes: ReadonlySet<string>,
  allyPoolHeroLanes?: Map<string, Set<LaneKey>>,
  flexLanes?: readonly string[],
): string | undefined {
  const poolLanes = allyPoolHeroLanes?.get(heroName);
  if (poolLanes && poolLanes.size > 0) {
    for (const lane of poolLanes) {
      if (targetLanes.has(lane)) return lane;
    }
    return undefined;
  }
  return heroLanes(primaryLane).find((lane) => targetLanes.has(lane))
    ?? flexLanes?.map(laneKey).find((lane) => targetLanes.has(lane));
}

export function heroFitsLaneSet(
  heroName: string,
  primaryLane: string | undefined,
  targetLanes: ReadonlySet<string>,
  allyPoolHeroLanes?: Map<string, Set<LaneKey>>,
  flexLanes?: readonly string[],
): boolean {
  return targetLanes.size === 0 || targetLanes.size >= 5
    || matchingHeroLane(heroName, primaryLane, targetLanes, allyPoolHeroLanes, flexLanes) !== undefined;
}

/**
 * Moves heroes who cover a missing ally lane ahead of the rest,
 * keeping the model's order inside each group. No-op when every lane is still open (start of draft).
 */
export function prioritizeMissingLanes(
  recs: HeroRecommendation[],
  missingAllyLanes: string[],
  allyPoolHeroLanes?: Map<string, Set<LaneKey>>,
): HeroRecommendation[] {
  const missing = missingLaneKeys(missingAllyLanes);
  if (missing.size === 0 || missing.size >= 5) return recs;
  const fits: HeroRecommendation[] = [];
  const rest: HeroRecommendation[] = [];
  for (const rec of recs) {
    const target = heroFitsLaneSet(rec.hero_name, rec.primary_lane, missing, allyPoolHeroLanes, rec.flex_lanes)
      ? fits : rest;
    target.push(rec);
  }
  return [...fits, ...rest].map((r, i) => ({ ...r, rank: i + 1 }));
}
