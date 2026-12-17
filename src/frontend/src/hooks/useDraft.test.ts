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

describe("useDraft session sync", () => {
  it("takes the server's version as the base when it replaces a clock running ahead", async () => {
    const puts: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const path = String(url);
      if (path.startsWith("/predict")) return Promise.resolve(jsonResponse(prediction));
      if (path.startsWith("/draft/session") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        puts.push(body);
        // The server stores its own, earlier version in place of one from a clock that runs ahead.
        return Promise.resolve(jsonResponse({ ...body, updatedAt: body.updatedAt - 60_000 }));
      }
      if (path.startsWith("/draft/session")) return Promise.resolve(jsonResponse({}));
      return Promise.resolve(jsonResponse({ heroes: [] }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useDraft({ persistSession: true, storageKey: "sync-test" }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setLeague("RPL"));
    await waitFor(() => expect(puts.length).toBeGreaterThan(0), { timeout: 3000 });
    const first = puts[puts.length - 1];

    act(() => result.current.setLeague("GCS"));
    await waitFor(() => expect(puts.length).toBeGreaterThan(puts.indexOf(first) + 1), { timeout: 3000 });
    expect(puts[puts.length - 1].baseUpdatedAt).toBe((first.updatedAt as number) - 60_000);
  });
});

describe("useDraft finished board", () => {
  it("fills the final win rate again when the same finished board is loaded twice", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) =>
      Promise.resolve(jsonResponse(String(url).startsWith("/predict") ? { ...prediction, board_win_rate_pct: 61 } : { heroes: [] })),
    ));
    const names = Array.from({ length: 18 }, (_, i) => `Hero${i}`);
    const board = {
      blueBans: names.slice(0, 4), redBans: names.slice(4, 8), bluePicks: names.slice(8, 13), redPicks: names.slice(13, 18),
    };
    const { result } = renderHook(() => useDraft({ persistSession: false, storageKey: null }));
    act(() => result.current.importDraft(board));
    await waitFor(() => expect(result.current.winHistory[18]).toBe(61));

    act(() => result.current.importDraft(board));
    await waitFor(() => expect(result.current.winHistory[18]).toBe(61));
  });
});
