/** Result types of the scrim analytics. */
import type { LaneKey } from "../types/draft";

export interface PickCounts {
  games: number;
  wins: number;
  losses: number;
  phase1Count: number;
  phase2Count: number;
  b1Count: number;
  r5Count: number;
}

export interface PickPerformance extends PickCounts {
  decided: number;
  bayesianWr: number;
  deltaVsTeamPct: number;
  bayesianDeltaPct: number;
}

export interface HeroPerf extends PickPerformance {
  hero: string;
  lanes: Partial<Record<LaneKey, PickPerformance>>;
  flexLaneCount: number;
}

export interface BanStat {
  hero: string;
  total: number;
  p1: number;
  p2: number;
}

export interface DuoStat {
  a: string;
  b: string;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  expectedBtWr: number;
  posteriorEbWr: number;
  synergyLiftPct: number;
  zScore: number;
  probSynergyPct: number;
  coPickLift: number;
}

export interface EnemyThreatStat {
  hero: string;
  games: number;
  ourWins: number;
  ourLosses: number;
  decided: number;
  posteriorOurWr: number;
  threatDeltaPct: number;
  zScore: number;
  probThreatPct: number;
}

export interface LaneMatchupStat {
  lane: LaneKey;
  allyHero: string;
  enemyHero: string;
  games: number;
  wins: number;
  losses: number;
  decided: number;
  expectedBtWr: number;
  posteriorWr: number;
  counterLiftPct: number;
  zScore: number;
  probAdvantagePct: number;
}

export interface ProtectiveBanStat {
  pickedHero: string;
  bannedHero: string;
  coCount: number;
  banLift: number;
}

export interface OpponentRow {
  opponent: string;
  games: number;
  seriesCount: number;
  wins: number;
  losses: number;
  ci: [number, number] | null;
  vsTeamTest: TwoPropZTestResult;
  topEnemies: [string, number][];
}

export interface EwmaPoint {
  idx: number;
  label: string;
  ewmaPct: number;
  win: boolean;
}

export interface TwoPropZTestResult {
  diffPct: number;
  zScore: number;
  pValue: number;
  significant95: boolean;
  probGroup1BetterPct: number;
  probDominantPct: number;
}

export interface SeriesWinProbSummary {
  bo5Pct: number;
  bo7Pct: number;
  bo5StartBluePct: number;
  bo5StartRedPct: number;
}

export interface DraftEdgeSummary {
  evaluatedGames: number;
  actualWins: number;
  expectedWins: number;
  winsAboveExpected: number;
  avgDraftEdgePct: number;
}

export interface GameNumStat {
  total: number;
  wins: number;
  decided: number;
  ci: [number, number] | null;
}

export interface ScrimAnalyticsSummary {
  total: number;
  seriesCount: number;
  wins: number;
  losses: number;
  decided: number;
  teamPrior: number;
  overallCi: [number, number] | null;
  blueWins: number;
  blueDecided: number;
  blueCi: [number, number] | null;
  redWins: number;
  redDecided: number;
  redCi: [number, number] | null;
  sideTest: TwoPropZTestResult;
  uniqueHeroCount: number;
  effectiveHeroPool: number;
  poolEvennessPct: number;
  byGameNum: Map<number, GameNumStat>;
  earlyVsLateTest: TwoPropZTestResult;
  fatigueSlopePctPerGame: number | null;
  ewmaSeries: EwmaPoint[];
  ewmaCurrentPct: number | null;
  ewmaDeltaPct: number | null;
  seriesWinProb: SeriesWinProbSummary | null;
  draftEdge: DraftEdgeSummary | null;
  allyList: HeroPerf[];
  phase1Top: HeroPerf[];
  phase2Top: HeroPerf[];
  bansAgainstUs: BanStat[];
  bansByUs: BanStat[];
  protectiveBans: ProtectiveBanStat[];
  topDuos: DuoStat[];
  toughestEnemies: EnemyThreatStat[];
  favorableEnemies: EnemyThreatStat[];
  laneStrengths: LaneMatchupStat[];
  laneWeaknesses: LaneMatchupStat[];
  opponentRows: OpponentRow[];
}

export interface AllTeamsHeroPerf extends HeroPerf {
  bans: number;
  banP1: number;
  banP2: number;
  contestCount: number;
  contestPct: number;
}

export interface AllTeamsTeamRow {
  team: string;
  games: number;
  seriesCount: number;
  wins: number;
  losses: number;
  decided: number;
  blueWins: number;
  blueDecided: number;
  redWins: number;
  redDecided: number;
  ci: [number, number] | null;
}

export interface AllTeamsGameNumStat {
  total: number;
  decided: number;
  blueWins: number;
  redWins: number;
}

export interface AllTeamsAnalyticsSummary {
  total: number;
  seriesCount: number;
  decided: number;
  blueWins: number;
  redWins: number;
  blueCi: [number, number] | null;
  redCi: [number, number] | null;
  sideTest: TwoPropZTestResult;
  uniqueHeroCount: number;
  effectiveHeroPool: number;
  poolEvennessPct: number;
  byGameNum: Map<number, AllTeamsGameNumStat>;
  teamRows: AllTeamsTeamRow[];
  heroList: AllTeamsHeroPerf[];
  phase1Top: AllTeamsHeroPerf[];
  phase2Top: AllTeamsHeroPerf[];
  topBans: BanStat[];
  topContested: AllTeamsHeroPerf[];
  topDuos: DuoStat[];
  laneStrengths: LaneMatchupStat[];
}
