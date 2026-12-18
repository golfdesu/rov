import {
  type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState,
} from "react";
import { ApiError, getJson, isAbortError, putJson } from "../api/client";
import type { Message } from "../i18n/language";
import type {
  DraftPredictionResponse,
  DraftSessionPayload,
  GlobalBanState,
  LaneKey,
  LeagueCode,
  RecordedDraftGame,
} from "../types/draft";
import {
  type DraftAction, type DraftMachineState, getGameSeriesKey, laneBoardKey, normalizeHistoryName, resolveSeriesKey,
  syncSeriesGlobalBans,
} from "../utils/draft";
import {
  initMachineState,
  type LocalDraftSession,
  MAX_SERIES_GAMES,
  normalizeSessionPayload,
  type RemovedGames,
  sanitizeLeague,
  saveLocalSession,
} from "../utils/draftSession";
import { type DraftSyncState, fingerprintGames, isLessComplete, mergeSeriesGames } from "../utils/draftSync";

const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 60_000;
const INITIAL_PREDICT_WAIT_MS = 1000;
const MAX_SENT_VERSIONS = 20;
const HISTORY_FULL: Message = "ประวัติส่วนตัวเต็มแล้ว ลบเกมเดิมก่อนบันทึก";

const retryDelay = (failures: number) => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** failures);
const networkMessage = (err: unknown): Message => [
  "ซิงก์ข้อมูลขึ้นเซิร์ฟเวอร์ไม่สำเร็จ ({0}) — ข้อมูลถูกเก็บไว้ในเครื่องชั่วคราวแล้ว",
  err instanceof Error ? err.message : "Network error",
];

/** Network drops, rate limits and server errors may succeed later; a rejected request will not. */
function isRetryable(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 429 || error.status >= 500;
}

function staleSession(error: unknown): DraftSessionPayload | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detail as { code?: string; current?: DraftSessionPayload } | null;
  return detail?.code === "stale_draft_session" && detail.current ? detail.current : null;
}

interface DraftSessionSyncOptions {
  persistSession: boolean;
  storageKey: string | null;
  initialSession: LocalDraftSession | null;
  personalHistoryLimit: number | undefined;
  state: DraftMachineState;
  activePickLanes: Record<string, LaneKey>;
  globalBans: GlobalBanState;
  engine: "sota";
  league: LeagueCode;
  fromTeamHistory: boolean;
  seriesGames: RecordedDraftGame[];
  unsavedDraftsRef: RefObject<NonNullable<LocalDraftSession["parkedDrafts"]>>;
  removedGamesRef: RefObject<RemovedGames>;
  dispatch: Dispatch<DraftAction>;
  setGlobalBans: Dispatch<SetStateAction<GlobalBanState>>;
  setLeague: Dispatch<SetStateAction<LeagueCode>>;
  setFromTeamHistory: Dispatch<SetStateAction<boolean>>;
  setSeriesGames: Dispatch<SetStateAction<RecordedDraftGame[]>>;
  setSyncError: Dispatch<SetStateAction<Message | null>>;
  canPredict: boolean;
  pausePredict: boolean;
  isLoading: boolean;
  predictError: Message | null;
  conflictingHero: string | undefined;
  predictPayloadKey: string;
  lastPredictedKeyRef: RefObject<string | null>;
  predictCacheRef: RefObject<Map<string, DraftPredictionResponse>>;
}

/**
 * Keeps the draft session in local storage and, when signed in, on the account.
 *
 * Every save names the server version it is based on and the versions sent since, because a quick next pick
 * drops the reply of the save before it. If another tab or device saved since then, the server
 * refuses it and the saved games of both sides are merged, so neither side can erase the other's history.
 * Nothing is uploaded until the account's copy has been read once.
 */
export function useDraftSessionSync({
  persistSession, storageKey, initialSession, personalHistoryLimit,
  state, activePickLanes, globalBans, engine, league, fromTeamHistory, seriesGames, unsavedDraftsRef,
  removedGamesRef, dispatch, setGlobalBans, setLeague, setFromTeamHistory, setSeriesGames, setSyncError,
  canPredict, pausePredict, isLoading, predictError, conflictingHero, predictPayloadKey, lastPredictedKeyRef, predictCacheRef,
}: DraftSessionSyncOptions) {
  const { stepIndex, bluePicks, redPicks, blueBans, redBans } = state;

  const lastSavedAtRef = useRef<number>(initialSession?.updatedAt ?? 0);
  const isHydratingRemoteRef = useRef<boolean>(false);
  const saveAfterHydrateRef = useRef<boolean>(false);
  const initialSnapshotKeyRef = useRef<string | null>(null);
  const lastLocalSnapshotKeyRef = useRef<string | null>(null);
  const lastProcessedSyncStateRef = useRef<unknown>(null);
  const lastSyncedSnapshotKeyRef = useRef<string | null>(null);
  const hasCompletedInitialSyncRef = useRef<boolean>(!persistSession);
  const hasDirtyLocalChangesRef = useRef<boolean>(false);
  const keepSyncErrorRef = useRef<boolean>(false);
  const saveFailuresRef = useRef<number>(0);
  const saveRetryTimerRef = useRef<number | undefined>(undefined);
  // A clear must reach the server after any session save already sent, and no debounced save may start
  // while it runs, or the older save could land after the server's tombstone and bring the draft back.
  const inflightSessionSaveRef = useRef<Promise<void> | null>(null);
  const clearingSessionRef = useRef<boolean>(false);
  const [syncTick, setSyncTick] = useState(0);
  const [initialPredictionReady, setInitialPredictionReady] = useState(!persistSession);

  // Sessions stored before sync state existed are assumed to match the version they were stamped with.
  const syncRef = useRef<DraftSyncState | null>(null);
  if (syncRef.current === null) {
    const stored = initialSession?.sync;
    syncRef.current = stored
      ? { ...stored, sent: [...stored.sent, initialSession.updatedAt] }
      : { base: initialSession?.updatedAt ?? 0, sent: [], games: fingerprintGames(initialSession?.seriesGames ?? []) };
  }
  const hasStoredSync = Boolean(initialSession?.sync);

  const latestRef = useRef({ state, seriesGames, personalHistoryLimit });
  useEffect(() => {
    latestRef.current = { state, seriesGames, personalHistoryLimit };
  });

  /** Replaces the board with the account's copy. Pass `games` to keep a merged history and upload it. */
  const applyRemoteSession = useCallback(
    (rawRemote: DraftSessionPayload, games?: RecordedDraftGame[]) => {
      const remote = normalizeSessionPayload(rawRemote);
      syncRef.current = { base: remote.updatedAt, sent: [], games: fingerprintGames(remote.seriesGames) };
      const session = games
        ? { ...remote, seriesGames: games, updatedAt: Math.max(Date.now(), remote.updatedAt + 1) }
        : remote;
      isHydratingRemoteRef.current = true;
      saveAfterHydrateRef.current = games !== undefined;
      hasDirtyLocalChangesRef.current = games !== undefined;
      lastSavedAtRef.current = session.updatedAt;
      const hydrated = initMachineState(session);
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
          shownLanes: session.shownLanes,
        },
      });
      setGlobalBans(session.globalBans);
      setLeague(sanitizeLeague(session.league));
      setFromTeamHistory(session.fromTeamHistory === true);
      setSeriesGames(session.seriesGames);
      if (storageKey !== null) {
        saveLocalSession({ ...session, parkedDrafts: unsavedDraftsRef.current, sync: syncRef.current }, storageKey);
      }
    },
    [storageKey, unsavedDraftsRef, dispatch, setGlobalBans, setLeague, setFromTeamHistory, setSeriesGames],
  );

  /** Uploads the current state again, based on the newest known server version. */
  const requestSave = useCallback(() => {
    lastSyncedSnapshotKeyRef.current = null;
    hasDirtyLocalChangesRef.current = true;
    setSyncTick((tick) => tick + 1);
  }, []);

  /** Takes in a copy read from the server without losing games saved on either side. */
  const reconcile = useCallback(
    (rawRemote: DraftSessionPayload, isFirstLoad: boolean) => {
      const remote = normalizeSessionPayload(rawRemote);
      const sync = syncRef.current!;
      const localVersion = lastSavedAtRef.current;
      const unknownBase = isFirstLoad && !hasStoredSync && remote.updatedAt < sync.base;
      if (!unknownBase && (remote.updatedAt <= sync.base || sync.sent.includes(remote.updatedAt))) {
        // Nobody else saved: what is on this device continues the server's version.
        syncRef.current = { base: remote.updatedAt, sent: [], games: fingerprintGames(remote.seriesGames) };
        if (localVersion > remote.updatedAt) requestSave();
        return;
      }
      const isDirty = hasDirtyLocalChangesRef.current || (isFirstLoad && localVersion !== sync.base);
      if (!isDirty && !unknownBase) {
        applyRemoteSession(remote);
        return;
      }

      const { state: board, seriesGames: localGames, personalHistoryLimit: limit } = latestRef.current;
      const { games, dropped } = mergeSeriesGames(
        unknownBase ? {} : sync.games, localGames, remote.seriesGames, limit ?? MAX_SERIES_GAMES,
      );
      // Edits made before the account loaded must not replace a fuller board from another device.
      if (isFirstLoad && isLessComplete(board, remote)) {
        applyRemoteSession(remote, games);
      } else {
        syncRef.current = { base: remote.updatedAt, sent: [], games: fingerprintGames(remote.seriesGames) };
        lastSavedAtRef.current = Math.max(Date.now(), localVersion, remote.updatedAt + 1);
        setSeriesGames(games);
        requestSave();
      }
      if (dropped > 0) {
        keepSyncErrorRef.current = true;
        setSyncError(HISTORY_FULL);
      }
    },
    [applyRemoteSession, requestSave, hasStoredSync, setSeriesGames, setSyncError],
  );
  /** Takes in the session the server returned after restoring deleted games. */
  const applyRestoredGames = useCallback(
    (ids: string[], rawRemote: DraftSessionPayload) => {
      const remote = normalizeSessionPayload(rawRemote);
      // If the reply to a deletion got lost, the merge must not take the restored game for a deleted one.
      for (const id of ids) {
        delete syncRef.current!.games[id];
        delete removedGamesRef.current[id];
      }
      const updatesGlobalBans =
        !fromTeamHistory &&
        remote.seriesGames.some(
          (game) => ids.includes(game.id) && getGameSeriesKey(game) === resolveSeriesKey(remote.globalBans),
        );
      if (hasDirtyLocalChangesRef.current) reconcile(remote, false);
      else applyRemoteSession(remote, updatesGlobalBans ? remote.seriesGames : undefined);
      if (fromTeamHistory) return;
      setGlobalBans((bans) =>
        remote.seriesGames.some((game) => ids.includes(game.id) && getGameSeriesKey(game) === resolveSeriesKey(bans))
          ? { ...bans, ...syncSeriesGlobalBans(bans, remote.seriesGames, bans.gameNumber) }
          : bans,
      );
    },
    [applyRemoteSession, reconcile, fromTeamHistory, setGlobalBans, removedGamesRef],
  );
  const reconcileRef = useRef(reconcile);
  useEffect(() => {
    reconcileRef.current = reconcile;
  });

  // Read the account's copy on mount and again whenever the tab comes back, so state survives browser cache
  // clears and a tab left open picks up what other devices saved.
  useEffect(() => {
    if (!persistSession) {
      hasCompletedInitialSyncRef.current = true;
      setInitialPredictionReady(true);
      return;
    }
    hasCompletedInitialSyncRef.current = false;
    setInitialPredictionReady(false);
    // Prefer the hydrated board, but keep the local board usable if the session read is slow.
    const predictTimer = window.setTimeout(() => setInitialPredictionReady(true), INITIAL_PREDICT_WAIT_MS);
    let controller: AbortController | null = null;
    let retryTimer: number | undefined;
    let failures = 0;

    const load = async () => {
      window.clearTimeout(retryTimer);
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const isFirstLoad = !hasCompletedInitialSyncRef.current;
      const versionAtStart = lastSavedAtRef.current;
      try {
        const remote = await getJson<DraftSessionPayload>("/draft/session", current.signal);
        if (current.signal.aborted) return;
        if (isFirstLoad) {
          hasCompletedInitialSyncRef.current = true;
          reconcileRef.current(remote, true);
          window.clearTimeout(predictTimer);
          setInitialPredictionReady(true);
          setSyncError(null);
        } else if (
          !hasDirtyLocalChangesRef.current && !inflightSessionSaveRef.current && !clearingSessionRef.current &&
          lastSavedAtRef.current === versionAtStart && remote.updatedAt > syncRef.current!.base
        ) {
          reconcileRef.current(remote, false);
        }
      } catch (err) {
        if (current.signal.aborted || isAbortError(err) || !isFirstLoad) return;
        window.clearTimeout(predictTimer);
        setInitialPredictionReady(true);
        console.warn("Could not fetch /draft/session from server, using local storage:", err);
        if (hasDirtyLocalChangesRef.current) setSyncError(networkMessage(err));
        if (!isRetryable(err)) return;
        retryTimer = window.setTimeout(() => void load(), retryDelay(failures));
        failures += 1;
      }
    };
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (hasCompletedInitialSyncRef.current && hasDirtyLocalChangesRef.current) setSyncTick((tick) => tick + 1);
      else void load();
    };

    void load();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.clearTimeout(predictTimer);
      window.clearTimeout(retryTimer);
      window.clearTimeout(saveRetryTimerRef.current);
      controller?.abort();
    };
  }, [persistSession, setSyncError]);

  const teamGameLanes =
    fromTeamHistory && state.loadedLanes?.board === laneBoardKey({ bluePicks, redPicks, pickLanes: activePickLanes })
      ? state.loadedLanes.lanes
      : undefined;
  const serializedSyncIdentity = useMemo(() => {
    const syncIdentity = {
      stepIndex,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      pickLanes: activePickLanes,
      history: state.history,
      engine,
      league,
      globalBans: { ...globalBans, seriesTitle: normalizeHistoryName(globalBans.seriesTitle) },
      fromTeamHistory,
      shownLanes: teamGameLanes,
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
    engine,
    league,
    globalBans,
    fromTeamHistory,
    teamGameLanes,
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
      ? { ...bodyWithoutTimestamp, parkedDrafts: unsavedDraftsRef.current, removedGames: removedGamesRef.current }
      : null;
    const fullSnapshotKey = localSnapshot ? JSON.stringify(localSnapshot) : lastLocalSnapshotKeyRef.current!;

    if (isHydratingRemoteRef.current) {
      isHydratingRemoteRef.current = false;
      lastProcessedSyncStateRef.current = serializedSyncState;
      initialSnapshotKeyRef.current = syncIdentityKey;
      lastLocalSnapshotKeyRef.current = fullSnapshotKey;
      lastSyncedSnapshotKeyRef.current = syncIdentityKey;
      if (saveAfterHydrateRef.current) {
        saveAfterHydrateRef.current = false;
        requestSave();
      }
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
      if (storageKey !== null) {
        saveLocalSession(
          { ...localSnapshot, updatedAt: now, sync: persistSession ? syncRef.current! : undefined }, storageKey,
        );
      }
    }

    if (!persistSession) return;

    // Never upload before the account's copy has been read: this device may hold an empty or old one.
    if (!hasCompletedInitialSyncRef.current) {
      hasDirtyLocalChangesRef.current = true;
      return;
    }

    // Skip redundant server PUT when the effective user draft state matches the last synced snapshot
    if (syncIdentityKey === lastSyncedSnapshotKeyRef.current) {
      hasDirtyLocalChangesRef.current = false;
      return;
    }
    hasDirtyLocalChangesRef.current = true;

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

    const payload: DraftSessionPayload = {
      ...bodyWithoutTimestamp,
      updatedAt: lastSavedAtRef.current || Date.now(),
    };

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      if (clearingSessionRef.current) return;
      window.clearTimeout(saveRetryTimerRef.current);
      // The server may apply this save even if a later change aborts it, so an undo back to the previous snapshot must save again.
      lastSyncedSnapshotKeyRef.current = null;
      const sync = syncRef.current!;
      sync.sent = [...sync.sent, payload.updatedAt].slice(-MAX_SENT_VERSIONS);
      const removedGames = removedGamesRef.current;
      const save = putJson<DraftSessionPayload>(
        "/draft/session", { ...payload, baseUpdatedAt: sync.base, sentVersions: sync.sent, removedGames }, ctrl.signal,
      );
      const settled: Promise<void> = save.then(
        () => undefined,
        () => undefined,
      ).finally(() => {
        if (inflightSessionSaveRef.current === settled) inflightSessionSaveRef.current = null;
      });
      inflightSessionSaveRef.current = settled;
      save
        .then((res) => {
          if (ctrl.signal.aborted) return;
          saveFailuresRef.current = 0;
          if (res && typeof res.updatedAt === "number" && res.updatedAt > payload.updatedAt) {
            // A newer copy won: keep the deletions for the merged save that follows.
            reconcileRef.current(res, false);
          } else {
            if (removedGamesRef.current === removedGames) removedGamesRef.current = {};
            lastSyncedSnapshotKeyRef.current = syncIdentityKey;
            hasDirtyLocalChangesRef.current = false;
            // The server replaces a version from a clock running ahead with its own; that stored version is the base,
            // so a later save from another device still counts as newer.
            const stored = res && typeof res.updatedAt === "number" ? res.updatedAt : payload.updatedAt;
            syncRef.current = { base: stored, sent: [], games: fingerprintGames(payload.seriesGames) };
            if (storageKey !== null && lastSavedAtRef.current === payload.updatedAt) {
              saveLocalSession(
                { ...payload, parkedDrafts: unsavedDraftsRef.current, sync: syncRef.current }, storageKey,
              );
            }
          }
          if (keepSyncErrorRef.current) keepSyncErrorRef.current = false;
          else setSyncError(null);
        })
        .catch((err) => {
          if (ctrl.signal.aborted || isAbortError(err)) return;
          const current = staleSession(err);
          if (current) {
            reconcileRef.current(current, false);
            return;
          }
          console.warn("Could not persist /draft/session to server:", err);
          setSyncError(err instanceof ApiError && err.status === 422 && Array.isArray(err.detail)
            ? "ข้อมูลดราฟต์บางส่วนซิงก์ไม่ได้ — ข้อมูลยังอยู่ในเบราว์เซอร์นี้"
            : networkMessage(err));
          if (!isRetryable(err)) return;
          saveRetryTimerRef.current = window.setTimeout(
            () => setSyncTick((tick) => tick + 1), retryDelay(saveFailuresRef.current),
          );
          saveFailuresRef.current += 1;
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
    syncTick,
    serializedSyncState,
    predictPayloadKey,
    lastPredictedKeyRef,
    predictCacheRef,
    removedGamesRef,
    unsavedDraftsRef,
    requestSave,
    setSyncError,
  ]);

  return { applyRemoteSession, applyRestoredGames, clearingSessionRef, inflightSessionSaveRef, isHydratingRemoteRef, lastSavedAtRef, initialPredictionReady };
}
