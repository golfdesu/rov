import { browserStorage } from "./storage";
import { useCallback, useEffect, useState } from "react";

const INSTALL_DISMISSED_KEY = "minidraft_pwa_install_dismissed_v1";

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
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return script ? new URL(script.src).pathname : null;
}

let swRegistration: ServiceWorkerRegistration | null = null;
let swUpdateAvailable = false;
const updateSubscribers = new Set<() => void>();

function markSwUpdateAvailable(): void {
  if (swUpdateAvailable) return;
  swUpdateAvailable = true;
  for (const listener of updateSubscribers) listener();
}

export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !import.meta.env.PROD || !("serviceWorker" in navigator)) {
    return;
  }
  const watchRegistration = (registration: ServiceWorkerRegistration) => {
    swRegistration = registration;
    if (registration.waiting && navigator.serviceWorker.controller) {
      markSwUpdateAvailable();
    }
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          markSwUpdateAvailable();
        }
      });
    });
  };
  const register = () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        watchRegistration(registration);
        // Pick up a new deploy's service worker when the user comes back to the tab or restores from bfcache.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") registration.update().catch(() => {});
        });
        window.addEventListener("pageshow", (event) => {
          if (event.persisted) registration.update().catch(() => {});
        });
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

export function applyAppUpdate(): void {
  const waiting = swRegistration?.waiting;
  if (!waiting || !("serviceWorker" in navigator)) {
    window.location.reload();
    return;
  }
  let reloaded = false;
  const reloadOnce = () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener("controllerchange", reloadOnce, { once: true });
  waiting.postMessage({ type: "SKIP_WAITING" });
  window.setTimeout(reloadOnce, 1500);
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

const UPDATE_CHECK_INTERVAL_MS = 60_000;

/** True once a waiting service worker or newer server entry bundle is ready to load. */
export function useAppUpdateAvailable(): boolean {
  const [available, setAvailable] = useState(swUpdateAvailable);
  useEffect(() => {
    if (swUpdateAvailable) {
      setAvailable(true);
      return;
    }
    const onSwUpdate = () => setAvailable(true);
    updateSubscribers.add(onSwUpdate);
    if (!import.meta.env.PROD || available) {
      return () => {
        updateSubscribers.delete(onSwUpdate);
      };
    }
    const current = currentEntryScript();
    if (!current) {
      return () => {
        updateSubscribers.delete(onSwUpdate);
      };
    }
    let lastCheck = Date.now();
    let controller: AbortController | null = null;
    const check = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
      lastCheck = Date.now();
      controller?.abort();
      controller = new AbortController();
      fetch("/", { cache: "no-store", headers: { Accept: "text/html" }, signal: controller.signal })
        .then((res) => (res.ok ? res.text() : ""))
        .then((html) => {
          const latest = html.match(ENTRY_SCRIPT_PATTERN)?.[0];
          if (latest && latest !== current) setAvailable(true);
        })
        .catch(() => undefined);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) check();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      updateSubscribers.delete(onSwUpdate);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", onPageShow);
      controller?.abort();
    };
  }, [available]);
  return available;
}
