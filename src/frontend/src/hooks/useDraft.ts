import type { Message } from "../i18n/language";
import { useCallback,useEffect,useMemo,useReducer,useRef,useState } from "react";
import { ApiError, getJson, isAbortError, postJson, putJson } from "../api/client";
import {
  CANONICAL_DRAFT_STEPS,
  type DraftPredictionResponse,
  type DraftSessionPayload,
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
  LANE_CYCLE,
  normalizeHistoryName,
  type PredictionState,
  type PredictPoolContext,
  prioritizeMissingLanes,
  resolveSeriesKey,
  unavailableSet,
} from "../utils/draft";
import { displayName } from "../utils/heroNames";
import {
  SESSION_STORAGE_KEY,
  filterPickLanes,
  initMachineState,
  loadLocalSession,
  normalizeSessionPayload,
  sanitizeLeague,
  saveLocalSession,
} from "../utils/draftSession";
import { useDraftSeriesActions } from "./useDraftSeriesActions";
import { useHeroCatalog } from "./useHeroCatalog";

export { MAX_SERIES_GAMES, mergeGuestIntoAccountSession, normalizeSessionPayload, parseImportedDraftGames } from "../utils/draftSession";
export type { ImportParseError, ImportParseResult } from "../utils/draftSession";
export { fetchHeroCatalogOnce } from "./useHeroCatalog";


// Fetch a wider candidate pool so lane-filling and per-lane filtered heroes always have 5+ candidates
const CANDIDATE_POOL = 50;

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
}

export function useDraft(options: UseDraftOptions = {}) {
  const {
    persistSession = true,
    storageKey = SESSION_STORAGE_KEY,
    enabled = true,
    predictionTeam,
    personalHistoryLimit,
    trackHistorySaves = true,
  } = options;

  const catalog = useHeroCatalog();
  const [initialSession] = useState(() => storageKey === null ? null : loadLocalSession(storageKey));
  const engine = "sota" as const;
  const [state, dispatch] = useReducer(draftReducer, initialSession, initMachineState);
  const [globalBans, setGlobalBans] = useState<GlobalBanState>(
    () => initialSession?.globalBans ?? EMPTY_GLOBAL_BANS,
  );
  const [useLookahead, setUseLookahead] = useState<boolean>(() => initialSession?.useLookahead ?? false);
  const [league, setLeague] = useState<LeagueCode>(() => sanitizeLeague(initialSession?.league));
  const [fromTeamHistory, setFromTeamHistory] = useState(initialSession?.fromTeamHistory === true);
  const [seriesGames, setSeriesGames] = useState<RecordedDraftGame[]>(
    () => initialSession?.seriesGames ?? [],
  );
  const [isLoading, setIsLoading] = useState(false);
  const [predictError, setPredictError] = useState<Message | null>(null);
  const [syncError, setSyncError] = useState<Message | null>(null);
  const [predictRetryKey, setPredictRetryKey] = useState(0);
  const [pausePredict, setPausePredict] = useState(false);
  const [poolContext, setPoolContextState] = useState<PredictPoolContext>({
    allyPool: [],
    enemyPool: [],
    poolMode: "off",
    allyPoolLanes: {},
  });
  const poolContextKeyRef = useRef<string>("[]|[]|off|{}");
  const setPoolContext = useCallback((next: PredictPoolContext) => {
    const allySorted = next.poolMode === "off" ? [] : [...new Set(next.allyPool)].sort();
    const enemySorted = next.poolMode === "off" ? [] : [...new Set(next.enemyPool)].sort();
    const normLanes: Partial<Record<LaneKey, string[]>> = {};
    if (next.poolMode !== "off" && next.allyPoolLanes) {
      for (const lane of LANE_CYCLE) {
        const list = next.allyPoolLanes[lane];
        if (list && list.length > 0) normLanes[lane] = [...new Set(list)].sort();
      }
    }
    const key = `${JSON.stringify(allySorted)}|${JSON.stringify(enemySorted)}|${next.poolMode}|${JSON.stringify(normLanes)}`;
    if (key === poolContextKeyRef.current) return;
    poolContextKeyRef.current = key;
    setPoolContextState({
      allyPool: allySorted,
      enemyPool: enemySorted,
      poolMode: next.poolMode,
      allyPoolLanes: normLanes,
    });
  }, []);
  const predictCacheRef = useRef<Map<string, DraftPredictionResponse>>(new Map());
  const activePredictRequestRef = useRef<AbortController | null>(null);
  const lastPredictedKeyRef = useRef<string | null>(null);
  const handledRetryKeyRef = useRef<number>(0);
  const unsavedDraftsRef = useRef(initialSession?.parkedDrafts ?? {});

  const lastSavedAtRef = useRef<number>(initialSession?.updatedAt ?? 0);
  const isHydratingRemoteRef = useRef<boolean>(false);
  const initialSnapshotKeyRef = useRef<string | null>(null);
  const lastLocalSnapshotKeyRef = useRef<string | null>(null);
  const lastProcessedSyncStateRef = useRef<unknown>(null);
  const lastSyncedSnapshotKeyRef = useRef<string | null>(null);
  const hasCompletedInitialSyncRef = useRef<boolean>(!persistSession);
  const hasDirtyLocalChangesRef = useRef<boolean>(false);
  // A clear must reach the server after any session save already sent, and no debounced save may start
  // while it runs, or the older save could land after the server's tombstone and bring the draft back.
  const inflightSessionSaveRef = useRef<Promise<void> | null>(null);
  const clearingSessionRef = useRef<boolean>(false);
  const [initialSyncTick, setInitialSyncTick] = useState(0);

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

  const applyRemoteSession = useCallback(
    (rawRemote: DraftSessionPayload) => {
      const remote = normalizeSessionPayload(rawRemote);
      isHydratingRemoteRef.current = true;
      lastSavedAtRef.current = remote.updatedAt;
      const hydrated = initMachineState(remote);
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex: hydrated.stepIndex,
          bluePicks: hydrated.bluePicks,
          redPicks: hydrated.redPicks,
          blueBans: hydrated.blueBans,
          redBans: hydrated.redBans,
          pickLanes: hydrated.pickLanes,
          history: hydrated.history,
          blueWinRate: hydrated.blueWinRate,
          winHistory: hydrated.winHistory,
        },
      });
      setGlobalBans(remote.globalBans);
      setUseLookahead(Boolean(remote.useLookahead));
      setLeague(sanitizeLeague(remote.league));
      setFromTeamHistory(remote.fromTeamHistory === true);
      setSeriesGames(remote.seriesGames);
      if (storageKey !== null) saveLocalSession({ ...remote, parkedDrafts: unsavedDraftsRef.current }, storageKey);
    },
    [storageKey],
  );

  // On mount: synchronize with backend /draft/session so state survives browser cache clears or new windows
  useEffect(() => {
    if (!persistSession) {
      hasCompletedInitialSyncRef.current = true;
      return;
    }
    const ctrl = new AbortController();
    hasCompletedInitialSyncRef.current = false;
    async function syncFromServer() {
      try {
        const rawRemote = await getJson<DraftSessionPayload>("/draft/session", ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (rawRemote && rawRemote.updatedAt > lastSavedAtRef.current && !hasDirtyLocalChangesRef.current) {
          applyRemoteSession(rawRemote);
        } else if (rawRemote && rawRemote.updatedAt < lastSavedAtRef.current) {
          // The browser can hold a newer draft from a previous failed sync.
          lastSyncedSnapshotKeyRef.current = null;
          hasDirtyLocalChangesRef.current = true;
        }
      } catch (err) {
        if (!isAbortError(err)) {
          console.warn("Could not fetch /draft/session from server, using local storage:", err);
        }
      } finally {
        if (!ctrl.signal.aborted) {
          hasCompletedInitialSyncRef.current = true;
          if (hasDirtyLocalChangesRef.current) {
            setInitialSyncTick((t) => t + 1);
          }
        }
      }
    }
    syncFromServer();
    return () => ctrl.abort();
  }, [applyRemoteSession, persistSession]);

  const activePickLanes = useMemo(
    () => filterPickLanes(pickLanes, bluePicks, redPicks),
    [pickLanes, bluePicks, redPicks],
  );
  const draftToRecord = useMemo(
    () => ({ bluePicks, redPicks, blueBans, redBans, blueSideTeam: globalBans.blueSideTeam, pickLanes: activePickLanes }),
    [bluePicks, redPicks, blueBans, redBans, globalBans.blueSideTeam, activePickLanes],
  );

  const heroMap = useMemo(() => new Map(catalog.heroes.map((h) => [h.name, h])), [catalog.heroes]);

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
        false,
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
  const predictPayloadKey = useMemo(() => JSON.stringify(predictPayload), [predictPayload]);

  const serializedSyncIdentity = useMemo(() => {
    const syncIdentity = {
      stepIndex,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      pickLanes: activePickLanes,
      history: state.history,
      useLookahead,
      engine,
      league,
      globalBans: { ...globalBans, seriesTitle: normalizeHistoryName(globalBans.seriesTitle) },
      fromTeamHistory,
      seriesGames,
    };
    return { syncIdentity, syncIdentityKey: JSON.stringify(syncIdentity) };
  }, [
    stepIndex,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    activePickLanes,
    state.history,
    useLookahead,
    engine,
    league,
    globalBans,
    fromTeamHistory,
    seriesGames,
  ]);

  const serializedSyncState = useMemo(() => {
    const bodyWithoutTimestamp = {
      ...serializedSyncIdentity.syncIdentity,
      winHistory: state.winHistory.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)),
      blueWinRate: state.blueWinRate,
    };
    return { syncIdentityKey: serializedSyncIdentity.syncIdentityKey, bodyWithoutTimestamp };
  }, [serializedSyncIdentity, state.winHistory, state.blueWinRate]);

  // Persist every draft/series change to both localStorage (instant F5 reload) and backend disk (/draft/session)
  useEffect(() => {
    if (storageKey === null && !persistSession) return;
    const { syncIdentityKey, bodyWithoutTimestamp } = serializedSyncState;
    const shouldRecomputeLocalSnapshot =
      serializedSyncState !== lastProcessedSyncStateRef.current || lastLocalSnapshotKeyRef.current === null;
    const localSnapshot = shouldRecomputeLocalSnapshot
      ? { ...bodyWithoutTimestamp, parkedDrafts: unsavedDraftsRef.current }
      : null;
    const fullSnapshotKey = localSnapshot ? JSON.stringify(localSnapshot) : lastLocalSnapshotKeyRef.current!;

    if (isHydratingRemoteRef.current) {
      isHydratingRemoteRef.current = false;
      lastProcessedSyncStateRef.current = serializedSyncState;
      initialSnapshotKeyRef.current = syncIdentityKey;
      lastLocalSnapshotKeyRef.current = fullSnapshotKey;
      lastSyncedSnapshotKeyRef.current = syncIdentityKey;
      return;
    }

    if (initialSnapshotKeyRef.current === null) {
      initialSnapshotKeyRef.current = syncIdentityKey;
      lastLocalSnapshotKeyRef.current = fullSnapshotKey;
      lastSyncedSnapshotKeyRef.current = syncIdentityKey;
    }

    // In StrictMode or before initial GET /draft/session settles, ignore unchanged mount state
    if (persistSession && !hasCompletedInitialSyncRef.current && syncIdentityKey === initialSnapshotKeyRef.current) {
      lastProcessedSyncStateRef.current = serializedSyncState;
      return;
    }

    lastProcessedSyncStateRef.current = serializedSyncState;
    if (localSnapshot && fullSnapshotKey !== lastLocalSnapshotKeyRef.current) {
      lastLocalSnapshotKeyRef.current = fullSnapshotKey;
      const now = Math.max(Date.now(), lastSavedAtRef.current + 1);
      lastSavedAtRef.current = now;
      if (storageKey !== null) saveLocalSession({ ...localSnapshot, updatedAt: now }, storageKey);
    }

    if (!persistSession) return;

    // Wait for initial GET /draft/session before uploading to avoid overwriting newer remote state
    if (!hasCompletedInitialSyncRef.current) {
      hasDirtyLocalChangesRef.current = true;
      return;
    }

    // Skip redundant server PUT when the effective user draft state matches the last synced snapshot
    if (syncIdentityKey === lastSyncedSnapshotKeyRef.current) {
      hasDirtyLocalChangesRef.current = false;
      return;
    }

    // Defer remote PUT while GlobalBanModal is open or an uncached /predict call is in-flight
    // so the pick/ban and the resulting blueWinRate/winHistory coalesce into a single PUT.
    const isPredictNetworkPending =
      canPredict &&
      !pausePredict &&
      !conflictingHero &&
      !predictError &&
      (isLoading ||
        (lastPredictedKeyRef.current !== predictPayloadKey && !predictCacheRef.current.has(predictPayloadKey)));
    if (pausePredict || isPredictNetworkPending) {
      return;
    }
    hasDirtyLocalChangesRef.current = false;

    const payload: DraftSessionPayload = {
      ...bodyWithoutTimestamp,
      updatedAt: lastSavedAtRef.current || Date.now(),
    };

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      if (clearingSessionRef.current) return;
      // The server may apply this save even if a later change aborts it, so an undo back to the previous snapshot must save again.
      lastSyncedSnapshotKeyRef.current = null;
      const save = putJson<DraftSessionPayload>("/draft/session", payload, ctrl.signal);
      const settled: Promise<void> = save.then(
        () => undefined,
        () => undefined,
      ).finally(() => {
        if (inflightSessionSaveRef.current === settled) inflightSessionSaveRef.current = null;
      });
      inflightSessionSaveRef.current = settled;
      save
        .then((res) => {
          if (!ctrl.signal.aborted) {
            if (res && typeof res.updatedAt === "number" && res.updatedAt > payload.updatedAt) {
              applyRemoteSession(res);
            } else {
              lastSyncedSnapshotKeyRef.current = syncIdentityKey;
            }
            setSyncError(null);
          }
        })
        .catch((err) => {
          if (!isAbortError(err)) {
            console.warn("Could not persist /draft/session to server:", err);
            setSyncError(err instanceof ApiError && err.status === 422 && Array.isArray(err.detail)
              ? "ข้อมูลดราฟต์บางส่วนซิงก์ไม่ได้ — ข้อมูลยังอยู่ในเบราว์เซอร์นี้"
              : ["ซิงก์ข้อมูลขึ้นเซิร์ฟเวอร์ไม่สำเร็จ ({0}) — ข้อมูลถูกเก็บไว้ในเครื่องชั่วคราวแล้ว", err instanceof Error ? err.message : "Network error"]);
          }
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [
    canPredict,
    pausePredict,
    isLoading,
    predictError,
    conflictingHero,
    persistSession,
    storageKey,
    initialSyncTick,
    serializedSyncState,
    predictPayloadKey,
    applyRemoteSession,
  ]);

  // Fetch AI recommendations whenever the draft or lookahead setting changes.
  // Reuses exact payload cache (0 requests on no-op swaps/undo) and debounces rapid bursts.
  const hasPrediction = state.prediction !== EMPTY_PREDICTION;
  useEffect(() => {
    if (pausePredict || !canPredict || conflictingHero) return;
    const step = getCurrentDraftStep(stepIndex);
    const payloadKey = predictPayloadKey;

    function applyPrediction(data: DraftPredictionResponse) {
      lastPredictedKeyRef.current = payloadKey;
      if (!step) {
        // Draft is complete: only the final matchup win rate matters
        const finalWin = data.recommendations[0]?.predicted_win_rate_pct ?? null;
        if (finalWin === null) setPredictError("ยังประเมินดราฟต์ไม่ได้");
        dispatch({ type: "predicted", stepIndex, prediction: EMPTY_PREDICTION, blueWinRate: finalWin });
        return;
      }

      const missing = data.missing_ally_lanes ?? [];
      const poolLaneMap = poolContext.poolMode === "off" ? undefined : buildPoolHeroLaneMap(poolContext.allyPoolLanes);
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

      // Win estimate uses the model's own top choice, not the lane-adjusted one
      const top = data.recommendations[0];
      let blueWin: number | null = null;
      if (top) {
        const recWin = top.lookahead_win_rate_pct ?? top.predicted_win_rate_pct;
        blueWin = Number((step.side === "blue" ? recWin : 100.0 - recWin).toFixed(1));
      }
      dispatch({ type: "predicted", stepIndex, prediction, blueWinRate: blueWin });
    }

    const ctrl = new AbortController();
    const isRetry = predictRetryKey !== handledRetryKeyRef.current;
    handledRetryKeyRef.current = predictRetryKey;

    if (!isRetry) {
      if (lastPredictedKeyRef.current === payloadKey && (hasPrediction || !step)) {
        return;
      }
      const cached = predictCacheRef.current.get(payloadKey);
      if (cached) {
        const microTimer = window.setTimeout(() => {
          if (ctrl.signal.aborted) return;
          setPredictError(null);
          setIsLoading(false);
          applyPrediction(cached);
        }, 0);
        return () => {
          window.clearTimeout(microTimer);
          ctrl.abort();
        };
      }
    }

    const delayMs = isRetry ? 0 : 100;
    activePredictRequestRef.current = ctrl;

    const timer = window.setTimeout(async () => {
      if (ctrl.signal.aborted) return;
      setIsLoading(true);
      setPredictError(null);
      try {
        const data = await postJson<DraftPredictionResponse>("/predict", predictPayload, ctrl.signal);
        if (ctrl.signal.aborted) return;
        const cache = predictCacheRef.current;
        if (cache.size >= 64) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(payloadKey, data);
        applyPrediction(data);
      } catch (err) {
        if (isAbortError(err)) return;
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
        if (!ctrl.signal.aborted) setIsLoading(false);
      }
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [
    canPredict,
    pausePredict,
    conflictingHero,
    stepIndex,
    predictPayload,
    predictPayloadKey,
    poolContext,
    predictRetryKey,
    hasPrediction,
  ]);

  const retryPredict = useCallback(() => {
    setPredictError(null);
    setPredictRetryKey((k) => k + 1);
  }, []);

  const lockHero = useCallback(
    (hero: string, expectedStepIndex?: number) => {
      if (conflictingHero || unavailableHeroes.has(hero)) return;
      dispatch({ type: "lock", hero, expectedStepIndex });
    },
    [conflictingHero, unavailableHeroes],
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
    importSeriesGames,
    importDraft,
  } = useDraftSeriesActions({
    globalBans,
    fromTeamHistory,
    state,
    unsavedDraftsRef,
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
    useLookahead,
    isHydratingRemoteRef,
    lastSavedAtRef,
    storageKey,
  });

  const conflictError: Message | null = conflictingHero
    ? ["{0} ติด Global Ban แล้ว กดย้อนกลับไปก่อนเลือกหรือแบนฮีโร่ตัวนี้ แล้วดราฟต์ต่อ", displayName(conflictingHero)]
    : null;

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
    importSeriesGames,
    importDraft,
    unavailableHeroes,
    useLookahead,
    setUseLookahead,
    engine,
    league,
    setLeague,
    ...state.prediction,
    hasPrediction: state.prediction !== EMPTY_PREDICTION,
    blueWinRate: state.blueWinRate,
    winHistory: state.winHistory,
    isLoading: canPredict && !conflictingHero && isLoading,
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
