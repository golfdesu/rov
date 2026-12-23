import { describe, expect, it } from "vitest";
import { parseImportedDraftGames } from "./draftImport";

const HERO_NAMES = new Set(["Krixi", "Violet", "Toro"]);

describe("draftImport metadata round-trip", () => {
  it("preserves notes, tags and winHistory on valid import", () => {
    const payload = [
      {
        id: "g1",
        gameNumber: 1,
        timestamp: "2026-12-19T00:00:00Z",
        blueTeamName: "Blue",
        redTeamName: "Red",
        blueSideTeam: "A",
        blueBans: ["Toro"],
        redBans: [],
        bluePicks: ["Krixi"],
        redPicks: ["Violet"],
        blueWinRate: 54.2,
        winHistory: [50, 52.5, 101, -5, 54.2],
        notes: "  Good mid prio  ",
        tags: [" Scrim ", "scrim", "Bo3"],
      },
    ];
    const result = parseImportedDraftGames(payload, HERO_NAMES);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.games[0].notes).toBe("Good mid prio");
    expect(result.games[0].tags).toEqual(["Scrim", "Bo3"]);
    expect(result.games[0].winHistory).toEqual([50, 52.5, null, null, 54.2]);
  });

  it("enforces single-series global ban limits (30 per team, 20 universal)", () => {
    const manyHeroes = new Set(Array.from({ length: 35 }, (_, i) => `Hero${i}`));
    const base = {
      id: "g2",
      gameNumber: 2,
      timestamp: "2026-12-19T00:00:00Z",
      blueTeamName: "Blue",
      redTeamName: "Red",
      blueSideTeam: "A",
      blueBans: [],
      redBans: [],
      bluePicks: ["Hero0"],
      redPicks: [],
      blueWinRate: 50,
    };
    const tooManyTeam = parseImportedDraftGames(
      [{ ...base, globalBans: { teamAUsed: Array.from(manyHeroes).slice(0, 31), teamBUsed: [], universalBans: [] } }],
      manyHeroes,
    );
    expect(tooManyTeam).toEqual({ ok: false, error: "out_of_bounds" });

    const tooManyUniversal = parseImportedDraftGames(
      [{ ...base, globalBans: { teamAUsed: [], teamBUsed: [], universalBans: Array.from(manyHeroes).slice(0, 21) } }],
      manyHeroes,
    );
    expect(tooManyUniversal).toEqual({ ok: false, error: "out_of_bounds" });
  });
});
