import { browserStorage } from "./storage";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

const INSTALL_DISMISSED_KEY = "minidraft_pwa_install_dismissed_v1";
const AUTO_UPDATE_COOLDOWN_KEY = "minidraft_auto_update_at";
const AUTO_UPDATE_COOLDOWN_MS = 60_000;
const UPDATE_CHECK_INTERVAL_MS = 60_000;
export const IDLE_RETURN_THRESHOLD_MS = 30 * 60_000;
const SW_ACTIVATION_FALLBACK_MS = 3500;
const RETURN_DEDUPE_MS = 1000;

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let listenerInitialized = false;
let dismissedInMemory = false;
const subscribers = new Set<() => void>();

function notifySubscribers(): void {
  for (const listener of subscribers) listener();
}

function isDismissed(): boolean {
  if (dismissedInMemory) return true;
  try {
    return browserStorage.getItem(INSTALL_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function isIosDevice(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator;
  const ua = nav.userAgent || "";
  const isLegacyIos = /iPad|iPhone|iPod/i.test(ua);
  const isIpadOsDesktopUa = nav.platform === "MacIntel" && nav.maxTouchPoints > 1;
  return isLegacyIos || isIpadOsDesktopUa;
}

export function initPwaInstallListener(): void {
  if (typeof window === "undefined" || listenerInitialized) return;
  listenerInitialized = true;

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    notifySubscribers();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    notifySubscribers();
  });
}

const ENTRY_SCRIPT_PATTERN = /\/assets\/index-[\w-]+\.js/;

function currentEntryScript(): string | null {
  if (typeof document === "undefined") return null;
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return script ? new URL(script.src).pathname : null;
}

// ---------------------------------------------------------------------------
// Centralized update availability store & safe auto-update coordinator
// ---------------------------------------------------------------------------

let swRegistration: ServiceWorkerRegistration | null = null;
let updateAvailable = false;
let updateInFlight = false;
let pendingDestination: { url: string | null; replace: boolean } | null = null;
let updateLifecycleAttached = false;
let lastHtmlCheckAt = 0;
let htmlCheckController: AbortController | null = null;
let hiddenAt: number | null = null;
let lastReturnHandledAt = 0;
let testNavigator: ((url: string | null, replace: boolean) => void) | null = null;

const updateSubscribers = new Set<() => void>();
const autoUpdateGuards = new Set<() => boolean>();

function subscribeUpdate(listener: () => void): () => void {
  updateSubscribers.add(listener);
  return () => {
    updateSubscribers.delete(listener);
  };
}

export function getUpdateAvailable(): boolean {
  return updateAvailable;
}

function markUpdateAvailable(): void {
  if (updateAvailable) return;
  updateAvailable = true;
  for (const listener of updateSubscribers) listener();
}

/**
 * Register a live predicate that returns `true` when it is safe to auto-reload/hard-navigate.
 * Any guard returning `false` blocks automatic updates (manual banner clicks still work).
 */
export function registerAutoUpdateGuard(isSafe: () => boolean): () => void {
  autoUpdateGuards.add(isSafe);
  return () => {
    autoUpdateGuards.delete(isSafe);
  };
}

function guardsAllowAutoUpdate(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  for (const guard of autoUpdateGuards) {
    try {
      if (!guard()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function canAutoUpdate(): boolean {
  return !updateInFlight && guardsAllowAutoUpdate();
}

function reserveAutoUpdateCooldown(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    const raw = window.sessionStorage.getItem(AUTO_UPDATE_COOLDOWN_KEY);
    const lastTs = raw ? Number(raw) : 0;
    const now = Date.now();
    if (Number.isFinite(lastTs) && lastTs > 0 && now - lastTs < AUTO_UPDATE_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(AUTO_UPDATE_COOLDOWN_KEY, String(now));
    return true;
  } catch {
    // Fail closed when sessionStorage is unavailable to avoid infinite reload loops.
    return false;
  }
}

function normalizeSameOriginDestination(nextUrl?: string): string | null | undefined {
  if (nextUrl === undefined) return null;
  if (typeof window === "undefined") return undefined;
  try {
    const resolved = new URL(nextUrl, window.location.origin);
    if (
      resolved.origin !== window.location.origin ||
      (resolved.protocol !== "http:" && resolved.protocol !== "https:")
    ) {
      return undefined;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return undefined;
  }
}

function performHardNavigation(url: string | null, replace: boolean): void {
  if (testNavigator) {
    testNavigator(url, replace);
    return;
  }
  if (url) {
    if (replace) window.location.replace(url);
    else window.location.assign(url);
  } else {
    window.location.reload();
  }
}

function activateAndNavigate(nextUrl: string | undefined, replace: boolean, isAuto: boolean): boolean {
  if (typeof window === "undefined") return false;
  const dest = normalizeSameOriginDestination(nextUrl);
  if (dest === undefined) return false;

  if (updateInFlight) {
    if (dest !== null) pendingDestination = { url: dest, replace };
    return true;
  }
  updateInFlight = true;
  pendingDestination = { url: dest, replace };

  const sw = "serviceWorker" in navigator ? navigator.serviceWorker : null;
  const waiting = swRegistration?.waiting ?? null;

  const execute = (worker: ServiceWorker | null) => {
    if (!worker || !sw) {
      const target = pendingDestination;
      pendingDestination = null;
      if (isAuto && !guardsAllowAutoUpdate()) {
        updateInFlight = false;
        return;
      }
      performHardNavigation(target?.url ?? null, target?.replace ?? false);
      return;
    }

    let settled = false;
    let fallbackTimer: number | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      sw.removeEventListener("controllerchange", finish);
      const target = pendingDestination;
      pendingDestination = null;
      if (isAuto && !guardsAllowAutoUpdate()) {
        updateInFlight = false;
        return;
      }
      performHardNavigation(target?.url ?? null, target?.replace ?? false);
    };

    sw.addEventListener("controllerchange", finish, { once: true });
    fallbackTimer = window.setTimeout(finish, SW_ACTIVATION_FALLBACK_MS);
    try {
      worker.postMessage({ type: "SKIP_WAITING" });
    } catch {
      finish();
    }
  };

  if (waiting) {
    execute(waiting);
    return true;
  }
  if (!swRegistration && sw && typeof sw.getRegistration === "function") {
    let resolved = false;
    const lookupTimer = window.setTimeout(() => {
      if (resolved) return;
      resolved = true;
      execute(null);
    }, 400);
    sw.getRegistration()
      .then((reg) => {
        if (resolved) return;
        resolved = true;
        window.clearTimeout(lookupTimer);
        if (reg) swRegistration = reg;
        execute(reg?.waiting ?? null);
      })
      .catch(() => {
        if (resolved) return;
        resolved = true;
        window.clearTimeout(lookupTimer);
        execute(null);
      });
    return true;
  }

  execute(null);
  return true;
}

/** Explicit manual update trigger (bypasses automatic cooldown). */
export function applyAppUpdate(nextUrl?: string, replace = false): void {
  activateAndNavigate(nextUrl, replace, false);
}

/**
 * Attempt an automatic update when a newer version is already known and all safety guards allow it.
 * Returns `true` when automatic navigation/reload was accepted (callers should skip SPA history updates).
 */
export function tryAutoUpdate(nextUrl?: string, replace = false): boolean {
  if (!updateAvailable || !canAutoUpdate()) return false;
  if (normalizeSameOriginDestination(nextUrl) === undefined) return false;
  if (!reserveAutoUpdateCooldown()) return false;
  return activateAndNavigate(nextUrl, replace, true);
}

/**
 * Synchronous stale-chunk recovery entry point for `vite:preloadError`: activates any waiting SW
 * while sharing the offline guard and sessionStorage cooldown.
 */
export function tryRecoverUpdate(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  if (updateInFlight) return true;
  if (!reserveAutoUpdateCooldown()) return false;
  return activateAndNavigate(undefined, false, false);
}

function checkServerEntryUpdate(force = false): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(updateAvailable);
  if (updateAvailable) return Promise.resolve(true);
  const current = currentEntryScript();
  if (!current) return Promise.resolve(false);
  const now = Date.now();
  if (!force && now - lastHtmlCheckAt < UPDATE_CHECK_INTERVAL_MS) {
    return Promise.resolve(false);
  }
  lastHtmlCheckAt = now;
  htmlCheckController?.abort();
  const controller = new AbortController();
  htmlCheckController = controller;
  return fetch("/", { cache: "no-store", headers: { Accept: "text/html" }, signal: controller.signal })
    .then((res) => (res.ok ? res.text() : ""))
    .then((html) => {
      const latest = html.match(ENTRY_SCRIPT_PATTERN)?.[0];
      if (latest && latest !== current) {
        markUpdateAvailable();
        return true;
      }
      return updateAvailable;
    })
    .catch(() => updateAvailable);
}

function handleTabReturn(): void {
  if (typeof document === "undefined" || document.visibilityState !== "visible") return;
  const now = Date.now();
  if (now - lastReturnHandledAt < RETURN_DEDUPE_MS) return;
  lastReturnHandledAt = now;

  const awayMs = hiddenAt !== null ? now - hiddenAt : 0;
  hiddenAt = null;

  const swCheck = swRegistration ? swRegistration.update().catch(() => undefined) : Promise.resolve();

  if (awayMs < IDLE_RETURN_THRESHOLD_MS) {
    void checkServerEntryUpdate(false);
    return;
  }

  // One-shot idle return window (>30 min hidden): cancel auto-reload if the user interacts first.
  let userInteracted = false;
  const markInteracted = () => {
    userInteracted = true;
  };
  const interactionEvents = ["pointerdown", "keydown", "input"] as const;
  for (const ev of interactionEvents) {
    window.addEventListener(ev, markInteracted, { capture: true, passive: true, once: true });
  }
  const cleanupInteraction = () => {
    for (const ev of interactionEvents) {
      window.removeEventListener(ev, markInteracted, { capture: true });
    }
  };

  void Promise.all([swCheck, checkServerEntryUpdate(true)])
    .then(() => {
      cleanupInteraction();
      if (!userInteracted && updateAvailable) {
        tryAutoUpdate();
      }
    })
    .catch(cleanupInteraction);
}

function ensureUpdateLifecycleListeners(): void {
  if (typeof window === "undefined" || updateLifecycleAttached) return;
  updateLifecycleAttached = true;
  lastHtmlCheckAt = Date.now();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (hiddenAt === null) hiddenAt = Date.now();
    } else if (document.visibilityState === "visible") {
      handleTabReturn();
    }
  });
  window.addEventListener("pagehide", () => {
    if (hiddenAt === null) hiddenAt = Date.now();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) handleTabReturn();
  });
}

export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !import.meta.env.PROD || !("serviceWorker" in navigator)) {
    return;
  }
  ensureUpdateLifecycleListeners();
  const watchRegistration = (registration: ServiceWorkerRegistration) => {
    swRegistration = registration;
    if (registration.waiting && navigator.serviceWorker.controller) {
      markUpdateAvailable();
    }
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          markUpdateAvailable();
        }
      });
    });
  };
  const register = () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        watchRegistration(registration);
      })
      .catch(() => {
        // Service worker registration never blocks app startup
      });
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

export function usePwaInstall() {
  const [, setVersion] = useState(0);

  useEffect(() => {
    initPwaInstallListener();
    const update = () => setVersion((v) => v + 1);
    subscribers.add(update);
    return () => {
      subscribers.delete(update);
    };
  }, []);

  const isStandalone =
    typeof window !== "undefined" &&
    (window.matchMedia?.("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true);

  const canInstall = Boolean(deferredInstallPrompt) && !isStandalone && !isDismissed();
  const canInstallIos = !canInstall && isIosDevice() && !isStandalone && !isDismissed();

  const promptInstall = useCallback(async () => {
    const promptEvent = deferredInstallPrompt;
    if (!promptEvent) return false;
    deferredInstallPrompt = null;
    notifySubscribers();
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      return choice.outcome === "accepted";
    } catch {
      return false;
    }
  }, []);

  const dismissInstall = useCallback(() => {
    dismissedInMemory = true;
    try {
      browserStorage.setItem(INSTALL_DISMISSED_KEY, "1");
    } catch {
      // Ignore storage errors
    }
    notifySubscribers();
  }, []);

  return { canInstall, canInstallIos, promptInstall, dismissInstall };
}

/** True once a waiting service worker or newer server entry bundle is ready to load. */
export function useAppUpdateAvailable(): boolean {
  const available = useSyncExternalStore(subscribeUpdate, getUpdateAvailable, () => false);
  useEffect(() => {
    if (import.meta.env.PROD) ensureUpdateLifecycleListeners();
  }, []);
  return available;
}

/** Test-only hooks to drive and reset the update coordinator deterministically. */
export const __pwaTesting = {
  markUpdateAvailable,
  setRegistration: (reg: ServiceWorkerRegistration | null) => {
    swRegistration = reg;
  },
  setHiddenAt: (ts: number | null) => {
    hiddenAt = ts;
  },
  setNavigator: (fn: ((url: string | null, replace: boolean) => void) | null) => {
    testNavigator = fn;
  },
  triggerTabReturn: handleTabReturn,
  reset: () => {
    swRegistration = null;
    updateAvailable = false;
    updateInFlight = false;
    pendingDestination = null;
    lastHtmlCheckAt = 0;
    htmlCheckController?.abort();
    htmlCheckController = null;
    hiddenAt = null;
    lastReturnHandledAt = 0;
    testNavigator = null;
    autoUpdateGuards.clear();
  },
};
