import { useEffect, useEffectEvent, useRef, useState } from "react";

const HOLD_MS = 280;
const MOVE_THRESHOLD = 8;
const MAX_EDGE_ZONE = 150;
const NEUTRAL_ZONE = 96;
const MAX_SCROLL_PER_SECOND = 950;

export type TierDropTarget = { rowId: string; index?: number } | { rowId: null };

interface Gesture {
  input: "touch" | "pointer";
  id: number;
  hero: string;
  fromBoard: boolean;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  moved: boolean;
}

function dropTargetAt(element: Element | null, root: HTMLElement, fromBoard: boolean): TierDropTarget | null {
  if (!element || !root.contains(element)) return null;
  const row = element.closest<HTMLElement>("[data-tier-drop-row]");
  if (row?.dataset.tierDropRow) {
    const index = element.closest<HTMLElement>("[data-tier-drop-index]")?.dataset.tierDropIndex;
    return { rowId: row.dataset.tierDropRow, index: index === undefined ? undefined : Number(index) };
  }
  return fromBoard && element.closest("[data-custom-tier-pool]") ? { rowId: null } : null;
}

function scrollNearEdge(element: HTMLElement, x: number, y: number, elapsed: number) {
  if (element.scrollHeight <= element.clientHeight) return false;
  if (!["auto", "scroll"].includes(getComputedStyle(element).overflowY)) return false;

  const bounds = element.getBoundingClientRect();
  if (x < bounds.left || x > bounds.right) return false;
  const top = Math.max(bounds.top, 0);
  const bottom = Math.min(bounds.bottom, window.innerHeight);
  if (bottom <= top) return false;

  const height = bottom - top;
  const center = Math.min(NEUTRAL_ZONE, height / 3);
  const edge = Math.min(MAX_EDGE_ZONE, (height - center) / 2);
  const nearTop = Math.max(0, Math.min(1, (top + edge - y) / edge));
  const nearBottom = Math.max(0, Math.min(1, (y - bottom + edge) / edge));
  const amount = Math.round((nearBottom - nearTop) * MAX_SCROLL_PER_SECOND * elapsed / 1000);
  const before = element.scrollTop;
  if (amount) element.scrollTop += amount;
  return element.scrollTop !== before;
}

export function useTierListDrag(onDrop: (hero: string, target: TierDropTarget) => void) {
  const rootRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ hero: string; x: number; y: number } | null>(null);
  const [hover, setHover] = useState<TierDropTarget | null>(null);
  const drop = useEffectEvent(onDrop);

  useEffect(() => {
    const root = rootRef.current;
    const page = root?.closest<HTMLElement>("main");
    if (!root || !page) return;

    let gesture: Gesture | null = null;
    let holdTimer = 0;
    let animation = 0;
    let lastFrame = 0;
    let hovered: TierDropTarget | null = null;
    let suppressClick = false;

    const clearGesture = () => {
      const finished = gesture;
      gesture = null;
      if (finished?.input === "pointer" && root.hasPointerCapture(finished.id)) {
        root.releasePointerCapture(finished.id);
      }
      window.clearTimeout(holdTimer);
      window.cancelAnimationFrame(animation);
      lastFrame = 0;
      hovered = null;
      if (finished?.active) {
        setPreview(null);
        setHover(null);
      }
    };

    const step = (now: number) => {
      if (!gesture?.active) return;
      const { x, y, moved, fromBoard } = gesture;
      const elapsed = lastFrame ? Math.min(now - lastFrame, 32) : 16;
      lastFrame = now;
      const previewElement = previewRef.current;
      if (previewElement) {
        previewElement.style.left = `${x}px`;
        previewElement.style.top = `${y}px`;
      }

      let hit = document.elementFromPoint(x, y);
      if (moved) {
        let scrolled = false;
        for (let element = hit; element && root.contains(element); element = element.parentElement) {
          if (element instanceof HTMLElement && scrollNearEdge(element, x, y, elapsed)) {
            scrolled = true;
            break;
          }
        }
        if (scrolled || scrollNearEdge(page, x, y, elapsed)) hit = document.elementFromPoint(x, y);
      }

      const target = moved ? dropTargetAt(hit, root, fromBoard) : null;
      const index = target?.rowId != null ? target.index : undefined;
      const hoveredIndex = hovered?.rowId != null ? hovered.index : undefined;
      if (target?.rowId !== hovered?.rowId || index !== hoveredIndex) {
        hovered = target;
        setHover(target);
      }
      animation = window.requestAnimationFrame(step);
    };

    const begin = (input: Gesture["input"], id: number, target: EventTarget | null, x: number, y: number) => {
      const source = target instanceof Element
        ? target.closest<HTMLElement>("[data-tier-drag-hero]")
        : null;
      const hero = source?.dataset.tierDragHero;
      if (!source || !hero) return false;

      clearGesture();
      gesture = {
        input,
        id,
        hero,
        fromBoard: Boolean(source.closest("[data-tier-drop-row]")),
        startX: x,
        startY: y,
        x,
        y,
        active: false,
        moved: false,
      };
      return true;
    };

    const activate = () => {
      if (!gesture) return;
      gesture.active = true;
      setPreview({ hero: gesture.hero, x: gesture.x, y: gesture.y });
      animation = window.requestAnimationFrame(step);
    };

    const finish = (x: number, y: number) => {
      if (gesture?.active && gesture.moved) {
        const target = dropTargetAt(document.elementFromPoint(x, y), root, gesture.fromBoard);
        if (target) drop(gesture.hero, target);
      }
      clearGesture();
    };

    const startTouch = (event: TouchEvent) => {
      if (gesture?.input === "pointer") return;
      suppressClick = false;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch) {
        clearGesture();
        return;
      }
      if (begin("touch", touch.identifier, event.target, touch.clientX, touch.clientY)) {
        holdTimer = window.setTimeout(activate, HOLD_MS);
      }
    };

    const moveTouch = (event: TouchEvent) => {
      if (gesture?.input !== "touch") return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch?.identifier !== gesture.id) {
        clearGesture();
        return;
      }
      const moved = Math.hypot(touch.clientX - gesture.startX, touch.clientY - gesture.startY) >= MOVE_THRESHOLD;
      if (!gesture.active && moved) {
        clearGesture();
        return;
      }
      if (gesture.active && event.cancelable) event.preventDefault();
      gesture.x = touch.clientX;
      gesture.y = touch.clientY;
      gesture.moved ||= moved;
    };

    const endTouch = (event: TouchEvent) => {
      if (gesture?.input !== "touch") return;
      const touch = Array.from(event.changedTouches).find((point) => point.identifier === gesture?.id);
      if (!touch) return;
      if (gesture.active && event.cancelable) event.preventDefault();
      finish(touch.clientX, touch.clientY);
    };

    const cancelTouch = () => {
      if (gesture?.input === "touch") clearGesture();
    };

    const startPointer = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !event.isPrimary || event.button !== 0 || gesture?.input === "touch") return;
      suppressClick = false;
      begin("pointer", event.pointerId, event.target, event.clientX, event.clientY);
    };

    const movePointer = (event: PointerEvent) => {
      if (gesture?.input !== "pointer" || gesture.id !== event.pointerId) return;
      if (!(event.buttons & 1)) {
        clearGesture();
        return;
      }
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      if (!gesture.active) {
        if (Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < MOVE_THRESHOLD) return;
        gesture.moved = true;
        suppressClick = true;
        root.setPointerCapture(event.pointerId);
        activate();
      }
      event.preventDefault();
    };

    const endPointer = (event: PointerEvent) => {
      if (gesture?.input !== "pointer" || gesture.id !== event.pointerId) return;
      finish(event.clientX, event.clientY);
    };

    const cancelPointer = (event: PointerEvent) => {
      if (gesture?.input === "pointer" && gesture.id === event.pointerId) clearGesture();
    };

    const cancelWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && gesture?.active) clearGesture();
    };

    const preventDragClick = (event: MouseEvent) => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    // Keep a normal swipe until the hold activates. Share the preview and edge scrolling
    // across pointer and touch input without also running the browser's native drag.
    const suppressNativeDrag = (event: Event) => {
      if (gesture) event.preventDefault();
    };
    root.addEventListener("touchstart", startTouch, { passive: true });
    root.addEventListener("touchmove", moveTouch, { passive: false });
    root.addEventListener("touchend", endTouch, { passive: false });
    root.addEventListener("touchcancel", cancelTouch);
    root.addEventListener("pointerdown", startPointer);
    root.addEventListener("lostpointercapture", cancelPointer);
    root.addEventListener("click", preventDragClick, true);
    root.addEventListener("dragstart", suppressNativeDrag);
    root.addEventListener("contextmenu", suppressNativeDrag);
    window.addEventListener("pointermove", movePointer);
    window.addEventListener("pointerup", endPointer);
    window.addEventListener("pointercancel", cancelPointer);
    window.addEventListener("keydown", cancelWithEscape);
    window.addEventListener("blur", clearGesture);
    return () => {
      clearGesture();
      root.removeEventListener("touchstart", startTouch);
      root.removeEventListener("touchmove", moveTouch);
      root.removeEventListener("touchend", endTouch);
      root.removeEventListener("touchcancel", cancelTouch);
      root.removeEventListener("pointerdown", startPointer);
      root.removeEventListener("lostpointercapture", cancelPointer);
      root.removeEventListener("click", preventDragClick, true);
      root.removeEventListener("dragstart", suppressNativeDrag);
      root.removeEventListener("contextmenu", suppressNativeDrag);
      window.removeEventListener("pointermove", movePointer);
      window.removeEventListener("pointerup", endPointer);
      window.removeEventListener("pointercancel", cancelPointer);
      window.removeEventListener("keydown", cancelWithEscape);
      window.removeEventListener("blur", clearGesture);
    };
  }, []);

  return { rootRef, previewRef, preview, hover };
}
