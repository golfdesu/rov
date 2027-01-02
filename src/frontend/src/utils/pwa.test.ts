// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tryRecoverFromStaleChunk } from "./chunkRecovery";
import { navigateTo } from "./navigation";
import {
  __pwaTesting,
  applyAppUpdate,
  canAutoUpdate,
  IDLE_RETURN_THRESHOLD_MS,
  registerAutoUpdateGuard,
  tryAutoUpdate,
} from "./pwa";

interface MockServiceWorkerContainer {
  controller: object | null;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
  dispatch: (type: string) => void;
  getRegistration: () => Promise<ServiceWorkerRegistration | undefined>;
}

function installMockServiceWorker(waitingWorker: { postMessage: ReturnType<typeof vi.fn> } | null) {
  const listeners = new Map<string, Set<EventListener>>();
  const registration = {
    waiting: waitingWorker,
    update: vi.fn(async () => undefined),
  } as unknown as ServiceWorkerRegistration;
  const container: MockServiceWorkerContainer = {
    controller: {},
    addEventListener: (type, fn) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
    dispatch: (type) => {
      for (const fn of Array.from(listeners.get(type) ?? [])) {
        fn(new Event(type));
      }
    },
    getRegistration: vi.fn(async () => registration),
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: container,
  });
  return { container, registration };
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: online,
  });
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

describe("safe client-side auto-update (Option 3)", () => {
  let navCalls: Array<{ url: string | null; replace: boolean }>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    document.head.innerHTML = '<script type="module" src="/assets/index-old123.js"></script>';
    setOnline(true);
    setVisibility("visible");
    __pwaTesting.reset();
    navCalls = [];
    __pwaTesting.setNavigator((url, replace) => {
      navCalls.push({ url, replace });
    });
  });

  afterEach(() => {
    __pwaTesting.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("activates a waiting service worker on safe route navigation and preserves query + hash", () => {
    const postMessage = vi.fn();
    const { container, registration } = installMockServiceWorker({ postMessage });
    __pwaTesting.setRegistration(registration);
    __pwaTesting.markUpdateAvailable();

    const pushSpy = vi.spyOn(window.history, "pushState");
    navigateTo("/tier?mode=pro#s-tier", false);

    expect(pushSpy).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(navCalls).toEqual([]);

    container.dispatch("controllerchange");
    expect(navCalls).toEqual([{ url: "/tier?mode=pro#s-tier", replace: false }]);
  });

  it("falls back to hard navigation after 3500ms if controllerchange never fires and supports replace", () => {
    const postMessage = vi.fn();
    const { registration } = installMockServiceWorker({ postMessage });
    __pwaTesting.setRegistration(registration);
    __pwaTesting.markUpdateAvailable();

    navigateTo("/meta", true);
    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(navCalls).toEqual([]);

    vi.advanceTimersByTime(3500);
    expect(navCalls).toEqual([{ url: "/meta", replace: true }]);
  });

  it("performs immediate hard navigation on HTML-only deploys without a waiting SW", () => {
    const { registration } = installMockServiceWorker(null);
    __pwaTesting.setRegistration(registration);
    __pwaTesting.markUpdateAvailable();

    navigateTo("/pro-pools");
    expect(navCalls).toEqual([{ url: "/pro-pools", replace: false }]);
  });

  it("skips auto-update for hash-only navigation and blocks cross-origin destinations", () => {
    __pwaTesting.markUpdateAvailable();
    const pushSpy = vi.spyOn(window.history, "pushState");

    navigateTo("/#section-2");
    expect(pushSpy).toHaveBeenCalledWith(null, "", "/#section-2");
    expect(navCalls).toEqual([]);

    expect(tryAutoUpdate("https://evil.example/phish")).toBe(false);
    expect(navCalls).toEqual([]);
  });

  it("blocks automatic updates when any safety guard returns false, while manual applyAppUpdate still works", () => {
    const postMessage = vi.fn();
    const { container, registration } = installMockServiceWorker({ postMessage });
    __pwaTesting.setRegistration(registration);
    __pwaTesting.markUpdateAvailable();

    const release = registerAutoUpdateGuard(() => false);
    expect(canAutoUpdate()).toBe(false);

    const pushSpy = vi.spyOn(window.history, "pushState");
    navigateTo("/tier");
    expect(pushSpy).toHaveBeenCalledWith(null, "", "/tier");
    expect(postMessage).not.toHaveBeenCalled();
    expect(navCalls).toEqual([]);

    // Explicit manual banner click bypasses guards and cooldown.
    applyAppUpdate();
    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    container.dispatch("controllerchange");
    expect(navCalls).toEqual([{ url: null, replace: false }]);

    release();
  });

  it("enforces the shared 60s cooldown and fails closed when offline or sessionStorage throws", () => {
    const { registration } = installMockServiceWorker(null);
    __pwaTesting.setRegistration(registration);
    __pwaTesting.markUpdateAvailable();

    // First auto-update succeeds and reserves cooldown.
    expect(tryAutoUpdate("/rank")).toBe(true);
    expect(navCalls).toHaveLength(1);

    // Reset in-flight flag to simulate a quick reload loop within 60s -> blocked by cooldown.
    __pwaTesting.reset();
    __pwaTesting.setNavigator((url, replace) => navCalls.push({ url, replace }));
    __pwaTesting.setRegistration(registration);
    __pwaTesting.markUpdateAvailable();
    expect(tryAutoUpdate("/tier")).toBe(false);

    // After 60s passes, offline still blocks auto-update.
    vi.advanceTimersByTime(60_001);
    setOnline(false);
    expect(tryAutoUpdate("/tier")).toBe(false);
    setOnline(true);

    // Blocked sessionStorage fails closed.
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("SecurityError");
    });
    expect(tryAutoUpdate("/tier")).toBe(false);
    getItemSpy.mockRestore();

    // Manual update still bypasses cooldown and storage errors.
    window.sessionStorage.setItem("minidraft_auto_update_at", String(Date.now()));
    applyAppUpdate("/tier");
    expect(navCalls).toHaveLength(2);
    expect(navCalls[1]).toEqual({ url: "/tier", replace: false });
  });

  it("triggers one-shot auto-update on tab return after >30 min hidden, cancels on interaction, and dedupes", async () => {
    const fetchMock = vi.fn(async () =>
      new Response('<html><script type="module" src="/assets/index-new999.js"></script></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { registration } = installMockServiceWorker(null);
    __pwaTesting.setRegistration(registration);

    // Short hide (<30 min): checks for updates, does NOT auto-reload.
    __pwaTesting.setHiddenAt(Date.now() - 5 * 60_000);
    __pwaTesting.triggerTabReturn();
    await vi.runAllTimersAsync();
    expect(navCalls).toEqual([]);

    // Reset state, simulate >30 min idle return with user clicking before check settles -> cancelled.
    __pwaTesting.reset();
    __pwaTesting.setNavigator((url, replace) => navCalls.push({ url, replace }));
    __pwaTesting.setRegistration(registration);
    let resolveFetch!: (res: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    __pwaTesting.setHiddenAt(Date.now() - IDLE_RETURN_THRESHOLD_MS - 1_000);
    __pwaTesting.triggerTabReturn();
    window.dispatchEvent(new Event("pointerdown"));
    resolveFetch(
      new Response('<html><script type="module" src="/assets/index-new999.js"></script></html>', { status: 200 }),
    );
    await vi.runAllTimersAsync();
    expect(navCalls).toEqual([]);

    // Clean >30 min idle return with no user interaction -> auto-reloads once (deduped if fired twice in 1s).
    __pwaTesting.reset();
    __pwaTesting.setNavigator((url, replace) => navCalls.push({ url, replace }));
    __pwaTesting.setRegistration(registration);
    vi.advanceTimersByTime(65_000);
    __pwaTesting.setHiddenAt(Date.now() - IDLE_RETURN_THRESHOLD_MS - 5_000);
    __pwaTesting.triggerTabReturn();
    __pwaTesting.triggerTabReturn(); // deduped within 1s
    await vi.runAllTimersAsync();
    expect(navCalls).toEqual([{ url: null, replace: false }]);
  });

  it("activates a waiting SW during stale-chunk recovery while sharing the cooldown", async () => {
    const postMessage = vi.fn();
    const { container } = installMockServiceWorker({ postMessage });
    // Even without swRegistration cached yet, tryRecoverFromStaleChunk looks up getRegistration().
    expect(tryRecoverFromStaleChunk()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    container.dispatch("controllerchange");
    expect(navCalls).toEqual([{ url: null, replace: false }]);

    // Subsequent stale-chunk recovery within cooldown returns false once in-flight resets.
    __pwaTesting.reset();
    __pwaTesting.setNavigator((url, replace) => navCalls.push({ url, replace }));
    expect(tryRecoverFromStaleChunk()).toBe(false);
  });
});
