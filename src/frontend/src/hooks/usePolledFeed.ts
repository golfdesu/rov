import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

interface UsePolledFeedOptions<TScope, TData> {
  scope: TScope | null;
  minIntervalMs?: number;
  backgroundIntervalMs: number;
  /** Fetch immediately as a manual refresh (default true). */
  fetchOnMount?: boolean;
  /** Optional window event names that trigger an immediate refresh (e.g. `activepasschange`). */
  refreshEvents?: readonly string[];
  fetcher: (scope: TScope, signal: AbortSignal) => Promise<TData>;
  merge?: (prev: TData | null, next: TData) => TData;
}

/** Visibility-throttled periodic polling hook shared by Inbox, Announcements and Admin Notifications. */
export function usePolledFeed<TScope, TData>({
  scope,
  minIntervalMs = 60_000,
  backgroundIntervalMs,
  fetchOnMount = true,
  refreshEvents,
  fetcher,
  merge,
}: UsePolledFeedOptions<TScope, TData>) {
  const [feed, setFeed] = useState<{ scope: TScope; data: TData | null } | null>(null);
  const retryRef = useRef<(() => void) | null>(null);
  const current = scope != null && feed?.scope === scope ? feed : null;

  const runFetch = useEffectEvent((activeScope: TScope, signal: AbortSignal) => fetcher(activeScope, signal));
  const getMerge = useEffectEvent(() => merge);
  const eventsKey = refreshEvents?.join("|") ?? "";

  useEffect(() => {
    if (scope == null) return;
    const controller = new AbortController();
    let lastRefresh = -Infinity;
    let pending = false;

    const refresh = (manual = false) => {
      const now = performance.now();
      if (pending || (!manual && now - lastRefresh < minIntervalMs)) return;
      lastRefresh = now;
      pending = true;
      void runFetch(scope, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          const mergeFn = getMerge();
          setFeed((prev) => ({
            scope,
            data: mergeFn ? mergeFn(prev?.scope === scope ? prev.data : null, result) : result,
          }));
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setFeed((prev) => (prev?.scope === scope && prev.data ? prev : { scope, data: null }));
          }
        })
        .finally(() => {
          pending = false;
        });
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const refreshForced = () => refresh(true);

    retryRef.current = refreshForced;
    if (fetchOnMount) refresh(true);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const eventNames = eventsKey ? eventsKey.split("|") : [];
    for (const ev of eventNames) window.addEventListener(ev, refreshForced);
    const interval = window.setInterval(refreshWhenVisible, backgroundIntervalMs);
    return () => {
      controller.abort();
      retryRef.current = null;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      for (const ev of eventNames) window.removeEventListener(ev, refreshForced);
      window.clearInterval(interval);
    };
  }, [scope, minIntervalMs, backgroundIntervalMs, fetchOnMount, eventsKey]);

  const retry = useCallback(() => retryRef.current?.(), []);

  const updateData = useCallback(
    (updater: (prev: TData) => TData) => {
      if (scope == null) return;
      setFeed((prev) => {
        if (prev?.scope !== scope || !prev.data) return prev;
        return { scope, data: updater(prev.data) };
      });
    },
    [scope],
  );

  return {
    data: current?.data ?? null,
    loading: scope != null && current === null,
    failed: current !== null && current.data === null,
    retry,
    updateData,
  };
}
