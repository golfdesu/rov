// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPracticeActiveRound,
  defaultPracticeMeta,
  loadPracticeMeta,
  type PracticeRoundMeta,
} from "../../utils/practiceHistory";
import { browserStorage } from "../../utils/storage";
import { PracticeHeaderBar } from "./PracticeHeaderBar";

afterEach(cleanup);

function renderBar(overrides: Partial<React.ComponentProps<typeof PracticeHeaderBar>> = {}) {
  let latestMeta: PracticeRoundMeta = defaultPracticeMeta();
  const onUpdateMeta = vi.fn((updater: (prev: PracticeRoundMeta) => PracticeRoundMeta) => {
    latestMeta = updater(latestMeta);
  });
  const utils = render(
    <PracticeHeaderBar
      gameCount={1}
      gameNumber={1}
      quotaLimit={null}
      quotaRemaining={null}
      resetCountdown="2d"
      playerSide="blue"
      currentStep={null}
      showHints={true}
      persona="global"
      style="balanced"
      difficulty="standard"
      hasAnyAction={false}
      onUpdateMeta={onUpdateMeta}
      requestSwitchSide={vi.fn()}
      onRequestRestart={vi.fn()}
      onRestart={vi.fn()}
      {...overrides}
    />,
  );
  return { ...utils, onUpdateMeta, getLatestMeta: () => latestMeta };
}

describe("PracticeHeaderBar option menus", () => {
  it("opens league + style sub-option popover, selects RPL and Combo together without closing prematurely", () => {
    const { onUpdateMeta, getLatestMeta } = renderBar();
    const trigger = screen.getByRole("button", { name: /เมต้าลีกและสไตล์ AI/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("เมต้า Global");

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("เมต้าตามลีก")).toBeTruthy();
    expect(screen.getByText("สไตล์การดราฟต์ · Global")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: /เมต้า RPL/ }));
    expect(getLatestMeta().persona).toBe("rpl");
    expect(screen.getByRole("dialog", { name: "เมต้าลีกและสไตล์ AI" })).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "สายคอมโบ" }));
    expect(onUpdateMeta).toHaveBeenCalledTimes(2);
    expect(getLatestMeta().persona).toBe("rpl");
    expect(getLatestMeta().style).toBe("combo");
    expect(screen.getByRole("dialog", { name: "เมต้าลีกและสไตล์ AI" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "เมต้าลีกและสไตล์ AI" })).toBeNull();
  });

  it("shows compact league + style trigger label when sub-option style is active", () => {
    renderBar({ persona: "rpl", style: "counter" });
    const trigger = screen.getByRole("button", { name: /เมต้าลีกและสไตล์ AI/ });
    expect(trigger.textContent).toContain("RPL · แก้ทาง");
  });

  it("opens rank difficulty menu with descriptions, selects Conqueror, and closes on Escape", () => {
    const { onUpdateMeta, getLatestMeta } = renderBar({ difficulty: "standard" });
    const trigger = screen.getByRole("button", { name: /ระดับความยาก/ });
    expect(trigger.textContent).toContain("Platinum");

    fireEvent.click(trigger);
    expect(screen.getByText("เลือกอันดับ 1 เสมอ และแบนตัดฮีโร่ที่คุณหยิบบ่อย")).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "ระดับความยาก" })).toBeNull();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Conqueror/ }));
    expect(onUpdateMeta).toHaveBeenCalledTimes(1);
    expect(getLatestMeta().difficulty).toBe("conqueror");
  });

  it("migrates all legacy practice metadata cleanly and preserves style on round restart", () => {
    browserStorage.setItem(
      "rov_practice_meta:v1:legacy_comfort",
      JSON.stringify({ sessionId: "s1", persona: "comfort_ban", difficulty: "pro" }),
    );
    const migratedComfort = loadPracticeMeta("legacy_comfort");
    expect(migratedComfort.persona).toBe("global");
    expect(migratedComfort.style).toBe("balanced");
    expect(migratedComfort.difficulty).toBe("conqueror");
    expect(loadPracticeMeta("legacy_comfort")).toEqual(migratedComfort);

    browserStorage.setItem(
      "rov_practice_meta:v1:legacy_aggressive",
      JSON.stringify({ sessionId: "s2", persona: "aggressive", difficulty: "standard" }),
    );
    const migratedAggressive = loadPracticeMeta("legacy_aggressive");
    expect(migratedAggressive.persona).toBe("global");
    expect(migratedAggressive.style).toBe("counter");
    expect(migratedAggressive.difficulty).toBe("standard");

    browserStorage.setItem(
      "rov_practice_meta:v1:legacy_combo",
      JSON.stringify({ sessionId: "s3", persona: "combo", difficulty: "conqueror" }),
    );
    const migratedCombo = loadPracticeMeta("legacy_combo");
    expect(migratedCombo.persona).toBe("global");
    expect(migratedCombo.style).toBe("combo");
    expect(migratedCombo.difficulty).toBe("conqueror");

    browserStorage.setItem(
      "rov_practice_meta:v1:legacy_counter",
      JSON.stringify({ sessionId: "s4", persona: "counter", difficulty: "pro" }),
    );
    const migratedCounter = loadPracticeMeta("legacy_counter");
    expect(migratedCounter.persona).toBe("global");
    expect(migratedCounter.style).toBe("counter");
    expect(migratedCounter.difficulty).toBe("pro");

    const restarted = clearPracticeActiveRound("preserve_style", "red", 3, true, "rpl", "conqueror", "combo");
    expect(restarted.persona).toBe("rpl");
    expect(restarted.style).toBe("combo");
    expect(restarted.difficulty).toBe("conqueror");
  });
});
