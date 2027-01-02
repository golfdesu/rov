import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { isRetryableApiError as isRetryable } from "../api/client";
import { registerAutoUpdateGuard } from "../utils/pwa";

export type VersionedSyncStatus = "local" | "loading" | "syncing" | "synced" | "error";

export const SYNC_LOAD_TIMEOUT_MS = 8000;
export const SYNC_RETRY_BASE_MS = 5000;
export const SYNC_RETRY_MAX_MS = 60_000;

export function syncRetryDelay(failures: number, baseMs = SYNC_RETRY_BASE_MS, maxMs = SYNC_RETRY_MAX_MS): number {
  return Math.min(maxMs, baseMs * 2 ** failures);
}

interface HydrateContext<TLocal> {
  atStart: TLocal;
  local: TLocal;
  dirty: boolean;
  editedWhileLoading: boolean;
  setDirty: (next: boolean) => void;
  setVersion: (version: number, unsynced?: boolean) => void;
}

interface VersionedSyncOptions<TLocal, TRemote> {
  enabled: boolean;
  scopeKey: string;
  localValue: TLocal;
  saveDebounceMs: number;
  loadTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Called synchronously when `markEdited` fires while enabled. */
  onMarkEdited?: (version: number) => void;
  /** Called when the synced version updates (e.g. to write a local storage sync marker). */
  onVersionChange?: (version: number, unsynced: boolean) => void;
  /** Initial server version before hydration (e.g. persisted marker version). */
  getInitialVersion?: () => number;
  loadRemote: (signal: AbortSignal) => Promise<TRemote>;
  /** Reconcile initial remote response against local state; returns resulting status. */
  onHydrate: (remote: TRemote, ctx: HydrateContext<TLocal>) => VersionedSyncStatus;
  /** Called if initial load fails or times out. */
  onHydrateError?: (ctx: { setDirty: (next: boolean) => void }) => VersionedSyncStatus;
  /** Called on tab refocus when clean; return remote version if adopted. */
  onRefocusRemote: (remote: TRemote, currentVersion: number) => number | null;
  saveRemote: (local: TLocal, baseVersion: number) => Promise<number>;
  /** Extract server's current remote payload from a 409 conflict error, or null if not a conflict. */
  extractConflict: (error: unknown) => { remote: TRemote; version: number } | null;
  onAdoptConflict: (remote: TRemote, version: number) => void;
}

/**
 * Shared optimistic-concurrency sync engine (remote-first hydration, serialized debounced saves,
 * 409 conflict adoption, exponential backoff retry, and visibility/online flush).
 */
export function useVersionedSync<TLocal, TRemote>({
  enabled,
  scopeKey,
  localValue,
  saveDebounceMs,
  loadTimeoutMs = SYNC_LOAD_TIMEOUT_MS,
  retryBaseMs = SYNC_RETRY_BASE_MS,
  retryMaxMs = SYNC_RETRY_MAX_MS,
  onMarkEdited,
  onVersionChange,
  getInitialVersion,
  loadRemote,
  onHydrate,
  onHydrateError,
  onRefocusRemote,
  saveRemote,
  extractConflict,
  onAdoptConflict,
}: VersionedSyncOptions<TLocal, TRemote>) {
  const [syncStatus, setSyncStatus] = useState<VersionedSyncStatus>(() => (enabled ? "loading" : "local"));
  const [serverReady, setServerReady] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const dirtyRef = useRef(false);
  const inFlightSavesRef = useRef(0);
  const editSeqRef = useRef(0);
  const sessionEpochRef = useRef(0);
  const failuresRef = useRef(0);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const remoteVersionRef = useRef(0);

  const getLocal = useEffectEvent(() => localValue);
  const emitVersionChange = useEffectEvent((version: number, unsynced: boolean) => {
    remoteVersionRef.current = version;
    onVersionChange?.(version, unsynced);
  });
  const readInitVersion = useEffectEvent(() => getInitialVersion?.() ?? 0);
  const doLoad = useEffectEvent((signal: AbortSignal) => loadRemote(signal));
  const handleHydrate = useEffectEvent((remote: TRemote, ctx: HydrateContext<TLocal>) => onHydrate(remote, ctx));
  const handleHydrateError = useEffectEvent((ctx: { setDirty: (next: boolean) => void }) =>
    onHydrateError ? onHydrateError(ctx) : ("error" as VersionedSyncStatus),
  );
  const handleRefocus = useEffectEvent((remote: TRemote, ver: number) => onRefocusRemote(remote, ver));
  const doSave = useEffectEvent((local: TLocal, baseVersion: number) => saveRemote(local, baseVersion));
  const parseConflict = useEffectEvent((error: unknown) => extractConflict(error));
  const adoptConflict = useEffectEvent((remote: TRemote, version: number) => onAdoptConflict(remote, version));

  useEffect(
    () => () => {
      sessionEpochRef.current += 1;
      window.clearTimeout(retryTimerRef.current);
    },
    [],
  );

  const markEdited = useCallback(() => {
    dirtyRef.current = true;
    editSeqRef.current += 1;
    if (enabled) {
      onMarkEdited?.(remoteVersionRef.current);
      setSyncStatus("syncing");
    }
  }, [enabled, onMarkEdited]);

  useEffect(() => {
    if (!enabled) return;
    return registerAutoUpdateGuard(() => !dirtyRef.current && inFlightSavesRef.current === 0);
  }, [enabled]);

  // Hydrate once per enabled session/scope
  useEffect(() => {
    sessionEpochRef.current += 1;
    inFlightSavesRef.current = 0;
    window.clearTimeout(retryTimerRef.current);
    if (!enabled) {
      dirtyRef.current = false;
      remoteVersionRef.current = 0;
      setServerReady(false);
      setSyncStatus("local");
      return;
    }

    const epoch = sessionEpochRef.current;
    const atStart = getLocal();
    const editSeqAtStart = editSeqRef.current;
    remoteVersionRef.current = readInitVersion();
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, loadTimeoutMs);

    setServerReady(false);
    setSyncStatus("loading");

    void doLoad(controller.signal)
      .then((remote) => {
        if (controller.signal.aborted || sessionEpochRef.current !== epoch) return;
        const status = handleHydrate(remote, {
          atStart,
          local: getLocal(),
          dirty: dirtyRef.current,
          editedWhileLoading: editSeqRef.current !== editSeqAtStart,
          setDirty: (next) => {
            dirtyRef.current = next;
          },
          setVersion: (version, unsynced = dirtyRef.current) => emitVersionChange(version, unsynced),
        });
        setSyncStatus(status);
        setServerReady(true);
      })
      .catch(() => {
        if (sessionEpochRef.current !== epoch || (controller.signal.aborted && !timedOut)) return;
        const status = handleHydrateError({
          setDirty: (next) => {
            dirtyRef.current = next;
          },
        });
        setSyncStatus(status);
        setServerReady(true);
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [enabled, scopeKey, loadTimeoutMs]);

  // Visibility refocus & online retry
  useEffect(() => {
    if (!enabled || !serverReady) return;
    const epoch = sessionEpochRef.current;
    let controller: AbortController | null = null;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (dirtyRef.current || inFlightSavesRef.current > 0) {
        if (dirtyRef.current) setRetryTick((tick) => tick + 1);
        return;
      }
      const startSeq = editSeqRef.current;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void doLoad(current.signal)
        .then((remote) => {
          if (
            current.signal.aborted ||
            sessionEpochRef.current !== epoch ||
            dirtyRef.current ||
            inFlightSavesRef.current > 0 ||
            editSeqRef.current !== startSeq
          ) {
            return;
          }
          const adoptedVersion = handleRefocus(remote, remoteVersionRef.current);
          if (adoptedVersion !== null) {
            emitVersionChange(adoptedVersion, false);
            setSyncStatus("synced");
          }
        })
        .catch(() => undefined);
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
  }, [enabled, serverReady]);

  // Debounced serialized save + 409 conflict resolution + exponential backoff
  useEffect(() => {
    if (!enabled || !serverReady || !dirtyRef.current) return;
    const saveEpoch = sessionEpochRef.current;
    const timer = window.setTimeout(() => {
      if (sessionEpochRef.current !== saveEpoch) return;
      dirtyRef.current = false;
      window.clearTimeout(retryTimerRef.current);
      const seq = editSeqRef.current;
      const snapshot = getLocal();
      inFlightSavesRef.current += 1;
      setSyncStatus("syncing");
      saveQueueRef.current = saveQueueRef.current
        .then(() => {
          if (sessionEpochRef.current !== saveEpoch) return null;
          return doSave(snapshot, remoteVersionRef.current);
        })
        .then((savedVersion) => {
          if (savedVersion === null || sessionEpochRef.current !== saveEpoch) return;
          failuresRef.current = 0;
          const newerEdit = seq !== editSeqRef.current;
          emitVersionChange(savedVersion, newerEdit);
          if (!newerEdit) setSyncStatus("synced");
        })
        .catch((error: unknown) => {
          if (sessionEpochRef.current !== saveEpoch) return;
          const newerEdit = seq !== editSeqRef.current;
          const conflict = parseConflict(error);
          if (conflict) {
            if (newerEdit) {
              emitVersionChange(conflict.version, true);
              dirtyRef.current = true;
              setSyncStatus("syncing");
              setRetryTick((tick) => tick + 1);
            } else {
              emitVersionChange(conflict.version, false);
              adoptConflict(conflict.remote, conflict.version);
              setSyncStatus("synced");
            }
            return;
          }
          if (newerEdit || !isRetryable(error)) {
            if (!newerEdit) setSyncStatus("error");
            return;
          }
          dirtyRef.current = true;
          setSyncStatus("error");
          const delay = syncRetryDelay(failuresRef.current, retryBaseMs, retryMaxMs);
          failuresRef.current += 1;
          window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => setRetryTick((tick) => tick + 1), delay);
        })
        .finally(() => {
          if (sessionEpochRef.current === saveEpoch) {
            inFlightSavesRef.current = Math.max(0, inFlightSavesRef.current - 1);
          }
        });
    }, saveDebounceMs);
    return () => window.clearTimeout(timer);
  }, [enabled, serverReady, localValue, retryTick, saveDebounceMs, retryBaseMs, retryMaxMs]);

  return { serverReady, syncStatus, markEdited };
}
