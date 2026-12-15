import { useEffect, useLayoutEffect, useRef } from "react";

type Position = { x: number; y: number };

/** Animates the cards inside their grid cells, leaving the hit targets in the new layout. */
export function useTierListCardMotion(boardId: string) {
  const boardRef = useRef<HTMLElement>(null);
  const previous = useRef<{ boardId: string; positions: Map<string, Position> } | null>(null);
  const running = useRef(new Map<HTMLElement, Animation>());

  useEffect(() => {
    const animations = running.current;
    return () => {
      for (const animation of animations.values()) animation.cancel();
      animations.clear();
    };
  }, []);

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;

    const prior = previous.current?.boardId === boardId ? previous.current.positions : null;
    const positions = new Map<string, Position>();
    previous.current = { boardId, positions };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const moves: { card: HTMLElement; x: number; y: number }[] = [];
    const bounds = board.getBoundingClientRect();

    for (const cell of board.querySelectorAll<HTMLElement>("[data-tier-motion-hero]")) {
      const name = cell.dataset.tierMotionHero;
      const card = cell.firstElementChild;
      if (!name || !(card instanceof HTMLElement)) continue;
      const rect = cell.getBoundingClientRect();
      const next = { x: rect.left - bounds.left, y: rect.top - bounds.top + board.scrollTop };
      positions.set(name, next);

      const old = prior?.get(name);
      if (!old || reducedMotion || (old.x === next.x && old.y === next.y)) continue;
      const visible = card.getBoundingClientRect();
      moves.push({ card, x: old.x - next.x + visible.left - rect.left, y: old.y - next.y + visible.top - rect.top });
    }

    if (!prior || reducedMotion) {
      for (const animation of running.current.values()) animation.cancel();
      running.current.clear();
    }
    for (const { card, x, y } of moves) {
      running.current.get(card)?.cancel();
      const animation = card.animate(
        [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
        { duration: 600, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
      );
      running.current.set(card, animation);
      void animation.finished.catch(() => undefined).then(() => {
        if (running.current.get(card) === animation) running.current.delete(card);
      });
    }
  });

  return boardRef;
}
