/** Statistics and accumulators shared by the team and all-teams scrim analytics. */
import type { LaneKey, RecordedDraftGame } from "../types/draft";
import { localCalendarDate } from "./draft";
import type {
  PickCounts,
  PickPerformance,
  HeroPerf,
  DuoStat,
  LaneMatchupStat,
  TwoPropZTestResult,
} from "./scrimStatsTypes";

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Wilson (1927) 95% confidence interval in percentage points [0, 100]. */
export function wilsonCi95(wins: number, n: number): [number, number] | null {
  if (n <= 0) return null;
  const z = 1.96;
  const p = clamp(wins / n, 0, 1);
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, (center - margin) * 100), Math.min(100, (center + margin) * 100)];
}

/** Complementary error function approximation (Abramowitz & Stegun 7.1.26). */
export function erfcApprox(x: number): number {
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-ax * ax);
  return x >= 0 ? 1 - y : 1 + y;
}

/** Standard Normal CDF via erfcApprox. */
export function normalCdf(z: number): number {
  return 0.5 * erfcApprox(-z / Math.SQRT2);
}

/** Exact DP series win probability under alternating Blue/Red sides (RoV Bo5/Bo7). */
export function computeSeriesWinProb(pBlue: number, pRed: number, bestOf: 5 | 7, startBlue: boolean): number {
  const target = bestOf === 5 ? 3 : 4;
  const b = clamp(pBlue, 0.05, 0.95);
  const r = clamp(pRed, 0.05, 0.95);
  const memo = new Map<string, number>();

  function solve(w: number, l: number): number {
    if (w >= target) return 1;
    if (l >= target) return 0;
    const key = `${w},${l}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const gameIdx = w + l;
    const isBlue = startBlue ? gameIdx % 2 === 0 : gameIdx % 2 === 1;
    const p = isBlue ? b : r;
    const res = p * solve(w + 1, l) + (1 - p) * solve(w, l + 1);
    memo.set(key, res);
    return res;
  }

  return solve(0, 0);
}

/** Two-proportion Z-test comparing group 1 (w1/n1) vs group 2 (w2/n2). */
export function twoPropZTest(w1: number, n1: number, w2: number, n2: number): TwoPropZTestResult {
  if (n1 <= 0 || n2 <= 0) {
    return {
      diffPct: 0,
      zScore: 0,
      pValue: 1,
      significant95: false,
      probGroup1BetterPct: 50,
      probDominantPct: 50,
    };
  }
  const p1 = w1 / n1;
  const p2 = w2 / n2;
  const diffPct = (p1 - p2) * 100;
  const pooled = (w1 + w2) / (n1 + n2);
  const se = Math.sqrt(Math.max(1e-12, pooled * (1 - pooled) * (1 / n1 + 1 / n2)));
  const zScore = pooled <= 0 || pooled >= 1 ? 0 : (p1 - p2) / se;
  const pValue = Math.min(1, Math.max(0, erfcApprox(Math.abs(zScore) / Math.SQRT2)));
  const probGroup1BetterPct = clamp(normalCdf(zScore) * 100, 0, 100);
  return {
    diffPct,
    zScore,
    pValue,
    significant95: n1 >= 5 && n2 >= 5 && pValue < 0.05,
    probGroup1BetterPct,
    probDominantPct: Math.max(probGroup1BetterPct, 100 - probGroup1BetterPct),
  };
}

/** Bradley-Terry expected synergy win probability from individual win rates pA, pB. */
export function bradleyTerrySynergy(pA: number, pB: number): number {
  const a = clamp(pA, 0.05, 0.95);
  const b = clamp(pB, 0.05, 0.95);
  const num = a * b;
  const den = num + (1 - a) * (1 - b);
  return den > 0 ? num / den : 0.5;
}

/** Bradley-Terry expected matchup win probability when hero A faces enemy B. */
export function bradleyTerryCounter(pA: number, pB: number): number {
  const a = clamp(pA, 0.05, 0.95);
  const b = clamp(pB, 0.05, 0.95);
  const num = a * (1 - b);
  const den = num + (1 - a) * b;
  return den > 0 ? num / den : 0.5;
}

export interface RawHeroAcc extends PickCounts {
  hero: string;
  lanes: Partial<Record<LaneKey, PickCounts>>;
}

export function emptyPickCounts(): PickCounts {
  return { games: 0, wins: 0, losses: 0, phase1Count: 0, phase2Count: 0, b1Count: 0, r5Count: 0 };
}

export function recordPick(counts: PickCounts, index: number, isBlue: boolean, decided: boolean, didWin: boolean) {
  counts.games += 1;
  if (index < 3) counts.phase1Count += 1;
  else counts.phase2Count += 1;
  if (isBlue && index === 0) counts.b1Count += 1;
  if (!isBlue && index === 4) counts.r5Count += 1;
  if (decided) {
    if (didWin) counts.wins += 1;
    else counts.losses += 1;
  }
}

export function summarizePicks(counts: PickCounts, teamPrior: number, priorK: number): PickPerformance {
  const decided = counts.wins + counts.losses;
  const bayesianWr = (counts.wins + priorK * teamPrior) / (decided + priorK);
  return {
    ...counts,
    decided,
    bayesianWr,
    deltaVsTeamPct: decided > 0 ? (counts.wins / decided - teamPrior) * 100 : 0,
    bayesianDeltaPct: (bayesianWr - teamPrior) * 100,
  };
}

export interface RawDuoAcc {
  a: string;
  b: string;
  games: number;
  wins: number;
  losses: number;
}

export interface RawLaneAcc {
  lane: LaneKey;
  allyHero: string;
  enemyHero: string;
  games: number;
  wins: number;
  losses: number;
}

export interface ChronologicalDecidedGame {
  sortTime: number | null;
  origIndex: number;
  didWin: boolean;
  label: string;
}

export function computePoolDiversity(pickCounts: ReadonlyMap<string, number>, totalPickSlots: number) {
  let shannonH = 0;
  if (totalPickSlots > 0) {
    for (const count of pickCounts.values()) {
      const p = count / totalPickSlots;
      if (p > 0) shannonH -= p * Math.log(p);
    }
  }
  const uniqueHeroCount = pickCounts.size;
  const effectiveHeroPool = uniqueHeroCount > 0 ? Math.exp(shannonH) : 0;
  const poolEvennessPct = uniqueHeroCount > 0 ? clamp((effectiveHeroPool / uniqueHeroCount) * 100, 0, 100) : 0;
  return { uniqueHeroCount, effectiveHeroPool, poolEvennessPct };
}

export function summarizeHeroMap(rawHeroes: ReadonlyMap<string, RawHeroAcc>, prior: number, priorK: number): HeroPerf[] {
  return Array.from(rawHeroes.values()).map((h) => {
    const lanes = Object.fromEntries(
      Object.entries(h.lanes).map(([lane, counts]) => [lane, summarizePicks(counts, prior, priorK)]),
    );
    const flexLaneCount = Object.values(h.lanes).filter(({ games }) => games >= 2 || games / h.games >= 0.2).length;
    return {
      ...summarizePicks(h, prior, priorK),
      hero: h.hero,
      lanes,
      flexLaneCount,
    };
  });
}

export function computeDuosFromRaw(
  rawDuos: ReadonlyMap<string, RawDuoAcc>,
  wrLookup: ReadonlyMap<string, number>,
  pickGamesLookup: ReadonlyMap<string, number>,
  totalCompositions: number,
  fallbackPrior: number,
  minGames: number,
): DuoStat[] {
  return Array.from(rawDuos.values())
    .filter((d) => d.games >= minGames && d.wins + d.losses > 0)
    .map((d) => {
      const dDecided = d.wins + d.losses;
      const pA = wrLookup.get(d.a) ?? fallbackPrior;
      const pB = wrLookup.get(d.b) ?? fallbackPrior;
      const expectedBtWr = bradleyTerrySynergy(pA, pB);
      const posteriorEbWr = (d.wins + 10 * expectedBtWr) / (dDecided + 10);
      const synergyLiftPct = (posteriorEbWr - expectedBtWr) * 100;
      const zScore = (d.wins - dDecided * expectedBtWr) / Math.sqrt(dDecided * expectedBtWr * (1 - expectedBtWr) + 1);
      const gamesA = pickGamesLookup.get(d.a) ?? d.games;
      const gamesB = pickGamesLookup.get(d.b) ?? d.games;
      const coPickLift = totalCompositions > 0 ? (d.games * totalCompositions) / Math.max(1, gamesA * gamesB) : 1;
      return {
        ...d,
        decided: dDecided,
        expectedBtWr,
        posteriorEbWr,
        synergyLiftPct,
        zScore,
        probSynergyPct: clamp(normalCdf(zScore) * 100, 0, 100),
        coPickLift,
      };
    })
    .sort((a, b) => b.synergyLiftPct - a.synergyLiftPct || b.zScore - a.zScore || b.games - a.games);
}

export function computeLaneMatchupsFromRaw(
  rawLaneMatchups: ReadonlyMap<string, RawLaneAcc>,
  allyWrLookup: ReadonlyMap<string, number>,
  enemyWrLookup: ReadonlyMap<string, number>,
  fallbackAllyPrior: number,
  fallbackEnemyPrior: number,
  priorK: number,
): LaneMatchupStat[] {
  return Array.from(rawLaneMatchups.values())
    .filter((m) => m.wins + m.losses >= 2)
    .map((m) => {
      const mDecided = m.wins + m.losses;
      const pA = allyWrLookup.get(m.allyHero) ?? fallbackAllyPrior;
      const pE = enemyWrLookup.get(m.enemyHero) ?? fallbackEnemyPrior;
      const expectedBtWr = bradleyTerryCounter(pA, pE);
      const posteriorWr = (m.wins + priorK * expectedBtWr) / (mDecided + priorK);
      const counterLiftPct = (posteriorWr - expectedBtWr) * 100;
      const zScore = (m.wins - mDecided * expectedBtWr) / Math.sqrt(mDecided * expectedBtWr * (1 - expectedBtWr) + 1);
      return {
        ...m,
        decided: mDecided,
        expectedBtWr,
        posteriorWr,
        counterLiftPct,
        zScore,
        probAdvantagePct: clamp(normalCdf(zScore) * 100, 0, 100),
      };
    });
}

export function recordedGameTime(game: RecordedDraftGame): number | null {
  const timestamp = game.timestamp?.trim().replace(/\s+-\s+/, " ");
  const day = /^(\d{4}-\d{2}-\d{2})(?=$|[T\s])/.exec(timestamp ?? "")?.[1];
  if (timestamp && day) {
    const calendarDate = new Date(`${day}T00:00:00`);
    const parsed = timestamp === day ? calendarDate.getTime() : Date.parse(timestamp.replace(/\s+/, "T"));
    if (localCalendarDate(calendarDate) === day && Number.isFinite(parsed)) return parsed;
  }
  // Older saves store just the time of day. MiniDraft's generated/imported IDs contain the full epoch time.
  const match = /^(?:(\d{13})-g[1-7]|import-(\d{13})(?:-\d+-g[1-7])?)$/.exec(game.id);
  return match ? Number(match[1] ?? match[2]) : null;
}
