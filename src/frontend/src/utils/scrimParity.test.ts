/// <reference types="node" />

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Hero, RecordedDraftGame } from "../types/draft";
import { computeScrimAdvancedStats } from "./scrimAdvancedStats";
import { computeAllTeamsAnalytics, computeScrimAnalytics } from "./scrimStats";

const fixtures = new URL("../../../../tests/fixtures/", import.meta.url);
const fixture: { roles: Record<string, Hero["role"]>; games: RecordedDraftGame[] } = JSON.parse(
  readFileSync(new URL("scrim_parity_games.json", fixtures), "utf8"),
);
const heroMap = new Map(
  Object.entries(fixture.roles).map(([name, role]) => [name, { name, role } as Hero]),
);

test("the shared scrim metrics match the fixture consumed by Python", async () => {
  // Skip client-only draft edge and normal probabilities (JS approximation vs Python erfc).
  const { games } = fixture;
  const all = computeAllTeamsAnalytics(games);
  const results = {
    allTeams: {
      total: all.total,
      seriesCount: all.seriesCount,
      decided: all.decided,
      blueWins: all.blueWins,
      redWins: all.redWins,
      blueCi: all.blueCi,
      effectiveHeroPool: all.effectiveHeroPool,
      byGameNum: Object.fromEntries(all.byGameNum),
      teamRows: all.teamRows,
    },
    teamScopes: Object.fromEntries(["ALL", "Owls", "Unknown"].map((opponent) => {
      const stats = computeScrimAnalytics(games, "Falcons", opponent);
      return [opponent, {
        total: stats.total,
        seriesCount: stats.seriesCount,
        wins: stats.wins,
        losses: stats.losses,
        overallCi: stats.overallCi,
        blueDecided: stats.blueDecided,
        redDecided: stats.redDecided,
        teamPrior: stats.teamPrior,
        uniqueHeroCount: stats.uniqueHeroCount,
        effectiveHeroPool: stats.effectiveHeroPool,
        poolEvennessPct: stats.poolEvennessPct,
        byGameNum: Object.fromEntries(stats.byGameNum),
        fatigueSlopePctPerGame: stats.fatigueSlopePctPerGame,
        ewmaCurrentPct: stats.ewmaCurrentPct,
        seriesWinProb: stats.seriesWinProb,
        bansByUs: stats.bansByUs,
      }];
    })),
    advancedScopes: Object.fromEntries(["", "Falcons"].map((team) => {
      const stats = computeScrimAdvancedStats(games, heroMap, team, "ALL");
      return [team || "allTeams", {
        totalPerspectives: stats.totalPerspectives,
        positionalPools: stats.positionalPools.map(({ topHeroes: _topHeroes, ...pool }) => pool),
        draftSlots: stats.draftSlots.map(({ topHeroes: _topHeroes, ...slot }) => slot),
        compSummary: {
          uniqueOpeningCount: stats.compSummary.uniqueOpeningCount,
          openingDiversityPct: stats.compSummary.openingDiversityPct,
          openingEntropyLabel: stats.compSummary.openingEntropyLabel,
          archetypeStats: stats.compSummary.archetypeStats,
        },
      }];
    })),
  };

  // Keep CI in snapshot-check mode. Use npm run gen:scrim-parity to intentionally refresh.
  await expect(JSON.stringify(results, null, 2)).toMatchFileSnapshot(
    "../../../../tests/fixtures/scrim_parity_expected.json",
  );
});
