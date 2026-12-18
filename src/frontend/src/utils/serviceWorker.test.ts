import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.useRealTimers());

it("shares one legacy-client sweep loop across current build reports and extends its lifetime", async () => {
  vi.useFakeTimers();
  const listeners = new Map<string, (event: unknown) => void>();
  const matchAll = vi.fn(async () => []);
  const cache = {
    match: async () => new Response(JSON.stringify(["legacy"])),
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
  const report = (id: string) => listeners.get("message")!({
    data: { type: "minidraft-build" }, source: { id }, waitUntil,
  });
  report("current-1");
  report("current-2");
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(15000);
  expect(matchAll).toHaveBeenCalledTimes(1);
  report("current-3");
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(8 * 15000);
  expect(matchAll).toHaveBeenCalledTimes(9);
  expect(vi.getTimerCount()).toBe(0);
  await Promise.all(waitUntil.mock.calls.map(([promise]) => promise));
});
