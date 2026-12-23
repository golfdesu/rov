import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, isRetryableApiError as isRetryable } from "../api/client";
import { getTierLists, saveTierLists, type TierListsPayload } from "../api/tierLists";
import {
  countPlacedHeroes,
  type CustomTierListCollection,
  sanitizeTierListCollection,
} from "../utils/customTierList";

export type TierListSyncStatus = "local" | "loading" | "syncing" | "synced" | "error";

const LOAD_TIMEOUT_MS = 8000;
const SAVE_DEBOUNCE_MS = 400;
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 60_000;

function staleTierLists(error: unknown): CustomTierListCollection | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detail as { code?: string; current?: unknown } | null;
  if (detail?.code !== "stale_tier_lists") return null;
  return sanitizeTierListCollection(detail.current);
}

/** Same lists once both are cleaned the same way (key order and defaults included). */
function sameLists(a: CustomTierListCollection, b: CustomTierListCollection): boolean {
  const [x, y] = [sanitizeTierListCollection(a), sanitizeTierListCollection(b)];
  return x !== null && y !== null && x.activeId === y.activeId && JSON.stringify(x.lists) === JSON.stringify(y.lists);
}

interface UseTierListSyncOptions {
  enabled: boolean;
  userKey: string;
  collection: CustomTierListCollection;
  onRemoteCollection: (remote: CustomTierListCollection) => void;
}

/** Syncs multi-tier-list collections across devices for eligible paid accounts. */
export function useTierListSync({
  enabled,
  userKey,
  collection,
  onRemoteCollection,
}: UseTierListSyncOptions) {
  const [syncStatus, setSyncStatus] = useState<TierListSyncStatus>(() => (enabled ? "loading" : "local"));
  const [serverReady, setServerReady] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const dirtyRef = useRef(false);
  const editSeqRef = useRef(0);
  const sessionEpochRef = useRef(0);
  const failuresRef = useRef(0);
  const retryTimerRef = useRef<number | undefined>(undefined);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const remoteVersionRef = useRef(0);

  const onRemoteRef = useRef(onRemoteCollection);
  const collectionRef = useRef(collection);
  useEffect(() => {
    onRemoteRef.current = onRemoteCollection;
    collectionRef.current = collection;
  });

  useEffect(
    () => () => {
      sessionEpochRef.current += 1;
      window.clearTimeout(retryTimerRef.current);
    },
    [],
  );

  const markEdited = useCallback(() => {
    if (!enabled) return;
    dirtyRef.current = true;
    editSeqRef.current += 1;
    setSyncStatus("syncing");
  }, [enabled]);

  useEffect(() => {
    sessionEpochRef.current += 1;
    window.clearTimeout(retryTimerRef.current);
    if (!enabled) {
      dirtyRef.current = false;
      remoteVersionRef.current = 0;
      setServerReady(false);
      setSyncStatus("local");
      return;
    }

    const epoch = sessionEpochRef.current;
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LOAD_TIMEOUT_MS);

    setServerReady(false);
    setSyncStatus("loading");
    // What this device had before the account loaded, to tell an edit made while loading from an older copy.
    const atStart = collectionRef.current;
    const editSeqAtStart = editSeqRef.current;

    void getTierLists(controller.signal)
      .then((remotePayload) => {
        if (controller.signal.aborted || sessionEpochRef.current !== epoch) return;
        const remote = sanitizeTierListCollection(remotePayload);
        const remoteVersion = remotePayload.updatedAt ?? 0;
        remoteVersionRef.current = remoteVersion;

        const local = collectionRef.current;
        const localHasPlaced = local.lists.some((item) => countPlacedHeroes(item) > 0);
        // An edit made while loading stamps the local copy as new. When the account holds lists this device never
        // had, uploading would overwrite another device's work with an old copy plus that one edit.
        const editedWhileLoading = editSeqRef.current !== editSeqAtStart;
        const behindAccount =
          editedWhileLoading && remote !== null && remoteVersion > atStart.updatedAt && !sameLists(remote, atStart);

        if (behindAccount) {
          dirtyRef.current = false;
          onRemoteRef.current(remote);
          setSyncStatus("synced");
        } else if (!dirtyRef.current && remote && remoteVersion > local.updatedAt) {
          onRemoteRef.current(remote);
          setSyncStatus("synced");
        } else if (local.updatedAt > remoteVersion && (localHasPlaced || remoteVersion > 0)) {
          dirtyRef.current = true;
          setSyncStatus("syncing");
        } else {
          setSyncStatus(dirtyRef.current ? "syncing" : "synced");
        }
        setServerReady(true);
      })
      .catch(() => {
        if ((controller.signal.aborted && !timedOut) || sessionEpochRef.current !== epoch) return;
        setSyncStatus("error");
        setServerReady(true);
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [enabled, userKey]);

  useEffect(() => {
    if (!enabled || !serverReady) return;
    let controller: AbortController | null = null;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (dirtyRef.current) {
        setRetryTick((tick) => tick + 1);
        return;
      }
      controller?.abort();
      const current = new AbortController();
      controller = current;
      void getTierLists(current.signal)
        .then((remotePayload) => {
          if (current.signal.aborted || dirtyRef.current) return;
          const remote = sanitizeTierListCollection(remotePayload);
          if (remote && remote.updatedAt > remoteVersionRef.current) {
            remoteVersionRef.current = remote.updatedAt;
            onRemoteRef.current(remote);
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

  useEffect(() => {
    if (!enabled || !serverReady || !dirtyRef.current) return;
    const saveEpoch = sessionEpochRef.current;
    const timer = window.setTimeout(() => {
      if (sessionEpochRef.current !== saveEpoch) return;
      dirtyRef.current = false;
      window.clearTimeout(retryTimerRef.current);
      const seq = editSeqRef.current;
      const snapshot = collectionRef.current;
      const payload: TierListsPayload = {
        lists: snapshot.lists,
        activeId: snapshot.activeId,
        updatedAt: snapshot.updatedAt,
        baseUpdatedAt: remoteVersionRef.current || undefined,
      };
      setSyncStatus("syncing");
      saveQueueRef.current = saveQueueRef.current
        .then(() => {
          if (sessionEpochRef.current !== saveEpoch) return null;
          return saveTierLists(payload);
        })
        .then((saved) => {
          if (!saved || sessionEpochRef.current !== saveEpoch) return;
          failuresRef.current = 0;
          remoteVersionRef.current = saved.updatedAt ?? snapshot.updatedAt;
          if (seq === editSeqRef.current) {
            setSyncStatus("synced");
          }
        })
        .catch((error: unknown) => {
          if (sessionEpochRef.current !== saveEpoch) return;
          const newerEdit = seq !== editSeqRef.current;
          const current = staleTierLists(error);
          if (current) {
            remoteVersionRef.current = current.updatedAt;
            if (newerEdit) {
              dirtyRef.current = true;
              setSyncStatus("syncing");
              setRetryTick((tick) => tick + 1);
            } else {
              onRemoteRef.current(current);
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
          const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** failuresRef.current);
          failuresRef.current += 1;
          window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => setRetryTick((tick) => tick + 1), delay);
        });
    }, SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, serverReady, collection, retryTick]);

  return { syncStatus, markEdited };
}
