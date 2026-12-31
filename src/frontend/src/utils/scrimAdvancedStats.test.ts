import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { gamesArb, TEAMS } from "../test/scrimArbitraries";
import { computeScrimAdvancedStats } from "./scrimAdvancedStats";
import { resolveComparisonTournaments } from "./scrimPeriodDiff";

describe("resolveComparisonTournaments", () => {
  it("falls back to valid tournaments when stored ids are stale or removed", () => {
    const tournaments = [
      { id: "t-latest", name: "RPL Winter" },
      { id: "t-older", name: "APL Summer" },
    ];
    expect(resolveComparisonTournaments("deleted-a", "deleted-b", tournaments)).toEqual({
      idA: "t-older",
      idB: "t-latest",
    });
    expect(resolveComparisonTournaments("t-latest", "deleted-b", tournaments)).toEqual({
      idA: "t-latest",
      idB: "t-latest",
    });
    expect(resolveComparisonTournaments("t-older", "t-latest", tournaments)).toEqual({
      idA: "t-older",
      idB: "t-latest",
    });
  });
});

describe("computeScrimAdvancedStats lists stay complete", () => {
  it("keeps every hero per lane and per draft slot so the cards can show them all", () => {
    fc.assert(
      fc.property(gamesArb, fc.constantFrom("", ...TEAMS), (games, team) => {
        const stats = computeScrimAdvancedStats(games, new Map(), team, "ALL");
        for (const pool of stats.positionalPools) {
          expect(pool.topHeroes.length).toBe(pool.uniqueHeroes);
        }
        const slotHeroes = new Set(stats.draftSlots.flatMap((slot) => slot.topHeroes.map((h) => h.hero)));
        const picked = new Set(
          games.flatMap((g) => {
            const blue = g.blueTeamName === team;
            const red = g.redTeamName === team;
            if (!team) return [...g.bluePicks, ...g.redPicks];
            return blue === red ? [] : blue ? g.bluePicks : g.redPicks;
          }),
        );
        expect([...slotHeroes].sort()).toEqual([...picked].sort());
      }),
      { numRuns: 120 },
    );
  });
});
