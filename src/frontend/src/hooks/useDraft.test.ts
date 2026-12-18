// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraft } from "./useDraft";
import { browserStorage } from "../utils/storage";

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
  vi.useRealTimers();
  browserStorage.removeItem("minidraft_pricing_survey_client_id_v1");
});

describe("useDraft prediction loading", () => {
  it("sends only the hydrated board after a slow initial session read", async () => {
    vi.useFakeTimers();
    let resolveSession!: (response: Response) => void;
    const session = new Promise<Response>((resolve) => { resolveSession = resolve; });
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url === "/draft/session") return session;
      return Promise.resolve(jsonResponse(url === "/predict" ? prediction : { heroes: [] }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/predict");
    renderHook(() => useDraft({ persistSession: true, storageKey: null }));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(0);
    await act(async () => {
      resolveSession(jsonResponse({ updatedAt: 1000, league: "RPL" }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(1);
    expect(JSON.parse(String(calls()[0][1]?.body)).league).toBe("RPL");
  });

  it("keeps the local board usable during a stalled session read and does not repeat an equivalent request", async () => {
    vi.useFakeTimers();
    let resolveSession!: (response: Response) => void;
    let resolvePredict!: (response: Response) => void;
    const session = new Promise<Response>((resolve) => { resolveSession = resolve; });
    const answer = new Promise<Response>((resolve) => { resolvePredict = resolve; });
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url === "/draft/session") return session;
      if (url === "/predict") return answer;
      return Promise.resolve(jsonResponse({ heroes: [] }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/predict");
    const { result } = renderHook(() => useDraft({ persistSession: true, storageKey: null }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(1);
    await act(async () => {
      resolveSession(jsonResponse({ updatedAt: 1000, league: "GLOBAL" }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(1);
    expect(calls()[0][1]?.signal?.aborted).toBe(false);
    await act(async () => { resolvePredict(jsonResponse(prediction)); });
    expect(result.current.isLoading).toBe(false);
  });

  it("waits for initial hydration and pool context before sending one prediction", async () => {
    vi.useFakeTimers();
    let resolveSession!: (response: Response) => void;
    const session = new Promise<Response>((resolve) => { resolveSession = resolve; });
    const fetchMock = vi.fn((url: string) => {
      if (url === "/draft/session") return session;
      if (url === "/predict") return Promise.resolve(jsonResponse(prediction));
      return Promise.resolve(jsonResponse({ heroes: [] }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/predict");
    const { result } = renderHook(() => useDraft({ persistSession: true, storageKey: null, waitForPoolContext: true }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(calls()).toHaveLength(0);
    await act(async () => {
      resolveSession(jsonResponse({ updatedAt: 1000, league: "GLOBAL" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(calls()).toHaveLength(0);
    act(() => result.current.setPoolContext({ allyPool: [], enemyPool: [], poolMode: "low", allyPoolLanes: {}, enemyPoolLanes: {} }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(calls()).toHaveLength(1);
    expect(result.current.isLoading).toBe(false);
    act(() => result.current.setPoolContext({ allyPool: [], enemyPool: [], poolMode: "high", allyPoolLanes: {}, enemyPoolLanes: {} }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(calls()).toHaveLength(1);
  });

  it("exposes prediction quota exhaustion and does not retry the rejected board", async () => {
    const quota = { used: 360, limit: 360, reset_at: Math.floor(Date.now() / 1000) + 3600, scope: "week" };
    const fetchMock = vi.fn((url: string) => Promise.resolve(
      url === "/predict"
        ? new Response(JSON.stringify({ detail: "predict_quota_exhausted", ...quota }), { status: 403 })
        : jsonResponse({ heroes: [] }),
    ));
    vi.stubGlobal("fetch", fetchMock);
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/predict");
    const { result } = renderHook(() => useDraft({ persistSession: false, storageKey: null }));
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(true));
    expect(result.current.predictQuota).toMatchObject(quota);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
    act(() => result.current.retryPredict());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
    expect(calls()).toHaveLength(1);
    expect(result.current.predictQuotaBlocked).toBe(true);
  });

  it("uses the practice prediction path and sends the client id", async () => {
    browserStorage.setItem("minidraft_pricing_survey_client_id_v1", "test_client_id");
    const fetchMock = vi.fn((url: string, _init?: RequestInit) =>
      Promise.resolve(jsonResponse(url === "/practice/predict" ? prediction : { heroes: [] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useDraft({ persistSession: false, storageKey: null, predictPath: "/practice/predict" }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === "/practice/predict")).toHaveLength(1));
    expect(fetchMock.mock.calls.some(([url]) => url === "/predict")).toBe(false);
    const [, init] = fetchMock.mock.calls.find(([url]) => url === "/practice/predict")!;
    expect(init?.headers).toMatchObject({ "X-Client-Id": "test_client_id" });
  });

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
