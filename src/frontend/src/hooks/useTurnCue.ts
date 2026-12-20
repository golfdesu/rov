import { useEffect, useState } from "react";

const VIBRATE_MS = 80;

/**
 * Signals the start of the viewer's own draft turn.
 *
 * Returns a key that increases each time `active` turns on (0 before the first turn), so the
 * caller can replay a one-shot animation by keying an element on it. Each turn start also
 * vibrates once where the device supports it, and while the turn lasts a hidden tab shows
 * `● {title}` in its document title.
 */
export function useTurnCue(active: boolean, title: string): number {
  const [prevActive, setPrevActive] = useState(false);
  const [cueKey, setCueKey] = useState(0);
  if (active !== prevActive) {
    setPrevActive(active);
    if (active) setCueKey((key) => key + 1);
  }

  useEffect(() => {
    if (cueKey === 0 || typeof navigator === "undefined") return;
    navigator.vibrate?.(VIBRATE_MS);
  }, [cueKey]);

  useEffect(() => {
    if (!active || typeof document === "undefined") return;
    let original: string | null = null;
    const sync = () => {
      if (document.hidden && original === null) {
        original = document.title;
        document.title = `● ${title}`;
      } else if (!document.hidden && original !== null) {
        document.title = original;
        original = null;
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      if (original !== null) document.title = original;
    };
  }, [active, title]);

  return cueKey;
}
