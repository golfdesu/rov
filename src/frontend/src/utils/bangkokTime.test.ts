import { describe, expect, it } from "vitest";
import { bangkokDate, currentBangkokWeekKey, nextBangkokMondayTs } from "./bangkokTime";

// 2026-12-20 18:30 UTC is Monday 2026-12-21 01:30 in Bangkok.
const MONDAY_EARLY = Date.UTC(2026, 11, 20, 18, 30);

describe("bangkokTime", () => {
  it("uses the Bangkok calendar day, not the UTC one", () => {
    expect(bangkokDate(0, MONDAY_EARLY)).toBe("2026-12-21");
    expect(bangkokDate(1, MONDAY_EARLY)).toBe("2026-12-20");
  });

  it("starts quota weeks on Bangkok Monday midnight", () => {
    expect(currentBangkokWeekKey(MONDAY_EARLY)).toBe("2026-12-21");
    expect(nextBangkokMondayTs(MONDAY_EARLY)).toBe(Date.UTC(2026, 11, 27, 17) / 1000);
  });
});
