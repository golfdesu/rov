import { useSyncExternalStore, type MouseEvent } from "react";
import { flushSync } from "react-dom";

export const APP_NAVIGATE_EVENT = "minidraft:navigate";

export type TransitionDir = "right" | "left" | "none";

const DOCK_PATHS = ["/", "/rank", "/tier", "/practice", "/room", "/analytics"] as const;

function dockIndex(path: string): number {
  const clean = path.replace(/\/+$/, "") || "/";
  const normalized = clean.startsWith("/room/") ? "/room" : clean === "/meta" ? "/tier" : clean;
  return (DOCK_PATHS as readonly string[]).indexOf(normalized);
}

export function computeTransitionDir(fromPath: string, toPath: string): TransitionDir {
  const fromIdx = dockIndex(fromPath);
  const toIdx = dockIndex(toPath);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return "none";
  return toIdx > fromIdx ? "right" : "left";
}

let inSyncUpdate = false;
let activeTransition: ViewTransition | null = null;

export function supportsViewTransitions(): boolean {
  return typeof document !== "undefined" && typeof document.startViewTransition === "function";
}

export function shouldUseViewTransition(): boolean {
  return (
    typeof window !== "undefined" &&
    window.innerWidth < 1024 &&
    supportsViewTransitions()
  );
}

export function runViewTransition(update: () => void, dir: TransitionDir = "none"): void {
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (inSyncUpdate || reduced || !shouldUseViewTransition()) {
    update();
    return;
  }
  activeTransition?.skipTransition();
  document.documentElement.dataset.vtDir = dir;
  inSyncUpdate = true;
  try {
    const transition = document.startViewTransition(() => {
      flushSync(update);
    });
    activeTransition = transition;
    void transition.finished.finally(() => {
      if (activeTransition === transition) {
        activeTransition = null;
        delete document.documentElement.dataset.vtDir;
      }
    });
  } catch {
    activeTransition = null;
    delete document.documentElement.dataset.vtDir;
    update();
  } finally {
    inSyncUpdate = false;
  }
}

export function navigateTo(path: string, replace = false, useTransition = true): void {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const fromPath = window.location.pathname;
  if (fromPath === normalized && !window.location.hash) return;
  if (replace || !useTransition) {
    if (replace) {
      window.history.replaceState(null, "", normalized);
    } else {
      window.history.pushState(null, "", normalized);
    }
    window.dispatchEvent(new Event(APP_NAVIGATE_EVENT));
  } else {
    const dir = computeTransitionDir(fromPath, normalized);
    window.history.pushState(null, "", normalized);
    runViewTransition(() => {
      window.dispatchEvent(new Event(APP_NAVIGATE_EVENT));
    }, dir);
  }
}

export function handleSpaLinkClick(event: MouseEvent<HTMLAnchorElement>, path: string): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  navigateTo(path);
}

function subscribeToPath(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener("hashchange", onChange);
  window.addEventListener(APP_NAVIGATE_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener(APP_NAVIGATE_EVENT, onChange);
  };
}

export function usePathname(): string {
  return useSyncExternalStore(subscribeToPath, () => window.location.pathname);
}

/** Reactive pathname + hash key for views that keep room tokens in the URL fragment. */
export function useLocationKey(): string {
  return useSyncExternalStore(subscribeToPath, () => `${window.location.pathname}${window.location.hash}`);
}
