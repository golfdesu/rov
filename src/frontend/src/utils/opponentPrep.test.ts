import { describe, expect, it } from "vitest";
import type { HeroPoolItem } from "../api/heroPools";
import type { ScrimAdvancedStats } from "./scrimAdvancedTypes";
import type { HeroPerf, ScrimAnalyticsSummary } from "./scrimStatsTypes";
import { buildOpponentPrepPlan, formatOpponentPrepText } from "./opponentPrep";

function makeHero(hero: string, games: number, wins: number, phase1Count: number, prior = 0.5): HeroPerf {
  const priorK = 8;
  return {
    hero,
    games,
    wins,
    losses: games - wins,
    decided: games,
    phase1Count,
    phase2Count: Math.max(games - phase1Count, 0),
    b1Count: 0,
    r5Count: 0,
    bayesianWr: (wins + priorK * prior) / (games + priorK),
    deltaVsTeamPct: 0,
    bayesianDeltaPct: 0,
    lanes: {},
    flexLaneCount: 1,
  };
}

function makeStats(allyList: HeroPerf[], bansAgainstUs: { hero: string; total: number }[], total = 6): ScrimAnalyticsSummary {
  return {
    total,
    wins: 4,
    losses: 2,
    blueWins: 2,
    blueDecided: 3,
    redWins: 2,
    redDecided: 3,
    allyList,
    bansAgainstUs: bansAgainstUs.map((b) => ({ ...b, p1: b.total, p2: 0 })),
  } as unknown as ScrimAnalyticsSummary;
}

function makeAdvanced(): ScrimAdvancedStats {
  return {
    positionalPools: [
      {
        lane: "Mid",
        totalPicks: 6,
        uniqueHeroes: 2,
        effectivePool: 1.5,
        evennessPct: 60,
        topHeroSharePct: 67,
        squeezeRisk: "high",
        topHeroes: [
          { hero: "Krixi", games: 4, wins: 3, losses: 1, decided: 4 },
          { hero: "Tulen", games: 2, wins: 1, losses: 1, decided: 2 },
        ],
      },
      {
        lane: "Roam",
        totalPicks: 6,
        uniqueHeroes: 5,
        effectivePool: 4.5,
        evennessPct: 90,
        topHeroSharePct: 25,
        squeezeRisk: "low",
        topHeroes: [],
      },
    ],
    blindCounterHeroes: [
      {
        hero: "Tulen",
        games: 2,
        wins: 1,
        losses: 1,
        decided: 2,
        p1Games: 2,
        p1Wins: 1,
        p1Decided: 2,
        p1WrPct: 50,
        p2Games: 0,
        p2Wins: 0,
        p2Decided: 0,
        p2WrPct: null,
        wrDiffP2MinusP1Pct: null,
        classification: "blind_safe",
      },
    ],
    flexSummary: {
      flexHeroes: [
        {
          hero: "Aya",
          games: 3,
          wins: 2,
          losses: 1,
          decided: 3,
          wrPct: 66.7,
          laneBreakdown: [],
        },
      ],
      withFlexGames: 3,
      withFlexWins: 2,
      withFlexDecided: 3,
      withoutFlexGames: 3,
      withoutFlexWins: 2,
      withoutFlexDecided: 3,
    },
    compSummary: {
      topOpenings: [{ a: "Krixi", b: "Nakroth", games: 3, wins: 2, losses: 1, decided: 3, wrPct: 66.7 }],
    },
  } as unknown as ScrimAdvancedStats;
}

const samplePool: HeroPoolItem = {
  id: 1,
  scope: "personal",
  team_name: "OurTeam",
  updated_at: 100,
  lanes: {
    DS_Lane: [],
    Jungle: ["Nakroth"],
    Mid: ["Krixi", "Iggy"],
    Dragon_Lane: [],
    Roam: [],
  },
};

describe("opponentPrep utils", () => {
  it("ranks top 3 must-bans and flags reasons", () => {
    const stats = makeStats(
      [
        makeHero("Krixi", 4, 4, 4),
        makeHero("Nakroth", 3, 2, 2),
        makeHero("Valhein", 2, 2, 1),
        makeHero("Tulen", 2, 1, 2),
        makeHero("Toro", 1, 0, 0),
      ],
      [{ hero: "Krixi", total: 3 }],
      6,
    );
    const plan = buildOpponentPrepPlan({
      opponentName: "BRU",
      stats,
      advanced: makeAdvanced(),
      ourPool: samplePool,
    });

    expect(plan.mustBans).toHaveLength(3);
    expect(plan.mustBans[0].hero).toBe("Krixi");
    expect(plan.mustBans[0].reasons).toEqual(
      expect.arrayContaining(["high_wr", "high_pick", "phase1_staple", "target_banned"]),
    );
    expect(plan.phase1Comfort.map((item) => item.hero)).toContain("Tulen");
    expect(plan.laneSqueeze).toHaveLength(1);
    expect(plan.laneSqueeze[0].lane).toBe("Mid");
    expect(plan.laneSqueeze[0].contestedHeroes).toEqual(["Krixi"]);
    expect(plan.flexWatch[0].hero).toBe("Aya");
  });

  it("handles empty stats cleanly and formats shareable text", () => {
    const emptyPlan = buildOpponentPrepPlan({
      opponentName: "FS",
      stats: makeStats([], [], 0),
      advanced: {
        positionalPools: [],
        blindCounterHeroes: [],
        flexSummary: { flexHeroes: [] },
        compSummary: { topOpenings: [] },
      } as unknown as ScrimAdvancedStats,
      ourPool: null,
    });
    expect(emptyPlan.mustBans).toEqual([]);
    expect(emptyPlan.phase1Comfort).toEqual([]);
    expect(emptyPlan.laneSqueeze).toEqual([]);
    expect(formatOpponentPrepText(emptyPlan, "en", "OurTeam")).toContain("Prep Plan: OurTeam vs FS (0 games)");
    expect(formatOpponentPrepText(emptyPlan, "th")).toContain("แผนรับมือ FS (0 เกม)");
  });

  it("includes permabanned (0-pick) heroes in must-bans and formats ban-only lines", () => {
    const stats = makeStats(
      [
        makeHero("Krixi", 4, 3, 2),
        makeHero("Nakroth", 3, 2, 1),
      ],
      [{ hero: "Florentino", total: 6 }],
      6,
    );
    const plan = buildOpponentPrepPlan({
      opponentName: "BRU",
      stats,
      advanced: makeAdvanced(),
      ourPool: null,
    });
    expect(plan.mustBans[0].hero).toBe("Florentino");
    expect(plan.mustBans[0].games).toBe(0);
    expect(plan.mustBans[0].reasons).toContain("target_banned");
    expect(formatOpponentPrepText(plan, "th")).toContain("ถูกแบน 6 เกม");
    expect(formatOpponentPrepText(plan, "en")).toContain("banned 6g");
  });

  it("prevents 1-0 P1 picks from outranking staples and excludes losing trap picks", () => {
    const stats = makeStats(
      [
        makeHero("Krixi", 7, 4, 4), // 57% WR staple
        makeHero("Nakroth", 5, 3, 2), // 60% WR staple
        makeHero("Valhein", 1, 1, 1), // 1-0 P1 noise
        makeHero("Toro", 4, 0, 2), // 0-4 trap pick
      ],
      [],
      10,
    );
    const plan = buildOpponentPrepPlan({
      opponentName: "BAC",
      stats,
      advanced: makeAdvanced(),
      ourPool: null,
    });
    const heroes = plan.mustBans.map((m) => m.hero);
    expect(heroes).toEqual(["Krixi", "Nakroth"]);
    expect(heroes).not.toContain("Valhein");
    expect(heroes).not.toContain("Toro");
    expect(plan.phase1Comfort.map((p) => p.hero)).not.toContain("Valhein");
    expect(plan.phase1Comfort.map((p) => p.hero)).not.toContain("Toro");
  });

  it("returns no must-bans when sample size is under 3 games", () => {
    const stats = makeStats([makeHero("Krixi", 2, 2, 2)], [], 2);
    const plan = buildOpponentPrepPlan({
      opponentName: "NEW",
      stats,
      advanced: makeAdvanced(),
      ourPool: null,
    });
    expect(plan.mustBans).toEqual([]);
  });
});
