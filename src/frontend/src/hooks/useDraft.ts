import type { Message } from "../i18n/language";
import { useCallback, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from "react";
import { ApiError, isAbortError, postJson } from "../api/client";
import {
  CANONICAL_DRAFT_STEPS,
  type DraftPredictionResponse,
  type PredictQuota,
  type GlobalBanState,
  type LaneKey,
  type LeagueCode,
  type RecordedDraftGame,
  type TeamId,
} from "../types/draft";
import {
  activeGlobalBansForStep,
  buildPoolHeroLaneMap,
  buildPredictPayload,
  DEFAULT_WIN_RATE,
  type DraftSlot,
  type DraftState,
  draftReducer,
  draftSlotKey,
  EMPTY_GLOBAL_BANS,
  EMPTY_PREDICTION,
  getCurrentDraftStep,
  getDraftSlotStep,
  getGameSeriesKey,
  getSeriesWinningHeroes,
  heroMainLane,
  laneBoardKey,
  matchingHeroLane,
  missingLaneKeys,
  normalizePoolLanes,
  type PredictionState,
  type PredictPoolContext,
  prioritizeMissingLanes,
  resolveSeriesKey,
  unavailableSet,
} from "../utils/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { registerAutoUpdateGuard } from "../utils/pwa";
import { trackTelemetryEvent } from "../utils/telemetry";
import { displayName } from "../utils/heroNames";
import {
  SESSION_STORAGE_KEY,
  filterPickLanes,
  initMachineState,
  loadLocalSession,
  sanitizeLeague,
} from "../utils/draftSession";
import { useDraftSessionSync } from "./useDraftSessionSync";
import { useDraftSeriesActions } from "./useDraftSeriesActions";
import { useHeroCatalog } from "./useHeroCatalog";

export { MAX_SERIES_GAMES, mergeGuestIntoAccountSession, normalizeSessionPayload } from "../utils/draftSession";
export { fetchHeroCatalogOnce } from "./useHeroCatalog";


// Fetch a wider candidate pool so lane-filling and per-lane filtered heroes always have 5+ candidates
const CANDIDATE_POOL = 50;
const QUOTA_RETRY_MIN_MS = 30_000;
const QUOTA_RETRY_MAX_MS = 300_000;

function findGlobalBanConflicts(draft: DraftState, globalBans: GlobalBanState) {
  const conflicts: { hero: string; slot: DraftSlot }[] = [];
  const next = { bluePicks: 0, redPicks: 0, blueBans: 0, redBans: 0 };
  for (const step of CANONICAL_DRAFT_STEPS) {
    const key = draftSlotKey(step);
    const index = next[key]++;
    const hero = draft[key][index];
    if (hero && activeGlobalBansForStep(globalBans, step.step).includes(hero)) {
      conflicts.push({ hero, slot: { side: step.side, action: step.action, index } });
    }
  }
  return conflicts;
}

export interface UseDraftOptions {
  persistSession?: boolean;
  storageKey?: string | null;
  enabled?: boolean;
  predictionTeam?: TeamId;
  personalHistoryLimit?: number;
  trackHistorySaves?: boolean;
  predictPath?: "/predict" | "/practice/predict";
  waitForPoolContext?: boolean;
  predictUnlimited?: boolean;
}

export function useDraft(options: UseDraftOptions = {}) {
  const {
    persistSession = true,
    storageKey = SESSION_STORAGE_KEY,
    enabled = true,
    predictionTeam,
    personalHistoryLimit,
    trackHistorySaves = true,
    predictPath = "/predict",
    waitForPoolContext = false,
    predictUnlimited = false,
  } = options;

  const catalog = useHeroCatalog();
  const [initialSession] = useState(() => storageKey === null ? null : loadLocalSession(storageKey));
  const engine = "sota" as const;
  const [state, dispatch] = useReducer(draftReducer, initialSession, initMachineState);
  const [globalBans, setGlobalBans] = useState<GlobalBanState>(
    () => initialSession?.globalBans ?? EMPTY_GLOBAL_BANS,
  );
  const [league, setLeague] = useState<LeagueCode>(() => sanitizeLeague(initialSession?.league));
  const [fromTeamHistory, setFromTeamHistory] = useState(initialSession?.fromTeamHistory === true);
  const [seriesGames, setSeriesGames] = useState<RecordedDraftGame[]>(
    () => initialSession?.seriesGames ?? [],
  );
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [predictError, setPredictError] = useState<Message | null>(null);
  const [predictQuota, setPredictQuota] = useState<PredictQuota | null>(null);
  const [predictQuotaBlocked, setPredictQuotaBlocked] = useState(false);
  const [quotaBlockedPayloadKey, setQuotaBlockedPayloadKey] = useState<string | null>(null);
  const rejectedBoardsRef = useRef(new Map<string, { quota: PredictQuota; retryAt: number }>());
  const quotaRetryRef = useRef<{ resetAt: number; delay: number } | null>(null);
  const [syncError, setSyncError] = useState<Message | null>(null);
  const [predictRetryKey, setPredictRetryKey] = useState(0);
  const [pausePredict, setPausePredict] = useState(false);
  const [poolContextScope, setPoolContextScope] = useState<string | null | undefined>(undefined);
  const poolContextReady = !waitForPoolContext || poolContextScope === storageKey;
  const [poolContext, setPoolContextState] = useState<PredictPoolContext>({
    allyPool: [],
    enemyPool: [],
    poolMode: "off",
    allyPoolLanes: {},
    enemyPoolLanes: {},
  });
  const poolContextKeyRef = useRef<string>('[[],[],"off",{},{}]');
  const setPoolContext = useCallback((next: PredictPoolContext | null) => {
    if (!next) {
      setPoolContextScope(undefined);
      return;
    }
    setPoolContextScope(storageKey);
    const allySorted = next.poolMode === "off" ? [] : [...new Set(next.allyPool)].sort();
    const enemySorted = next.poolMode === "off" ? [] : [...new Set(next.enemyPool)].sort();
    const allyPoolLanes = next.poolMode === "off" ? {} : normalizePoolLanes(next.allyPoolLanes);
    const enemyPoolLanes = next.poolMode === "off" ? {} : normalizePoolLanes(next.enemyPoolLanes);
    const key = JSON.stringify([allySorted, enemySorted, next.poolMode, allyPoolLanes, enemyPoolLanes]);
    if (key === poolContextKeyRef.current) return;
    poolContextKeyRef.current = key;
    setPoolContextState({
      allyPool: allySorted,
      enemyPool: enemySorted,
      poolMode: next.poolMode,
      allyPoolLanes,
      enemyPoolLanes,
    });
  }, [storageKey]);
  const predictCacheRef = useRef<Map<string, DraftPredictionResponse>>(new Map());
  const activePredictRequestRef = useRef<AbortController | null>(null);
  const lastPredictedKeyRef = useRef<string | null>(null);
  const handledRetryKeyRef = useRef<number>(0);
  const unsavedDraftsRef = useRef(initialSession?.parkedDrafts ?? {});
  const removedGamesRef = useRef(initialSession?.removedGames ?? {});

  const { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes } = state;
  const currentStep = getCurrentDraftStep(stepIndex);
  const predictionSide = predictionTeam === undefined ? undefined : predictionTeam === globalBans.blueSideTeam ? "blue" : "red";
  const canPredict = enabled && (!predictionSide || !currentStep || currentStep.side === predictionSide);
  const globalBanConflicts = useMemo(
    () => findGlobalBanConflicts({ bluePicks, redPicks, blueBans, redBans }, globalBans),
    [bluePicks, redPicks, blueBans, redBans, globalBans],
  );
  const conflictingHero = globalBanConflicts[0]?.hero;
  const currentSeriesGroupKey = resolveSeriesKey(globalBans);
  const currentSavedGame = useMemo(
    () =>
      fromTeamHistory
        ? null
        : (seriesGames.find(
            (g) => getGameSeriesKey(g) === currentSeriesGroupKey && g.gameNumber === globalBans.gameNumber,
          ) ?? null),
    [fromTeamHistory, seriesGames, currentSeriesGroupKey, globalBans.gameNumber],
  );
  const isCurrentGameLocked = Boolean(currentSavedGame?.locked);

  const activePickLanes = useMemo(
    () => filterPickLanes(pickLanes, bluePicks, redPicks),
    [pickLanes, bluePicks, redPicks],
  );
  const heroMap = useMemo(() => new Map(catalog.heroes.map((h) => [h.name, h])), [catalog.heroes]);

  const { autoLanes, autoFlexLanes } = state;
  const lanesBoard = laneBoardKey({ bluePicks, redPicks, pickLanes: activePickLanes });
  // An opened game keeps the lanes it was saved with, even if the Hero Pool changed or belongs to a teammate.
  const openedLanes =
    currentSavedGame?.shownLanes && laneBoardKey(currentSavedGame) === lanesBoard
      ? currentSavedGame.shownLanes
      : state.loadedLanes?.board === lanesBoard
        ? state.loadedLanes.lanes
        : undefined;
  /** Lane shown for each pick: the one set by hand, else the one the AI recommended it for. */
  const displayLanes = useMemo<Record<string, LaneKey>>(
    () => ({ ...(openedLanes ?? autoLanes), ...activePickLanes }),
    [openedLanes, autoLanes, activePickLanes],
  );
  /** Up to 2 feasible lanes for unlocked flex picks while drafting (cleared on opened games or stale boards). */
  const displayFlexLanes = useMemo<Record<string, LaneKey[]>>(() => {
    if (openedLanes || state.autoLanesBoard !== lanesBoard) return {};
    const out: Record<string, LaneKey[]> = {};
    for (const [hero, lanes] of Object.entries(autoFlexLanes)) {
      if (!activePickLanes[hero] && lanes.length >= 2) out[hero] = lanes;
    }
    return out;
  }, [openedLanes, state.autoLanesBoard, lanesBoard, autoFlexLanes, activePickLanes]);
  // Saved with the game, so analytics read the lanes seen here. Left out until the server has placed the last pick.
  const shownLanes = useMemo(() => {
    if (openedLanes) return displayLanes;
    if (state.autoLanesBoard !== lanesBoard) return undefined;
    const entries = [...bluePicks, ...redPicks].map((hero) => [hero, displayLanes[hero] ?? heroMainLane(heroMap.get(hero))]);
    return entries.length > 0 && entries.every(([, lane]) => lane)
      ? (Object.fromEntries(entries) as Record<string, LaneKey>)
      : undefined;
  }, [openedLanes, state.autoLanesBoard, lanesBoard, bluePicks, redPicks, displayLanes, heroMap]);
  const draftToRecord = useMemo(
    () => ({
      bluePicks, redPicks, blueBans, redBans, blueSideTeam: globalBans.blueSideTeam, pickLanes: activePickLanes, shownLanes,
    }),
    [bluePicks, redPicks, blueBans, redBans, globalBans.blueSideTeam, activePickLanes, shownLanes],
  );

  const unavailableHeroes = useMemo(
    () => unavailableSet({ bluePicks, redPicks, blueBans, redBans }, globalBans, stepIndex),
    [bluePicks, redPicks, blueBans, redBans, globalBans, stepIndex],
  );

  const activeSeriesKey = resolveSeriesKey(globalBans);
  const seriesWinningHeroes = useMemo(
    () => getSeriesWinningHeroes(seriesGames, activeSeriesKey, globalBans.gameNumber),
    [seriesGames, activeSeriesKey, globalBans.gameNumber],
  );

  // Isolate inference dependencies from team/series name edits so typing names never fires /predict
  const predictGlobalBans = useMemo<GlobalBanState>(
    () => ({
      seriesName: "",
      teamAName: "TEAM A",
      teamBName: "TEAM B",
      teamAUsed: globalBans.teamAUsed,
      teamBUsed: globalBans.teamBUsed,
      universalBans: globalBans.universalBans,
      blueSideTeam: globalBans.blueSideTeam,
      gameNumber: globalBans.gameNumber,
    }),
    [
      globalBans.teamAUsed,
      globalBans.teamBUsed,
      globalBans.universalBans,
      globalBans.blueSideTeam,
      globalBans.gameNumber,
    ],
  );

  const predictPayload = useMemo(
    () =>
      buildPredictPayload(
        stepIndex,
        { bluePicks, redPicks, blueBans, redBans },
        predictGlobalBans,
        CANDIDATE_POOL,
        league,
        seriesWinningHeroes,
        activePickLanes,
        poolContext,
      ),
    [
      stepIndex,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      predictGlobalBans,
      league,
      seriesWinningHeroes,
      activePickLanes,
      poolContext,
    ],
  );
  const predictPayloadKey = useMemo(() => JSON.stringify([predictPath, predictPayload]), [predictPath, predictPayload]);

  const isPredictQuotaBlockedForBoard =
    predictQuotaBlocked && !predictUnlimited && quotaBlockedPayloadKey === predictPayloadKey;

  const isLoading = canPredict && !pausePredict && !conflictingHero && loadingKey === predictPayloadKey;

  const { applyRemoteSession, applyRestoredGames, clearingSessionRef, inflightSessionSaveRef, isHydratingRemoteRef, lastSavedAtRef, initialPredictionReady } =
    useDraftSessionSync({
      persistSession, storageKey, initialSession, personalHistoryLimit,
      state, activePickLanes, globalBans, engine, league, fromTeamHistory, seriesGames, unsavedDraftsRef,
      removedGamesRef, dispatch, setGlobalBans, setLeague, setFromTeamHistory, setSeriesGames, setSyncError,
      canPredict, pausePredict, isLoading, predictError, predictQuotaBlocked: isPredictQuotaBlockedForBoard,
      conflictingHero, predictPayloadKey, lastPredictedKeyRef, predictCacheRef,
    });

  // Fetch AI recommendations whenever the draft changes.
  // Reuses exact payload cache (0 requests on no-op swaps/undo) and debounces rapid bursts.
  const hasPrediction = state.prediction !== EMPTY_PREDICTION;
  // A finished board loaded again starts with an empty win-rate history, so it still needs its final point.
  const hasStepWinRate = !currentStep && state.winHistory[stepIndex] !== undefined;
  const readPredictRequest = useEffectEvent(() => ({ path: predictPath, payload: predictPayload }));
  useEffect(() => {
    if (pausePredict || !canPredict || conflictingHero || !initialPredictionReady || !poolContextReady) {
      return;
    }
    const step = getCurrentDraftStep(stepIndex);
    const payloadKey = predictPayloadKey;
    const { path, payload } = readPredictRequest();

    function applyPrediction(data: DraftPredictionResponse) {
      setPredictQuotaBlocked(false);
      setQuotaBlockedPayloadKey(null);
      lastPredictedKeyRef.current = payloadKey;
      const autoLanes = { ...data.blue_pick_lanes, ...data.red_pick_lanes };
      const autoFlexLanes = { ...data.blue_pick_flex_lanes, ...data.red_pick_flex_lanes };
      if (!step) {
        // Draft is complete: only the final matchup win rate matters
        dispatch({
          type: "predicted",
          stepIndex,
          prediction: EMPTY_PREDICTION,
          blueWinRate: data.board_win_rate_pct,
          autoLanes,
          autoFlexLanes: {},
          autoLanesBoard: lanesBoard,
        });
        return;
      }

      const missing = data.missing_ally_lanes ?? [];
      const poolLaneMap = buildPoolHeroLaneMap(payload.ally_pool_lanes);
      const prediction: PredictionState = {
        recommendations:
          step.action === "pick" ? prioritizeMissingLanes(data.recommendations, missing, poolLaneMap) : data.recommendations,
        blueNextPicks: data.blue_next_picks ?? [],
        redNextPicks: data.red_next_picks ?? [],
        blueNextBans: data.blue_next_bans ?? [],
        redNextBans: data.red_next_bans ?? [],
        banUnlockedHeroes: data.ban_unlocked_heroes ?? [],
        missingAllyLanes: missing,
      };

      // The bar shows the board as it stands (even on an empty board), not a guess at the next action
      const blueWin = stepIndex === 0 ? DEFAULT_WIN_RATE : Number(data.board_win_rate_pct.toFixed(1));
      dispatch({
        type: "predicted",
        stepIndex,
        prediction,
        blueWinRate: blueWin,
        autoLanes,
        autoFlexLanes,
        autoLanesBoard: lanesBoard,
      });
    }

    const ctrl = new AbortController();
    const isRetry = predictRetryKey !== handledRetryKeyRef.current;
    handledRetryKeyRef.current = predictRetryKey;

    const rejected = rejectedBoardsRef.current.get(payloadKey);
    if (rejected && !predictUnlimited && rejected.retryAt > Date.now()) {
      queueMicrotask(() => {
        if (ctrl.signal.aborted) return;
        setPredictQuotaBlocked(true);
        setQuotaBlockedPayloadKey(payloadKey);
        setPredictQuota((latest) => latest ?? rejected.quota);
        setLoadingKey(null);
        setPredictError(null);
        lastPredictedKeyRef.current = null;
        dispatch({ type: "predicted", stepIndex, prediction: EMPTY_PREDICTION, blueWinRate: DEFAULT_WIN_RATE });
      });
      return () => ctrl.abort();
    }
    if (!isRetry) {
      if (lastPredictedKeyRef.current === payloadKey && (hasPrediction || (!step && hasStepWinRate))) {
        return;
      }
      const cached = predictCacheRef.current.get(payloadKey);
      if (cached) {
        queueMicrotask(() => {
          if (ctrl.signal.aborted) return;
          setPredictError(null);
          setLoadingKey(null);
          applyPrediction(cached);
        });
        return () => ctrl.abort();
      }
    }

    const delayMs = isRetry ? 0 : 100;
    activePredictRequestRef.current = ctrl;

    const timer = window.setTimeout(async () => {
      if (ctrl.signal.aborted) return;
      setLoadingKey(payloadKey);
      setPredictError(null);
      try {
        const data = await postJson<DraftPredictionResponse>(path, payload, ctrl.signal);
        if (ctrl.signal.aborted) return;
        const cache = predictCacheRef.current;
        if (cache.size >= 64) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(payloadKey, data);
        rejectedBoardsRef.current.delete(payloadKey);
        setPredictQuota(data.quota ?? null);
        applyPrediction(data);
      } catch (err) {
        if (ctrl.signal.aborted || isAbortError(err)) return;
        if (err instanceof ApiError && err.status === 403 && err.detail === "predict_quota_exhausted") {
          const { used, limit, reset_at, scope } = err.body as PredictQuota;
          const quota = { used, limit, reset_at, scope };
          setPredictQuota(quota);
          setPredictQuotaBlocked(true);
          setQuotaBlockedPayloadKey(payloadKey);
          lastPredictedKeyRef.current = null;
          dispatch({ type: "predicted", stepIndex, prediction: EMPTY_PREDICTION, blueWinRate: DEFAULT_WIN_RATE });
          if (rejectedBoardsRef.current.size >= 64) {
            const first = rejectedBoardsRef.current.keys().next().value;
            if (first !== undefined) rejectedBoardsRef.current.delete(first);
          }
          rejectedBoardsRef.current.set(payloadKey, {
            quota,
            retryAt: Math.max(quota.reset_at * 1000, Date.now() + QUOTA_RETRY_MIN_MS),
          });
          return;
        }
        setPredictQuotaBlocked(false);
        setQuotaBlockedPayloadKey(null);
        console.error("Predict error:", err);
        lastPredictedKeyRef.current = null;
        const msg =
          err instanceof ApiError && err.status === 429
            ? "คำขอแนะนำ AI ถี่เกินไปชั่วคราว กรุณารอสักครู่แล้วกดลองใหม่"
            : err instanceof Error
              ? err.message
              : "เชื่อมต่อระบบแนะนำ AI ไม่สำเร็จ";
        setPredictError(msg);
        if (!step) {
          dispatch({ type: "predicted", stepIndex, prediction: EMPTY_PREDICTION, blueWinRate: null });
        }
      } finally {
        if (!ctrl.signal.aborted) setLoadingKey((current) => (current === payloadKey ? null : current));
      }
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [
    lanesBoard,
    canPredict,
    pausePredict,
    conflictingHero,
    stepIndex,
    predictPayloadKey,
    initialPredictionReady,
    poolContextReady,
    predictRetryKey,
    hasPrediction,
    hasStepWinRate,
    predictUnlimited,
  ]);

  const quotaLockScope = predictQuotaBlocked && !predictUnlimited ? predictQuota?.scope : undefined;
  useEffect(() => {
    if (!quotaLockScope) return;
    const reason = quotaLockScope === "day" ? "sign_in" : "quota";
    captureAnalyticsEvent("plans_cta_shown", { source: "predict_quota", reason, offer: reason === "sign_in" ? "sign_in" : "plans" });
    trackTelemetryEvent("plans_cta_shown", 1, false);
  }, [quotaLockScope]);

  useEffect(() => {
    if (!predictQuotaBlocked || !predictQuota || predictUnlimited) {
      quotaRetryRef.current = null;
      return;
    }
    const resetAt = predictQuota.reset_at;
    const retry = quotaRetryRef.current;
    const delay = retry?.resetAt === resetAt ? retry.delay : QUOTA_RETRY_MIN_MS;
    const timer = window.setTimeout(() => {
      quotaRetryRef.current = { resetAt, delay: Math.min(delay * 2, QUOTA_RETRY_MAX_MS) };
      rejectedBoardsRef.current.clear();
      setPredictRetryKey((key) => key + 1);
    }, Math.max(delay, resetAt * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [predictQuotaBlocked, predictQuota, predictUnlimited]);

  const retryPredict = useCallback(() => {
    setPredictError(null);
    setPredictRetryKey((k) => k + 1);
  }, []);

  const lockHero = useCallback(
    (hero: string, expectedStepIndex?: number, filteredLane?: LaneKey) => {
      if (conflictingHero || unavailableHeroes.has(hero)) return;
      if (currentStep?.action !== "pick") {
        dispatch({ type: "lock", hero, expectedStepIndex });
        return;
      }
      // Keep the lane shown on the card until the server answers for the new board.
      const { recommendations, missingAllyLanes } = state.prediction;
      const rec = recommendations.find((r) => r.hero_name === hero);
      const poolLanes = poolContext.poolMode === "off" ? undefined : buildPoolHeroLaneMap(poolContext.allyPoolLanes);
      const autoLane = rec && (matchingHeroLane(
        hero, rec.primary_lane, missingLaneKeys(missingAllyLanes), poolLanes, rec.flex_lanes,
      ) as LaneKey | undefined);
      // A card picked under a lane filter was chosen for that lane, so it counts as set by hand.
      const pickLane = filteredLane !== autoLane ? filteredLane : undefined;
      dispatch({ type: "lock", hero, expectedStepIndex, autoLane, pickLane });
    },
    [conflictingHero, unavailableHeroes, currentStep, state.prediction, poolContext],
  );

  const getUnavailableHeroesForSlot = useCallback(
    (slot: DraftSlot) => unavailableSet({ bluePicks, redPicks, blueBans, redBans }, globalBans, getDraftSlotStep(slot)?.step),
    [bluePicks, redPicks, blueBans, redBans, globalBans],
  );

  const replaceHero = useCallback(
    (slot: DraftSlot, hero: string): boolean => {
      const slotList =
        slot.action === "pick"
          ? slot.side === "blue"
            ? bluePicks
            : redPicks
          : slot.side === "blue"
            ? blueBans
            : redBans;
      const oldHero = slotList[slot.index];
      if (!oldHero || !heroMap.has(hero) || getUnavailableHeroesForSlot(slot).has(hero)) return false;

      activePredictRequestRef.current?.abort();
      dispatch({ type: "replace", slot, hero, globalBans });
      lastPredictedKeyRef.current = null;
      setPredictError(null);
      return true;
    },
    [bluePicks, redPicks, blueBans, redBans, heroMap, getUnavailableHeroesForSlot, globalBans],
  );
  const undo = useCallback(() => {
    if (!state.history.length) return;
    activePredictRequestRef.current?.abort();
    lastPredictedKeyRef.current = null;
    setPredictError(null);
    dispatch({ type: "undo" });
  }, [state.history.length]);
  const redo = useCallback(() => {
    const next = state.future?.at(-1);
    if (!next || (conflictingHero && next.stepIndex !== state.stepIndex)) return;
    const blocked = findGlobalBanConflicts(next, globalBans).find(
      ({ slot, hero }) => state[draftSlotKey(slot)][slot.index] !== hero,
    );
    if (blocked) {
      setPredictError(["ไม่สามารถ Redo {0} ได้ เนื่องจากถูกเพิ่มเข้า Global Ban แล้ว", displayName(blocked.hero)]);
      return;
    }

    activePredictRequestRef.current?.abort();
    lastPredictedKeyRef.current = null;
    setPredictError(null);
    dispatch({ type: "redo" });
  }, [conflictingHero, globalBans, state]);
  const setPickLane = useCallback(
    (heroName: string, lane?: LaneKey) => {
      dispatch({ type: "set_pick_lane", hero: heroName, lane });
    },
    [],
  );

  const reset = useCallback(() => {
    const draftKey = `${resolveSeriesKey(globalBans)}::g${globalBans.gameNumber}`;
    if (!fromTeamHistory) delete unsavedDraftsRef.current[draftKey];
    lastPredictedKeyRef.current = "";
    dispatch({ type: "reset" });
    setPredictError(null);
  }, [globalBans, fromTeamHistory]);

  const swapTeamSides = useCallback(() => {
    setGlobalBans((prev) => ({
      ...prev,
      blueSideTeam: prev.blueSideTeam === "A" ? "B" : "A",
    }));
  }, []);

  const swapTeamAndBoardSides = useCallback(() => {
    if (
      state.stepIndex < CANONICAL_DRAFT_STEPS.length ||
      state.bluePicks.length !== 5 ||
      state.redPicks.length !== 5 ||
      state.blueBans.length !== 4 ||
      state.redBans.length !== 4
    ) {
      return;
    }
    dispatch({ type: "swap_board_sides" });
    setGlobalBans((prev) => ({
      ...prev,
      blueSideTeam: prev.blueSideTeam === "A" ? "B" : "A",
    }));
  }, [state.stepIndex, state.bluePicks.length, state.redPicks.length, state.blueBans.length, state.redBans.length]);

  const {
    selectGameNumber,
    saveCurrentDraftSnapshot,
    reportHistoryLimitBlocked,
    currentDraftSnapshot,
    startNewSeries,
    assignSeriesTournament,
    renameHistoryTournament,
    editHistorySeries,
    switchSeries,
    loadRecordedGame,
    deleteRecordedGame,
    deleteSeriesGroup,
    clearAllHistory,
    recordGameToSeries,
    setRecordedGameWinner,
    toggleRecordedGameLock,
    updateRecordedGameMeta,
    importSeriesGames,
    importDraft,
  } = useDraftSeriesActions({
    globalBans,
    fromTeamHistory,
    state,
    unsavedDraftsRef,
    removedGamesRef,
    pickLanes,
    setFromTeamHistory,
    dispatch,
    setPredictError,
    seriesGames,
    draftToRecord,
    trackHistorySaves,
    personalHistoryLimit,
    persistSession,
    setSeriesGames,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    conflictingHero,
    setGlobalBans,
    setSyncError,
    clearingSessionRef,
    inflightSessionSaveRef,
    lastPredictedKeyRef,
    applyRemoteSession,
    league,
    isHydratingRemoteRef,
    lastSavedAtRef,
    storageKey,
  });

  const conflictError: Message | null = conflictingHero
    ? ["{0} ติด Global Ban แล้ว กดย้อนกลับไปก่อนเลือกหรือแบนฮีโร่ตัวนี้ แล้วดราฟต์ต่อ", displayName(conflictingHero)]
    : null;

  const draftAutoUpdateSafeRef = useRef(true);
  draftAutoUpdateSafeRef.current = !(stepIndex > 0 && stepIndex < 18) && !isLoading;
  useEffect(() => registerAutoUpdateGuard(() => draftAutoUpdateSafeRef.current), []);

  return {
    heroes: catalog.heroes,
    heroMap,
    currentStepIndex: stepIndex,
    currentStep,
    totalSteps: 18,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    pickLanes: activePickLanes,
    displayLanes,
    displayFlexLanes,
    shareLanes: shownLanes ?? displayLanes,
    setPickLane,
    globalBans,
    setGlobalBans,
    selectGameNumber,
    seriesGames,
    fromTeamHistory,
    currentSavedGameId: currentSavedGame?.id ?? null,
    isCurrentGameLocked,
    globalBanConflicts,
    saveCurrentDraftSnapshot,
    reportHistoryLimitBlocked,
    currentDraftSnapshot,
    personalHistoryLimit,
    startNewSeries,
    assignSeriesTournament,
    renameHistoryTournament,
    editHistorySeries,
    switchSeries,
    loadRecordedGame,
    deleteRecordedGame,
    deleteSeriesGroup,
    clearAllHistory,
    swapTeamSides,
    swapTeamAndBoardSides,
    recordGameToSeries,
    setRecordedGameWinner,
    toggleRecordedGameLock,
    updateRecordedGameMeta,
    importSeriesGames,
    importDraft,
    applyRestoredGames,
    unavailableHeroes,
    engine,
    league,
    setLeague,
    ...state.prediction,
    predictQuota: predictUnlimited ? null : predictQuota,
    predictQuotaBlocked: !predictUnlimited && predictQuotaBlocked,
    hasPrediction: state.prediction !== EMPTY_PREDICTION,
    blueWinRate: state.blueWinRate,
    winHistory: state.winHistory,
    isLoading,
    isHeroesLoading: catalog.isLoading,
    error: conflictError ?? (canPredict ? predictError : null) ?? catalog.error,
    syncError,
    retryPredict,
    setPausePredict,
    setPoolContext,
    heroesFallback: catalog.isFallback,
    lockHero,
    replaceHero,
    getUnavailableHeroesForSlot,
    undo,
    redo,
    reset,
    canUndo: state.history.length > 0,
    canRedo: (state.future?.length ?? 0) > 0,
  };
}
