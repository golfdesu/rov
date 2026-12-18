// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as analytics from "../utils/analytics";
import { DraftGamePlanPanel } from "./DraftGamePlanPanel";

const props = {
  bluePicks: [], redPicks: [], blueBans: [], redBans: [], pickLanes: {}, heroMap: new Map(),
  isPaidUser: false,
};

function planResponse(perspective: string, paid = false) {
  return new Response(JSON.stringify({
    tempo: [], timing_advice: `${perspective} ${paid ? "full plan" : "preview"}`,
    ally_archetype: "balanced", enemy_archetype: "balanced", teamfight_plan: "", combos: [], lanes: [], alerts: [],
    locked: paid ? null : "quota",
  }), { status: 200, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DraftGamePlanPanel quota and cache", () => {
  it("caches both perspectives and shows the quota CTA once while switching sides", async () => {
    const capture = vi.spyOn(analytics, "captureAnalyticsEvent").mockImplementation(() => {});
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      Promise.resolve(planResponse(JSON.parse(String(init?.body)).perspective)),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<DraftGamePlanPanel {...props} />);
    await screen.findByText("blue preview");
    fireEvent.click(screen.getByRole("button", { name: "ฝั่งแดง" }));
    await screen.findByText("red preview");
    fireEvent.click(screen.getByRole("button", { name: "ฝั่งน้ำเงิน" }));
    expect(screen.getByText("blue preview")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(capture.mock.calls.filter(([name]) => name === "plans_cta_shown")).toHaveLength(1);
  });

  it("refetches a locked preview when the user's paid status changes", async () => {
    let paid = false;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      Promise.resolve(planResponse(JSON.parse(String(init?.body)).perspective, paid)),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<DraftGamePlanPanel {...props} />);
    await screen.findByText("blue preview");
    expect(screen.getByRole("button", { name: "ดูแพ็ก" })).toBeTruthy();
    paid = true;
    rerender(<DraftGamePlanPanel {...props} isPaidUser />);
    await screen.findByText("blue full plan");
    expect(screen.queryByRole("button", { name: "ดูแพ็ก" })).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
