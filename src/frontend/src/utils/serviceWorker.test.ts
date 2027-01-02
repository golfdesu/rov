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

it("deletes obsolete caches, prunes stale hashed assets, and claims clients on activate", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const claim = vi.fn(async () => {});
  const deletedCaches: string[] = [];
  const deletedAssets: string[] = [];
  const stored = new Map<string, string>();
  const staticCache = {
    match: async (key: string) =>
      key === "/__minidraft-build-entry__" ? new Response("/assets/index-old.js") : undefined,
    keys: async () => [
      { url: "https://minidraft.app/assets/index-old.js" },
      { url: "https://minidraft.app/assets/index-new.js" },
      { url: "https://minidraft.app/favicon.svg" },
    ],
    delete: vi.fn(async (req: { url: string }) => {
      deletedAssets.push(req.url);
      return true;
    }),
    put: vi.fn(async (key: string, res: Response) => {
      stored.set(key, await res.text());
    }),
  };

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
      new Response('<html><script type="module" src="/assets/index-new.js"></script></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    Response,
    URL,
  });

  const waitUntil = vi.fn();
  listeners.get("activate")!({ waitUntil });
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
  expect(deletedCaches).toEqual(["minidraft-static-v2"]);
  expect(deletedAssets).toEqual(["https://minidraft.app/assets/index-old.js"]);
  expect(stored.get("/__minidraft-build-entry__")).toBe("/assets/index-new.js");
  expect(claim).toHaveBeenCalledTimes(1);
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
