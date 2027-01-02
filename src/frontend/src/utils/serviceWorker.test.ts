import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const SW_SOURCE = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

it("uses standard waiting lifecycle and only calls skipWaiting on SKIP_WAITING message", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const skipWaiting = vi.fn(async () => {});
  runInNewContext(SW_SOURCE, {
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      skipWaiting,
    },
    caches: { open: vi.fn(), keys: vi.fn(async () => []), delete: vi.fn() },
    Response,
  });

  expect(listeners.has("install")).toBe(false);
  const waitUntil = vi.fn();
  listeners.get("message")!({ data: { type: "unrelated" }, waitUntil });
  expect(skipWaiting).not.toHaveBeenCalled();

  listeners.get("message")!({ data: { type: "SKIP_WAITING" }, waitUntil });
  expect(skipWaiting).toHaveBeenCalledTimes(1);
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
});

it("caches the new root shell before pruning, retains the previous build for one generation, and prunes two-deploy-old assets", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const claim = vi.fn(async () => {});
  const deletedCaches: string[] = [];
  const operations: string[] = [];
  const stored = new Map<string, string>([["/__minidraft-build-entry__", "/assets/index-v1.js"]]);
  const cachedUrls = new Set<string>([
    "https://minidraft.app/assets/index-v1.js",
    "https://minidraft.app/assets/lazy-v1.js",
    "https://minidraft.app/assets/index-v2.js",
    "https://minidraft.app/favicon.svg",
  ]);
  const staticCache = {
    match: async (key: string) => (stored.has(key) ? new Response(stored.get(key)) : undefined),
    keys: async () => [...cachedUrls].map((url) => ({ url })),
    delete: vi.fn(async (req: { url: string }) => {
      operations.push(`delete:${new URL(req.url).pathname}`);
      return cachedUrls.delete(req.url);
    }),
    put: vi.fn(async (key: string, res: Response) => {
      operations.push(`put:${key}`);
      stored.set(key, await res.text());
    }),
  };

  let htmlToServe = '<html><script type="module" src="/assets/index-v2.js"></script></html>';

  runInNewContext(SW_SOURCE, {
    self: {
      location: { origin: "https://minidraft.app" },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      clients: { claim },
    },
    caches: {
      keys: async () => ["minidraft-static-v2", "minidraft-static-v3", "minidraft-avatars-v1"],
      delete: async (k: string) => {
        deletedCaches.push(k);
        return true;
      },
      open: async () => staticCache,
    },
    fetch: async () =>
      new Response(htmlToServe, {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    Response,
    URL,
  });

  // Deploy 2: writes "/" shell first, retains v1 assets for one generation, deletes obsolete cache bucket.
  const waitUntil = vi.fn();
  listeners.get("activate")!({ waitUntil });
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
  expect(deletedCaches).toEqual(["minidraft-static-v2"]);
  expect(stored.get("/")).toBe(htmlToServe);
  expect(stored.get("/__minidraft-build-entry__")).toBe("/assets/index-v2.js");
  expect(JSON.parse(stored.get("/__minidraft-prev-assets__") ?? "[]")).toEqual([
    "/assets/index-v1.js",
    "/assets/lazy-v1.js",
  ]);
  expect(cachedUrls.has("https://minidraft.app/assets/index-v1.js")).toBe(true);
  expect(cachedUrls.has("https://minidraft.app/assets/lazy-v1.js")).toBe(true);
  expect(claim).toHaveBeenCalledTimes(1);

  // Deploy 3: writes new "/" before deleting v1 assets; keeps v2 (including lazy chunk) and v3.
  operations.length = 0;
  cachedUrls.add("https://minidraft.app/assets/lazy-v2.js");
  cachedUrls.add("https://minidraft.app/assets/index-v3.js");
  htmlToServe = '<html><script type="module" src="/assets/index-v3.js"></script></html>';
  waitUntil.mockClear();
  listeners.get("activate")!({ waitUntil });
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));

  expect(operations[0]).toBe("put:/");
  expect(operations).toContain("delete:/assets/index-v1.js");
  expect(operations).toContain("delete:/assets/lazy-v1.js");
  expect(operations.indexOf("put:/")).toBeLessThan(operations.indexOf("delete:/assets/index-v1.js"));
  expect(cachedUrls.has("https://minidraft.app/assets/index-v1.js")).toBe(false);
  expect(cachedUrls.has("https://minidraft.app/assets/lazy-v1.js")).toBe(false);
  expect(cachedUrls.has("https://minidraft.app/assets/index-v2.js")).toBe(true);
  expect(cachedUrls.has("https://minidraft.app/assets/lazy-v2.js")).toBe(true);
  expect(cachedUrls.has("https://minidraft.app/assets/index-v3.js")).toBe(true);
  expect(cachedUrls.has("https://minidraft.app/favicon.svg")).toBe(true);
  expect(stored.get("/__minidraft-build-entry__")).toBe("/assets/index-v3.js");
  expect(JSON.parse(stored.get("/__minidraft-prev-assets__") ?? "[]")).toEqual([
    "/assets/index-v2.js",
    "/assets/lazy-v2.js",
  ]);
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
  runInNewContext(SW_SOURCE, {
    self: {
      location: { origin: "https://minidraft.app" },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      clients: { claim: async () => {} },
    },
    caches: { open: async () => cache },
    fetch: async () =>
      new Response("<html><div id='prerender'>Pro Pools</div></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    Response,
    URL,
  });

  let responded: Promise<Response> | undefined;
  listeners.get("fetch")!({
    request: { method: "GET", url: "https://minidraft.app/pro-pools", mode: "navigate" },
    respondWith: (p: Promise<Response>) => {
      responded = p;
    },
    waitUntil: () => {},
  });
  const res = await responded;
  expect(res?.status).toBe(200);
  expect(put).not.toHaveBeenCalled();
});

it("does not intercept non-GET requests or network-only API paths like /auth/me", () => {
  const listeners = new Map<string, (event: unknown) => void>();
  runInNewContext(SW_SOURCE, {
    self: {
      location: { origin: "https://minidraft.app" },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    },
    caches: { open: vi.fn() },
    fetch: vi.fn(),
    Response,
    URL,
  });

  const respondWith = vi.fn();
  const waitUntil = vi.fn();
  listeners.get("fetch")!({
    request: { method: "PUT", url: "https://minidraft.app/draft/session", mode: "cors" },
    respondWith,
    waitUntil,
  });
  listeners.get("fetch")!({
    request: { method: "GET", url: "https://minidraft.app/auth/me", mode: "cors" },
    respondWith,
    waitUntil,
  });
  expect(respondWith).not.toHaveBeenCalled();
  expect(waitUntil).not.toHaveBeenCalled();
});
