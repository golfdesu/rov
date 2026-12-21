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
  ["group_member", expiresBefore, `You're using a team pass right now, so this gift can't be claimed yet. Claim it by ${deadline} after your team access ends or you leave the team.`],
  ["higher_tier_active", expiresBefore, `You can claim this after your current plan ends on ${dateFormat.format(expiresBefore * 1000)}, until ${deadline}.`],
  ["higher_tier_active", claimBy, `This gift's claim window closes on ${deadline}, before your current plan ends.`],
  ["higher_tier_active", expiresAfter, `This gift's claim window closes on ${deadline}, before your current plan ends.`],
  ["higher_tier_active", null, `Your higher-tier pass is still active. Claim deadline is ${deadline}.`],
  ["paid_pass_active", expiresBefore, `This gift is a different plan from the one you paid for, so you can claim it after your paid days end (${dateFormat.format(expiresBefore * 1000)}), until ${deadline}.`],
  ["paid_pass_active", expiresAfter, `This gift's claim window closes on ${deadline}, before your paid days end.`],
  ["duo_transition", expiresBefore, `This gift cannot replace an active Duo pass, so you can claim it after your Duo pass ends (${dateFormat.format(expiresBefore * 1000)}), until ${deadline}.`],
  ["duo_transition", expiresAfter, `This gift's claim window closes on ${deadline}, before your Duo pass ends.`],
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
  expect(screen.getByText(/A gift from the team. Claim by/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Claim" }));
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === "/billing")).toHaveLength(2));
  expect(screen.queryByText(`Claim 7 days of free ${tierName}`)).toBeNull();
  expect(dispatch.mock.calls.some(([event]) => event.type === "activepasschange")).toBe(true);
  expect(screen.getByText(t("รับสิทธิ์ {0} ฟรีเรียบร้อยแล้ว ใช้งานได้ถึง {1}", tierName, new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium", timeStyle: "short",
  }).format(pass.expires_at * 1000)))).toBeTruthy();
});
