/** Result types of the advanced scrim analytics. */
import type { LaneKey, RecordedDraftGame } from "../types/draft";

export type SqueezeRiskLevel = "high" | "medium" | "low" | "insufficient";

export interface LaneTopHero {
  hero: string;
  games: number;
  wins: number;
  losses: number;
  decided: number;
}

export interface PositionalPoolStat {
  lane: LaneKey;
  totalPicks: number;
  uniqueHeroes: number;
  effectivePool: number;
  evennessPct: number;
  topHeroSharePct: number;
  squeezeRisk: SqueezeRiskLevel;
  topHeroes: LaneTopHero[];
}

export type BlindCounterClass = "blind_safe" | "counter_specialist" | "blind_risk" | "balanced";

export interface HeroBlindCounterStat {
  hero: string;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  p1Games: number;
  p1Wins: number;
  p1Decided: number;
  p1WrPct: number | null;
  p2Games: number;
  p2Wins: number;
  p2Decided: number;
  p2WrPct: number | null;
  wrDiffP2MinusP1Pct: number | null;
  classification: BlindCounterClass;
}

export type DraftPickSlotKey = "B1" | "R1-2" | "B2-3" | "R3" | "R4" | "B4-5" | "R5";

export interface DraftSlotStat {
  slot: DraftPickSlotKey;
  side: "blue" | "red";
  phase: 1 | 2;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  wrPct: number | null;
  topHeroes: { hero: string; count: number; wins: number; decided: number }[];
}

export interface FlexLaneBreakdown {
  lane: LaneKey;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  wrPct: number | null;
}

export interface FlexHeroStat {
  hero: string;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  wrPct: number | null;
  laneBreakdown: FlexLaneBreakdown[];
}

export interface FlexSummary {
  flexHeroes: FlexHeroStat[];
  withFlexGames: number;
  withFlexWins: number;
  withFlexDecided: number;
  withoutFlexGames: number;
  withoutFlexWins: number;
  withoutFlexDecided: number;
}

export interface TrioStat {
  heroes: [string, string, string];
  games: number;
  wins: number;
  losses: number;
  decided: number;
  bayesianWr: number;
  deltaVsTeamPct: number;
}

export interface TrioSynergySummary {
  coreAxisTrios: TrioStat[];
  allTrios: TrioStat[];
}

export type CompArchetypeKey =
  | "frontline_teamfight"
  | "dive_pick"
  | "double_carry_poke"
  | "protect_utility"
  | "balanced";

export interface CompArchetypeStat {
  key: CompArchetypeKey;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  sharePct: number;
  wrPct: number | null;
}

export interface CompArchetypeMatchup {
  ourArchetype: CompArchetypeKey;
  enemyArchetype: CompArchetypeKey;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  wrPct: number | null;
}

export interface OpeningPairStat {
  a: string;
  b: string;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  wrPct: number | null;
}

export interface CompArchetypeSummary {
  archetypeStats: CompArchetypeStat[];
  archetypeMatchups: CompArchetypeMatchup[];
  openingDiversityPct: number;
  openingEntropyLabel: "unpredictable" | "moderate" | "predictable" | "insufficient";
  uniqueOpeningCount: number;
  topOpenings: OpeningPairStat[];
}

export interface ScrimAdvancedStats {
  totalPerspectives: number;
  positionalPools: PositionalPoolStat[];
  blindCounterHeroes: HeroBlindCounterStat[];
  draftSlots: DraftSlotStat[];
  flexSummary: FlexSummary;
  trioSummary: TrioSynergySummary;
  compSummary: CompArchetypeSummary;
}

export type PeriodDiffMode = "split_half" | "last7_vs_prev" | "tournaments";

export interface PeriodSummaryMetrics {
  label: string;
  games: number;
  decided: number;
  wins: number;
  wrPct: number | null;
  blueWins: number;
  blueDecided: number;
  blueWrPct: number | null;
  redWins: number;
  redDecided: number;
  redWrPct: number | null;
}

export interface PeriodHeroDelta {
  hero: string;
  gamesA: number;
  gamesB: number;
  bansA: number;
  bansB: number;
  pickRateAPct: number;
  pickRateBPct: number;
  contestRateAPct: number;
  contestRateBPct: number;
  deltaPct: number;
  wrAPct: number | null;
  wrBPct: number | null;
  wrDeltaPct: number | null;
}

export interface PeriodDiffSummary {
  periodA: PeriodSummaryMetrics;
  periodB: PeriodSummaryMetrics;
  wrShiftPct: number | null;
  risingHeroes: PeriodHeroDelta[];
  fallingHeroes: PeriodHeroDelta[];
}

export interface PerspectiveRecord {
  game: RecordedDraftGame;
  isBlue: boolean;
  decided: boolean;
  didWin: boolean;
  ourPicks: readonly string[];
  theirPicks: readonly string[];
}
