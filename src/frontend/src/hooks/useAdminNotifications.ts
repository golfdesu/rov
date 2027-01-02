import { useCallback } from "react";
import { getJson, postJson } from "../api/client";
import type { AdminNotificationsResponse } from "../types/adminNotifications";
import { usePolledFeed } from "./usePolledFeed";

const BACKGROUND_REFRESH_INTERVAL = 2 * 60_000;

export function useAdminNotifications(adminUserId: number | null) {
  const { data, loading, failed, retry, updateData } = usePolledFeed<number, AdminNotificationsResponse>({
    scope: adminUserId,
    backgroundIntervalMs: BACKGROUND_REFRESH_INTERVAL,
    fetcher: (_id, signal) => getJson<AdminNotificationsResponse>("/admin/notifications", signal),
    merge: (prev, result) => {
      if (!prev) return result;
      const locallyRead = new Set(prev.notifications.filter((item) => item.is_read).map((item) => item.id));
      let newlyMergedRead = 0;
      const notifications = result.notifications.map((item) => {
        if (!item.is_read && locallyRead.has(item.id)) {
          newlyMergedRead += 1;
          return { ...item, is_read: true };
        }
        return item;
      });
      return { notifications, unread_count: Math.max(0, result.unread_count - newlyMergedRead) };
    },
  });

  const markRead = useCallback(
    async (ids: number[]) => {
      if (adminUserId == null || ids.length === 0) return;
      await postJson("/admin/notifications/read", { notification_ids: ids });
      const readSet = new Set(ids);
      updateData((prev) => {
        let decremented = 0;
        const notifications = prev.notifications.map((item) => {
          if (!item.is_read && readSet.has(item.id)) {
            decremented += 1;
            return { ...item, is_read: true };
          }
          return item;
        });
        return { notifications, unread_count: Math.max(0, prev.unread_count - decremented) };
      });
    },
    [adminUserId, updateData],
  );

  const markAllRead = useCallback(async () => {
    if (adminUserId == null) return;
    await postJson("/admin/notifications/read", {});
    updateData((prev) => ({
      notifications: prev.notifications.map((item) => (item.is_read ? item : { ...item, is_read: true })),
      unread_count: 0,
    }));
  }, [adminUserId, updateData]);

  return {
    notifications: data?.notifications ?? [],
    unread: data?.unread_count ?? 0,
    loading,
    failed,
    retry,
    markRead,
    markAllRead,
  };
}
