import { expect, test } from "vitest";
import { formatPickLaneLabel } from "./draftLanes";
import type { LaneKey } from "../types/draft";
import {
  buildPredictPayload,
  DEFAULT_WIN_RATE,
  type DraftMachineState,
  draftReducer,
  EMPTY_GLOBAL_BANS,
  INITIAL_DRAFT_STATE,
  laneBoardKey,
  selectRecommendationsForLane,
} from "./draft";
import { initMachineState, normalizeSessionPayload } from "./draftSession";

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
    buildPredictPayload(18, lastRedPick, EMPTY_GLOBAL_BANS, 50, "GLOBAL", [], {}, { ...pools, poolMode });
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

test("the win bar starts even and then follows the board one action at a time", () => {
  const predicted = (state: DraftMachineState, blueWinRate: number) =>
    draftReducer(state, { type: "predicted", stepIndex: state.stepIndex, prediction: state.prediction, blueWinRate });
  const empty = predicted(INITIAL_DRAFT_STATE, 47.0);
  expect(empty.blueWinRate).toBe(DEFAULT_WIN_RATE);
  expect(empty.winHistory).toEqual([DEFAULT_WIN_RATE]);

  const afterBan = predicted(draftReducer(empty, { type: "lock", hero: "Murad" }), 51.3);
  expect(afterBan.blueWinRate).toBe(51.3);
  const afterSecondBan = predicted(draftReducer(afterBan, { type: "lock", hero: "Toro" }), 49.8);
  expect(afterSecondBan.winHistory).toEqual([DEFAULT_WIN_RATE, 51.3, 49.8]);

  const undoOnce = draftReducer(afterSecondBan, { type: "undo" });
  expect(undoOnce.blueWinRate).toBe(51.3);
  expect(draftReducer(undoOnce, { type: "undo" }).blueWinRate).toBe(DEFAULT_WIN_RATE);
  expect(draftReducer(afterSecondBan, { type: "reset" }).blueWinRate).toBe(DEFAULT_WIN_RATE);
});

test("a saved empty board opens at 50/50 even if it stored an older first guess", () => {
  const { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes, history } = INITIAL_DRAFT_STATE;
  const payload = { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes, history, blueWinRate: 47.0, winHistory: [47.0] };
  const opened = draftReducer(INITIAL_DRAFT_STATE, { type: "hydrate", payload });
  expect(opened.blueWinRate).toBe(DEFAULT_WIN_RATE);
  expect(opened.winHistory).toEqual([DEFAULT_WIN_RATE]);
  const restored = initMachineState(normalizeSessionPayload({ blueWinRate: 47.0, winHistory: [47.0] }));
  expect(restored.stepIndex).toBe(0);
  expect(restored.blueWinRate).toBe(DEFAULT_WIN_RATE);
  expect(restored.winHistory).toEqual([DEFAULT_WIN_RATE]);
});

test("swapping sides on a finished board mirrors the whole win history", () => {
  const finished: DraftMachineState = {
    ...lastRedPick,
    stepIndex: 18,
    redPicks: [...lastRedPick.redPicks, "Murad"],
    blueBans: ["Toro", "Zata", "Aya", "Krixi"],
    redBans: ["Lauriel", "Nakroth", "Valhein", "Veres"],
    blueWinRate: 58.4,
    winHistory: [50, 52.3, 47.1],
  };
  const swapped = draftReducer(finished, { type: "swap_board_sides" });
  expect(swapped.blueWinRate).toBe(41.6);
  expect(swapped.winHistory).toEqual([50, 47.7, 52.9]);
});

test("formatPickLaneLabel shows flex lanes only when unlocked and falls back cleanly", () => {
  expect(formatPickLaneLabel("Jungle", ["Jungle", "DS_Lane"])).toBe("JGL / DSL");
  expect(formatPickLaneLabel("Jungle", ["Jungle", "DS_Lane"], undefined, true)).toBe("JGL/DSL");
  expect(formatPickLaneLabel("Jungle", ["Jungle", "DS_Lane"], "Jungle")).toBe("JGL*");
  expect(formatPickLaneLabel("DS_Lane", ["DS_Lane"])).toBe("DSL");
  expect(formatPickLaneLabel("DS_Lane")).toBe("DSL");
});

test("predicted action stores autoFlexLanes alongside autoLanes", () => {
  const predicted = draftReducer(lastRedPick, {
    type: "predicted",
    stepIndex: 17,
    prediction: lastRedPick.prediction,
    blueWinRate: null,
    autoLanes: { Zanis: "Jungle" },
    autoFlexLanes: { Zanis: ["Jungle", "DS_Lane"] },
    autoLanesBoard: "board-17",
  });
  expect(predicted.autoFlexLanes).toEqual({ Zanis: ["Jungle", "DS_Lane"] });
});

test("selectRecommendationsForLane returns top 10 per lane using the same logic as AiPanel", () => {
  const recs = Array.from({ length: 14 }, (_, i) => ({
    hero_name: i < 2 ? `JglHero${i + 1}` : `MidHero${i - 1}`,
    rank: i + 1,
    probability_pct: 40 - i,
    predicted_win_rate_pct: 55 - i * 0.5,
    primary_lane: i < 2 ? "Jungle" : "Mid",
    primary_role: i < 2 ? "Assassin" : "Mage",
    synergy_edge_pct: 0,
    counter_edge_pct: 0,
    capabilities: [] as string[],
    flex_lanes: i === 0 ? ["Mid"] : [],
  }));
  const heroMap = new Map(recs.map((r) => [r.hero_name, { lane: r.primary_lane }]));

  const allTop10 = selectRecommendationsForLane({
    recommendations: recs,
    selectedLane: "ALL",
    isBan: false,
    missingAllyLanes: [],
    heroMap,
    limit: 10,
  });
  expect(allTop10).toHaveLength(10);
  expect(allTop10[0].rec.hero_name).toBe("JglHero1");
  expect(allTop10[9].rec.rank).toBe(10);

  // Filtering Mid picks up flex Mid hero (JglHero1) plus the next 9 Mid heroes -> 10 ranked #1..#10.
  const midTop10 = selectRecommendationsForLane({
    recommendations: recs,
    selectedLane: "Mid",
    isBan: false,
    missingAllyLanes: ["Mid"],
    heroMap,
    limit: 10,
  });
  expect(midTop10).toHaveLength(10);
  expect(midTop10[0].rec.hero_name).toBe("JglHero1");
  expect(midTop10[0].lane).toBe("Mid");
  expect(midTop10[1].rec.hero_name).toBe("MidHero1");
  expect(midTop10[9].rec.hero_name).toBe("MidHero9");
  expect(midTop10.map((x) => x.rec.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});
