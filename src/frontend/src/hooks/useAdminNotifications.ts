import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "../api/client";
import type { AdminNotificationsResponse } from "../types/adminNotifications";

const MIN_REFRESH_INTERVAL = 60_000;
const BACKGROUND_REFRESH_INTERVAL = 2 * 60_000;

export function useAdminNotifications(adminUserId: number | null) {
  const [feed, setFeed] = useState<{ scope: number; result: AdminNotificationsResponse | null } | null>(null);
  const retryRef = useRef<(() => void) | null>(null);
  const current = adminUserId != null && feed?.scope === adminUserId ? feed : null;

  useEffect(() => {
    if (adminUserId == null) return;
    const controller = new AbortController();
    let lastRefresh = -Infinity;
    let pending = false;

    const refresh = (manual = false) => {
      const now = performance.now();
      if (pending || (!manual && now - lastRefresh < MIN_REFRESH_INTERVAL)) return;
      lastRefresh = now;
      pending = true;
      void getJson<AdminNotificationsResponse>("/admin/notifications", controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          setFeed((prev) => {
            if (prev?.scope !== adminUserId || !prev.result) return { scope: adminUserId, result };
            const locallyRead = new Set(
              prev.result.notifications.filter((item) => item.is_read).map((item) => item.id),
            );
            let newlyMergedRead = 0;
            const notifications = result.notifications.map((item) => {
              if (!item.is_read && locallyRead.has(item.id)) {
                newlyMergedRead += 1;
                return { ...item, is_read: true };
              }
              return item;
            });
            const unread_count = Math.max(0, result.unread_count - newlyMergedRead);
            return { scope: adminUserId, result: { notifications, unread_count } };
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setFeed((prev) => (prev?.scope === adminUserId && prev.result ? prev : { scope: adminUserId, result: null }));
          }
        })
        .finally(() => {
          pending = false;
        });
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };

    retryRef.current = () => refresh(true);
    refresh(true);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const interval = window.setInterval(refreshWhenVisible, BACKGROUND_REFRESH_INTERVAL);
    return () => {
      controller.abort();
      retryRef.current = null;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.clearInterval(interval);
    };
  }, [adminUserId]);

  const retry = useCallback(() => retryRef.current?.(), []);

  const markRead = useCallback(
    async (ids: number[]) => {
      if (adminUserId == null || ids.length === 0) return;
      await postJson("/admin/notifications/read", { notification_ids: ids });
      const readSet = new Set(ids);
      setFeed((prev) => {
        if (prev?.scope !== adminUserId || !prev.result) return prev;
        let decremented = 0;
        const notifications = prev.result.notifications.map((item) => {
          if (!item.is_read && readSet.has(item.id)) {
            decremented += 1;
            return { ...item, is_read: true };
          }
          return item;
        });
        return {
          scope: adminUserId,
          result: {
            notifications,
            unread_count: Math.max(0, prev.result.unread_count - decremented),
          },
        };
      });
    },
    [adminUserId],
  );

  const markAllRead = useCallback(async () => {
    if (adminUserId == null) return;
    await postJson("/admin/notifications/read", {});
    setFeed((prev) => {
      if (prev?.scope !== adminUserId || !prev.result) return prev;
      return {
        scope: adminUserId,
        result: {
          notifications: prev.result.notifications.map((item) => (item.is_read ? item : { ...item, is_read: true })),
          unread_count: 0,
        },
      };
    });
  }, [adminUserId]);

  return {
    notifications: current?.result?.notifications ?? [],
    unread: current?.result?.unread_count ?? 0,
    loading: adminUserId != null && current == null,
    failed: current != null && current.result === null,
    retry,
    markRead,
    markAllRead,
  };
}
