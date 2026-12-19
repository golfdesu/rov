import { describe, expect, it } from "vitest";
import type { HeroRecommendation, RecordedDraftGame } from "../types/draft";
import {
  choosePracticeBotCandidate,
  extractPlayerComfortHeroes,
  personaToLeague,
  sanitizePracticeDifficulty,
  sanitizePracticePersona,
} from "./practicePersona";

function rec(
  rank: number,
  hero_name: string,
  overrides: Partial<HeroRecommendation> = {},
): HeroRecommendation {
  return {
    rank,
    hero_name,
    probability_pct: Math.max(5, 30 - rank * 3),
    predicted_win_rate_pct: 52,
    primary_lane: "Mid",
    primary_role: "Mage",
    synergy_edge_pct: 0,
    counter_edge_pct: 0,
    capabilities: [],
    ...overrides,
  };
}

function makeGame(blueSideTeam: "A" | "B", bluePicks: string[], redPicks: string[]): RecordedDraftGame {
  return {
    id: `${Math.random()}`,
    gameNumber: 1,
    timestamp: "",
    blueTeamName: "Blue",
    redTeamName: "Red",
    blueSideTeam,
    blueBans: [],
    redBans: [],
    bluePicks,
    redPicks,
    blueWinRate: 50,
  };
}

describe("practicePersona utils", () => {
  it("maps personas to model leagues and sanitizes saved values", () => {
    expect(personaToLeague("global")).toBe("GLOBAL");
    expect(personaToLeague("rpl")).toBe("RPL");
    expect(personaToLeague("gcs")).toBe("GCS");
    expect(personaToLeague("aog")).toBe("AOG");
    expect(personaToLeague("comfort_ban")).toBe("GLOBAL");
    expect(personaToLeague("aggressive")).toBe("GLOBAL");
    expect(sanitizePracticePersona("bogus")).toBe("global");
    expect(sanitizePracticePersona("rpl")).toBe("rpl");
    expect(sanitizePracticeDifficulty("bogus")).toBe("standard");
    expect(sanitizePracticeDifficulty("pro")).toBe("pro");
  });

  it("extracts player comfort heroes weighted by series games", () => {
    const games = [
      makeGame("A", ["Krixi", "Nakroth"], ["Toro", "Valhein"]),
      makeGame("B", ["Valhein"], ["Krixi", "Tulen"]),
    ];
    const comfort = extractPlayerComfortHeroes(games, ["Tulen"], "A");
    expect(comfort[0]).toBe("Krixi");
    expect(comfort).toContain("Tulen");
    expect(comfort).not.toContain("Toro");
  });

  it("prioritizes comfort heroes on ban for comfort_ban only (even past rank 6)", () => {
    const candidates = [rec(1, "Violet"), rec(2, "Tulen"), rec(3, "Krixi"), rec(4, "Airi"), rec(5, "Qi"), rec(6, "Toro"), rec(7, "Zephys")];
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "comfort_ban",
        difficulty: "pro",
        action: "ban",
        playerComfortHeroes: ["Zephys"],
      })?.hero_name,
    ).toBe("Zephys");
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "comfort_ban",
        difficulty: "pro",
        action: "pick",
        playerComfortHeroes: ["Krixi"],
      })?.hero_name,
    ).toBe("Violet");
  });

  it("re-ranks aggressive persona by synergy/counter edge and trigger bonus", () => {
    const candidates = [
      rec(1, "SafePick", { synergy_edge_pct: 0.5, counter_edge_pct: 0.2 }),
      rec(2, "ComboPick", { synergy_edge_pct: 2.5, counter_edge_pct: 1.8, trigger_reason: "combo" }),
      rec(3, "MidPick", { synergy_edge_pct: 1.0, counter_edge_pct: 1.0 }),
    ];
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "aggressive",
        difficulty: "pro",
        action: "pick",
      })?.hero_name,
    ).toBe("ComboPick");
  });

  it("applies difficulty roll distributions accurately", () => {
    const candidates = [rec(1, "H1"), rec(2, "H2"), rec(3, "H3"), rec(4, "H4"), rec(5, "H5")];
    expect(choosePracticeBotCandidate(candidates, { persona: "global", difficulty: "pro", action: "pick", roll: 0.99 })?.hero_name).toBe("H1");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", difficulty: "standard", action: "pick", roll: 0.5 })?.hero_name).toBe("H1");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", difficulty: "standard", action: "pick", roll: 0.75 })?.hero_name).toBe("H2");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", difficulty: "standard", action: "pick", roll: 0.95 })?.hero_name).toBe("H3");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", difficulty: "casual", action: "pick", roll: 0.95 })?.hero_name).toBe("H5");
  });
});
