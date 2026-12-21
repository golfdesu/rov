// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTranslator, LanguageContext } from "../i18n/language";
import { ProfileUsageCard } from "./ProfileUsageCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const week = (start: string, predict: number) => ({ week_start: start, predict, draft_saves: 1, practice: 2, ranked_games: 0 });
const usage = {
  totals: { predict: 1234, draft_saves: 9, practice: 4, ranked_games: 3 },
  weeks: [
    week("2026-11-02", 0), week("2026-11-09", 5), week("2026-11-16", 0), week("2026-11-23", 0),
    week("2026-11-30", 12), week("2026-12-07", 0), week("2026-12-14", 3), week("2026-12-21", 7),
  ],
  game_plan_week_used: 20,
  reset_at: 1_798_131_600,
};

it("shows the account's own weekly quotas, totals and eight-week history", async () => {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response(JSON.stringify(usage), { headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  render(
    <LanguageContext.Provider value={{ language: "th", setLanguage: () => {}, t: createTranslator("th") }}>
      <ProfileUsageCard
        user={{ id: 1, username: "player", display_name: "Player", predict_weekly_used: 7, predict_weekly_limit: 100, practice_weekly_used: 2, practice_weekly_limit: 30 }}
      />
    </LanguageContext.Provider>,
  );
  const card = within(await screen.findByRole("region", { name: "การใช้งานของฉัน" }));
  expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/auth/me/usage");
  expect(await card.findByText("1,234")).toBeTruthy();
  const quotas = card.getByRole("heading", { name: "สัปดาห์นี้" }).nextElementSibling as HTMLElement;
  expect(quotas.textContent).toContain("7 / 100");
  expect(quotas.textContent).toContain("2 / 30");
  expect(quotas.textContent).toContain("20 / 20");
  expect(card.getAllByRole("listitem").filter((li) => li.title.startsWith("สัปดาห์ของ"))).toHaveLength(8);
  expect(card.getByTitle(/^สัปดาห์ของ 30 .+: 12$/)).toBeTruthy();
  fireEvent.click(card.getByRole("radio", { name: "บันทึกดราฟต์" }));
  expect(card.getByTitle(/^สัปดาห์ของ 30 .+: 1$/)).toBeTruthy();
});
