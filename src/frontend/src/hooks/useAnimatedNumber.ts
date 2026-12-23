import { useEffect, useRef, useState } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function useAnimatedNumber(target: number, durationMs = 380): number {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  const [motion] = useState(() =>
    typeof window === "undefined" ? undefined : window.matchMedia?.(REDUCED_MOTION_QUERY),
  );

  const skipAnimation = import.meta.env?.MODE === "test";

  useEffect(() => {
    const from = current.current;
    const update = (next: number) => {
      current.current = next;
      setValue(next);
    };

    if (
      skipAnimation || !motion || motion.matches || !Number.isFinite(target) || !Number.isFinite(from) ||
      Math.abs(target - from) < 0.05 || !Number.isFinite(durationMs) || durationMs <= 0
    ) {
      update(target);
      return;
    }

    const started = window.performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - started) / durationMs));
      const eased = 1 - Math.pow(1 - t, 3);
      const next = from + (target - from) * eased;
      if (t === 1 || Math.abs(target - next) < 0.05) {
        update(target);
        return;
      }
      update(next);
      frame = window.requestAnimationFrame(tick);
    };
    const onMotionChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        window.cancelAnimationFrame(frame);
        update(target);
      }
    };

    frame = window.requestAnimationFrame(tick);
    motion?.addEventListener?.("change", onMotionChange);
    return () => {
      window.cancelAnimationFrame(frame);
      motion?.removeEventListener?.("change", onMotionChange);
    };
  }, [target, durationMs, motion, skipAnimation]);

  if (
    skipAnimation || !motion || motion.matches || !Number.isFinite(target) || !Number.isFinite(value) ||
    Math.abs(target - value) < 0.05 || !Number.isFinite(durationMs) || durationMs <= 0
  ) {
    return target;
  }
  return value;
}
