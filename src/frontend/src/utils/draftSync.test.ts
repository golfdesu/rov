import fc from "fast-check";
import { expect, test } from "vitest";
import type { RecordedDraftGame } from "../types/draft";
import { normalizeSessionPayload } from "./draftSession";
import { fingerprintGames, isLessComplete, mergeSeriesGames } from "./draftSync";

const game = (id: string, over: Partial<RecordedDraftGame> = {}): RecordedDraftGame => ({
  id, gameNumber: 1, timestamp: "", seriesName: `S-${id}`, blueSideTeam: "A", blueTeamName: "A", redTeamName: "B",
  bluePicks: ["Florentino", "Aoi"], redPicks: ["Yena"], blueBans: [], redBans: [], ...over,
} as RecordedDraftGame);
const ids = (games: readonly RecordedDraftGame[]) => games.map(({ id }) => id).sort();

test("additions and deletions from both devices survive a merge", () => {
  const base = [game("1"), game("2"), game("3")];
  const local = [game("new-here"), game("1"), game("3")];
  const remote = [game("new-there"), game("1"), game("2")];
  expect(ids(mergeSeriesGames(fingerprintGames(base), local, remote, 100).games)).toEqual(["1", "new-here", "new-there"]);
});

test("an edit beats a delete, and the more complete of two edits wins", () => {
  const base = [game("1"), game("2"), game("3")];
  const local = [game("1", { winner: "A" }), game("3", { bluePicks: ["Aoi"] })];
  const remote = [game("2", { winner: "B" }), game("3", { bluePicks: ["Aoi", "Elsu", "Alice"] })];
  const { games } = mergeSeriesGames(fingerprintGames(base), local, remote, 100);
  expect(ids(games)).toEqual(["1", "2", "3"]);
  expect(games.find(({ id }) => id === "3")?.bluePicks).toHaveLength(3);
});

test("an empty new device never removes account games, and the limit only drops local ones", () => {
  const remote = [game("1"), game("2")];
  expect(mergeSeriesGames({}, [], remote, 7)).toEqual({ games: remote, dropped: 0 });
  const full = mergeSeriesGames({}, [game("a"), game("b")], remote, 3);
  expect(ids(full.games)).toEqual(["1", "2", "a"]);
  expect(full.dropped).toBe(1);
});

test("fields the server fills in do not look like an edit", () => {
  const sent = game("1");
  const stored = JSON.parse(JSON.stringify({ winner: null, locked: false, ...sent }));
  expect(fingerprintGames([stored])).toEqual(fingerprintGames([sent]));
});

test("a one-sided change always equals that side", () => {
  const list = fc.uniqueArray(fc.integer({ min: 1, max: 12 }), { maxLength: 8 });
  fc.assert(fc.property(list, list, (a, b) => {
    const base = a.map((n) => game(String(n)));
    const next = b.map((n) => game(String(n)));
    const marks = fingerprintGames(base);
    expect(ids(mergeSeriesGames(marks, next, base, 100).games)).toEqual(ids(next));
    expect(ids(mergeSeriesGames(marks, base, next, 100).games)).toEqual(ids(next));
  }));
});

test("a nearly empty board is less complete than the saved game", () => {
  expect(isLessComplete(game("1", { bluePicks: [], redPicks: [], blueBans: ["Aoi"] }), game("1"))).toBe(true);
  expect(isLessComplete(game("1"), game("1"))).toBe(false);
  expect(isLessComplete(game("1"), undefined)).toBe(false);
});

test("older games without shown lanes do not look edited after a reload", () => {
  const old = game("1", { pickLanes: {}, globalBans: null });
  const [reloaded] = normalizeSessionPayload({ seriesGames: [{ ...old, shownLanes: null }] }).seriesGames;
  const [before] = normalizeSessionPayload({ seriesGames: [old] }).seriesGames;
  expect(fingerprintGames([reloaded!])).toEqual(fingerprintGames([before!]));
  expect(reloaded!.shownLanes).toBeUndefined();
});
