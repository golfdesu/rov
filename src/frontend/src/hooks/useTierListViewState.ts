import { type UIEvent, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { LaneKey } from "../types/draft";
import { LANE_CYCLE } from "../utils/draft";
import { browserSessionStorage } from "../utils/storage";

const STORAGE_KEY = "minidraft_tier_view_v1";
const BOARD_PANE = "[data-custom-tier-board]";
const POOL_PANE = "[data-custom-tier-pool-scroll]";

type TierListMode = "pro" | "custom";

interface TierListViewState {
  mode: TierListMode;
  lane: LaneKey | null;
  pro: number;
  custom: number;
  board: number;
  pool: number;
}

function scrollOffset(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function readView(): TierListViewState {
  let saved: Partial<TierListViewState> | null = null;
  try {
    saved = JSON.parse(browserSessionStorage.getItem(STORAGE_KEY) ?? "null");
  } catch {
    // The view can still work when storage is blocked.
  }
  return {
    mode: saved?.mode === "custom" ? "custom" : "pro",
    lane: saved?.lane && LANE_CYCLE.includes(saved.lane) ? saved.lane : null,
    pro: scrollOffset(saved?.pro),
    custom: scrollOffset(saved?.custom),
    board: scrollOffset(saved?.board),
    pool: scrollOffset(saved?.pool),
  };
}

function saveView(view: TierListViewState) {
  try {
    browserSessionStorage.setItem(STORAGE_KEY, JSON.stringify(view));
  } catch {
    // The last position is still available while this view remains mounted.
  }
}

export function useTierListViewState(ready: boolean, defaultMode?: TierListMode) {
  const [initial] = useState(readView);
  const [mode, setMode] = useState<TierListMode>(defaultMode ?? initial.mode);
  const [lane, setLane] = useState(initial.lane);
  const viewRef = useRef({ ...initial });
  const scrollRef = useRef<HTMLElement>(null);

  const persistOnHide = useEffectEvent(() => {
    const view = viewRef.current;
    const container = scrollRef.current;
    if (ready && container?.clientHeight) {
      view[mode] = container.scrollTop;
      if (mode === "custom") {
        const board = container.querySelector<HTMLElement>(BOARD_PANE);
        const pool = container.querySelector<HTMLElement>(POOL_PANE);
        if (board && board.scrollHeight > board.clientHeight) view.board = board.scrollTop;
        if (pool && pool.scrollHeight > pool.clientHeight) view.pool = pool.scrollTop;
      }
    }
    saveView(view);
  });

  useEffect(() => {
    const view = viewRef.current;
    const persist = () => persistOnHide();
    window.addEventListener("pagehide", persist);
    return () => {
      window.removeEventListener("pagehide", persist);
      saveView(view);
    };
  }, []);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!ready || !container) return;

    function restore(element: HTMLElement) {
      const view = viewRef.current;
      element.scrollTop = view[mode];
      if (mode !== "custom") return;
      const board = element.querySelector<HTMLElement>(BOARD_PANE);
      const pool = element.querySelector<HTMLElement>(POOL_PANE);
      if (board) board.scrollTop = view.board;
      if (pool) pool.scrollTop = view.pool;
    }

    if (container.clientHeight) {
      restore(container);
      return;
    }

    // The live view is hidden while the server-rendered Tier List is still visible.
    const observer = new ResizeObserver(() => {
      if (!container.clientHeight) return;
      observer.disconnect();
      restore(container);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [mode, ready]);

  function selectMode(next: TierListMode) {
    viewRef.current.mode = next;
    saveView(viewRef.current);
    setMode(next);
  }

  function selectLane(next: LaneKey | null) {
    viewRef.current.lane = next;
    saveView(viewRef.current);
    setLane(next);
  }

  function recordScroll(event: UIEvent<HTMLElement>) {
    if (!ready || !(event.target instanceof HTMLElement)) return;
    const element = event.target;
    if (element === scrollRef.current) viewRef.current[mode] = element.scrollTop;
    else if (element.matches(BOARD_PANE)) viewRef.current.board = element.scrollTop;
    else if (element.matches(POOL_PANE)) viewRef.current.pool = element.scrollTop;
  }

  return { mode, selectMode, lane, selectLane, scrollRef, recordScroll };
}
