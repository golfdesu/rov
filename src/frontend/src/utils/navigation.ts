import { useSyncExternalStore, type MouseEvent } from "react";
import { tryAutoUpdate } from "./pwa";

export const APP_NAVIGATE_EVENT = "minidraft:navigate";

export type TransitionDir = "right" | "left" | "none";

const DOCK_PATHS = ["/", "/rank", "/practice", "/analytics", "/room", "/tier"] as const;

function dockIndex(path: string): number {
  const clean = path.replace(/\/+$/, "") || "/";
  const normalized = clean.startsWith("/room/")
    ? "/room"
    : clean === "/meta" || clean === "/pro-pools" || clean.startsWith("/counter/")
      ? "/tier"
      : clean;
  return (DOCK_PATHS as readonly string[]).indexOf(normalized);
}

export function computeTransitionDir(fromPath: string, toPath: string): TransitionDir {
  const fromIdx = dockIndex(fromPath);
  const toIdx = dockIndex(toPath);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return "none";
  return toIdx > fromIdx ? "right" : "left";
}

export function navigateTo(path: string, replace = false): void {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const currentBase = `${window.location.pathname}${window.location.search}`;
  if (`${currentBase}${window.location.hash}` === normalized) return;
  const hashIdx = normalized.indexOf("#");
  const withoutHash = hashIdx >= 0 ? normalized.slice(0, hashIdx) : normalized;
  if (withoutHash !== currentBase && tryAutoUpdate(normalized, replace)) return;
  if (replace) {
    window.history.replaceState(null, "", normalized);
  } else {
    window.history.pushState(null, "", normalized);
  }
  window.dispatchEvent(new Event(APP_NAVIGATE_EVENT));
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

/** Reactive query string for kept-alive views that read URL search params on SPA navigation. */
export function useLocationSearch(): string {
  return useSyncExternalStore(subscribeToPath, () => window.location.search);
}

/** Reactive pathname + hash key for views that keep room tokens in the URL fragment. */
export function useLocationKey(): string {
  return useSyncExternalStore(subscribeToPath, () => `${window.location.pathname}${window.location.hash}`);
}
