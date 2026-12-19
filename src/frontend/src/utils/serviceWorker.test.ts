import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.useRealTimers());

it("shares one legacy-client sweep loop across current build reports and extends its lifetime", async () => {
  vi.useFakeTimers();
  const listeners = new Map<string, (event: unknown) => void>();
  const matchAll = vi.fn(async () => []);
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
