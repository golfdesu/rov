import { describe, expect, it } from "vitest";
import { englishMessages } from "../i18n/englishMessages";
import {
  formatMatchupExplanations,
  formatMatchupReasons,
  MATCHUP_REASON_LABELS,
} from "./matchupReasons";

const identity = (msg: string) => msg;
const english = (msg: string) => englishMessages[msg] ?? msg;

describe("matchupReasons", () => {
  it("has English translations for every Thai reason label", () => {
    for (const [code, thai] of Object.entries(MATCHUP_REASON_LABELS)) {
      expect(englishMessages[thai], `missing English translation for ${code}`).toBeTruthy();
    }
  });

  it("formats Thai and English reason lists and skips unknown codes", () => {
    expect(formatMatchupReasons(["suppress_lock", "duel_ahead_mid", "unknown_code"], identity)).toBe(
      "ล็อกตายตัวพริ้ว ล้างสถานะไม่ได้ · ดวล 1v1 ได้เปรียบกลางเกม Lv.10",
    );
    expect(formatMatchupReasons(["suppress_lock", "duel_ahead_mid"], english)).toBe(
      "Suppress locks mobile targets through cleanse · Ahead in mid Lv.10 1v1",
    );
    expect(formatMatchupReasons([], identity)).toBe("");
    expect(formatMatchupReasons(undefined, identity)).toBe("");
  });

  it("attributes reasons cleanly when two opponents trigger a counter recommendation", () => {
    expect(
      formatMatchupExplanations(
        [{ opponent: "Murad", reasons: ["suppress_lock"] }],
        english,
      ),
    ).toBe("Suppress locks mobile targets through cleanse");

    expect(
      formatMatchupExplanations(
        [
          { opponent: "Murad", reasons: ["suppress_lock"] },
          { opponent: "Stuart", reasons: ["magic_pierces_phys_immune"] },
        ],
        english,
      ),
    ).toBe("Murad: Suppress locks mobile targets through cleanse | Stuart: Magic damage bypasses physical immunity");
  });
});
