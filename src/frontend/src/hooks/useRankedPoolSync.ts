import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, isRetryableApiError as isRetryable } from "../api/client";
import { getRankedPool, type RankedPoolMode, type RankedPoolPayload, saveRankedPool } from "../api/ranked";
import type { LaneKey } from "../types/draft";
import { browserStorage } from "../utils/storage";

export interface RankPreferences {
  position: LaneKey;
  mode: RankedPoolMode;
  localPools: Partial<Record<LaneKey, string[]>>;
}

const POOL_LOAD_TIMEOUT_MS = 8000;
const SAVE_DEBOUNCE_MS = 250;
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 60_000;

/** Survives a reload: the last server version this browser saw, and whether local edits are still unsaved. */
interface PoolSyncMarker {
  version: number;
  unsynced: boolean;
}

const markerKey = (scope: string) => `minidraft_rank_sync_v1:${scope}`;

function readMarker(scope: string): PoolSyncMarker {
  try {
    const raw = JSON.parse(browserStorage.getItem(markerKey(scope)) ?? "null") as Partial<PoolSyncMarker> | null;
    const version = raw?.version;
    return {
      version: typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : 0,
      unsynced: raw?.unsynced === true,
    };
  } catch {
    return { version: 0, unsynced: false };
  }
}

function writeMarker(scope: string, marker: PoolSyncMarker): void {
  try {
    browserStorage.setItem(markerKey(scope), JSON.stringify(marker));
  } catch {
    // Without storage an unsaved edit is still retried while this page stays open.
  }
}

function staleRankedPool(error: unknown): RankedPoolPayload | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detail as { code?: string; current?: RankedPoolPayload } | null;
  return detail?.code === "stale_ranked_pool" && detail.current ? detail.current : null;
}

interface RankedPoolSyncOptions {
  scope: string;
  signedIn: boolean;
  preferences: RankPreferences;
  /** Shows a pool loaded from the account (initial load, tab refocus, or a rejected stale save). */
  onRemotePool: (remote: RankedPoolPayload) => void;
}

/** Keeps the Ranked position, pool mode and comfort pool in sync with the signed-in account. */
export function useRankedPoolSync({ scope, signedIn, preferences, onRemotePool }: RankedPoolSyncOptions) {
  const [serverReady, setServerReady] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const dirtyRef = useRef(false);
  const editSeqRef = useRef(0);
  const sessionEpochRef = useRef(0);
  const failuresRef = useRef(0);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const remoteVersionRef = useRef(0);

  const onRemotePoolRef = useRef(onRemotePool);
  const preferencesRef = useRef(preferences);
  useEffect(() => {
    onRemotePoolRef.current = onRemotePool;
    preferencesRef.current = preferences;
  });

  const setSynced = useCallback((version: number, unsynced: boolean) => {
    remoteVersionRef.current = version;
    writeMarker(scope, { version, unsynced });
  }, [scope]);

  const adoptRemote = useCallback((remote: RankedPoolPayload) => {
    setSynced(remote.updated_at ?? 0, false);
    if ((remote.updated_at ?? 0) > 0) onRemotePoolRef.current(remote);
  }, [setSynced]);

  /** Call before every user edit of the preferences. */
  const markEdited = useCallback(() => {
    dirtyRef.current = true;
    editSeqRef.current += 1;
    if (signedIn) writeMarker(scope, { version: remoteVersionRef.current, unsynced: true });
  }, [scope, signedIn]);

  useEffect(
    () => () => {
      sessionEpochRef.current += 1;
      window.clearTimeout(retryTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    sessionEpochRef.current += 1;
    window.clearTimeout(retryTimerRef.current);
    if (!signedIn) {
      setServerReady(false);
      dirtyRef.current = false;
      remoteVersionRef.current = 0;
      return;
    }
    const epoch = sessionEpochRef.current;
    const marker = readMarker(scope);
    const atStart = preferencesRef.current;
    remoteVersionRef.current = marker.version;
    const controller = new AbortController();
    let timedOut = false;
    // A hanging request must not keep the comfort-pick editor disabled.
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, POOL_LOAD_TIMEOUT_MS);
    setServerReady(false);
    void getRankedPool(controller.signal).then((remote) => {
      if (controller.signal.aborted || sessionEpochRef.current !== epoch) return;
      const remoteVersion = remote.updated_at ?? 0;
      // An edit left unsaved by an earlier visit still applies unless another device saved since then.
      if (marker.unsynced && remoteVersion === marker.version) dirtyRef.current = true;
      if (!dirtyRef.current && remoteVersion > 0) {
        adoptRemote(remote);
      } else if (remoteVersion > marker.version) {
        // The position or pool mode was tapped before the account loaded. This device never had the account's
        // current heroes, so keep only the tapped setting and take everything else from the account.
        const { position, mode } = preferencesRef.current;
        setSynced(remoteVersion, true);
        onRemotePoolRef.current({
          ...remote,
          position: position === atStart.position ? remote.position : position,
          mode: mode === atStart.mode ? remote.mode : mode,
        });
      } else {
        if (remoteVersion === 0 && Object.values(preferences.localPools).some((arr) => (arr?.length ?? 0) > 0)) {
          dirtyRef.current = true;
        }
        setSynced(remoteVersion, dirtyRef.current);
      }
      setServerReady(true);
    }).catch(() => {
      if (sessionEpochRef.current !== epoch || (controller.signal.aborted && !timedOut)) return;
      if (marker.unsynced) dirtyRef.current = true;
      setServerReady(true);
    }).finally(() => window.clearTimeout(timeout));
    return () => { window.clearTimeout(timeout); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hydrate once per signed-in session/scope mount
  }, [signedIn, scope]);

  useEffect(() => {
    if (!signedIn || !serverReady) return;
    const epoch = sessionEpochRef.current;
    let controller: AbortController | null = null;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (dirtyRef.current) {
        setRetryTick((tick) => tick + 1);
        return;
      }
      // Another tab or device may have changed the pool while this one was hidden.
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void getRankedPool(current.signal).then((remote) => {
        if (current.signal.aborted || sessionEpochRef.current !== epoch || dirtyRef.current) return;
        if ((remote.updated_at ?? 0) > remoteVersionRef.current) adoptRemote(remote);
      }).catch(() => undefined);
    };
    const retryOnline = () => {
      if (dirtyRef.current) setRetryTick((tick) => tick + 1);
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", retryOnline);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", retryOnline);
      controller?.abort();
    };
  }, [signedIn, serverReady, adoptRemote]);

  useEffect(() => {
    if (!signedIn || !serverReady || !dirtyRef.current) return;
    const epoch = sessionEpochRef.current;
    const timer = window.setTimeout(() => {
      if (sessionEpochRef.current !== epoch) return;
      dirtyRef.current = false;
      window.clearTimeout(retryTimerRef.current);
      const seq = editSeqRef.current;
      const payload = {
        position: preferences.position,
        mode: preferences.mode,
        lanes: preferences.localPools,
      };
      saveQueueRef.current = saveQueueRef.current
        .then(() => {
          if (sessionEpochRef.current !== epoch) return null;
          return saveRankedPool({ ...payload, base_updated_at: remoteVersionRef.current || undefined });
        })
        .then((saved) => {
          if (!saved || sessionEpochRef.current !== epoch) return;
          failuresRef.current = 0;
          setSynced(saved.updated_at ?? remoteVersionRef.current, seq !== editSeqRef.current);
        })
        .catch((error: unknown) => {
          if (sessionEpochRef.current !== epoch) return;
          const newerEdit = seq !== editSeqRef.current;
          const current = staleRankedPool(error);
          if (current) {
            // A newer pool was saved elsewhere: adopt it instead of overwriting it. If the user kept editing
            // while this save was in flight, their newer edit is queued, so base it on the server's current
            // version instead of the stale one, or it would also be rejected and then replaced.
            if (newerEdit) setSynced(current.updated_at ?? remoteVersionRef.current, true);
            else adoptRemote(current);
            return;
          }
          // A newer edit has its own save on the way. Otherwise keep this one and try again later.
          if (newerEdit || !isRetryable(error)) return;
          dirtyRef.current = true;
          const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** failuresRef.current);
          failuresRef.current += 1;
          window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => setRetryTick((tick) => tick + 1), delay);
        });
    }, SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [signedIn, serverReady, preferences, retryTick, setSynced, adoptRemote]);

  return { poolLoading: signedIn && !serverReady, markEdited };
}
