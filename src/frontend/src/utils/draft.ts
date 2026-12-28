import {
  CANONICAL_DRAFT_STEPS,
  type DraftHistoryItem,
  type DraftStep,
  type GlobalBanState,
  type HeroRecommendation,
  type LaneKey,
  type LeagueCode,
  type RecordedDraftGame,
  type RoleType,
} from "../types/draft";
import { LANE_CYCLE } from "./draftLanes";

export const MAX_TEAM_GLOBAL_BANS = 30;
export const MAX_UNIVERSAL_GLOBAL_BANS = 20;
export const MAX_EFFECTIVE_MASKED_BANS = 40;

export const ROLE_LABELS: Record<RoleType, string> = {
  Fighter: "ไฟต์เตอร์",
  Assassin: "แอสซาซิน",
  Mage: "เมจ",
  Carry: "แครี่",
  Tank: "แทงค์",
  Support: "ซัพพอร์ต",
};

export {
  buildPoolHeroLaneMap, formatPickLaneLabel, heroFitsLaneSet, heroLanes, heroMainLane, LANE_CYCLE, LANE_SHORT, laneKey, matchingHeroLane, missingLaneKeys,
  prioritizeMissingLanes, selectRecommendationsForLane, type RankedRecommendationItem, type SelectRecommendationsOptions,
} from "./draftLanes";

export {
  createDraftGroupId, DRAFT_GROUP_ID, findDuplicateTournament, getGameSeriesBaseName, getGameSeriesGroup,
  getGameSeriesKey, getGameUnlockStatus, getMaxUnlockedGame, getRecordedTeamNames, getSeriesScore,
  getSeriesWinningHeroes, heroOriginGameMap, HISTORY_NAME_MAX_LENGTH, listTournaments, MAX_SERIES_ANCHOR_LENGTH, normalizeHistoryName,
  normalizeTournament, resolveSeriesBaseName, resolveSeriesKey, resolveSeriesName, setRecordedTeamNames,
  syncSeriesGlobalBans, TEAM_NAME_MAX_LENGTH, type GameUnlockStatus,
} from "./draftSeries";

export function localCalendarDate(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${month}-${day}`;
}

export function formatRecordedTimestamp(date: Date = new Date(), withSeconds = true): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (!withSeconds) return `${localCalendarDate(date)} ${hh}:${mm}`;
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${localCalendarDate(date)} ${hh}:${mm}:${ss}`;
}

export interface DraftState {
  bluePicks: string[];
  redPicks: string[];
  blueBans: string[];
  redBans: string[];
}

export function isSameRecordedDraft(
  saved: RecordedDraftGame | null | undefined,
  current: DraftState & Pick<RecordedDraftGame, "blueSideTeam" | "pickLanes">,
): boolean {
  if (!saved || saved.blueSideTeam !== current.blueSideTeam) return false;
  const sameHeroes = (a: string[], b: string[]) => a.length === b.length && a.every((hero, index) => hero === b[index]);
  const savedLanes = saved.pickLanes ?? {};
  const currentLanes = Object.entries(current.pickLanes ?? {});
  return (
    sameHeroes(saved.blueBans, current.blueBans) &&
    sameHeroes(saved.redBans, current.redBans) &&
    sameHeroes(saved.bluePicks, current.bluePicks) &&
    sameHeroes(saved.redPicks, current.redPicks) &&
    Object.keys(savedLanes).length === currentLanes.length &&
    currentLanes.every(([hero, lane]) => savedLanes[hero] === lane)
  );
}

export type DraftSlot = Pick<DraftStep, "side" | "action"> & { index: number };

/** The pick/ban slot being edited and which editor is open. */
export interface DraftSlotEditor {
  slot: DraftSlot;
  view: "hero" | "lane";
}

export function draftSlotKey(slot: Pick<DraftSlot, "side" | "action">): keyof DraftState {
  return `${slot.side}${slot.action === "pick" ? "Picks" : "Bans"}`;
}

export function getDraftSlotStep(slot: DraftSlot): DraftStep | undefined {
  return CANONICAL_DRAFT_STEPS.filter((step) => step.side === slot.side && step.action === slot.action)[slot.index];
}

export function getCurrentDraftStep(stepIndex: number): DraftStep | null {
  return CANONICAL_DRAFT_STEPS[stepIndex] ?? null;
}

/** Maps each draft step to the hero locked at that step (or null if not reached yet). */
export function heroesByStep(
  state: Pick<DraftState, "bluePicks" | "redPicks" | "blueBans" | "redBans">,
): (string | null)[] {
  const steps = CANONICAL_DRAFT_STEPS;
  const counters = { "blue-pick": 0, "red-pick": 0, "blue-ban": 0, "red-ban": 0 };
  const lists = {
    "blue-pick": state.bluePicks,
    "red-pick": state.redPicks,
    "blue-ban": state.blueBans,
    "red-ban": state.redBans,
  };
  return steps.map((s) => {
    const key = `${s.side}-${s.action}` as keyof typeof counters;
    return lists[key][counters[key]++] ?? null;
  });
}

function pickLaneOverridesFor(heroes: readonly string[], pickLanes: Record<string, LaneKey>): Record<string, LaneKey> {
  const out: Record<string, LaneKey> = {};
  for (const h of heroes) {
    const lane = pickLanes[h];
    if (lane) out[h] = lane;
  }
  return out;
}

export const ROLES: RoleType[] = ["Fighter", "Assassin", "Mage", "Carry", "Tank", "Support"];

/** Normalizes legacy global roles (Warrior -> Fighter, Marksman -> Carry) */
export const TIER_STYLE: Record<string, string> = {
  "S+": "text-gold border-gold/60 bg-gold/10",
  S: "text-tier-s border-tier-s/50 bg-tier-s/10",
  A: "text-blue border-blue/40 bg-blue/10",
  B: "text-muted border-line-strong bg-panel-2",
  C: "text-dim border-line bg-panel",
};

// ---------------------------------------------------------------------------
// Draft state machine (pure, used by useDraft)
// ---------------------------------------------------------------------------
type LaneBoard = Pick<DraftState, "bluePicks" | "redPicks"> & { pickLanes?: Record<string, LaneKey> };

/** Identifies what the lanes of a board depend on: the picks and the lanes set by hand. */
export function laneBoardKey({ bluePicks, redPicks, pickLanes }: LaneBoard): string {
  const withLane = (hero: string) => [hero, pickLanes?.[hero] ?? ""];
  return JSON.stringify([bluePicks.map(withLane), redPicks.map(withLane)]);
}

export function loadedLanesOf(board: LaneBoard, lanes?: Record<string, LaneKey> | null): DraftMachineState["loadedLanes"] {
  return lanes ? { board: laneBoardKey(board), lanes } : null;
}

export interface PredictionState {
  recommendations: HeroRecommendation[];
  blueNextPicks: HeroRecommendation[];
  redNextPicks: HeroRecommendation[];
  blueNextBans: HeroRecommendation[];
  redNextBans: HeroRecommendation[];
  banUnlockedHeroes: HeroRecommendation[];
  missingAllyLanes: string[];
}

export interface DraftMachineState extends DraftState {
  stepIndex: number;
  /** Lanes set by hand; saved with the draft and sent to the AI. */
  pickLanes: Record<string, LaneKey>;
  /** Lane the AI gave each other pick. Never saved: /predict returns it again for any board. */
  autoLanes: Record<string, LaneKey>;
  /** Up to 2 feasible lanes for each unlocked flex pick on an incomplete board. Never saved. */
  autoFlexLanes: Record<string, LaneKey[]>;
  /** Board the server worked out `autoLanes` for; another board means they are still provisional. */
  autoLanesBoard: string;
  /** Lanes saved with the game that was opened on the board. They apply until a pick or a manual lane changes. */
  loadedLanes: { board: string; lanes: Record<string, LaneKey> } | null;
  history: DraftHistoryItem[];
  future?: DraftHistoryItem[];
  prediction: PredictionState;
  blueWinRate: number;
  /** Blue win-rate estimate recorded at each draft step (index = step), used for trend + deltas */
  winHistory: number[];
}

export type DraftAction =
  | { type: "lock"; hero: string; expectedStepIndex?: number; autoLane?: LaneKey; pickLane?: LaneKey }
  | { type: "replace"; slot: DraftSlot; hero: string; globalBans: GlobalBanState }
  | { type: "set_pick_lane"; hero: string; lane?: LaneKey }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "reset" }
  | { type: "swap_board_sides" }
  | {
      type: "hydrate";
      payload: {
        stepIndex: number;
        bluePicks: string[];
        redPicks: string[];
        blueBans: string[];
        redBans: string[];
        pickLanes: Record<string, LaneKey>;
        history: DraftHistoryItem[];
        blueWinRate: number;
        winHistory: number[];
        shownLanes?: Record<string, LaneKey> | null;
      };
    }
  | {
      type: "predicted";
      stepIndex: number;
      prediction: PredictionState;
      blueWinRate: number | null;
      autoLanes?: Record<string, LaneKey>;
      autoFlexLanes?: Record<string, LaneKey[]>;
      autoLanesBoard?: string;
    };

export const DEFAULT_WIN_RATE = 50.0;
export const MAX_DRAFT_HISTORY = 25;

export const EMPTY_PREDICTION: PredictionState = {
  recommendations: [],
  blueNextPicks: [],
  redNextPicks: [],
  blueNextBans: [],
  redNextBans: [],
  banUnlockedHeroes: [],
  missingAllyLanes: [],
};

export const INITIAL_DRAFT_STATE: DraftMachineState = {
  stepIndex: 0,
  bluePicks: [],
  redPicks: [],
  blueBans: [],
  redBans: [],
  pickLanes: {},
  autoLanes: {},
  autoFlexLanes: {},
  autoLanesBoard: "",
  loadedLanes: null,
  history: [],
  future: [],
  prediction: EMPTY_PREDICTION,
  blueWinRate: DEFAULT_WIN_RATE,
  winHistory: [],
};

export const EMPTY_GLOBAL_BANS: GlobalBanState = {
  teamAName: "TEAM A",
  teamBName: "TEAM B",
  teamAUsed: [],
  teamBUsed: [],
  universalBans: [],
  blueSideTeam: "A",
  gameNumber: 1,
};

export function blueUsedHeroes(gb: GlobalBanState): string[] {
  if (gb.gameNumber === 7) return [];
  return gb.blueSideTeam === "A" ? gb.teamAUsed : gb.teamBUsed;
}

export function redUsedHeroes(gb: GlobalBanState): string[] {
  if (gb.gameNumber === 7) return [];
  return gb.blueSideTeam === "A" ? gb.teamBUsed : gb.teamAUsed;
}

export function blueTeamName(gb: GlobalBanState): string {
  return gb.blueSideTeam === "A" ? gb.teamAName : gb.teamBName;
}

export function redTeamName(gb: GlobalBanState): string {
  return gb.blueSideTeam === "A" ? gb.teamBName : gb.teamAName;
}

export function activeGlobalBansForStep(globalBans: GlobalBanState, stepIndex?: number): string[] {
  const bUsed = blueUsedHeroes(globalBans);
  const rUsed = redUsedHeroes(globalBans);
  if (stepIndex === undefined) {
    return [...bUsed, ...rUsed, ...globalBans.universalBans];
  }
  const step = CANONICAL_DRAFT_STEPS[stepIndex];
  if (!step) {
    return [...bUsed, ...rUsed, ...globalBans.universalBans];
  }
  const restrictedHeroes =
    step.action === "ban"
      ? (step.side === "blue" ? rUsed : bUsed)
      : (step.side === "blue" ? bUsed : rUsed);
  return [...restrictedHeroes, ...globalBans.universalBans];
}

export function unavailableSet(
  state: DraftState,
  globalBans: readonly string[] | GlobalBanState = [],
  stepIndex?: number,
): Set<string> {
  const gbList = Array.isArray(globalBans)
    ? globalBans
    : activeGlobalBansForStep(globalBans as GlobalBanState, stepIndex);
  return new Set([...state.bluePicks, ...state.redPicks, ...state.blueBans, ...state.redBans, ...gbList]);
}

function makeSnapshot(state: DraftMachineState): DraftHistoryItem {
  return {
    stepIndex: state.stepIndex,
    bluePicks: state.bluePicks,
    redPicks: state.redPicks,
    blueBans: state.blueBans,
    redBans: state.redBans,
    pickLanes: state.pickLanes,
  };
}

function pushUndoSnapshot(state: DraftMachineState): DraftHistoryItem[] {
  return [...state.history, makeSnapshot(state)].slice(-MAX_DRAFT_HISTORY);
}

function restorePickLanes(state: DraftMachineState, snapshot: DraftHistoryItem): Record<string, LaneKey> {
  // Older saves contain board snapshots without lane overrides.
  return snapshot.pickLanes ?? pickLaneOverridesFor([...snapshot.bluePicks, ...snapshot.redPicks], state.pickLanes);
}

export function draftReducer(state: DraftMachineState, action: DraftAction): DraftMachineState {
  switch (action.type) {
    case "lock": {
      if (action.expectedStepIndex !== undefined && action.expectedStepIndex !== state.stepIndex) return state;
      if (unavailableSet(state).has(action.hero)) return state;
      const step = CANONICAL_DRAFT_STEPS[state.stepIndex];
      if (!step) return state;
      const key = draftSlotKey(step);
      const { hero, autoLane, pickLane } = action;
      const isLaneFree = pickLane && state[key].every((teammate) => state.pickLanes[teammate] !== pickLane);
      return {
        ...state,
        [key]: [...state[key], hero],
        pickLanes: isLaneFree ? { ...state.pickLanes, [hero]: pickLane } : state.pickLanes,
        autoLanes: autoLane ? { ...state.autoLanes, [hero]: autoLane } : state.autoLanes,
        stepIndex: state.stepIndex + 1,
        history: pushUndoSnapshot(state),
        future: [],
        prediction: EMPTY_PREDICTION,
        winHistory: state.winHistory.slice(0, state.stepIndex + 1),
      };
    }
    case "replace": {
      const { slot, hero, globalBans } = action;
      const step = getDraftSlotStep(slot);
      const key = draftSlotKey(slot);
      const oldHero = state[key][slot.index];
      if (!step || !oldHero || unavailableSet(state, globalBans, step.step).has(hero)) return state;

      const heroes = state[key].slice();
      heroes[slot.index] = hero;
      let pickLanes = state.pickLanes;
      if (slot.action === "pick" && pickLanes[oldHero]) {
        pickLanes = { ...pickLanes };
        delete pickLanes[oldHero];
      }
      return {
        ...state,
        [key]: heroes,
        pickLanes,
        history: pushUndoSnapshot(state),
        future: [],
        prediction: EMPTY_PREDICTION,
        winHistory: state.winHistory.slice(0, step.step + 1),
        blueWinRate: state.winHistory[step.step] ?? DEFAULT_WIN_RATE,
      };
    }
    case "set_pick_lane": {
      const { hero, lane } = action;
      const team = state.bluePicks.includes(hero) ? state.bluePicks : state.redPicks;
      if (!team.includes(hero) || state.pickLanes[hero] === lane) return state;
      if (lane && team.some((teammate) => teammate !== hero && state.pickLanes[teammate] === lane)) return state;

      const pickLanes = { ...state.pickLanes };
      if (lane) pickLanes[hero] = lane;
      else delete pickLanes[hero];
      return { ...state, pickLanes, history: pushUndoSnapshot(state), future: [], prediction: EMPTY_PREDICTION };
    }
    case "undo": {
      const last = state.history.at(-1);
      if (!last) return state;
      return {
        ...state,
        ...last,
        pickLanes: restorePickLanes(state, last),
        history: state.history.slice(0, -1),
        future: [...(state.future ?? []), makeSnapshot(state)],
        // Drop stale derived state; useDraft refetches for the restored step
        prediction: EMPTY_PREDICTION,
        blueWinRate: state.winHistory[last.stepIndex] ?? DEFAULT_WIN_RATE,
      };
    }
    case "redo": {
      const next = state.future?.at(-1);
      if (!next) return state;
      return {
        ...state,
        ...next,
        pickLanes: restorePickLanes(state, next),
        history: pushUndoSnapshot(state),
        future: (state.future ?? []).slice(0, -1),
        // Drop stale derived state; useDraft refetches for the advanced step
        prediction: EMPTY_PREDICTION,
        blueWinRate: state.winHistory[next.stepIndex] ?? DEFAULT_WIN_RATE,
      };
    }
    case "reset":
      return INITIAL_DRAFT_STATE;
    case "swap_board_sides": {
      if (
        state.stepIndex < CANONICAL_DRAFT_STEPS.length ||
        state.bluePicks.length !== 5 ||
        state.redPicks.length !== 5 ||
        state.blueBans.length !== 4 ||
        state.redBans.length !== 4
      ) {
        return state;
      }
      const swappedDraft = {
        ...state,
        bluePicks: [...state.redPicks],
        redPicks: [...state.bluePicks],
        blueBans: [...state.redBans],
        redBans: [...state.blueBans],
      };
      const { history } = reconstructDraftHistory(swappedDraft);
      return {
        ...swappedDraft,
        history,
        future: [],
        prediction: EMPTY_PREDICTION,
        // Each value is Blue's chance on the board after that many actions, so a side swap mirrors it.
        winHistory: state.winHistory.map((v) => (Number.isFinite(v) ? Math.round((100 - v) * 10) / 10 : v)),
        blueWinRate: Math.round((100 - state.blueWinRate) * 10) / 10,
      };
    }
    case "hydrate": {
      const { shownLanes, ...saved } = action.payload;
      // Sessions saved before the bar started even show their old step-0 guess; an empty board is 50/50.
      const payload =
        saved.stepIndex === 0 ? { ...saved, blueWinRate: DEFAULT_WIN_RATE, winHistory: [DEFAULT_WIN_RATE] } : saved;
      return {
        ...state,
        ...payload,
        loadedLanes: loadedLanesOf(payload, shownLanes),
        autoLanes:
          state.bluePicks.join() === payload.bluePicks.join() && state.redPicks.join() === payload.redPicks.join()
            ? state.autoLanes
            : {},
        autoFlexLanes:
          state.bluePicks.join() === payload.bluePicks.join() && state.redPicks.join() === payload.redPicks.join()
            ? state.autoFlexLanes
            : {},
        future: [],
        prediction: EMPTY_PREDICTION,
      };
    }
    case "predicted": {
      // Ignore responses for a step the draft has already moved past
      if (action.stepIndex !== state.stepIndex) return state;
      const lanes = action.autoLanes
        ? {
            autoLanes: action.autoLanes,
            autoFlexLanes: action.autoFlexLanes ?? {},
            autoLanesBoard: action.autoLanesBoard ?? "",
          }
        : {};
      if (action.blueWinRate === null) return { ...state, ...lanes, prediction: action.prediction };
      // An empty board is always even.
      const blueWinRate = action.stepIndex === 0 ? DEFAULT_WIN_RATE : action.blueWinRate;
      const winHistory = state.winHistory.slice(0, action.stepIndex);
      winHistory[action.stepIndex] = blueWinRate;
      return { ...state, ...lanes, prediction: action.prediction, blueWinRate, winHistory };
    }
  }
}

/** Reconstructs step-by-step undo history and stepIndex from a saved DraftState. */
export function reconstructDraftHistory(draft: DraftState): {
  stepIndex: number;
  history: DraftHistoryItem[];
} {
  const history: DraftHistoryItem[] = [];
  const cur: DraftState = { bluePicks: [], redPicks: [], blueBans: [], redBans: [] };
  const idx = { bluePicks: 0, redPicks: 0, blueBans: 0, redBans: 0 };

  let stepIndex = 0;
  for (let i = 0; i < CANONICAL_DRAFT_STEPS.length; i++) {
    const s = CANONICAL_DRAFT_STEPS[i];
    const key = draftSlotKey(s);
    const hero = draft[key][idx[key]];
    if (!hero) break;
    history.push({
      stepIndex: i,
      bluePicks: [...cur.bluePicks],
      redPicks: [...cur.redPicks],
      blueBans: [...cur.blueBans],
      redBans: [...cur.redBans],
    });
    cur[key] = [...cur[key], hero];
    idx[key]++;
    stepIndex = i + 1;
  }
  return { stepIndex, history };
}

export type PoolMode = "high" | "low" | "off";

export interface PredictPoolContext {
  allyPool: readonly string[];
  enemyPool: readonly string[];
  poolMode: PoolMode;
  allyPoolLanes?: Partial<Record<LaneKey, readonly string[]>>;
  enemyPoolLanes?: Partial<Record<LaneKey, readonly string[]>>;
}

/** Pool lanes in a fixed order without duplicates, so equal pools give equal requests. */
export function normalizePoolLanes(lanes: PredictPoolContext["allyPoolLanes"]): Partial<Record<LaneKey, string[]>> {
  const out: Partial<Record<LaneKey, string[]>> = {};
  for (const lane of LANE_CYCLE) {
    const heroes = lanes?.[lane];
    if (heroes && heroes.length > 0) out[lane] = [...new Set(heroes)].sort();
  }
  return out;
}

/** Builds the /predict request for a draft step; past the last step it asks for the final blue win rate. */
export function buildPredictPayload(
  stepIndex: number,
  state: DraftState,
  globalBans: readonly string[] | GlobalBanState,
  candidatePool: number,
  league: LeagueCode = "GLOBAL",
  seriesWinningHeroes: readonly string[] = [],
  pickLanes: Record<string, LaneKey> = {},
  poolContext?: PredictPoolContext,
) {
  const gbState: GlobalBanState = Array.isArray(globalBans)
    ? { ...EMPTY_GLOBAL_BANS, universalBans: [...globalBans] }
    : (globalBans as GlobalBanState);

  const bUsed = [...blueUsedHeroes(gbState)].sort();
  const rUsed = [...redUsedHeroes(gbState)].sort();

  const step = getCurrentDraftStep(stepIndex);
  const actingUsedCount = !step
    ? Math.max(bUsed.length, rUsed.length)
    : step.action === "ban"
      ? step.side === "blue"
        ? rUsed.length
        : bUsed.length
      : step.side === "blue"
        ? bUsed.length
        : rUsed.length;
  const maxUniversal = Math.max(0, MAX_EFFECTIVE_MASKED_BANS - actingUsedCount);
  const rawCappedUniversal =
    gbState.universalBans.length > maxUniversal
      ? gbState.universalBans.slice(0, maxUniversal)
      : gbState.universalBans;
  const cappedUniversalBans = [...rawCappedUniversal].sort();
  const sortedWinningHeroes = [...seriesWinningHeroes].sort();
  const poolActive = Boolean(poolContext && poolContext.poolMode !== "off");
  const allyPoolLanes = poolActive ? normalizePoolLanes(poolContext?.allyPoolLanes) : {};
  const enemyPoolLanes = poolActive ? normalizePoolLanes(poolContext?.enemyPoolLanes) : {};
  const hasPoolLanes = Object.keys(allyPoolLanes).length > 0 || Object.keys(enemyPoolLanes).length > 0;

  if (!step) {
    return {
      mode: "pick",
      side: "blue",
      phase: 2,
      ally_picks: state.bluePicks,
      enemy_picks: state.redPicks,
      ally_bans: state.blueBans,
      enemy_bans: state.redBans,
      global_bans: cappedUniversalBans,
      blue_global_bans: bUsed,
      red_global_bans: rUsed,
      top_k: 1,
      league,
      series_winning_heroes: sortedWinningHeroes,
      ally_pick_lanes: pickLaneOverridesFor(state.bluePicks, pickLanes),
      enemy_pick_lanes: pickLaneOverridesFor(state.redPicks, pickLanes),
      // The pools only decide the lanes shown on the finished board.
      ...(hasPoolLanes ? { pool_mode: "off", ally_pool_lanes: allyPoolLanes, enemy_pool_lanes: enemyPoolLanes } : {}),
    };
  }
  const isBlue = step.side === "blue";
  const allyPicks = isBlue ? state.bluePicks : state.redPicks;
  const enemyPicks = isBlue ? state.redPicks : state.bluePicks;
  const sortedAllyPool = poolActive && poolContext ? [...poolContext.allyPool].sort() : [];
  const sortedEnemyPool = poolActive && poolContext ? [...poolContext.enemyPool].sort() : [];
  const hasPoolHint = sortedAllyPool.length > 0 || sortedEnemyPool.length > 0 || hasPoolLanes;
  return {
    mode: step.action,
    side: step.side,
    phase: step.phase,
    ally_picks: allyPicks,
    enemy_picks: enemyPicks,
    ally_bans: isBlue ? state.blueBans : state.redBans,
    enemy_bans: isBlue ? state.redBans : state.blueBans,
    global_bans: cappedUniversalBans,
    blue_global_bans: bUsed,
    red_global_bans: rUsed,
    top_k: candidatePool,
    league,
    series_winning_heroes: sortedWinningHeroes,
    ally_pick_lanes: pickLaneOverridesFor(allyPicks, pickLanes),
    enemy_pick_lanes: pickLaneOverridesFor(enemyPicks, pickLanes),
    ...(poolActive && hasPoolHint && poolContext
      ? {
          ally_pool: sortedAllyPool,
          enemy_pool: sortedEnemyPool,
          pool_only: poolContext.poolMode === "high",
          pool_mode: poolContext.poolMode,
          ally_pool_lanes: allyPoolLanes,
          enemy_pool_lanes: enemyPoolLanes,
        }
      : {}),
  };
}
