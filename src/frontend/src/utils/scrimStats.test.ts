import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { gamesArb, TEAMS } from "../test/scrimArbitraries";
import { computeAllTeamsAnalytics, computeScrimAnalytics } from "./scrimStats";

const inUnit = (v: number) => v >= 0 && v <= 1;
const validCi = (ci: [number, number] | null) => ci === null || (ci[0] >= 0 && ci[0] <= ci[1] && ci[1] <= 100);

describe("computeScrimAnalytics invariants", () => {
  it("keeps win/loss/side bookkeeping consistent for any game set", () => {
    fc.assert(
      fc.property(gamesArb, fc.constantFrom(...TEAMS), (games, team) => {
        const s = computeScrimAnalytics(games, team, "ALL");
        const mine = games.filter((g) => (g.blueTeamName === team) !== (g.redTeamName === team));
        expect(s.total).toBe(mine.length);
        expect(s.wins + s.losses).toBe(s.decided);
        expect(s.decided).toBeLessThanOrEqual(s.total);
        expect(s.blueDecided + s.redDecided).toBe(s.decided);
        expect(s.blueWins + s.redWins).toBe(s.wins);
        expect([...s.byGameNum.values()].reduce((n, r) => n + r.total, 0)).toBe(s.total);
        expect([s.overallCi, s.blueCi, s.redCi].every(validCi)).toBe(true);
        expect(s.ewmaSeries.length).toBeLessThanOrEqual(Math.min(30, s.decided));
        for (const h of s.allyList) {
          expect(h.wins + h.losses).toBe(h.decided);
          expect(h.decided).toBeLessThanOrEqual(h.games);
          expect(inUnit(h.bayesianWr)).toBe(true);
        }
        expect(s.allyList.reduce((n, h) => n + h.games, 0)).toBe(s.total * 5);
      }),
      { numRuns: 150 },
    );
  });

  it("an opponent filter only keeps games against that opponent", () => {
    fc.assert(
      fc.property(gamesArb, fc.constantFrom(...TEAMS), fc.constantFrom(...TEAMS), (games, team, opp) => {
        fc.pre(team !== opp);
        const s = computeScrimAnalytics(games, team, opp);
        const vs = games.filter(
          (g) => (g.blueTeamName === team && g.redTeamName === opp) || (g.redTeamName === team && g.blueTeamName === opp),
        );
        expect(s.total).toBe(vs.length);
      }),
      { numRuns: 100 },
    );
  });
});

describe("computeAllTeamsAnalytics invariants", () => {
  it("gives every decided game exactly one winning side and team", () => {
    fc.assert(
      fc.property(gamesArb, (games) => {
        const a = computeAllTeamsAnalytics(games);
        expect(a.total).toBe(games.length);
        expect(a.blueWins + a.redWins).toBe(a.decided);
        expect(a.teamRows.reduce((n, r) => n + r.games, 0)).toBe(a.total * 2);
        expect(a.teamRows.reduce((n, r) => n + r.wins, 0)).toBe(a.decided);
        expect(a.teamRows.reduce((n, r) => n + r.losses, 0)).toBe(a.decided);
        expect([a.blueCi, a.redCi].every(validCi)).toBe(true);
        for (const h of a.heroList) {
          expect(h.contestPct).toBeGreaterThanOrEqual(0);
          expect(h.contestPct).toBeLessThanOrEqual(100);
        }
      }),
      { numRuns: 150 },
    );
  });
});
