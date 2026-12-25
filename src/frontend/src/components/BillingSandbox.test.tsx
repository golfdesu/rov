// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BillingSandbox } from "./BillingSandbox";
import { createTranslator, LanguageContext, loadEnglishMessages } from "../i18n/language";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const claimBy = 1_800_000_000;
const expiresBefore = claimBy - 86_400;
const expiresAfter = claimBy + 86_400;
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
const deadline = dateFormat.format(claimBy * 1000);
const blockedCases = [
  ["group_member", expiresBefore, `On a team pass · Claim within ${deadline} after leaving`],
  ["higher_tier_active", expiresBefore, `Claim after ${dateFormat.format(expiresBefore * 1000)} within ${deadline}`],
  ["higher_tier_active", claimBy, `Expires ${deadline} (before current pass ends)`],
  ["higher_tier_active", expiresAfter, `Expires ${deadline} (before current pass ends)`],
  ["higher_tier_active", null, `Higher tier active · Gift expires ${deadline}`],
  ["paid_pass_active", expiresBefore, `Different from your paid tier · Claim after ${dateFormat.format(expiresBefore * 1000)} within ${deadline}`],
  ["paid_pass_active", expiresAfter, `Expires ${deadline} (before your paid time ends)`],
  ["duo_transition", expiresBefore, `Cannot switch from Duo · Claim after ${dateFormat.format(expiresBefore * 1000)} within ${deadline}`],
  ["duo_transition", expiresAfter, `Expires ${deadline} (before Duo ends)`],
] as const;

it.each((["profile", "plans"] as const).flatMap((view) =>
  blockedCases.map(([reason, until, copy]) => [view, reason, until, copy] as const),
))("shows a blocked gift on %s (%s, ends %s) and refreshes its status", async (view, reason, until, copy) => {
  const gift = { id: 42, tier: "pro", days: 7, claim_by: claimBy, blocked_reason: reason, blocked_until: until };
  const activePass = { tier: "business", expires_at: until ?? expiresAfter, is_owner: reason !== "group_member" };
  let blocked = true;
  const fetchMock = vi.fn((url: string) => {
    expect(url).toBe("/billing");
    const response = Response.json({
      packages: [], orders: [], active_pass: blocked ? activePass : null,
      gift: blocked ? gift : { ...gift, blocked_reason: null, blocked_until: null },
    });
    blocked = false;
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", fetchMock);
  const t = createTranslator("en", await loadEnglishMessages());
  render(
    <LanguageContext.Provider value={{ language: "en", setLanguage: () => {}, t }}>
      <BillingSandbox username="gift_recipient" view={view} />
    </LanguageContext.Provider>,
  );
  const note = within(await screen.findByRole("note"));
  expect(note.getByText("A 7-day Pro gift is waiting")).toBeTruthy();
  expect(note.getByText(copy)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  fireEvent.click(note.getByRole("button", { name: "Check again" }));
  expect(await screen.findByRole("button", { name: "Claim" })).toBeTruthy();
  expect(screen.queryByRole("note")).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  ["profile", "pro", "Pro"],
  ["plans", "duo", "Duo"],
  ["profile", "business", "Business"],
  ["plans", "business", "Business"],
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
  expect(screen.getByText(/Gift from the team · Claim by/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Claim" }));
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === "/billing")).toHaveLength(2));
  expect(screen.queryByText(`Claim 7 days of free ${tierName}`)).toBeNull();
  expect(dispatch.mock.calls.some(([event]) => event.type === "activepasschange")).toBe(true);
  expect(screen.getByText(t("รับ {0} ฟรีแล้ว ใช้ได้ถึง {1}", tierName, new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium", timeStyle: "short",
  }).format(pass.expires_at * 1000)))).toBeTruthy();
});

it("defaults English plans to Card (USD), hides 7-day option, and submits payment_method", async () => {
  const packages = [
    { tier: "pro", days: 7, amount: 1900, currency: "thb", payment_method: "promptpay" },
    { tier: "pro", days: 30, amount: 5900, currency: "thb", payment_method: "promptpay" },
    { tier: "pro", days: 90, amount: 13900, currency: "thb", payment_method: "promptpay" },
    { tier: "pro", days: 30, amount: 249, currency: "usd", payment_method: "card" },
    { tier: "pro", days: 90, amount: 499, currency: "usd", payment_method: "card" },
  ];
  const checkoutBodies: unknown[] = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/billing/checkout") {
      checkoutBodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({ url: null }));
    }
    return Promise.resolve(Response.json({
      packages, orders: [], active_pass: null, gift: null,
    }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const t = createTranslator("en", await loadEnglishMessages());
  render(
    <LanguageContext.Provider value={{ language: "en", setLanguage: () => {}, t }}>
      <BillingSandbox username="vn_player" view="plans" />
    </LanguageContext.Provider>,
  );

  // English defaults to Card (USD): 7-day option hidden, $2.49 shown.
  expect(await screen.findByText("$2.49")).toBeTruthy();
  expect(screen.queryByText("7 days")).toBeNull();

  // Switch to PromptPay (THB): 7-day option appears, 59 shown.
  fireEvent.click(screen.getByLabelText("PromptPay (Thailand only)"));
  expect(screen.getByText("7 days")).toBeTruthy();
  expect(screen.getByText("59")).toBeTruthy();

  // Pick 7 days on PromptPay, then switch back to Card: automatically resets to 30 days ($2.49).
  fireEvent.click(screen.getByLabelText("7 days"));
  expect(screen.getByText("19")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Card / Apple Pay · USD"));
  expect(screen.queryByText("7 days")).toBeNull();
  expect(screen.getByText("$2.49")).toBeTruthy();

  // Clicking Choose Pro submits payment_method: "card".
  fireEvent.click(screen.getByRole("button", { name: "Choose Pro" }));
  await waitFor(() => expect(checkoutBodies).toHaveLength(1));
  expect(checkoutBodies[0]).toEqual({
    tier: "pro",
    days: 30,
    payment_method: "card",
    expected_username: "vn_player",
  });
});

it("never computes cross-currency savings when a method lacks a matching 30-day baseline", async () => {
  const { computeMaxQuarterSavingsPct, computeQuarterSavingsMinor } = await import("../utils/billingMoney");
  const mixedFallback = [
    { tier: "pro", days: 30, amount: 5900, currency: "thb", payment_method: "promptpay" },
    { tier: "pro", days: 90, amount: 499, currency: "usd", payment_method: "card" },
  ];
  expect(computeMaxQuarterSavingsPct(mixedFallback)).toBe(0);
  expect(computeQuarterSavingsMinor(mixedFallback[1], mixedFallback)).toBe(0);

  const matchedUsd = [
    ...mixedFallback,
    { tier: "pro", days: 30, amount: 249, currency: "usd", payment_method: "card" },
  ];
  // 249 * 3 - 499 = 248 cents ($2.48), round(248 / 747 * 100) = 33%
  expect(computeQuarterSavingsMinor(matchedUsd[1], matchedUsd)).toBe(248);
  expect(computeMaxQuarterSavingsPct(matchedUsd)).toBe(33);
});
