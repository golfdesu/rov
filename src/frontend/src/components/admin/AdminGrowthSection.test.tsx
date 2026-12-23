// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { createTranslator, LanguageContext } from "../../i18n/language";
import type { AdminGrowthResponse } from "../../types/auth";
import { AdminGrowthSection } from "./AdminGrowthSection";

afterEach(cleanup);

const growth: AdminGrowthResponse = {
  generated_at_th: "2026-12-30",
  trend: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, "0")}`,
    // Days 16..22 (previous complete week) average 10; days 23..29 (recent complete week) average 15; day 30 (today) is excluded.
    dau: i === 29 ? 999 : i >= 22 ? 15 : 10,
    new_clients: 0, returning_clients: 10, signups: 0, sessions_started: 0,
    games_completed: 0, rank_games: 2, plans_views: 0, rank_opens: 0, orders_created: 0,
    orders_paid: 1, revenue_thb: i + 1,
  })),
  funnel: {
    window_days: 30, visitor_clients: 999, active_members: 12, checkout_users: 3,
    paid_users: 1, revenue_thb: 465, plans_views: 5, games_completed: 0,
  },
  ranked: { pool_users: 0, pool_users_updated_7d: 0, opens_7d: 0, opens_window: 0, hide_hero_7d: 0 },
  promo_expired: {
    total: 0, returned_after_expiry: 0, active_7d: 0, converted_paid: 0,
    win_back_targets: 0, win_back_not_messaged: 0, users: [],
  },
};

function show(report: AdminGrowthResponse) {
  render(
    <LanguageContext.Provider value={{ language: "th", setLanguage: vi.fn(), t: createTranslator("th") }}>
      <AdminGrowthSection growth={report} />
    </LanguageContext.Provider>,
  );
}

test("date selection changes daily sums only and weekly comparisons exclude today", () => {
  show(growth);
  expect(screen.getByText("฿189")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "วันนี้" }));
  expect(screen.getByText("฿30")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "30 วัน" }));
  expect(screen.getByText("฿465")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "เลือกวันที่" }));
  fireEvent.change(screen.getByLabelText("ตั้งแต่วันที่"), { target: { value: "2026-12-03" } });
  fireEvent.change(screen.getByLabelText("ถึงวันที่"), { target: { value: "2026-12-05" } });
  expect(screen.getByText("฿12")).toBeTruthy();
  expect(screen.getByText(/33.3%/)).toBeTruthy();
  expect(screen.getByText("ยังไม่จ่าย 2 บัญชี")).toBeTruthy();
  expect(screen.getByText(/เฉลี่ย 7 วันถึงเมื่อวาน 15.0 .* 10.0 /)).toBeTruthy();
  expect(screen.getByText("(+50.0%)")).toBeTruthy();
});

test("no checkouts has no conversion rate and clarifies cash-basis revenue", () => {
  show({ ...growth, funnel: { ...growth.funnel, checkout_users: 0, paid_users: 0, revenue_thb: 199 } });
  expect(screen.getByText("ยังไม่มีบัญชีที่เริ่มชำระเงิน")).toBeTruthy();
  expect(screen.getByText(/รายรับที่ชำระในช่วงนี้ 199 บาท/)).toBeTruthy();
  expect(screen.getByText(/ส่วนรายรับนับทุกออเดอร์ที่ชำระในช่วงนี้/)).toBeTruthy();
  expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
});

test("deduplicates range chips when window_days matches a preset", () => {
  show({ ...growth, funnel: { ...growth.funnel, window_days: 7 } });
  expect(screen.getAllByRole("button", { name: "7 วัน" })).toHaveLength(1);
});
