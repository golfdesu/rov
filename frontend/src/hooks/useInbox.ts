import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "../api/client";
import type { InboxResponse } from "../types/inbox";

const GUEST_READ_KEY = "minidraft_inbox_guest_reads_v1";

function readGuestIds(): number[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(GUEST_READ_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id) => Number.isSafeInteger(id)) : [];
  } catch {
    return [];
  }
}

export function useInbox(scope: number | "guest" | null) {
  const [feed, setFeed] = useState<{ scope: number | "guest"; result: InboxResponse | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = scope != null && feed?.scope === scope ? feed : null;
  const [guestReads, setGuestReads] = useState(readGuestIds);

  useEffect(() => {
    if (scope == null) return;
    const controller = new AbortController();
    void getJson<InboxResponse>(scope === "guest" ? "/inbox?guest=true" : "/inbox", controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setFeed({ scope, result });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFeed({ scope, result: null });
      });
    return () => controller.abort();
  }, [attempt, scope]);

  const retry = () => {
    setFeed(null);
    setAttempt((value) => value + 1);
  };

  const markRead = useCallback(async (ids: number[]) => {
    if (scope == null || ids.length === 0) return;
    if (scope === "guest") {
      const next = [...new Set([...readGuestIds(), ...guestReads, ...ids])].slice(-1000);
      setGuestReads(next);
      try {
        localStorage.setItem(GUEST_READ_KEY, JSON.stringify(next));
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
    const guestMessages = messages.map((message) => ({ ...message, is_read: read.has(message.id) }));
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
