import { CANONICAL_DRAFT_STEPS, type DraftStep } from "../types/draft";

export interface DraftTurningPoint {
  step: DraftStep;
  hero: string;
  /** Win-rate change for the side that made the pick or ban, in percentage points. */
  swing: number;
}

/**
 * The draft steps whose pick or ban moved the predicted win rate the most. `winHistory[i]` is Blue's win rate
 * with steps 0..i-1 locked, so step `s` moved it from `winHistory[s]` to `winHistory[s + 1]`. Steps without
 * both estimates (quota limits, edits) are skipped.
 */
export function draftTurningPoints(
  stepHeroes: readonly (string | null)[],
  winHistory: readonly (number | null | undefined)[],
  limit = 3,
): DraftTurningPoint[] {
  const points: DraftTurningPoint[] = [];
  CANONICAL_DRAFT_STEPS.forEach((step, s) => {
    const hero = stepHeroes[s];
    const before = winHistory[s];
    const after = winHistory[s + 1];
    if (!hero || typeof before !== "number" || typeof after !== "number") return;
    const blueSwing = after - before;
    const swing = step.side === "blue" ? blueSwing : -blueSwing;
    if (Math.abs(swing) >= 0.05) points.push({ step, hero, swing });
  });
  return points.sort((a, b) => Math.abs(b.swing) - Math.abs(a.swing) || a.step.step - b.step.step).slice(0, limit);
}
