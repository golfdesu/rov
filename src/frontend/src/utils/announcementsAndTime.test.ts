import { describe, expect, it } from "vitest";
import { classifyAnnouncementCtaUrl } from "../types/announcements";
import { MAX_SCHEDULE_EPOCH_S, bangkokInputToEpoch, epochToBangkokInput } from "./bangkokTime";

describe("bangkokTime schedule helpers", () => {
  it("round-trips Bangkok midnight rollover independent of host timezone", () => {
    // 2026-05-01 00:30:00+07:00 == 2026-04-30 17:30:00Z
    const epoch = Math.floor(Date.UTC(2026, 3, 30, 17, 30, 0) / 1000);
    expect(epochToBangkokInput(epoch)).toBe("2026-05-01T00:30");
    expect(bangkokInputToEpoch("2026-05-01T00:30")).toEqual({ ok: true, epoch });
  });

  it("preserves seconds when editing an unchanged minute input", () => {
    const epochWithSeconds = Math.floor(Date.UTC(2026, 4, 10, 12, 15, 42) / 1000);
    const formatted = epochToBangkokInput(epochWithSeconds);
    expect(formatted).toBe("2026-05-10T19:15");
    expect(bangkokInputToEpoch(formatted, epochWithSeconds)).toEqual({ ok: true, epoch: epochWithSeconds });
    expect(bangkokInputToEpoch("2026-05-10T19:16", epochWithSeconds)).toEqual({
      ok: true,
      epoch: Math.floor(Date.UTC(2026, 4, 10, 12, 16, 0) / 1000),
    });
  });

  it("handles empty, malformed, impossible calendar dates, and out-of-range epochs", () => {
    expect(bangkokInputToEpoch("   ")).toEqual({ ok: true, epoch: null });
    expect(bangkokInputToEpoch("not-a-date")).toEqual({ ok: false });
    expect(bangkokInputToEpoch("2026-02-31T10:00")).toEqual({ ok: false });
    expect(bangkokInputToEpoch("4000-01-01T00:00")).toEqual({ ok: false });
    expect(epochToBangkokInput(MAX_SCHEDULE_EPOCH_S)).toBe("3000-01-01T07:00");
  });
});

describe("classifyAnnouncementCtaUrl", () => {
  it("classifies SPA vs document internal routes", () => {
    expect(classifyAnnouncementCtaUrl("/plans")).toEqual({ kind: "internal", url: "/plans", spa: true });
    expect(classifyAnnouncementCtaUrl("/room/abc123")).toEqual({ kind: "internal", url: "/room/abc123", spa: true });
    expect(classifyAnnouncementCtaUrl("/privacy")).toEqual({ kind: "internal", url: "/privacy", spa: false });
  });

  it("accepts valid HTTPS URLs including ports and '@' in query strings", () => {
    expect(classifyAnnouncementCtaUrl("https://example.com:8443/help?email=a@b.com#top")).toEqual({
      kind: "external",
      url: "https://example.com:8443/help?email=a@b.com#top",
    });
  });

  it("rejects unsafe or malformed URLs", () => {
    for (const bad of [
      "",
      "//evil.com",
      "/\\evil",
      "javascript:alert(1)",
      "http://insecure.test",
      "https://evil?a.b",
      "https://evil#a.b",
      "https://minidraft.app@evil.com",
      "https://example.com:bad/path",
      "https://example.com:0/path",
      "https://a..b/path",
    ]) {
      expect(classifyAnnouncementCtaUrl(bad), bad).toBeNull();
    }
  });
});
