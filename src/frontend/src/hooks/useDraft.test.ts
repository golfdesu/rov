// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraft } from "./useDraft";
import { browserStorage } from "../utils/storage";
import * as analytics from "../utils/analytics";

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

function quotaResponse(reset_at: number) {
  return new Response(JSON.stringify({ detail: "predict_quota_exhausted", used: 360, limit: 360, reset_at, scope: "week" }), { status: 403 });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  browserStorage.removeItem("minidraft_pricing_survey_client_id_v1");
  browserStorage.removeItem("pool-first");
  browserStorage.removeItem("pool-next");
  browserStorage.removeItem("sync-test");
  browserStorage.removeItem("sync-quota-test");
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

  it("waits for new pool context after the board scope changes or remounts", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string, _init?: RequestInit) =>
      Promise.resolve(jsonResponse(url === "/predict" ? prediction : { heroes: [] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/predict");
    const { result, rerender } = renderHook(({ storageKey, enabled }) => useDraft({
      persistSession: false, storageKey, enabled, waitForPoolContext: true,
    }), { initialProps: { storageKey: "pool-first", enabled: true } });
    const setPool = (hero: string) => result.current.setPoolContext({
      allyPool: [hero], enemyPool: [hero], poolMode: "low", allyPoolLanes: {}, enemyPoolLanes: {},
    });
    act(() => setPool("Mina"));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(1);
    rerender({ storageKey: "pool-next", enabled: true });
    act(() => result.current.setLeague("RPL"));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(1);
    act(() => setPool("Florentino"));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(2);
    expect(String(calls()[1][1]?.body)).toContain("Florentino");
    expect(String(calls()[1][1]?.body)).not.toContain("Mina");

    rerender({ storageKey: "pool-next", enabled: false });
    act(() => result.current.setPoolContext(null));
    rerender({ storageKey: "pool-next", enabled: true });
    act(() => result.current.setLeague("GCS"));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(2);
    act(() => setPool("Mina"));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(calls()).toHaveLength(3);
    expect(String(calls()[2][1]?.body)).toContain("Mina");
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

  it("backs off repeated quota resets when the device clock is ahead", async () => {
    vi.useFakeTimers();
    const resetAt = Math.floor(Date.now() / 1000) - 60;
    const fetchMock = vi.fn((url: string) => Promise.resolve(
      url === "/predict" ? quotaResponse(resetAt) : jsonResponse({ heroes: [] }),
    ));
    vi.stubGlobal("fetch", fetchMock);
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/predict");
    const { result } = renderHook(() => useDraft({ persistSession: false, storageKey: null }));
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(result.current.predictQuotaBlocked).toBe(true);
    expect(calls()).toHaveLength(1);

    for (const [delay, count] of [[30_000, 2], [60_000, 3], [120_000, 4]]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay - 1); });
      expect(calls()).toHaveLength(count - 1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(calls()).toHaveLength(count);
    }
  });

  it("shows a neutral win rate on a quota-locked board and when revisiting it", async () => {
    let allowed = true;
    const resetAt = Math.floor(Date.now() / 1000) + 3600;
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(
      url !== "/predict" ? jsonResponse({ heroes: [] })
        : allowed ? jsonResponse({ ...prediction, board_win_rate_pct: 67 }) : quotaResponse(resetAt),
    )));
    const { result } = renderHook(() => useDraft({ persistSession: false, storageKey: null }));
    act(() => result.current.lockHero("Florentino"));
    await waitFor(() => expect(result.current.blueWinRate).toBe(67));
    allowed = false;
    act(() => result.current.lockHero("Mina"));
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(true));
    expect(result.current.blueWinRate).toBe(50);
    act(() => result.current.undo());
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(false));
    expect(result.current.blueWinRate).toBe(67);
    act(() => result.current.redo());
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(true));
    expect(result.current.blueWinRate).toBe(50);
  });

  it("records quota CTA impressions once per lock transition", async () => {
    let allowed = false;
    const resetAt = Math.floor(Date.now() / 1000) + 3600;
    const capture = vi.spyOn(analytics, "captureAnalyticsEvent").mockImplementation(() => {});
    const fetchMock = vi.fn((url: string) => Promise.resolve(
      url !== "/predict" ? jsonResponse({ heroes: [] })
        : allowed ? jsonResponse(prediction) : quotaResponse(resetAt),
    ));
    vi.stubGlobal("fetch", fetchMock);
    const impressions = () => capture.mock.calls.filter(([name]) => name === "plans_cta_shown");
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/predict");
    const { result } = renderHook(() => useDraft({ persistSession: false, storageKey: null }));
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(true));
    expect(impressions()).toHaveLength(1);

    act(() => result.current.setLeague("RPL"));
    await waitFor(() => expect(calls()).toHaveLength(2));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(impressions()).toHaveLength(1);

    allowed = true;
    act(() => result.current.setLeague("GCS"));
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(false));
    allowed = false;
    act(() => result.current.setLeague("AOG"));
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(true));
    expect(impressions()).toHaveLength(2);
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

  it("still syncs /draft/session when /predict hits predict_quota_exhausted and on cached rejected boards", async () => {
    const puts: Array<Record<string, unknown>> = [];
    const resetAt = Math.floor(Date.now() / 1000) + 3600;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const path = String(url);
      if (path.startsWith("/predict")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.league === "RPL") return Promise.resolve(quotaResponse(resetAt));
        return Promise.resolve(jsonResponse(prediction));
      }
      if (path.startsWith("/draft/session") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        puts.push(body);
        return Promise.resolve(jsonResponse({ ...body, updatedAt: body.updatedAt }));
      }
      if (path.startsWith("/draft/session")) return Promise.resolve(jsonResponse({}));
      return Promise.resolve(jsonResponse({ heroes: [] }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useDraft({ persistSession: true, storageKey: "sync-quota-test" }));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    // Switch to quota-rejected board ("RPL"): must still upload via PUT /draft/session.
    act(() => result.current.setLeague("RPL"));
    await waitFor(() => expect(result.current.predictQuotaBlocked).toBe(true));
    await waitFor(() => expect(puts.some((p) => p.league === "RPL")).toBe(true), { timeout: 3000 });

    // Switch to a permitted board ("GCS") and back to the cached rejected board ("RPL"): both must sync.
    const countAfterFirst = puts.length;
    act(() => result.current.setLeague("GCS"));
    await waitFor(() => expect(puts.length).toBeGreaterThan(countAfterFirst), { timeout: 3000 });
    expect(puts[puts.length - 1].league).toBe("GCS");

    const countAfterPermitted = puts.length;
    act(() => result.current.setLeague("RPL"));
    await waitFor(() => expect(puts.length).toBeGreaterThan(countAfterPermitted), { timeout: 3000 });
    expect(puts[puts.length - 1].league).toBe("RPL");

    // Global Ban pause must still suppress cloud sync even on a quota-blocked board.
    const countBeforePause = puts.length;
    act(() => {
      result.current.setPausePredict(true);
      result.current.setLeague("AOG");
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    expect(puts.length).toBe(countBeforePause);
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

  it("preserves winHistory when loading a recorded game so turning points do not disappear", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) =>
      Promise.resolve(jsonResponse(String(url).startsWith("/predict") ? { ...prediction, board_win_rate_pct: 58.2 } : { heroes: [] })),
    ));
    const names = Array.from({ length: 18 }, (_, i) => `Hero${i}`);
    const savedHistory = [50, 51, 49, 52, 50, 54, 53, 55, 51, 56, 52, 50, 53, 52, 58, 57, 56, 55, 58.2];
    const recordedGame = {
      id: "g1-turning-points",
      gameNumber: 1,
      timestamp: "2026-12-22 10:00",
      seriesName: "Test Series",
      blueTeamName: "Team A",
      redTeamName: "Team B",
      blueSideTeam: "A" as const,
      blueBans: names.slice(0, 4),
      redBans: names.slice(4, 8),
      bluePicks: names.slice(8, 13),
      redPicks: names.slice(13, 18),
      blueWinRate: 58.2,
      winHistory: savedHistory,
    };
    const { result } = renderHook(() => useDraft({ persistSession: false, storageKey: null }));
    act(() => result.current.loadRecordedGame(recordedGame));
    expect(result.current.winHistory).toEqual(savedHistory);
  });
});
