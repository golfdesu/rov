import { expect, test } from "vitest";
import type { LaneKey } from "../types/draft";
import { buildPredictPayload, type DraftMachineState, draftReducer, EMPTY_GLOBAL_BANS, INITIAL_DRAFT_STATE, laneBoardKey } from "./draft";

const lastRedPick: DraftMachineState = {
  ...INITIAL_DRAFT_STATE,
  stepIndex: 17,
  bluePicks: ["Y'bneth", "Sinestrea", "Hayate", "Iggy", "Airi"],
  redPicks: ["Baldum", "Edras", "Annette", "Taara"],
  pickLanes: { Edras: "Dragon_Lane" },
  autoLanes: { Baldum: "Roam", Annette: "Mid", Taara: "DS_Lane" },
};

test("a locked pick shows its recommended lane without saving it as a manual lane", () => {
  const next = draftReducer(lastRedPick, { type: "lock", hero: "Murad", autoLane: "Jungle" });
  expect(next.autoLanes).toEqual({ ...lastRedPick.autoLanes, Murad: "Jungle" });
  expect(next.pickLanes).toEqual({ Edras: "Dragon_Lane" });
});

test("a pick made under a lane filter is set to that lane, unless a teammate was set to it by hand", () => {
  const lock = (pickLane: LaneKey) => draftReducer(lastRedPick, { type: "lock", hero: "Murad", autoLane: "Jungle", pickLane });
  expect(lock("DS_Lane").pickLanes).toEqual({ Edras: "Dragon_Lane", Murad: "DS_Lane" });
  expect(lock("Dragon_Lane").pickLanes).toEqual({ Edras: "Dragon_Lane" });
});

test("opening another draft drops the old lanes; a failed prediction keeps them", () => {
  const { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes, history, blueWinRate, winHistory } = lastRedPick;
  const payload = { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes, history, blueWinRate, winHistory };
  expect(draftReducer(lastRedPick, { type: "hydrate", payload }).autoLanes).toBe(lastRedPick.autoLanes);
  expect(draftReducer(lastRedPick, { type: "hydrate", payload: { ...payload, redPicks: ["Murad"] } }).autoLanes).toEqual({});
  const failed = { type: "predicted", stepIndex: 17, prediction: lastRedPick.prediction, blueWinRate: null } as const;
  expect(draftReducer(lastRedPick, failed).autoLanes).toBe(lastRedPick.autoLanes);
});

test("a finished board sends the pools only for lanes, and nothing when pools are off", () => {
  const pools = { allyPool: ["Murad"], enemyPool: [], allyPoolLanes: { Jungle: ["Murad"] as string[] } };
  const payload = (poolMode: "low" | "off") =>
    buildPredictPayload(18, lastRedPick, EMPTY_GLOBAL_BANS, false, 50, "GLOBAL", [], {}, { ...pools, poolMode });
  expect(payload("low")).toMatchObject({ pool_mode: "off", ally_pool_lanes: { Jungle: ["Murad"] }, enemy_pool_lanes: {} });
  expect(payload("off")).not.toHaveProperty("ally_pool_lanes");
});

test("lanes count as final only for the board the server answered for", () => {
  const predicted = draftReducer(lastRedPick, {
    type: "predicted", stepIndex: 17, prediction: lastRedPick.prediction, blueWinRate: null,
    autoLanes: { Taara: "DS_Lane" }, autoLanesBoard: "board-17",
  });
  expect(predicted.autoLanesBoard).toBe("board-17");
  expect(draftReducer(predicted, { type: "lock", hero: "Murad", autoLane: "Jungle" }).autoLanesBoard).toBe("board-17");
});

test("an opened game keeps its saved lanes until a pick or a manual lane changes", () => {
  const { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes, history, blueWinRate, winHistory } = lastRedPick;
  const payload = { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes, history, blueWinRate, winHistory };
  const lanes = { Taara: "Jungle" } as const;
  const opened = draftReducer(INITIAL_DRAFT_STATE, { type: "hydrate", payload: { ...payload, shownLanes: lanes } });
  expect(opened.loadedLanes).toEqual({ board: laneBoardKey(payload), lanes });
  expect(laneBoardKey({ ...payload, pickLanes: {} })).not.toBe(opened.loadedLanes!.board);
  expect(laneBoardKey({ ...payload, redPicks: [...redPicks, "Murad"] })).not.toBe(opened.loadedLanes!.board);
  expect(draftReducer(opened, { type: "hydrate", payload }).loadedLanes).toBeNull();
});
