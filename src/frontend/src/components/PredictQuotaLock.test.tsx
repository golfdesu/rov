// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createTranslator, LanguageContext, loadEnglishMessages } from "../i18n/language";
import type { PredictQuota } from "../types/draft";
import { predictQuotaRemainingText } from "../utils/gamePlanQuota";
import PredictQuotaLock from "./PredictQuotaLock";

afterEach(cleanup);
const quota = (scope: PredictQuota["scope"], limit: number, used: number): PredictQuota => ({
  scope, limit, used, reset_at: 1800000000,
});

describe("predict quota copy", () => {
  it("shows fewer than one draft for a partial allowance and network calls for the reported IP limit", async () => {
    const t = createTranslator("en", await loadEnglishMessages());
    for (const remaining of [1, 17]) {
      expect(predictQuotaRemainingText(t, quota("week", 360, 360 - remaining)))
        .toBe("Fewer than 1 draft of free AI left this week");
      expect(predictQuotaRemainingText(t, quota("day", 36, 36 - remaining)))
        .toBe("Fewer than 1 draft of free AI left today");
    }
    expect(predictQuotaRemainingText(t, quota("week", 360, 342))).toBe("About 1 drafts of free AI left this week");
    expect(predictQuotaRemainingText(t, quota("day", 270, 252))).toBe("Network AI quota today: 18/270 calls left");
  });

  it("uses the weekly Draft Board limit for guests and describes the separate practice allowance", async () => {
    const t = createTranslator("en", await loadEnglishMessages());
    const context = { language: "en" as const, setLanguage: () => {}, t };
    const { rerender } = render(
      <LanguageContext.Provider value={context}>
        <PredictQuotaLock quota={quota("day", 270, 270)} />
      </LanguageContext.Provider>,
    );
    expect(screen.getByText("Daily network AI limit of 270 calls reached")).toBeTruthy();
    expect(screen.getByText("Sign in for free, about 20 drafts per week")).toBeTruthy();
    rerender(
      <LanguageContext.Provider value={context}>
        <PredictQuotaLock quota={quota("week", 40, 40)} practice />
      </LanguageContext.Provider>,
    );
    expect(screen.getByText("Practice AI suggestion limit reached")).toBeTruthy();
    expect(screen.getByText("AI suggestions follow your weekly practice quota · Pro is unlimited")).toBeTruthy();
    expect(screen.queryByText(/Resets Monday/)).toBeNull();
    rerender(
      <LanguageContext.Provider value={context}>
        <PredictQuotaLock quota={quota("day", 36, 36)} practice />
      </LanguageContext.Provider>,
    );
    expect(screen.getByText("Sign in for free to get AI suggestions in practice")).toBeTruthy();
  });
});
