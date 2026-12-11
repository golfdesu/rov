import { browserStorage } from "../utils/storage";
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "../api/client";
import type { InboxResponse } from "../types/inbox";

const GUEST_READ_KEY = "minidraft_inbox_guest_reads_v1";
const MIN_REFRESH_INTERVAL = 60_000;
const BACKGROUND_REFRESH_INTERVAL = 5 * 60_000;

function readGuestIds(): number[] {
  try {
    const stored: unknown = JSON.parse(browserStorage.getItem(GUEST_READ_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id) => Number.isSafeInteger(id)) : [];
  } catch {
    return [];
  }
}

export function useInbox(scope: number | "guest" | null) {
  const [feed, setFeed] = useState<{ scope: number | "guest"; result: InboxResponse | null } | null>(null);
  const retryRef = useRef<(() => void) | null>(null);
  const current = scope != null && feed?.scope === scope ? feed : null;
  const [guestReads, setGuestReads] = useState(readGuestIds);

  useEffect(() => {
    if (scope == null) return;
    const controller = new AbortController();
    let lastRefresh = -Infinity;
    let pending = false;
    const refresh = (manual = false) => {
      const now = performance.now();
      if (pending || (!manual && now - lastRefresh < MIN_REFRESH_INTERVAL)) return;
      lastRefresh = now;
      pending = true;
      void getJson<InboxResponse>(scope === "guest" ? "/inbox?guest=true" : "/inbox", controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          setFeed((prev) => {
            if (prev?.scope !== scope || !prev.result) return { scope, result };
            // A poll may have started before a successful mark-as-read.
            const read = new Set(prev.result.messages.filter((message) => message.is_read).map((message) => message.id));
            const messages = result.messages.map((message) =>
              !message.is_read && read.has(message.id) ? { ...message, is_read: true } : message,
            );
            return { scope, result: { messages, unread_count: messages.filter((message) => !message.is_read).length } };
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setFeed((prev) => prev?.scope === scope && prev.result ? prev : { scope, result: null });
          }
        })
        .finally(() => { pending = false; });
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    retryRef.current = () => refresh(true);
    refresh();
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const interval = window.setInterval(refreshWhenVisible, BACKGROUND_REFRESH_INTERVAL);
    return () => {
      controller.abort();
      retryRef.current = null;
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.clearInterval(interval);
    };
  }, [scope]);

  const retry = useCallback(() => retryRef.current?.(), []);

  const markRead = useCallback(async (ids: number[]) => {
    if (scope == null || ids.length === 0) return;
    if (scope === "guest") {
      const next = [...new Set([...readGuestIds(), ...guestReads, ...ids])].slice(-1000);
      setGuestReads(next);
      try {
        browserStorage.setItem(GUEST_READ_KEY, JSON.stringify(next));
      } catch {
        // Keep read state for this visit when storage is unavailable.
      }
      return;
    }
    await postJson("/inbox/read", { message_ids: ids });
    const read = new Set(ids);
    setFeed((prev) => {
      if (prev?.scope !== scope || !prev.result) return prev;
      const messages = prev.result.messages.map((message) =>
        read.has(message.id) ? { ...message, is_read: true } : message,
      );
      return { scope, result: { messages, unread_count: messages.filter((message) => !message.is_read).length } };
    });
  }, [guestReads, scope]);

  const messages = current?.result?.messages ?? [];
  if (scope === "guest") {
    const read = new Set(guestReads);
    const guestMessages = messages.map((message) => ({ ...message, is_read: message.is_read || read.has(message.id) }));
    return {
      messages: guestMessages,
      unread: guestMessages.filter((message) => !message.is_read).length,
      loading: current == null,
      failed: current?.result === null,
      retry,
      markRead,
    };
  }
  return {
    messages,
    unread: current?.result?.unread_count ?? 0,
    loading: current == null,
    failed: current?.result === null,
    retry,
    markRead,
  };
}
