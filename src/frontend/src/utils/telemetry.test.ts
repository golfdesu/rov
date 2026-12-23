// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { flushTelemetryNow, trackTelemetryEvent, type TelemetryMetricKey } from "./telemetry";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("large flush keeps each metric exactly once and respects the request limit", async () => {
  const batches: Record<string, number>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    batches.push(JSON.parse(String(init.body)).events);
    return new Response();
  });
  const keys: TelemetryMetricKey[] = [
    "draft_started", "practice_started", "league_GLOBAL", "league_RPL", "league_GCS",
    "league_AOG", "league_INTL", "mode_bo1", "mode_bo3", "mode_bo5", "mode_bo7",
    "tab_rank", "tab_room", "tab_tier", "tab_analytics", "tab_plans", "tab_profile",
    "tab_practice", "draft_completed_18", "practice_completed_18", "rank_game_started",
  ];
  for (const key of keys) trackTelemetryEvent(key, 1, false);
  trackTelemetryEvent("rank_game_started", 2, false);
  await flushTelemetryNow();
  await flushTelemetryNow();
  expect(batches.map(batch => Object.keys(batch).length)).toEqual([20, 1]);
  expect(Object.assign({}, ...batches)).toEqual({
    ...Object.fromEntries(keys.map(key => [key, 1])),
    rank_game_started: 3,
  });
});

test("counts above 50 split into bounded batches and invalid deltas are ignored", async () => {
  const batches: Record<string, number>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    batches.push(JSON.parse(String(init.body)).events);
    return new Response();
  });

  trackTelemetryEvent("draft_started", 120, false);
  trackTelemetryEvent("draft_started", Number.NaN, false);
  trackTelemetryEvent("draft_started", Number.POSITIVE_INFINITY, false);
  trackTelemetryEvent("draft_started", 1.5, false);
  trackTelemetryEvent("draft_started", 0, false);
  trackTelemetryEvent("draft_started", -5, false);
  trackTelemetryEvent("practice_started", 1_000_000, false);

  await flushTelemetryNow();

  expect(batches.length).toBe(10);
  for (const batch of batches) {
    for (const count of Object.values(batch)) {
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(50);
    }
  }
  const totals = batches.reduce<Record<string, number>>((acc, batch) => {
    for (const [k, v] of Object.entries(batch)) acc[k] = (acc[k] ?? 0) + v;
    return acc;
  }, {});
  expect(totals).toEqual({ draft_started: 120, practice_started: 500 });
});

test("flushTelemetryNow waits for already in-flight flushes and honors the 1.5s timeout", async () => {
  vi.useFakeTimers();
  let resolveFetch!: () => void;
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => {
    resolveFetch = () => resolve(new Response());
  }));

  trackTelemetryEvent("draft_started", 1, false);
  vi.advanceTimersByTime(2000);

  let done = false;
  const barrier = flushTelemetryNow().then(() => {
    done = true;
  });
  await Promise.resolve();
  expect(done).toBe(false);

  resolveFetch();
  await barrier;
  expect(done).toBe(true);

  // Stalled request should still unblock after the 1.5s timeout.
  let releaseStalled!: () => void;
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => {
    releaseStalled = () => resolve(new Response());
  }));
  trackTelemetryEvent("practice_started", 1, false);
  let timedOut = false;
  const stalled = flushTelemetryNow().then(() => {
    timedOut = true;
  });
  vi.advanceTimersByTime(1499);
  await Promise.resolve();
  expect(timedOut).toBe(false);
  vi.advanceTimersByTime(1);
  await stalled;
  expect(timedOut).toBe(true);
  releaseStalled();
  await Promise.resolve();
  await Promise.resolve();
});

test("synchronous fetch throw and non-2xx responses do not reject flushTelemetryNow", async () => {
  let calls = 0;
  vi.stubGlobal("fetch", () => {
    calls += 1;
    if (calls === 1) throw new TypeError("blocked by extension");
    return Promise.resolve(new Response("rate limited", { status: 429 }));
  });

  trackTelemetryEvent("draft_started", 80, false);
  await expect(flushTelemetryNow()).resolves.toBeUndefined();
  expect(calls).toBe(2);
});
