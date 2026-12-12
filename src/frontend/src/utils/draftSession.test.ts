import { expect, test } from "vitest";
import { parseImportedDraftGames } from "./draftImport";
import { mergeGuestIntoAccountSession, normalizeSessionPayload } from "./draftSession";

const importedGame = {
  id: "game-1",
  blueTeamName: "Blue",
  redTeamName: "Red",
  bluePicks: ["Arthur"],
  redPicks: ["Toro"],
  blueBans: [],
  redBans: [],
  pickLanes: { Arthur: "DS_Lane", Alice: "Roam" },
};

test("draft imports preserve canonical picks and discard unmatched lane assignments", () => {
  expect(parseImportedDraftGames({ seriesGames: [importedGame] })).toMatchObject({
    ok: true,
    games: [{ id: "game-1", bluePicks: ["Mortos"], pickLanes: { Mortos: "DS_Lane" } }],
  });
  expect(parseImportedDraftGames([{ ...importedGame, redBans: ["Mortos"] }])).toEqual({
    ok: false, error: "duplicate_hero",
  });
});

test("guest migration uses the guest board and keeps account history at capacity", () => {
  const result = parseImportedDraftGames([importedGame]);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  const accountGame = result.games[0]!;
  const account = normalizeSessionPayload({ bluePicks: ["Alice"], seriesGames: [accountGame] });
  const merged = mergeGuestIntoAccountSession({
    bluePicks: ["Arthur", "Mortos"],
    seriesGames: [{ ...accountGame, id: "guest-game" }],
  }, account, 1);

  expect(merged.bluePicks).toEqual(["Mortos"]);
  expect(merged.seriesGames.map((game) => game.id)).toEqual(["game-1"]);
  expect(merged.updatedAt).toBeGreaterThan(account.updatedAt);
});
