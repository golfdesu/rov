import { browserStorage } from "../utils/storage";
import { useCallback, useState } from "react";
import { getJson, postJson } from "../api/client";
import type { InboxResponse } from "../types/inbox";
import { usePolledFeed } from "./usePolledFeed";

const GUEST_READ_KEY = "minidraft_inbox_guest_reads_v1";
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
  const [guestReads, setGuestReads] = useState(readGuestIds);
  const { data, loading, failed, retry, updateData } = usePolledFeed<number | "guest", InboxResponse>({
    scope,
    backgroundIntervalMs: BACKGROUND_REFRESH_INTERVAL,
    fetcher: (activeScope, signal) =>
      getJson<InboxResponse>(activeScope === "guest" ? "/inbox?guest=true" : "/inbox", signal),
    merge: (prev, result) => {
      if (!prev) return result;
      // A poll may have started before a successful mark-as-read.
      const read = new Set(prev.messages.filter((message) => message.is_read).map((message) => message.id));
      const messages = result.messages.map((message) =>
        !message.is_read && read.has(message.id) ? { ...message, is_read: true } : message,
      );
      return { messages, unread_count: messages.filter((message) => !message.is_read).length };
    },
  });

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
    updateData((prev) => {
      const messages = prev.messages.map((message) =>
        read.has(message.id) ? { ...message, is_read: true } : message,
      );
      return { messages, unread_count: messages.filter((message) => !message.is_read).length };
    });
  }, [guestReads, scope, updateData]);

  const messages = data?.messages ?? [];
  if (scope === "guest") {
    const read = new Set(guestReads);
    const guestMessages = messages.map((message) => ({ ...message, is_read: message.is_read || read.has(message.id) }));
    return {
      messages: guestMessages,
      unread: guestMessages.filter((message) => !message.is_read).length,
      loading,
      failed,
      retry,
      markRead,
    };
  }
  return {
    messages,
    unread: data?.unread_count ?? 0,
    loading,
    failed,
    retry,
    markRead,
  };
}
