import { describe, expect, it } from "vitest";
import { CANONICAL_DRAFT_STEPS } from "../types/draft";
import { draftTurningPoints } from "./draftTurningPoints";

const heroes = CANONICAL_DRAFT_STEPS.map((_, i) => `Hero${i}`);

describe("draftTurningPoints", () => {
  it("ranks the biggest swings for the acting side", () => {
    const history = CANONICAL_DRAFT_STEPS.map(() => 50).concat(50);
    const redStep = CANONICAL_DRAFT_STEPS.findIndex((s) => s.side === "red" && s.action === "pick");
    const blueStep = CANONICAL_DRAFT_STEPS.findIndex((s) => s.side === "blue" && s.action === "ban");
    for (let i = redStep + 1; i < history.length; i++) history[i] = 44; // red pick drops Blue 6 points
    for (let i = blueStep + 1; i <= redStep; i++) history[i] = 52; // an earlier blue ban gains 2 points
    const points = draftTurningPoints(heroes, history);
    expect(points.map((p) => [p.hero, Math.round(p.swing * 10) / 10])).toEqual([
      [`Hero${redStep}`, 8],
      [`Hero${blueStep}`, 2],
    ]);
    expect(points[0].step.side).toBe("red");
  });

  it("skips steps without both estimates and caps the list", () => {
    const history: (number | null)[] = [50, 55, null, 40, 41, 30, 31];
    const points = draftTurningPoints(heroes, history, 2);
    expect(points).toHaveLength(2);
    expect(points.map((p) => p.step.step)).not.toContain(CANONICAL_DRAFT_STEPS[1].step);
    expect(points.map((p) => p.step.step)).not.toContain(CANONICAL_DRAFT_STEPS[2].step);
    expect(draftTurningPoints([], history)).toEqual([]);
  });
});
