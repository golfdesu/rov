// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraft } from "./useDraft";

const prediction = {
  recommendations: [],
  blue_next_picks: [],
  red_next_picks: [],
  blue_next_bans: [],
  red_next_bans: [],
  ban_unlocked_heroes: [],
  blue_pick_lanes: {},
  red_pick_lanes: {},
  board_win_rate_pct: 50,
};

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDraft prediction loading", () => {
  it("clears the spinner when the board returns to one already predicted while a request is in flight", async () => {
    let held = false;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (!String(url).startsWith("/predict")) return Promise.resolve(jsonResponse({ heroes: [] }));
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.league !== "RPL") return Promise.resolve(jsonResponse(prediction));
      // The request for the board in between never answers: only an abort ends it.
      held = true;
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useDraft({ persistSession: false, storageKey: null }));
    const start = result.current.league;
    expect(start).not.toBe("RPL");
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/predict"))).toBe(true));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.setLeague("RPL"));
    await waitFor(() => expect(held).toBe(true));
    await waitFor(() => expect(result.current.isLoading).toBe(true));

    act(() => result.current.setLeague(start));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
  });
});
