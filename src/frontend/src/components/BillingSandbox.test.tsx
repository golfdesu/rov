// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BillingSandbox } from "./BillingSandbox";
import { createTranslator, LanguageContext, loadEnglishMessages } from "../i18n/language";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["profile", "pro", "Pro"],
  ["plans", "duo", "Duo"],
  ["profile", "team_pro", "Business"],
  ["plans", "team_pro", "Business"],
] as const)("claims a personal gift from %s (%s)", async (view, tier, tierName) => {
  const gift = { id: 42, tier, days: 7, claim_by: 1_800_000_000 };
  const pass = { tier, expires_at: 1_801_000_000, is_owner: true, source: "manual" };
  let claimed = false;
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/billing/gift/claim") {
      expect(JSON.parse(String(init?.body))).toEqual({ gift_id: gift.id });
      claimed = true;
      return Promise.resolve(Response.json(pass));
    }
    expect(url).toBe("/billing");
    return Promise.resolve(Response.json({
      packages: [], orders: [], active_pass: claimed ? pass : null, gift: claimed ? null : gift,
    }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const dispatch = vi.spyOn(window, "dispatchEvent");
  const t = createTranslator("en", await loadEnglishMessages());
  render(
    <LanguageContext.Provider value={{ language: "en", setLanguage: () => {}, t }}>
      <BillingSandbox username="gift_recipient" view={view} />
    </LanguageContext.Provider>,
  );
  await screen.findByText(`Claim 7 days of free ${tierName}`);
  expect(screen.getByText(/A gift from the team. Claim by/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Claim" }));
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === "/billing")).toHaveLength(2));
  expect(screen.queryByText(`Claim 7 days of free ${tierName}`)).toBeNull();
  expect(dispatch.mock.calls.some(([event]) => event.type === "activepasschange")).toBe(true);
  expect(screen.getByText(t("รับสิทธิ์ {0} ฟรีเรียบร้อยแล้ว ใช้งานได้ถึง {1}", tierName, new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium", timeStyle: "short",
  }).format(pass.expires_at * 1000)))).toBeTruthy();
});
