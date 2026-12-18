// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTranslator, LanguageContext, loadEnglishMessages } from "../i18n/language";
import { PredictQuotaNotice } from "./PredictQuotaNotice";

vi.mock("./PredictQuotaLock", () => { throw new Error("Failed to fetch dynamically imported module"); });
afterEach(cleanup);

it("contains a failed lazy quota panel and leaves the board usable", async () => {
  const onCaughtError = vi.fn();
  const t = createTranslator("en", await loadEnglishMessages());
  render(
    <LanguageContext.Provider value={{ language: "en", setLanguage: () => {}, t }}>
      <PredictQuotaNotice quota={{ used: 36, limit: 36, scope: "day", reset_at: 1800000000 }} />
      <button type="button">Lock hero</button>
    </LanguageContext.Provider>,
    { onCaughtError },
  );
  await waitFor(() => expect(onCaughtError).toHaveBeenCalled());
  expect(screen.getByText("AI suggestion limit reached")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Lock hero" })).toBeTruthy();
});
