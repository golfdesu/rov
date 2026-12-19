import { describe, expect, it } from "vitest";
import type { MetaCounterRow, MetaDuoRow, MetaHeroRow } from "../api/metaExplorer";
import { filterMetaCounters, filterMetaDuos, filterMetaHeroes } from "./metaExplorer";

const HEROES: MetaHeroRow[] = [
  { hero: "Krixi", picks: 40, bans: 20, wins: 24, pick_rate_pct: 40, ban_rate_pct: 20, presence_pct: 60, win_rate_pct: 60, lanes: { Mid: 38 }, flex_lanes: [] },
  { hero: "Nakroth", picks: 30, bans: 40, wins: 15, pick_rate_pct: 30, ban_rate_pct: 40, presence_pct: 70, win_rate_pct: 50, lanes: { Jungle: 28 }, flex_lanes: [] },
  { hero: "Aya", picks: 20, bans: 10, wins: 14, pick_rate_pct: 20, ban_rate_pct: 10, presence_pct: 30, win_rate_pct: 70, lanes: { Roam: 12, Mid: 8 }, flex_lanes: ["Mid", "Roam"] },
];

const DUOS: MetaDuoRow[] = [
  { hero_a: "Keera", hero_b: "Krizzix", lane_pair: "Jungle + Roam", games: 15, wins: 12, win_rate_pct: 80, lift_pct: 18, mechanism: "" },
  { hero_a: "Krixi", hero_b: "Toro", lane_pair: "Mid + Roam", games: 10, wins: 7, win_rate_pct: 70, lift_pct: 10, mechanism: "" },
];

const COUNTERS: MetaCounterRow[] = [
  { counter_hero: "Florentino", target_hero: "Skud", games: 7, wins: 6, win_rate_pct: 85.7, lift_pct: 21.7, same_lane_games: 7, same_lane_wr_pct: 85.7, mechanism: "" },
];

describe("metaExplorer utils", () => {
  it("filters by lane and query and sorts by chosen metric", () => {
    expect(filterMetaHeroes(HEROES, { sortBy: "presence" }).map((h) => h.hero)).toEqual(["Nakroth", "Krixi", "Aya"]);
    expect(filterMetaHeroes(HEROES, { sortBy: "win" }).map((h) => h.hero)).toEqual(["Aya", "Krixi", "Nakroth"]);
    expect(filterMetaHeroes(HEROES, { sortBy: "ban" }).map((h) => h.hero)).toEqual(["Nakroth", "Krixi", "Aya"]);
    expect(filterMetaHeroes(HEROES, { lane: "Mid" }).map((h) => h.hero)).toEqual(["Krixi", "Aya"]);
    expect(filterMetaHeroes(HEROES, { query: "nak" }).map((h) => h.hero)).toEqual(["Nakroth"]);
  });

  it("filters duos and counters by hero query", () => {
    expect(filterMetaDuos(DUOS, "keera")).toHaveLength(1);
    expect(filterMetaDuos(DUOS, "Mid")).toHaveLength(1);
    expect(filterMetaCounters(COUNTERS, "skud")).toHaveLength(1);
    expect(filterMetaCounters(COUNTERS, "violet")).toHaveLength(0);
  });
});
