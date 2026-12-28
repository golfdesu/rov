import { useCallback, useEffect, useMemo, useRef } from "react";
import { HERO_TIERS, type DraftStep, type Hero, type LaneKey } from "../types/draft";
import { heroLanes, heroMainLane, LANE_CYCLE } from "../utils/draftLanes";
import {
  choosePracticeBotCandidate,
  type PracticeBotDifficulty,
  type PracticeBotPersona,
  type PracticeBotStyle,
} from "../utils/practicePersona";
import type { useDraft } from "./useDraft";

const AI_MIN_THINK_MS = 1000;
const TIERS = HERO_TIERS;

interface BotChoice {
  hero: string;
  lane?: LaneKey;
}

/** Pick the best available catalog hero, preferring an unfilled lane for a pick. */
export function choosePracticeFallback(
  heroes: readonly Hero[],
  unavailable: ReadonlySet<string>,
  step: DraftStep,
  picks: readonly string[],
  displayLanes: Record<string, LaneKey>,
): BotChoice | undefined {
  const filled = new Set(picks.map((name) => displayLanes[name] ?? heroMainLane(heroes.find((hero) => hero.name === name))));
  const missing = LANE_CYCLE.filter((lane) => !filled.has(lane));
  const available = heroes.filter((hero) => !unavailable.has(hero.name));
  const ranked = available.flatMap((hero) => {
    const lanes = step.action === "pick"
      ? missing.filter((lane) => heroLanes(hero.lane).includes(lane) || heroMainLane(hero) === lane || hero.lane_tiers?.[lane])
      : [];
    return [
      ...lanes.map((lane) => ({ hero, lane, tier: hero.lane_tiers?.[lane] ?? hero.tier })),
      { hero, lane: undefined, tier: hero.tier },
    ];
  });
  const choice = ranked.sort((a, b) =>
    Number(!a.lane) - Number(!b.lane)
    || TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier)
    || a.hero.id - b.hero.id,
  )[0];
  return choice && { hero: choice.hero.name, lane: choice.lane };
}

type BotDraft = Pick<ReturnType<typeof useDraft>,
  "currentStep" | "currentStepIndex" | "globalBans" | "bluePicks" | "redPicks" | "displayLanes" |
  "heroes" | "heroMap" | "unavailableHeroes" | "recommendations" | "isLoading" | "predictQuotaBlocked" | "lockHero"
>;

export interface PracticeBotOptions {
  persona?: PracticeBotPersona;
  style?: PracticeBotStyle;
  difficulty?: PracticeBotDifficulty;
  playerComfortHeroes?: readonly string[];
}

export function usePracticeBotTurn(
  draft: BotDraft,
  aiTurn: boolean,
  quotaBlockedNewGame: boolean,
  options: PracticeBotOptions = {},
) {
  const {
    currentStep, currentStepIndex, heroes, heroMap, unavailableHeroes, recommendations,
    bluePicks, redPicks, displayLanes, isLoading, predictQuotaBlocked, lockHero,
  } = draft;
  const { persona = "global", style = "balanced", difficulty = "standard", playerComfortHeroes } = options;
  const gameNumber = draft.globalBans.gameNumber;
  const startedAt = useRef(0);
  const restartThinking = useCallback(() => { startedAt.current = performance.now(); }, []);
  const availableRecommendations = useMemo(
    () => recommendations.filter(({ hero_name }) => heroMap.has(hero_name) && !unavailableHeroes.has(hero_name)),
    [heroMap, recommendations, unavailableHeroes],
  );
  const candidates = useMemo(() => availableRecommendations.slice(0, 6), [availableRecommendations]);
  const fallback = useMemo(
    () => predictQuotaBlocked && currentStep
      ? choosePracticeFallback(heroes, unavailableHeroes, currentStep, currentStep.side === "blue" ? bluePicks : redPicks, displayLanes)
      : undefined,
    [predictQuotaBlocked, currentStep, heroes, unavailableHeroes, bluePicks, redPicks, displayLanes],
  );

  useEffect(() => {
    if (aiTurn) restartThinking();
  }, [aiTurn, currentStepIndex, gameNumber, persona, restartThinking]);

  useEffect(() => {
    if (quotaBlockedNewGame || !aiTurn || isLoading || !heroMap.size) return;
    if (predictQuotaBlocked ? !fallback : !candidates.length) return;
    const remainingThinkTime = Math.max(0, Math.ceil(AI_MIN_THINK_MS - (performance.now() - startedAt.current)));
    const timer = window.setTimeout(() => {
      if (fallback) {
        lockHero(fallback.hero, currentStepIndex, fallback.lane);
        return;
      }
      const choice = choosePracticeBotCandidate(
        difficulty === "conqueror" && currentStep?.action === "ban" ? availableRecommendations : candidates,
        {
          persona,
          style,
          difficulty,
          action: currentStep?.action ?? "pick",
          playerComfortHeroes,
        },
      );
      if (choice) lockHero(choice.hero_name, currentStepIndex);
    }, remainingThinkTime);
    return () => window.clearTimeout(timer);
  }, [availableRecommendations, candidates, fallback, aiTurn, currentStep, currentStepIndex, heroMap.size, gameNumber, isLoading, lockHero, quotaBlockedNewGame, predictQuotaBlocked, persona, style, difficulty, playerComfortHeroes]);

  return { hasCandidate: candidates.length > 0, restartThinking };
}
