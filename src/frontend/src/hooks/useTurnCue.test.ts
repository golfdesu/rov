// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTurnCue } from "./useTurnCue";

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useTurnCue", () => {
  afterEach(() => {
    cleanup();
    setHidden(false);
    vi.restoreAllMocks();
  });

  it("counts each turn start once and vibrates on it", () => {
    const vibrate = vi.fn();
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    const { result, rerender } = renderHook(({ active }) => useTurnCue(active, "Your turn"), {
      initialProps: { active: false },
    });
    expect(result.current).toBe(0);
    expect(vibrate).not.toHaveBeenCalled();

    rerender({ active: true });
    expect(result.current).toBe(1);
    rerender({ active: true });
    expect(result.current).toBe(1);
    expect(vibrate).toHaveBeenCalledTimes(1);

    rerender({ active: false });
    rerender({ active: true });
    expect(result.current).toBe(2);
    expect(vibrate).toHaveBeenCalledTimes(2);
  });

  it("flags a hidden tab's title during the turn and restores it", () => {
    document.title = "Live Room";
    const { rerender } = renderHook(({ active }) => useTurnCue(active, "Your turn"), {
      initialProps: { active: true },
    });
    expect(document.title).toBe("Live Room");

    act(() => setHidden(true));
    expect(document.title).toBe("● Your turn");
    act(() => setHidden(false));
    expect(document.title).toBe("Live Room");

    act(() => setHidden(true));
    rerender({ active: false });
    expect(document.title).toBe("Live Room");
  });
});
