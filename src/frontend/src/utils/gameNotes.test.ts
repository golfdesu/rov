import { describe, expect, it } from "vitest";
import type { RecordedDraftGame } from "../types/draft";
import {
  collectUniqueTags,
  gameMatchesTagAndNote,
  MAX_GAME_NOTE_LENGTH,
  MAX_GAME_TAG_LENGTH,
  MAX_GAME_TAGS,
  normalizeGameNote,
  normalizeGameTags,
} from "./gameNotes";

function makeGame(overrides: Partial<RecordedDraftGame> = {}): RecordedDraftGame {
  return {
    id: "g1",
    gameNumber: 1,
    timestamp: "2026-12-19T00:00:00Z",
    blueTeamName: "Blue",
    redTeamName: "Red",
    blueSideTeam: "A",
    blueBans: [],
    redBans: [],
    bluePicks: [],
    redPicks: [],
    blueWinRate: 50,
    ...overrides,
  };
}

describe("gameNotes utils", () => {
  it("normalizes notes with trim and max length", () => {
    expect(normalizeGameNote("   ")).toBeNull();
    expect(normalizeGameNote(null)).toBeNull();
    expect(normalizeGameNote("  Lost early dragon  ")).toBe("Lost early dragon");
    expect(normalizeGameNote("x".repeat(MAX_GAME_NOTE_LENGTH + 20))?.length).toBe(MAX_GAME_NOTE_LENGTH);
    const withEmoji = "a".repeat(MAX_GAME_NOTE_LENGTH - 1) + "🔥z";
    const sliced = normalizeGameNote(withEmoji)!;
    expect(Array.from(sliced).length).toBe(MAX_GAME_NOTE_LENGTH);
    expect(sliced.endsWith("🔥")).toBe(true);
  });

  it("dedupes tags case-insensitively and enforces limits", () => {
    expect(normalizeGameTags([" Scrim ", "scrim", "", "Tournament", "SCRIM"])).toEqual([
      "Scrim",
      "Tournament",
    ]);
    const longTag = "a".repeat(MAX_GAME_TAG_LENGTH + 10);
    expect(normalizeGameTags([longTag])[0].length).toBe(MAX_GAME_TAG_LENGTH);
    const many = Array.from({ length: 12 }, (_, i) => `t${i + 1}`);
    expect(normalizeGameTags(many)).toHaveLength(MAX_GAME_TAGS);
  });

  it("collects preset tags first followed by sorted unique custom tags", () => {
    const games = [
      makeGame({ id: "1", tags: ["Playoff", "scrim"] }),
      makeGame({ id: "2", tags: ["Bo3", "playoff"] }),
    ];
    expect(collectUniqueTags(games)).toEqual(["Scrim", "Tournament", "Tryout", "Bo3", "Playoff"]);
  });

  it("filters games by tag and note query", () => {
    const game = makeGame({ notes: "Strong mid roam combo", tags: ["Scrim", "Bo3"] });
    expect(gameMatchesTagAndNote(game, "ALL", "")).toBe(true);
    expect(gameMatchesTagAndNote(game, "scrim", "")).toBe(true);
    expect(gameMatchesTagAndNote(game, "Tournament", "")).toBe(false);
    expect(gameMatchesTagAndNote(game, "ALL", "mid roam")).toBe(true);
    expect(gameMatchesTagAndNote(game, "ALL", "bo3")).toBe(true);
    expect(gameMatchesTagAndNote(game, "ALL", "late game")).toBe(false);
  });
});
