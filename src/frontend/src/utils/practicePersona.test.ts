import { describe, expect, it } from "vitest";
import type { HeroRecommendation, RecordedDraftGame } from "../types/draft";
import {
  choosePracticeBotCandidate,
  extractPlayerComfortHeroes,
  personaToLeague,
  sanitizePracticeDifficulty,
  sanitizePracticePersona,
  sanitizePracticeStyle,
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
  it("maps leagues and sanitizes saved values", () => {
    expect(personaToLeague("global")).toBe("GLOBAL");
    expect(personaToLeague("rpl")).toBe("RPL");
    expect(personaToLeague("gcs")).toBe("GCS");
    expect(personaToLeague("aog")).toBe("AOG");
    expect(sanitizePracticePersona("bogus")).toBe("global");
    expect(sanitizePracticePersona("comfort_ban")).toBe("global");
    expect(sanitizePracticePersona("combo")).toBe("global");
    expect(sanitizePracticePersona("rpl")).toBe("rpl");
    expect(sanitizePracticeStyle("bogus")).toBe("balanced");
    expect(sanitizePracticeStyle("combo")).toBe("combo");
    expect(sanitizePracticeStyle("counter")).toBe("counter");
    expect(sanitizePracticeDifficulty("bogus")).toBe("standard");
    expect(sanitizePracticeDifficulty("pro")).toBe("pro");
    expect(sanitizePracticeDifficulty("conqueror")).toBe("conqueror");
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

  it("prioritizes comfort heroes on ban for conqueror difficulty across any league and style (even past rank 6)", () => {
    const candidates = [rec(1, "Violet"), rec(2, "Tulen"), rec(3, "Krixi"), rec(4, "Airi"), rec(5, "Qi"), rec(6, "Toro"), rec(7, "Zephys")];
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "rpl",
        style: "combo",
        difficulty: "conqueror",
        action: "ban",
        playerComfortHeroes: ["Zephys"],
      })?.hero_name,
    ).toBe("Zephys");
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "rpl",
        style: "balanced",
        difficulty: "conqueror",
        action: "pick",
        playerComfortHeroes: ["Krixi"],
      })?.hero_name,
    ).toBe("Violet");
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "rpl",
        style: "balanced",
        difficulty: "pro",
        action: "ban",
        playerComfortHeroes: ["Zephys"],
      })?.hero_name,
    ).toBe("Violet");
  });

  it("re-ranks combo style on picks only, leaving league ban order intact", () => {
    const candidates = [
      rec(1, "SafePick", { synergy_edge_pct: 0.5, counter_edge_pct: 3.0, trigger_reason: "counter" }),
      rec(2, "ComboPick", { synergy_edge_pct: 2.5, counter_edge_pct: 0.0, trigger_reason: "combo" }),
      rec(3, "MidPick", { synergy_edge_pct: 1.0, counter_edge_pct: 1.0 }),
    ];
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "rpl",
        style: "combo",
        difficulty: "pro",
        action: "pick",
      })?.hero_name,
    ).toBe("ComboPick");
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "rpl",
        style: "combo",
        difficulty: "pro",
        action: "ban",
      })?.hero_name,
    ).toBe("SafePick");
  });

  it("re-ranks counter style on picks only, leaving league ban order intact", () => {
    const candidates = [
      rec(1, "ComboPick", { synergy_edge_pct: 3.0, counter_edge_pct: 0.2, trigger_reason: "combo" }),
      rec(2, "CounterPick", { synergy_edge_pct: 0.1, counter_edge_pct: 2.4, trigger_reason: "counter" }),
      rec(3, "MidPick", { synergy_edge_pct: 1.0, counter_edge_pct: 1.0 }),
    ];
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "gcs",
        style: "counter",
        difficulty: "conqueror",
        action: "pick",
      })?.hero_name,
    ).toBe("CounterPick");
    expect(
      choosePracticeBotCandidate(candidates, {
        persona: "gcs",
        style: "counter",
        difficulty: "pro",
        action: "ban",
      })?.hero_name,
    ).toBe("ComboPick");
  });

  it("applies difficulty roll distributions accurately", () => {
    const candidates = [rec(1, "H1"), rec(2, "H2"), rec(3, "H3"), rec(4, "H4"), rec(5, "H5")];
    expect(choosePracticeBotCandidate(candidates, { persona: "global", style: "balanced", difficulty: "conqueror", action: "pick", roll: 0.99 })?.hero_name).toBe("H1");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", style: "balanced", difficulty: "pro", action: "pick", roll: 0.99 })?.hero_name).toBe("H1");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", style: "balanced", difficulty: "standard", action: "pick", roll: 0.5 })?.hero_name).toBe("H1");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", style: "balanced", difficulty: "standard", action: "pick", roll: 0.75 })?.hero_name).toBe("H2");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", style: "balanced", difficulty: "standard", action: "pick", roll: 0.95 })?.hero_name).toBe("H3");
    expect(choosePracticeBotCandidate(candidates, { persona: "global", style: "balanced", difficulty: "casual", action: "pick", roll: 0.95 })?.hero_name).toBe("H5");
  });
});
