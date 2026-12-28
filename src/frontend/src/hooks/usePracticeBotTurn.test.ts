// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_DRAFT_STEPS, type Hero, type LaneKey } from "../types/draft";
import { LANE_CYCLE } from "../utils/draftLanes";
import { choosePracticeFallback, usePracticeBotTurn } from "./usePracticeBotTurn";

const makeHero = (id: number, lane: LaneKey, tier: Hero["tier"] = "S+"): Hero => ({
  id, name: `Hero ${id}`, role: "Fighter", lane, tier,
});

afterEach(() => vi.useRealTimers());

describe("practice bot prediction quota fallback", () => {
  it("uses the best available missing lane tier for picks and the highest available tier for bans", () => {
    const alreadyPicked = makeHero(1, "Mid");
    const unavailable = makeHero(2, "Roam");
    const duplicateLane = makeHero(3, "Mid");
    const flexHero = { ...makeHero(4, "Mid", "A"), lane: "Mid, Jungle", lane_tiers: { Jungle: "S" as const } };
    const poorerPick = makeHero(5, "Roam", "A");
    const heroes = [poorerPick, duplicateLane, flexHero, unavailable, alreadyPicked];
    const locked = new Set([alreadyPicked.name, unavailable.name]);
    const pick = { ...CANONICAL_DRAFT_STEPS[0], action: "pick" as const };
    expect(choosePracticeFallback(heroes, locked, pick, [alreadyPicked.name], { [alreadyPicked.name]: "Mid" }))
      .toEqual({ hero: flexHero.name, lane: "Jungle" });
    expect(choosePracticeFallback(heroes, locked, CANONICAL_DRAFT_STEPS[0], [], {}))
      .toEqual({ hero: duplicateLane.name, lane: undefined });
  });

  it("finishes every bot turn of a draft locked before the practice game is charged", async () => {
    vi.useFakeTimers();
    const heroes = LANE_CYCLE.flatMap((lane, index) =>
      Array.from({ length: 7 }, (_, i) => makeHero(index * 7 + i, lane)),
    );
    const lockHero = vi.fn();
    const draft = {
      heroes,
      heroMap: new Map(heroes.map((hero) => [hero.name, hero])),
      globalBans: {
        teamAName: "A", teamBName: "B", blueSideTeam: "A" as const,
        teamAUsed: [], teamBUsed: [], universalBans: [], gameNumber: 1,
      },
      recommendations: [],
      currentStep: CANONICAL_DRAFT_STEPS[0],
      currentStepIndex: 0,
      unavailableHeroes: new Set<string>(),
      bluePicks: [] as string[],
      redPicks: [] as string[],
      displayLanes: {} as Record<string, LaneKey>,
      isLoading: false,
      predictQuotaBlocked: true,
      lockHero,
    };
    let aiTurn = true;
    const { rerender } = renderHook(() => usePracticeBotTurn(draft, aiTurn, false));
    for (const step of CANONICAL_DRAFT_STEPS) {
      draft.currentStep = step;
      draft.currentStepIndex = step.step;
      aiTurn = step.side === "blue";
      lockHero.mockClear();
      rerender();
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      if (aiTurn) {
        expect(lockHero).toHaveBeenCalledTimes(1);
        const [hero, expectedStep, lane] = lockHero.mock.calls[0] as [string, number, LaneKey | undefined];
        expect(expectedStep).toBe(step.step);
        expect(draft.unavailableHeroes.has(hero)).toBe(false);
        draft.unavailableHeroes = new Set([...draft.unavailableHeroes, hero]);
        if (step.action === "pick") {
          expect(lane).toBeDefined();
          draft.bluePicks = [...draft.bluePicks, hero];
          draft.displayLanes = { ...draft.displayLanes, [hero]: lane! };
        }
      } else {
        expect(lockHero).not.toHaveBeenCalled();
        const playerHero = heroes.find((hero) => !draft.unavailableHeroes.has(hero.name))!;
        draft.unavailableHeroes = new Set([...draft.unavailableHeroes, playerHero.name]);
        if (step.action === "pick") draft.redPicks = [...draft.redPicks, playerHero.name];
      }
    }
    expect(draft.unavailableHeroes.size).toBe(18);
    expect(draft.bluePicks).toHaveLength(5);
    expect(draft.redPicks).toHaveLength(5);
    expect(new Set(Object.values(draft.displayLanes)).size).toBe(5);
  });

  it("uses conqueror difficulty to ban player comfort heroes with any persona", async () => {
    vi.useFakeTimers();
    const heroes = [makeHero(1, "Mid"), makeHero(2, "Jungle"), makeHero(3, "Roam")];
    const lockHero = vi.fn();
    const draft = {
      heroes,
      heroMap: new Map(heroes.map((h) => [h.name, h])),
      globalBans: {
        teamAName: "A", teamBName: "B", blueSideTeam: "A" as const,
        teamAUsed: [], teamBUsed: [], universalBans: [], gameNumber: 1,
      },
      recommendations: heroes.map((h, i) => ({
        rank: i + 1,
        hero_name: h.name,
        probability_pct: 30 - i * 5,
        predicted_win_rate_pct: 52,
        primary_lane: h.lane,
        primary_role: h.role,
        synergy_edge_pct: 0,
        counter_edge_pct: 0,
        capabilities: [],
      })),
      currentStep: CANONICAL_DRAFT_STEPS[0],
      currentStepIndex: 0,
      unavailableHeroes: new Set<string>(),
      bluePicks: [] as string[],
      redPicks: [] as string[],
      displayLanes: {} as Record<string, LaneKey>,
      isLoading: false,
      predictQuotaBlocked: false,
      lockHero,
    };
    renderHook(() =>
      usePracticeBotTurn(draft, true, false, {
        persona: "rpl",
        style: "combo",
        difficulty: "conqueror",
        playerComfortHeroes: ["Hero 3"],
      }),
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(lockHero).toHaveBeenCalledWith("Hero 3", 0);
  });

  it("applies combo pick style on top of a chosen league without overriding bans", async () => {
    vi.useFakeTimers();
    const heroes = [makeHero(1, "Mid"), makeHero(2, "Jungle"), makeHero(3, "Roam")];
    const lockHero = vi.fn();
    const pickStep = CANONICAL_DRAFT_STEPS.find((s) => s.action === "pick")!;
    const draft = {
      heroes,
      heroMap: new Map(heroes.map((h) => [h.name, h])),
      globalBans: {
        teamAName: "A", teamBName: "B", blueSideTeam: "A" as const,
        teamAUsed: [], teamBUsed: [], universalBans: [], gameNumber: 1,
      },
      recommendations: [
        {
          rank: 1, hero_name: "Hero 1", probability_pct: 30, predicted_win_rate_pct: 52,
          primary_lane: "Mid" as const, primary_role: "Fighter", synergy_edge_pct: 0.2, counter_edge_pct: 2.0, capabilities: [],
        },
        {
          rank: 2, hero_name: "Hero 2", probability_pct: 25, predicted_win_rate_pct: 52,
          primary_lane: "Jungle" as const, primary_role: "Fighter", synergy_edge_pct: 2.8, counter_edge_pct: 0.1,
          trigger_reason: "combo" as const, capabilities: [],
        },
      ],
      currentStep: pickStep,
      currentStepIndex: pickStep.step,
      unavailableHeroes: new Set<string>(),
      bluePicks: [] as string[],
      redPicks: [] as string[],
      displayLanes: {} as Record<string, LaneKey>,
      isLoading: false,
      predictQuotaBlocked: false,
      lockHero,
    };
    renderHook(() =>
      usePracticeBotTurn(draft, true, false, {
        persona: "rpl",
        style: "combo",
        difficulty: "pro",
      }),
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(lockHero).toHaveBeenCalledWith("Hero 2", pickStep.step);
  });
});
