import { useCallback, useMemo, useRef, useState } from "react";
import { getJson } from "../api/client";
import type { AnnouncementsResponse, SiteAnnouncement } from "../types/announcements";
import { browserStorage } from "../utils/storage";
import { usePolledFeed } from "./usePolledFeed";

const DISMISSED_KEY_PREFIX = "minidraft_dismissed_announcements_v1:";
const BACKGROUND_REFRESH_INTERVAL = 5 * 60_000;
const REFRESH_EVENTS = ["activepasschange"] as const;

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
  const [dismissedByScope, setDismissedByScope] = useState<Record<string, number[]>>({});
  const { data, loading, failed, retry } = usePolledFeed<string, SiteAnnouncement[]>({
    scope: fetchScope,
    backgroundIntervalMs: BACKGROUND_REFRESH_INTERVAL,
    refreshEvents: REFRESH_EVENTS,
    fetcher: async (_scope, signal) => (await getJson<AnnouncementsResponse>("/announcements", signal)).announcements ?? [],
  });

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

  const announcements = useMemo(() => data ?? [], [data]);
  const unseenAnnouncements = useMemo(
    () => announcements.filter((item) => !dismissedSet.has(item.id)),
    [announcements, dismissedSet],
  );

  return {
    announcements,
    unseenAnnouncements,
    unreadCount: unseenAnnouncements.length,
    loading,
    failed,
    retry,
    dismissIds,
  };
}
