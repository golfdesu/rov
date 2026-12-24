// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BANGKOK_TIME_ZONE } from "../utils/bangkokTime";
import { browserStorage } from "../utils/storage";
import { LanguageProvider } from "./LanguageProvider";
import { languageStorageKey, loadEnglishMessages, readLanguage, useLanguage } from "./language";

const originalLang = document.documentElement.lang;

beforeEach(() => {
  vi.spyOn(browserStorage, "getItem").mockReturnValue(null);
  vi.stubGlobal("navigator", { languages: ["en-US"], language: "en-US" });
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    ...new Intl.DateTimeFormat().resolvedOptions(),
    timeZone: "Europe/London",
  });
});

afterEach(() => {
  cleanup();
  document.documentElement.lang = originalLang;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["th", "en"] as const)("honors saved %s over browser preferences", (saved) => {
  vi.mocked(browserStorage.getItem).mockReturnValue(saved);
  vi.stubGlobal("navigator", { languages: [saved === "en" ? "th" : "en"] });
  expect(readLanguage()).toBe(saved);
  expect(browserStorage.getItem).toHaveBeenCalledWith(languageStorageKey);
});

it.each(["th", "th-TH", "TH-th"])("recognizes %s anywhere in the language list", (tag) => {
  vi.stubGlobal("navigator", { languages: ["en-US", tag] });
  expect(readLanguage()).toBe("th");
});

it("uses the primary language when the list is empty and storage is blocked", () => {
  vi.mocked(browserStorage.getItem).mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.stubGlobal("navigator", { languages: [], language: "th-TH" });
  expect(readLanguage()).toBe("th");
});

it("selects Thai in Bangkok even with an English locale", () => {
  vi.mocked(Intl.DateTimeFormat.prototype.resolvedOptions).mockReturnValue({
    ...new Intl.DateTimeFormat().resolvedOptions(),
    timeZone: BANGKOK_TIME_ZONE,
  });
  expect(readLanguage()).toBe("th");
});

it("defaults to English outside Thailand and ignores invalid saved choices", () => {
  vi.mocked(browserStorage.getItem).mockReturnValue("invalid");
  expect(readLanguage()).toBe("en");
});

it("falls back to English if the time zone lookup fails", () => {
  vi.mocked(Intl.DateTimeFormat.prototype.resolvedOptions).mockImplementation(() => {
    throw new Error("unavailable");
  });
  expect(readLanguage()).toBe("en");
});

it("persists only explicit choices, including confirmation of the detected language", async () => {
  await loadEnglishMessages();
  const write = vi.spyOn(browserStorage, "setItem").mockImplementation(() => {});
  const { result } = renderHook(useLanguage, { wrapper: LanguageProvider });
  expect(document.documentElement.lang).toBe("en");
  expect(write).not.toHaveBeenCalled();
  act(() => result.current.setLanguage("en"));
  act(() => result.current.setLanguage("th"));
  expect(write.mock.calls).toEqual([[languageStorageKey, "en"], [languageStorageKey, "th"]]);
  expect(document.documentElement.lang).toBe("th");
});
