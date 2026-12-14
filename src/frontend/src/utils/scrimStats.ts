import type { LaneKey, RecordedDraftGame } from "../types/draft";
import { getGameSeriesKey, localCalendarDate } from "./draft";
import type {
  HeroPerf,
  BanStat,
  EnemyThreatStat,
  ProtectiveBanStat,
  OpponentRow,
  EwmaPoint,
  SeriesWinProbSummary,
  DraftEdgeSummary,
  GameNumStat,
  ScrimAnalyticsSummary,
} from "./scrimStatsTypes";
import {
  clamp,
  wilsonCi95,
  normalCdf,
  computeSeriesWinProb,
  twoPropZTest,
  type RawHeroAcc,
  emptyPickCounts,
  recordPick,
  type RawDuoAcc,
  type RawLaneAcc,
  type ChronologicalDecidedGame,
  computePoolDiversity,
  summarizeHeroMap,
  computeDuosFromRaw,
  computeLaneMatchupsFromRaw,
  recordedGameTime,
} from "./scrimStatsMath";
export { computeAllTeamsAnalytics } from "./scrimAllTeamsStats";
export {
  wilsonCi95,
  erfcApprox,
  normalCdf,
  computeSeriesWinProb,
  twoPropZTest,
  bradleyTerrySynergy,
  bradleyTerryCounter,
  recordedGameTime,
} from "./scrimStatsMath";
export type {
  HeroPerf,
  BanStat,
  DuoStat,
  EnemyThreatStat,
  LaneMatchupStat,
  ProtectiveBanStat,
  OpponentRow,
  EwmaPoint,
  TwoPropZTestResult,
  SeriesWinProbSummary,
  DraftEdgeSummary,
  GameNumStat,
  ScrimAnalyticsSummary,
  AllTeamsHeroPerf,
  AllTeamsTeamRow,
  AllTeamsGameNumStat,
  AllTeamsAnalyticsSummary,
} from "./scrimStatsTypes";

export { localCalendarDate };

export function computeTournamentOverview(games: readonly RecordedDraftGame[]) {
  const series = new Set<string>();
  const picks = new Map<string, number>();
  const bans = new Map<string, number>();
  let blueWins = 0;
  let redWins = 0;

  for (const game of games) {
    series.add(getGameSeriesKey(game));
    if (game.winner === "A" || game.winner === "B") {
      if (game.winner === game.blueSideTeam) blueWins += 1;
      else redWins += 1;
    }
    for (const name of new Set([...game.bluePicks, ...game.redPicks])) {
      picks.set(name, (picks.get(name) ?? 0) + 1);
    }
    for (const name of new Set([...game.blueBans, ...game.redBans])) {
      bans.set(name, (bans.get(name) ?? 0) + 1);
    }
  }

  const topHeroes = (counts: ReadonlyMap<string, number>) =>
    [...counts].sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b)).slice(0, 6);

  return {
    total: games.length,
    seriesCount: series.size,
    decided: blueWins + redWins,
    blueWins,
    redWins,
    uniqueHeroCount: picks.size,
    topPicks: topHeroes(picks),
    topBans: topHeroes(bans),
  };
}

export function computeScrimAnalytics(
  games: RecordedDraftGame[],
  focusTeam: string,
  opponentFilter: string,
): ScrimAnalyticsSummary {
  const focusLower = focusTeam.trim().toLowerCase();
  const oppLower = opponentFilter === "ALL" ? null : opponentFilter.trim().toLowerCase();

  let total = 0;
  let wins = 0;
  let losses = 0;
  let blueWins = 0;
  let blueDecided = 0;
  let redWins = 0;
  let redDecided = 0;
  let totalAllyPickSlots = 0;
  let aiEvaluatedGames = 0;
  let aiActualWins = 0;
  let aiExpectedWins = 0;

  const seriesSet = new Set<string>();
  const allyPickCounts = new Map<string, number>();
  const rawByGameNum = new Map<number, { total: number; wins: number; decided: number }>();
  const rawAlly = new Map<string, RawHeroAcc>();
  const rawEnemy = new Map<string, { hero: string; games: number; wins: number; losses: number }>();
  const bansAgainstUs = new Map<string, BanStat>();
  const bansByUs = new Map<string, BanStat>();
  const rawDuos = new Map<string, RawDuoAcc>();
  const rawLaneMatchups = new Map<string, RawLaneAcc>();
  const p1PickTotals = new Map<string, number>();
  const enemyP2BanTotals = new Map<string, number>();
  const reactiveBanPairs = new Map<string, { pickedHero: string; bannedHero: string; count: number }>();
  const h2h = new Map<
    string,
    { opponent: string; series: Set<string>; games: number; wins: number; losses: number; enemyCounts: Map<string, number> }
  >();
  const decidedTimeline: ChronologicalDecidedGame[] = [];

  games.forEach((g, origIndex) => {
    const bName = g.blueTeamName?.trim() ?? "";
    const rName = g.redTeamName?.trim() ?? "";
    const isBlue = Boolean(focusLower) && bName.toLowerCase() === focusLower;
    const isRed = Boolean(focusLower) && rName.toLowerCase() === focusLower;
    if ((!isBlue && !isRed) || (isBlue && isRed)) return;

    const oppName = (isBlue ? rName : bName) || "Opponent";
    const oppKey = oppName.toLowerCase();
    const seriesKey = getGameSeriesKey(g);
    const teamId = isBlue ? g.blueSideTeam : g.blueSideTeam === "A" ? "B" : "A";
    const decided = g.winner === "A" || g.winner === "B";
    const didWin = decided && g.winner === teamId;

    // Head-to-head always aggregates all opponents for the selected team (case-insensitive)
    const h2hEntry = h2h.get(oppKey) ?? {
      opponent: oppName,
      series: new Set<string>(),
      games: 0,
      wins: 0,
      losses: 0,
      enemyCounts: new Map<string, number>(),
    };
    h2hEntry.games += 1;
    h2hEntry.series.add(seriesKey);
    if (decided) {
      if (didWin) h2hEntry.wins += 1;
      else h2hEntry.losses += 1;
    }
    for (const eh of isBlue ? g.redPicks : g.bluePicks) {
      h2hEntry.enemyCounts.set(eh, (h2hEntry.enemyCounts.get(eh) ?? 0) + 1);
    }
    h2h.set(oppKey, h2hEntry);

    if (oppLower && oppKey !== oppLower) return;

    total += 1;
    seriesSet.add(seriesKey);
    if (decided) {
      if (didWin) wins += 1;
      else losses += 1;
      if (isBlue) {
        blueDecided += 1;
        if (didWin) blueWins += 1;
      } else {
        redDecided += 1;
        if (didWin) redWins += 1;
      }
      decidedTimeline.push({
        sortTime: recordedGameTime(g),
        origIndex,
        didWin,
        label: `G${g.gameNumber} vs ${oppName}`,
      });

      if (typeof g.blueWinRate === "number" && Number.isFinite(g.blueWinRate) && g.blueWinRate > 0) {
        const blueProb = clamp(g.blueWinRate / 100, 0.01, 0.99);
        if (Math.abs(blueProb - 0.5) > 0.002) {
          const ourProb = isBlue ? blueProb : 1 - blueProb;
          aiEvaluatedGames += 1;
          if (didWin) aiActualWins += 1;
          aiExpectedWins += ourProb;
        }
      }
    }

    const gn = rawByGameNum.get(g.gameNumber) ?? { total: 0, wins: 0, decided: 0 };
    gn.total += 1;
    if (decided) {
      gn.decided += 1;
      if (didWin) gn.wins += 1;
    }
    rawByGameNum.set(g.gameNumber, gn);

    const ourPicks = isBlue ? g.bluePicks : g.redPicks;
    const theirPicks = isBlue ? g.redPicks : g.bluePicks;
    const ourBans = isBlue ? g.blueBans : g.redBans;
    const theirBans = isBlue ? g.redBans : g.blueBans;

    const p1PickedThisGame: string[] = [];
    ourPicks.forEach((hero, idx) => {
      totalAllyPickSlots += 1;
      allyPickCounts.set(hero, (allyPickCounts.get(hero) ?? 0) + 1);

      const cur: RawHeroAcc = rawAlly.get(hero) ?? { hero, ...emptyPickCounts(), lanes: {} };
      recordPick(cur, idx, isBlue, decided, didWin);
      if (idx < 3) p1PickedThisGame.push(hero);
      const lane = g.pickLanes?.[hero];
      if (lane) recordPick(cur.lanes[lane] ??= emptyPickCounts(), idx, isBlue, decided, didWin);
      rawAlly.set(hero, cur);
    });

    for (const h of p1PickedThisGame) {
      p1PickTotals.set(h, (p1PickTotals.get(h) ?? 0) + 1);
    }

    for (let i = 0; i < ourPicks.length; i++) {
      for (let j = i + 1; j < ourPicks.length; j++) {
        const [a, b] = ourPicks[i] < ourPicks[j] ? [ourPicks[i], ourPicks[j]] : [ourPicks[j], ourPicks[i]];
        const key = `${a}::${b}`;
        const d = rawDuos.get(key) ?? { a, b, games: 0, wins: 0, losses: 0 };
        d.games += 1;
        if (decided) {
          if (didWin) d.wins += 1;
          else d.losses += 1;
        }
        rawDuos.set(key, d);
      }
    }

    theirPicks.forEach((hero) => {
      const cur = rawEnemy.get(hero) ?? { hero, games: 0, wins: 0, losses: 0 };
      cur.games += 1;
      if (decided) {
        if (didWin) cur.wins += 1;
        else cur.losses += 1;
      }
      rawEnemy.set(hero, cur);
    });

    // Direct same-lane hero matchups when pickLanes is available
    if (g.pickLanes) {
      const enemyByLane = new Map<LaneKey, string[]>();
      for (const eh of theirPicks) {
        const lane = g.pickLanes[eh];
        if (!lane) continue;
        const arr = enemyByLane.get(lane) ?? [];
        arr.push(eh);
        enemyByLane.set(lane, arr);
      }
      for (const ah of ourPicks) {
        const lane = g.pickLanes[ah];
        if (!lane) continue;
        const laneEnemies = enemyByLane.get(lane);
        if (!laneEnemies) continue;
        for (const eh of laneEnemies) {
          const key = `${lane}::${ah}::${eh}`;
          const m = rawLaneMatchups.get(key) ?? {
            lane,
            allyHero: ah,
            enemyHero: eh,
            games: 0,
            wins: 0,
            losses: 0,
          };
          m.games += 1;
          if (decided) {
            if (didWin) m.wins += 1;
            else m.losses += 1;
          }
          rawLaneMatchups.set(key, m);
        }
      }
    }

    const enemyP2BansThisGame: string[] = [];
    theirBans.forEach((hero, idx) => {
      const cur = bansAgainstUs.get(hero) ?? { hero, total: 0, p1: 0, p2: 0 };
      cur.total += 1;
      if (idx < 2) cur.p1 += 1;
      else {
        cur.p2 += 1;
        enemyP2BansThisGame.push(hero);
      }
      bansAgainstUs.set(hero, cur);
    });

    for (const bannedHero of enemyP2BansThisGame) {
      enemyP2BanTotals.set(bannedHero, (enemyP2BanTotals.get(bannedHero) ?? 0) + 1);
      for (const pickedHero of p1PickedThisGame) {
        if (pickedHero === bannedHero) continue;
        const key = `${pickedHero}::${bannedHero}`;
        const entry = reactiveBanPairs.get(key) ?? { pickedHero, bannedHero, count: 0 };
        entry.count += 1;
        reactiveBanPairs.set(key, entry);
      }
    }

    ourBans.forEach((hero, idx) => {
      const cur = bansByUs.get(hero) ?? { hero, total: 0, p1: 0, p2: 0 };
      cur.total += 1;
      if (idx < 2) cur.p1 += 1;
      else cur.p2 += 1;
      bansByUs.set(hero, cur);
    });
  });

  const decided = wins + losses;
  const teamPrior = decided > 0 ? clamp(wins / decided, 0.15, 0.85) : 0.5;
  const priorK = 8;

  // Ally hero stats with Empirical Bayes shrinkage toward team prior
  const allyList: HeroPerf[] = summarizeHeroMap(rawAlly, teamPrior, priorK);

  const allyWrLookup = new Map<string, number>();
  const allyGamesLookup = new Map<string, number>();
  for (const h of allyList) {
    allyWrLookup.set(h.hero, h.bayesianWr);
    allyGamesLookup.set(h.hero, h.games);
  }

  const { uniqueHeroCount, effectiveHeroPool, poolEvennessPct } = computePoolDiversity(allyPickCounts, totalAllyPickSlots);

  // Game 1-7 Wilson CI + Early (G1-3) vs Late (G4-7) Z-Test + Weighted Fatigue Slope
  const byGameNum = new Map<number, GameNumStat>();
  let g13Wins = 0;
  let g13Decided = 0;
  let g47Wins = 0;
  let g47Decided = 0;
  let sumW = 0;
  let sumWx = 0;
  let sumWy = 0;
  let sumWxx = 0;
  let sumWxy = 0;

  for (let gNum = 1; gNum <= 7; gNum++) {
    const r = rawByGameNum.get(gNum);
    if (!r) continue;
    byGameNum.set(gNum, {
      ...r,
      ci: wilsonCi95(r.wins, r.decided),
    });
    if (gNum <= 3) {
      g13Wins += r.wins;
      g13Decided += r.decided;
    } else {
      g47Wins += r.wins;
      g47Decided += r.decided;
    }
    if (r.decided > 0) {
      const w = r.decided;
      const y = (r.wins / r.decided) * 100;
      sumW += w;
      sumWx += w * gNum;
      sumWy += w * y;
      sumWxx += w * gNum * gNum;
      sumWxy += w * gNum * y;
    }
  }
  const earlyVsLateTest = twoPropZTest(g13Wins, g13Decided, g47Wins, g47Decided);
  const slopeDenom = sumW * sumWxx - sumWx * sumWx;
  const fatigueSlopePctPerGame =
    byGameNum.size >= 3 && sumW >= 6 && Math.abs(slopeDenom) > 1e-9
      ? (sumW * sumWxy - sumWx * sumWy) / slopeDenom
      : null;

  // EWMA Momentum (oldest -> newest)
  const hasAllTimes = decidedTimeline.length > 0 && decidedTimeline.every((d) => d.sortTime !== null);
  const chronological = [...decidedTimeline].sort((a, b) => {
    if (hasAllTimes && a.sortTime !== null && b.sortTime !== null && a.sortTime !== b.sortTime) {
      return a.sortTime - b.sortTime;
    }
    // seriesGames is stored newest-first by default when timestamps aren't full dates
    return b.origIndex - a.origIndex;
  });

  const alpha = 0.15;
  let ewma = teamPrior;
  const fullEwma: EwmaPoint[] = chronological.map((item, idx) => {
    ewma = alpha * (item.didWin ? 1 : 0) + (1 - alpha) * ewma;
    return {
      idx: idx + 1,
      label: item.label,
      ewmaPct: ewma * 100,
      win: item.didWin,
    };
  });
  const ewmaSeries = fullEwma.slice(-30);
  const ewmaCurrentPct = ewmaSeries.length > 0 ? ewmaSeries[ewmaSeries.length - 1].ewmaPct : null;
  const ewmaDeltaPct =
    ewmaCurrentPct !== null && decided > 0 ? ewmaCurrentPct - (wins / decided) * 100 : null;

  // Bradley-Terry + Empirical Bayes Duos
  const minDuoGames = total >= 20 ? 3 : 2;
  const topDuos = computeDuosFromRaw(rawDuos, allyWrLookup, allyGamesLookup, total, teamPrior, minDuoGames);

  // Enemy Threats (Bayesian Delta vs Team Prior)
  const minEnemyGames = total >= 20 ? 3 : 2;
  const enemyWrLookup = new Map<string, number>();
  for (const e of rawEnemy.values()) {
    const eDecided = e.wins + e.losses;
    // e.wins = our wins when enemy picked this hero; enemyWinWr = 1 - ourWr
    const enemyWins = e.losses;
    const enemyBayWr = (enemyWins + priorK * (1 - teamPrior)) / (eDecided + priorK);
    enemyWrLookup.set(e.hero, enemyBayWr);
  }

  const enemyMatchups: EnemyThreatStat[] = Array.from(rawEnemy.values())
    .filter((e) => e.wins + e.losses >= minEnemyGames)
    .map((e) => {
      const eDecided = e.wins + e.losses;
      const posteriorOurWr = (e.wins + priorK * teamPrior) / (eDecided + priorK);
      const threatDeltaPct = (posteriorOurWr - teamPrior) * 100;
      const zScore = (e.wins - eDecided * teamPrior) / Math.sqrt(eDecided * teamPrior * (1 - teamPrior) + 1);
      return {
        hero: e.hero,
        games: e.games,
        ourWins: e.wins,
        ourLosses: e.losses,
        decided: eDecided,
        posteriorOurWr,
        threatDeltaPct,
        zScore,
        probThreatPct: clamp(normalCdf(-zScore) * 100, 0, 100),
      };
    });

  const toughestEnemies = enemyMatchups
    .filter((e) => e.threatDeltaPct < 0)
    .sort((a, b) => a.threatDeltaPct - b.threatDeltaPct || a.zScore - b.zScore || b.games - a.games);

  const favorableEnemies = enemyMatchups
    .filter((e) => e.threatDeltaPct > 0)
    .sort((a, b) => b.threatDeltaPct - a.threatDeltaPct || b.zScore - a.zScore || b.games - a.games);

  // Direct Same-Lane Counter Matchups (Bradley-Terry)
  const laneMatchups = computeLaneMatchupsFromRaw(
    rawLaneMatchups,
    allyWrLookup,
    enemyWrLookup,
    teamPrior,
    1 - teamPrior,
    priorK,
  );

  const laneStrengths = laneMatchups
    .filter((m) => m.counterLiftPct > 0.5)
    .sort((a, b) => b.counterLiftPct - a.counterLiftPct || b.zScore - a.zScore);

  const laneWeaknesses = laneMatchups
    .filter((m) => m.counterLiftPct < -0.5)
    .sort((a, b) => a.counterLiftPct - b.counterLiftPct || a.zScore - b.zScore);

  // Protective / Reactive Phase 2 Bans (Opponent bans B in Phase 2 after we pick A in Phase 1)
  const protectiveBans: ProtectiveBanStat[] = Array.from(reactiveBanPairs.values())
    .filter((p) => p.count >= 2)
    .map((p) => {
      const p1A = p1PickTotals.get(p.pickedHero) ?? p.count;
      const p2B = enemyP2BanTotals.get(p.bannedHero) ?? p.count;
      const banLift = total > 0 ? (p.count * total) / Math.max(1, p1A * p2B) : 1;
      return {
        pickedHero: p.pickedHero,
        bannedHero: p.bannedHero,
        coCount: p.count,
        banLift,
      };
    })
    .filter((p) => p.banLift >= 1.05)
    .sort((a, b) => b.coCount - a.coCount || b.banLift - a.banLift);

  // Opponent Head-to-Head with Wilson CI + Two-Prop Test vs Rest of Schedule
  let allH2hWins = 0;
  let allH2hDecided = 0;
  for (const val of h2h.values()) {
    allH2hWins += val.wins;
    allH2hDecided += val.wins + val.losses;
  }

  const opponentRows: OpponentRow[] = Array.from(h2h.values())
    .map((val) => {
      const oppDecided = val.wins + val.losses;
      return {
        opponent: val.opponent,
        games: val.games,
        seriesCount: val.series.size,
        wins: val.wins,
        losses: val.losses,
        ci: wilsonCi95(val.wins, oppDecided),
        vsTeamTest: twoPropZTest(val.wins, oppDecided, allH2hWins - val.wins, allH2hDecided - oppDecided),
        topEnemies: Array.from(val.enemyCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2),
      };
    })
    .sort((a, b) => b.games - a.games);

  // Exact Bo5 / Bo7 Series Win Probability under alternating Blue/Red sides
  const sideK = 6;
  const bayesianBlueWr = (blueWins + sideK * teamPrior) / (blueDecided + sideK);
  const bayesianRedWr = (redWins + sideK * teamPrior) / (redDecided + sideK);
  const seriesWinProb: SeriesWinProbSummary | null =
    decided >= 3
      ? (() => {
          const bo5StartBluePct = computeSeriesWinProb(bayesianBlueWr, bayesianRedWr, 5, true) * 100;
          const bo5StartRedPct = computeSeriesWinProb(bayesianBlueWr, bayesianRedWr, 5, false) * 100;
          const bo7StartBluePct = computeSeriesWinProb(bayesianBlueWr, bayesianRedWr, 7, true) * 100;
          const bo7StartRedPct = computeSeriesWinProb(bayesianBlueWr, bayesianRedWr, 7, false) * 100;
          return {
            bo5Pct: (bo5StartBluePct + bo5StartRedPct) / 2,
            bo7Pct: (bo7StartBluePct + bo7StartRedPct) / 2,
            bo5StartBluePct,
            bo5StartRedPct,
          };
        })()
      : null;

  // Draft Edge vs Execution (AI blueWinRate vs actual results)
  const draftEdge: DraftEdgeSummary | null =
    aiEvaluatedGames > 0
      ? {
          evaluatedGames: aiEvaluatedGames,
          actualWins: aiActualWins,
          expectedWins: aiExpectedWins,
          winsAboveExpected: aiActualWins - aiExpectedWins,
          avgDraftEdgePct: (aiExpectedWins / aiEvaluatedGames - 0.5) * 100,
        }
      : null;

  return {
    total,
    seriesCount: seriesSet.size,
    wins,
    losses,
    decided,
    teamPrior,
    overallCi: wilsonCi95(wins, decided),
    blueWins,
    blueDecided,
    blueCi: wilsonCi95(blueWins, blueDecided),
    redWins,
    redDecided,
    redCi: wilsonCi95(redWins, redDecided),
    sideTest: twoPropZTest(blueWins, blueDecided, redWins, redDecided),
    uniqueHeroCount,
    effectiveHeroPool,
    poolEvennessPct,
    byGameNum,
    earlyVsLateTest,
    fatigueSlopePctPerGame,
    ewmaSeries,
    ewmaCurrentPct,
    ewmaDeltaPct,
    seriesWinProb,
    draftEdge,
    allyList,
    phase1Top: [...allyList]
      .filter((h) => h.phase1Count > 0)
      .sort((a, b) => b.phase1Count - a.phase1Count || b.bayesianWr - a.bayesianWr),
    phase2Top: [...allyList]
      .filter((h) => h.phase2Count > 0)
      .sort((a, b) => b.phase2Count - a.phase2Count || b.bayesianWr - a.bayesianWr),
    bansAgainstUs: Array.from(bansAgainstUs.values()).sort((a, b) => b.total - a.total),
    bansByUs: Array.from(bansByUs.values()).sort((a, b) => b.total - a.total),
    protectiveBans,
    topDuos,
    toughestEnemies,
    favorableEnemies,
    laneStrengths,
    laneWeaknesses,
    opponentRows,
  };
}
