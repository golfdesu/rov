// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "../../i18n/LanguageProvider";
import type { AdminNotification } from "../../types/adminNotifications";
import { AdminNotificationsModal } from "./AdminNotificationsModal";

const ITEMS: AdminNotification[] = [
  {
    id: 10,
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
    id: 9,
    kind: "feedback",
    title: "New feedback",
    body: "@bob (draft): add more shortcuts",
    title_th: "มีฟีดแบ็กใหม่",
    body_th: "@bob (draft): อยากได้คีย์ลัดเพิ่ม",
    actor_username: "bob",
    target_section: "messages",
    created_at: "2026-12-25T09:00:00+00:00",
    is_read: true,
  },
];

describe("AdminNotificationsModal", () => {
  afterEach(() => {
    cleanup();
  });

  it("filters by kind, marks unread items read on click, and marks all read", () => {
    const markRead = vi.fn().mockResolvedValue(undefined);
    const markAllRead = vi.fn().mockResolvedValue(undefined);
    const onNavigateSection = vi.fn();
    const onClose = vi.fn();

    render(
      <LanguageProvider>
        <AdminNotificationsModal
          notifications={ITEMS}
          unread={1}
          loading={false}
          failed={false}
          retry={vi.fn()}
          markRead={markRead}
          markAllRead={markAllRead}
          onNavigateSection={onNavigateSection}
          onClose={onClose}
        />
      </LanguageProvider>,
    );

    expect(screen.getByText("แจ้งเตือนแอดมิน")).toBeTruthy();
    expect(screen.getByText("มีคนสมัครแพ็ก Pro")).toBeTruthy();
    expect(screen.getByText("มีฟีดแบ็กใหม่")).toBeTruthy();

    // Filter to feedback only.
    fireEvent.click(screen.getByRole("button", { name: "ฟีดแบ็ก" }));
    expect(screen.queryByText("มีคนสมัครแพ็ก Pro")).toBeNull();
    expect(screen.getByText("มีฟีดแบ็กใหม่")).toBeTruthy();

    // Switch back to all and mark all read.
    fireEvent.click(screen.getByRole("button", { name: "ทั้งหมด" }));
    fireEvent.click(screen.getByRole("button", { name: "อ่านทั้งหมดแล้ว" }));
    expect(markAllRead).toHaveBeenCalledTimes(1);

    // Click unread subscription alert -> marks read and navigates to revenue.
    fireEvent.click(screen.getByText("มีคนสมัครแพ็ก Pro"));
    expect(markRead).toHaveBeenCalledWith([10]);
  });
});
