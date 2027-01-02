import { useSyncExternalStore } from "react";

const activeDialogs = new Map<symbol, string | undefined>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Registers an active modal/dialog surface and returns an idempotent cleanup callback. */
export function registerDialog(kind?: string): () => void {
  const token = Symbol(kind ?? "dialog");
  activeDialogs.set(token, kind);
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (activeDialogs.delete(token)) notify();
  };
}

export function hasAnyOpenDialog(): boolean {
  return activeDialogs.size > 0;
}

export function hasCompetingDialog(excludeKind: string): boolean {
  for (const kind of activeDialogs.values()) {
    if (kind !== excludeKind) return true;
  }
  return false;
}

/** Reactive subscription telling whether any registered dialog other than `excludeKind` is currently open. */
export function useHasCompetingDialog(excludeKind: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hasCompetingDialog(excludeKind),
    () => false,
  );
}
