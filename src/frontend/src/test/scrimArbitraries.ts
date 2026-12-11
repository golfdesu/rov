import fc from "fast-check";
import type { LaneKey, RecordedDraftGame, TeamId } from "../types/draft";

export const TEAMS = ["AAA", "BBB", "CCC", "DDD"] as const;
const HEROES = Array.from({ length: 24 }, (_, i) => `Hero${String(i).padStart(2, "0")}`);
const LANES: LaneKey[] = ["DS_Lane", "Jungle", "Mid", "Dragon_Lane", "Roam"];

let counter = 0;

export function makeGame(fields: {
  blue: string;
  red: string;
  bluePicks: string[];
  redPicks: string[];
  blueBans?: string[];
  redBans?: string[];
  winner?: "blue" | "red";
  gameNumber?: number;
  blueWinRate?: number;
  dayOffset?: number;
  withLanes?: boolean;
}): RecordedDraftGame {
  counter += 1;
  const blueSideTeam: TeamId = "A";
  const pickLanes: Record<string, LaneKey> = {};
  if (fields.withLanes !== false) {
    fields.bluePicks.forEach((hero, i) => (pickLanes[hero] = LANES[i % 5]));
    fields.redPicks.forEach((hero, i) => (pickLanes[hero] = LANES[i % 5]));
  }
  return {
    id: `g${counter}`,
    gameNumber: fields.gameNumber ?? 1,
    timestamp: new Date(Date.UTC(2026, 10, 1 + (fields.dayOffset ?? counter % 28))).toISOString(),
    seriesName: `${fields.blue} vs ${fields.red}`,
    blueTeamName: fields.blue,
    redTeamName: fields.red,
    blueSideTeam,
    blueBans: fields.blueBans ?? [],
    redBans: fields.redBans ?? [],
    bluePicks: fields.bluePicks,
    redPicks: fields.redPicks,
    pickLanes,
    blueWinRate: fields.blueWinRate ?? 50,
    winner: fields.winner === undefined ? undefined : fields.winner === "blue" ? "A" : "B",
  };
}

/** A recorded game between two different teams with 10 distinct picks and up to 8 distinct bans. */
export const gameArb: fc.Arbitrary<RecordedDraftGame> = fc
  .record({
    teams: fc.uniqueArray(fc.constantFrom(...TEAMS), { minLength: 2, maxLength: 2 }),
    heroes: fc.shuffledSubarray(HEROES, { minLength: 18, maxLength: 18 }),
    winner: fc.constantFrom<"blue" | "red" | undefined>("blue", "red", undefined),
    gameNumber: fc.integer({ min: 1, max: 7 }),
    blueWinRate: fc.integer({ min: 0, max: 100 }),
    dayOffset: fc.integer({ min: 0, max: 27 }),
    withLanes: fc.boolean(),
  })
  .map(({ teams, heroes, ...rest }) =>
    makeGame({
      blue: teams[0],
      red: teams[1],
      bluePicks: heroes.slice(0, 5),
      redPicks: heroes.slice(5, 10),
      blueBans: heroes.slice(10, 14),
      redBans: heroes.slice(14, 18),
      ...rest,
    }),
  );

export const gamesArb = fc.array(gameArb, { minLength: 0, maxLength: 60 });
