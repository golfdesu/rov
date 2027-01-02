import { afterEach, expect, test, vi } from "vitest";
import type { Hero, RecordedDraftGame } from "../types/draft";
import { computeScrimAdvancedStats } from "../utils/scrimAdvancedStats";
import { computeScrimAnalytics } from "../utils/scrimStats";
import { loadGameLanes, withGameLanes } from "./gameLanes";

const game = (id: string, bluePicks: string[], pickLanes: RecordedDraftGame["pickLanes"] = {}): RecordedDraftGame => ({
  id, gameNumber: 1, timestamp: "", blueTeamName: "A", redTeamName: "B", blueSideTeam: "A", blueBans: [], redBans: [],
  bluePicks, redPicks: ["Nakroth"], pickLanes, blueWinRate: 50, winner: "A",
});
const reply = (lanes: object[]) => vi.fn<typeof fetch>(async () => Response.json({ lanes }));

afterEach(() => vi.unstubAllGlobals());

test("loaded lanes reach both lane reports, and lanes set by hand win", async () => {
  const games = [game("1", ["Taara", "Murad"]), game("2", ["Taara", "Murad"], { Murad: "Jungle" })];
  const fetchMock = reply([
    { Taara: "DS_Lane", Murad: "Jungle", Nakroth: "Jungle" },
    { Taara: "DS_Lane", Murad: "Mid", Nakroth: "Jungle" },
  ]);
  vi.stubGlobal("fetch", fetchMock);
  const before = computeScrimAnalytics(games, "A", "ALL");
  expect(await loadGameLanes(games, new AbortController().signal)).toBe(true);
  const laned = withGameLanes(games);
  expect(laned[1]!.pickLanes).toEqual({ Taara: "DS_Lane", Murad: "Jungle", Nakroth: "Jungle" });
  expect(games[0]!.pickLanes).toEqual({});

  const after = computeScrimAnalytics(laned, "A", "ALL");
  expect([after.wins, after.losses, after.allyList.length]).toEqual([before.wins, before.losses, before.allyList.length]);
  const heroMap = new Map([["Murad", { name: "Murad", main_pro_lane: "DS_Lane" } as Hero]]);
  const jungle = computeScrimAdvancedStats(laned, heroMap, "A", "ALL").positionalPools.find((pool) => pool.lane === "Jungle");
  expect(jungle?.topHeroes.map((hero) => [hero.hero, hero.games])).toEqual([["Murad", 2]]);

  expect(await loadGameLanes(games, new AbortController().signal)).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("games stay unchanged when the lanes cannot load", async () => {
  const games = [game("3", ["Florentino"])];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => new Response("{}", { status: 500 })));
  await expect(loadGameLanes(games, new AbortController().signal)).rejects.toThrow();
  expect(withGameLanes(games)[0]).toBe(games[0]);
});

test("lanes saved with a game are used as they are, without asking the server", async () => {
  const fetchMock = reply([]);
  vi.stubGlobal("fetch", fetchMock);
  const saved = {
    ...game("4", ["Taara", "Murad"], { Taara: "Roam" }),
    shownLanes: { Taara: "DS_Lane", Murad: "Jungle", Nakroth: "Mid" } as const,
  };
  expect(await loadGameLanes([saved], new AbortController().signal)).toBe(false);
  expect(withGameLanes([saved])[0]!.pickLanes).toEqual({ Taara: "Roam", Murad: "Jungle", Nakroth: "Mid" });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("missing response slots are not cached as empty objects and retry on the next call", async () => {
  const games = [game("short-1", ["Tulen"]), game("short-2", ["Krixi"])];
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ lanes: [{ Tulen: "Mid", Nakroth: "Jungle" }] }))
    .mockResolvedValueOnce(Response.json({ lanes: [{ Krixi: "Mid", Nakroth: "Jungle" }] }));
  vi.stubGlobal("fetch", fetchMock);

  expect(await loadGameLanes(games, new AbortController().signal)).toBe(true);
  expect(withGameLanes(games)[0]!.pickLanes).toEqual({ Tulen: "Mid", Nakroth: "Jungle" });
  expect(withGameLanes(games)[1]!.pickLanes).toEqual({});

  // Second call only retries the missing second game.
  expect(await loadGameLanes(games, new AbortController().signal)).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(withGameLanes(games)[1]!.pickLanes).toEqual({ Krixi: "Mid", Nakroth: "Jungle" });
});
