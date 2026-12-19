import { useSyncExternalStore, type MouseEvent } from "react";

export const APP_NAVIGATE_EVENT = "minidraft:navigate";

export function navigateTo(path: string, replace = false): void {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (window.location.pathname === normalized && !window.location.hash) return;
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

/** Reactive pathname + hash key for views that keep room tokens in the URL fragment. */
export function useLocationKey(): string {
  return useSyncExternalStore(subscribeToPath, () => `${window.location.pathname}${window.location.hash}`);
}
