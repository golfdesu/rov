import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.useRealTimers());

it("shares one legacy-client sweep loop across current build reports and extends its lifetime", async () => {
  vi.useFakeTimers();
  const listeners = new Map<string, (event: unknown) => void>();
  const matchAll = vi.fn(async () => [{ id: "legacy", type: "window", visibilityState: "visible" }]);
  const cache = {
    match: async (key: string) => key === "/__minidraft-build-entry__"
      ? new Response("/assets/index-new.js")
      : new Response(JSON.stringify(["legacy"])),
    put: vi.fn(async () => {}),
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), {
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      clients: { matchAll },
    },
    caches: { open: async () => cache },
    Response,
    setTimeout,
  });
  const waitUntil = vi.fn();
  const report = (id: string, entry?: string) => listeners.get("message")!({
    data: entry === undefined ? { type: "minidraft-build" } : { type: "minidraft-build", entry },
    source: { id },
    waitUntil,
  });
  // Legacy tabs (no entry id or older entry id) must never clear themselves or trigger a sweep.
  report("legacy");
  report("legacy", "/assets/index-old.js");
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(cache.put).not.toHaveBeenCalled();

  report("current-1", "/assets/index-new.js");
  report("current-2", "/assets/index-new.js");
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(15000);
  expect(matchAll).toHaveBeenCalledTimes(1);
  report("current-3", "/assets/index-new.js");
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(8 * 15000);
  expect(matchAll).toHaveBeenCalledTimes(9);
  expect(vi.getTimerCount()).toBe(0);
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
});

it("prunes closed legacy tabs during sweep and stops the timer loop early", async () => {
  vi.useFakeTimers();
  const listeners = new Map<string, (event: unknown) => void>();
  const matchAll = vi.fn(async () => [{ id: "current-1", type: "window", visibilityState: "visible" }]);
  const saved: Array<[string, string]> = [];
  const cache = {
    match: async (key: string) => key === "/__minidraft-build-entry__"
      ? new Response("/assets/index-new.js")
      : new Response(JSON.stringify(["closed-legacy"])),
    put: vi.fn(async (key: string, res: Response) => {
      saved.push([key, await res.text()]);
    }),
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), {
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      clients: { matchAll },
    },
    caches: { open: async () => cache },
    Response,
    setTimeout,
  });
  const waitUntil = vi.fn();
  listeners.get("message")!({
    data: { type: "minidraft-build", entry: "/assets/index-new.js" },
    source: { id: "current-1" },
    waitUntil,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(15000);
  expect(matchAll).toHaveBeenCalledTimes(1);
  expect(saved).toEqual([["/__minidraft-legacy-clients__", "[]"]]);
  expect(vi.getTimerCount()).toBe(0);
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
});

it("does not overwrite the cached root shell when navigating to /pro-pools", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const put = vi.fn(async () => {});
  const cache = {
    match: async () => undefined,
    put,
    keys: async () => [],
    delete: async () => true,
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), {
    self: {
      location: { origin: "https://minidraft.app" },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      clients: { matchAll: async () => [], get: async () => null },
    },
    caches: { open: async () => cache },
    fetch: async () => new Response("<html><div id='prerender'>Pro Pools</div></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
    Response,
    URL,
    setTimeout,
  });

  let responded: Promise<Response> | undefined;
  listeners.get("fetch")!({
    request: { method: "GET", url: "https://minidraft.app/pro-pools", mode: "navigate" },
    clientId: "",
    respondWith: (p: Promise<Response>) => { responded = p; },
    waitUntil: () => {},
  });
  const res = await responded;
  expect(res?.status).toBe(200);
  expect(put).not.toHaveBeenCalled();
});

it("does not intercept or reload legacy clients on non-GET requests", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const getClient = vi.fn(async () => ({ id: "legacy", navigate: vi.fn() }));
  const cache = {
    match: async (key: string) => key === "/__minidraft-legacy-clients__"
      ? new Response(JSON.stringify(["legacy"]))
      : undefined,
    put: vi.fn(async () => {}),
    keys: async () => [],
    delete: vi.fn(async () => true),
  };
  runInNewContext(readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8"), {
    self: {
      location: { origin: "https://minidraft.app" },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      clients: { matchAll: async () => [], get: getClient },
    },
    caches: { open: async () => cache },
    fetch: vi.fn(),
    Response,
    URL,
    setTimeout,
  });

  const respondWith = vi.fn();
  const waitUntil = vi.fn();
  listeners.get("fetch")!({
    request: { method: "PUT", url: "https://minidraft.app/api/auth/draft-state", mode: "cors" },
    clientId: "legacy",
    respondWith,
    waitUntil,
  });
  expect(respondWith).not.toHaveBeenCalled();
  expect(waitUntil).not.toHaveBeenCalled();
  expect(getClient).not.toHaveBeenCalled();
});
