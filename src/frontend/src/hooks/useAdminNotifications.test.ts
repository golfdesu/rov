// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAdminNotifications } from "./useAdminNotifications";

const getJson = vi.fn();
const postJson = vi.fn();

vi.mock("../api/client", () => ({
  getJson: (...args: unknown[]) => getJson(...args),
  postJson: (...args: unknown[]) => postJson(...args),
}));

const SAMPLE_RESPONSE = {
  notifications: [
    {
      id: 2,
      kind: "subscription",
      title: "New Pro subscription",
      body: "@alice paid 99 THB (PromptPay) for 30-day Pro.",
      title_th: "มีคนสมัครแพ็ก Pro",
      body_th: "@alice ชำระ 99 บาท (PromptPay) แพ็ก Pro 30 วัน",
      actor_username: "alice",
      target_section: "revenue",
      created_at: "2026-12-25T10:00:00+00:00",
      is_read: false,
    },
    {
      id: 1,
      kind: "feedback",
      title: "New feedback",
      body: "@bob (draft): nice app",
      title_th: "มีฟีดแบ็กใหม่",
      body_th: "@bob (draft): ดีมาก",
      actor_username: "bob",
      target_section: "messages",
      created_at: "2026-12-25T09:00:00+00:00",
      is_read: false,
    },
  ],
  unread_count: 2,
};

describe("useAdminNotifications", () => {
  beforeEach(() => {
    getJson.mockReset();
    postJson.mockReset();
  });

  it("does not request /admin/notifications when adminUserId is null", () => {
    const { result } = renderHook(() => useAdminNotifications(null));
    expect(getJson).not.toHaveBeenCalled();
    expect(result.current.notifications).toEqual([]);
    expect(result.current.unread).toBe(0);
    expect(result.current.loading).toBe(false);
  });

  it("loads notifications for an admin and updates unread count on markRead and markAllRead", async () => {
    getJson.mockResolvedValue(SAMPLE_RESPONSE);
    postJson.mockResolvedValue(undefined);

    const { result } = renderHook(() => useAdminNotifications(3));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(getJson).toHaveBeenCalledWith("/admin/notifications", expect.any(AbortSignal));
    expect(result.current.unread).toBe(2);
    expect(result.current.notifications).toHaveLength(2);

    await act(async () => {
      await result.current.markRead([2]);
    });
    expect(postJson).toHaveBeenCalledWith("/admin/notifications/read", { notification_ids: [2] });
    expect(result.current.unread).toBe(1);
    expect(result.current.notifications[0].is_read).toBe(true);
    expect(result.current.notifications[1].is_read).toBe(false);

    await act(async () => {
      await result.current.markAllRead();
    });
    expect(postJson).toHaveBeenCalledWith("/admin/notifications/read", {});
    expect(result.current.unread).toBe(0);
    expect(result.current.notifications.every((n) => n.is_read)).toBe(true);
  });
});
