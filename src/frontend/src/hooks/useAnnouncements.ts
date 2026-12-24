import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getJson } from "../api/client";
import type { AnnouncementsResponse, SiteAnnouncement } from "../types/announcements";
import { browserStorage } from "../utils/storage";

const DISMISSED_KEY_PREFIX = "minidraft_dismissed_announcements_v1:";
const MIN_REFRESH_INTERVAL = 60_000;
const BACKGROUND_REFRESH_INTERVAL = 5 * 60_000;

function readDismissedIds(storageScope: string | null): number[] {
  if (!storageScope) return [];
  try {
    const raw: unknown = JSON.parse(browserStorage.getItem(`${DISMISSED_KEY_PREFIX}${storageScope}`) ?? "[]");
    return Array.isArray(raw) ? raw.filter((id): id is number => Number.isSafeInteger(id)) : [];
  } catch {
    return [];
  }
}

function writeDismissedIds(storageScope: string, ids: number[]): void {
  try {
    browserStorage.setItem(`${DISMISSED_KEY_PREFIX}${storageScope}`, JSON.stringify(ids.slice(-200)));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function useAnnouncements(fetchScope: string | null, storageScope: string | null) {
  const [feed, setFeed] = useState<{ scope: string; items: SiteAnnouncement[] | null } | null>(null);
  const [dismissedByScope, setDismissedByScope] = useState<Record<string, number[]>>({});
  const retryRef = useRef<(() => void) | null>(null);
  const current = fetchScope !== null && feed?.scope === fetchScope ? feed : null;

  useEffect(() => {
    if (fetchScope === null) return;
    const controller = new AbortController();
    let lastRefresh = -Infinity;
    let pending = false;

    const refresh = (manual = false) => {
      const now = performance.now();
      if (pending || (!manual && now - lastRefresh < MIN_REFRESH_INTERVAL)) return;
      lastRefresh = now;
      pending = true;
      void getJson<AnnouncementsResponse>("/announcements", controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setFeed({ scope: fetchScope, items: res.announcements ?? [] });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setFeed((prev) => (prev?.scope === fetchScope && prev.items ? prev : { scope: fetchScope, items: null }));
          }
        })
        .finally(() => {
          pending = false;
        });
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const refreshOnPassChange = () => refresh(true);

    retryRef.current = () => refresh(true);
    refresh(true);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("activepasschange", refreshOnPassChange);
    const interval = window.setInterval(refreshWhenVisible, BACKGROUND_REFRESH_INTERVAL);
    return () => {
      controller.abort();
      retryRef.current = null;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("activepasschange", refreshOnPassChange);
      window.clearInterval(interval);
    };
  }, [fetchScope]);

  const retry = useCallback(() => retryRef.current?.(), []);

  const dismissedSet = useMemo(() => {
    if (!storageScope) return new Set<number>();
    const stored = dismissedByScope[storageScope] ?? readDismissedIds(storageScope);
    return new Set(stored);
  }, [dismissedByScope, storageScope]);

  const dismissedByScopeRef = useRef<Record<string, number[]>>({});
  const dismissIds = useCallback(
    (ids: number[]) => {
      if (!storageScope || ids.length === 0) return;
      const base = dismissedByScopeRef.current[storageScope] ?? readDismissedIds(storageScope);
      const next = [...new Set([...base, ...ids])].slice(-200);
      dismissedByScopeRef.current = { ...dismissedByScopeRef.current, [storageScope]: next };
      writeDismissedIds(storageScope, next);
      setDismissedByScope((prev) => ({ ...prev, [storageScope]: next }));
    },
    [storageScope],
  );

  const announcements = useMemo(() => current?.items ?? [], [current?.items]);
  const unseenAnnouncements = useMemo(
    () => announcements.filter((item) => !dismissedSet.has(item.id)),
    [announcements, dismissedSet],
  );

  return {
    announcements,
    unseenAnnouncements,
    unreadCount: unseenAnnouncements.length,
    loading: fetchScope !== null && current === null,
    failed: current !== null && current.items === null,
    retry,
    dismissIds,
  };
}
