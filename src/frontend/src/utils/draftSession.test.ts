import { afterEach, expect, test, vi } from "vitest";
import { commitGuestDraftMigration, DRAFT_STORAGE_PREFIX, readLocalUserDraft, readPendingGuestDraft } from "./appStorage";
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

afterEach(() => vi.unstubAllGlobals());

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

test("guest migration retains games that do not fit in a full account", () => {
  const result = parseImportedDraftGames([importedGame]);
  if (!result.ok) throw new Error(result.error);
  const account = normalizeSessionPayload({ seriesGames: result.games });
  const guest = normalizeSessionPayload({ seriesGames: [{ ...result.games[0]!, id: "guest-game" }] });
  const key = `${DRAFT_STORAGE_PREFIX}:guest`;
  const storage = new Map([[key, JSON.stringify(guest)]]);
  vi.stubGlobal("window", { localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  } });
  const merged = mergeGuestIntoAccountSession(guest, account, 1);
  expect(commitGuestDraftMigration("account", merged, key)).toBe(true);
  expect(readPendingGuestDraft()?.parsed.seriesGames?.map((game) => game.id)).toEqual(["guest-game"]);
  const withRoom = mergeGuestIntoAccountSession(guest, account, 2);
  expect(commitGuestDraftMigration("account", withRoom, key)).toBe(false);
  expect(readPendingGuestDraft()).toBeNull();
});

test("readLocalUserDraft preserves sync state for guest migration merges", () => {
  const userKey = `${DRAFT_STORAGE_PREFIX}:user:alice`;
  const session = {
    ...normalizeSessionPayload({ seriesGames: [], updatedAt: 42 }),
    sync: { base: 40, sent: [42], games: { "game-1": "10:abc" } },
  };
  const storage = new Map([[userKey, JSON.stringify(session)]]);
  vi.stubGlobal("window", { localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  } });
  expect(readLocalUserDraft("alice")?.sync).toEqual(session.sync);
});
