// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n/LanguageProvider";
import { browserStorage } from "../utils/storage";
import { PassGiftCard } from "./PassGiftCard";
import {
  TENACITY_CELEBRATION_ENDS_AT_MS,
  TenacityCelebrationBanner,
  isTenacityCelebrationActive,
} from "./TenacityCelebration";

const BANNER_KEY = "minidraft_celebration_tenacity_aic_2026_banner_v1";

describe("TenacityCelebrationBanner & PassGiftCard extension copy", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T12:00:00+07:00"));
    browserStorage.removeItem(BANNER_KEY);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    browserStorage.removeItem(BANNER_KEY);
  });

  it("renders during celebration window, hides on compact mobile boards, and persists dismiss", () => {
    const onClaim = vi.fn();
    render(
      <LanguageProvider>
        <TenacityCelebrationBanner isAuthenticated compactBoard onClaim={onClaim} />
      </LanguageProvider>,
    );

    const region = screen.getByRole("region");
    expect(region.className).toContain("hidden lg:flex");
    fireEvent.click(screen.getByRole("button", { name: "รับของขวัญ" }));
    expect(onClaim).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "ปิด" }));
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("auto-expires after the authoritative celebration deadline", () => {
    expect(isTenacityCelebrationActive(TENACITY_CELEBRATION_ENDS_AT_MS - 1)).toBe(true);
    expect(isTenacityCelebrationActive(TENACITY_CELEBRATION_ENDS_AT_MS)).toBe(false);
    vi.setSystemTime(new Date(TENACITY_CELEBRATION_ENDS_AT_MS + 1000));
    render(
      <LanguageProvider>
        <TenacityCelebrationBanner isAuthenticated={false} compactBoard={false} onClaim={() => {}} />
      </LanguageProvider>,
    );
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("shows extension wording on PassGiftCard when activeTier matches gift tier", () => {
    const fmt = new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeStyle: "short" });
    render(
      <LanguageProvider>
        <PassGiftCard
          gift={{
            id: 7,
            tier: "business",
            days: 7,
            claim_by: Math.floor(TENACITY_CELEBRATION_ENDS_AT_MS / 1000),
            blocked_reason: null,
            blocked_until: null,
          }}
          tierName="Business"
          activeTier="business"
          dateFormat={fmt}
          busy={false}
          processing={null}
          view="plans"
          onClaim={() => {}}
          onRefresh={() => {}}
        />
      </LanguageProvider>,
    );
    expect(screen.getByText("ต่ออายุ Business ฟรี 7 วัน")).toBeTruthy();
    expect(screen.getByText(/ต่ออายุแพ็กเดิมอีก 7 วัน/)).toBeTruthy();
  });
});
