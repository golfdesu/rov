/** Scrim analytics over every team, without picking a focus team. */
import type { LaneKey, RecordedDraftGame } from "../types/draft";
import { getGameSeriesKey } from "./draft";
import type {
  HeroPerf,
  BanStat,
  TwoPropZTestResult,
  AllTeamsHeroPerf,
  AllTeamsTeamRow,
  AllTeamsGameNumStat,
  AllTeamsAnalyticsSummary,
} from "./scrimStatsTypes";
import {
  clamp,
  wilsonCi95,
  erfcApprox,
  normalCdf,
  type RawHeroAcc,
  emptyPickCounts,
  recordPick,
  summarizePicks,
  type RawDuoAcc,
  type RawLaneAcc,
  computePoolDiversity,
  summarizeHeroMap,
  computeDuosFromRaw,
  computeLaneMatchupsFromRaw,
} from "./scrimStatsMath";

export function computeAllTeamsAnalytics(games: readonly RecordedDraftGame[]): AllTeamsAnalyticsSummary {
  let blueWins = 0;
  let redWins = 0;
  let totalPickSlots = 0;

  const seriesSet = new Set<string>();
  const pickCounts = new Map<string, number>();
  const contestCounts = new Map<string, number>();
  const byGameNum = new Map<number, AllTeamsGameNumStat>();
  const rawHeroes = new Map<string, RawHeroAcc>();
  const rawBans = new Map<string, BanStat>();
  const rawDuos = new Map<string, RawDuoAcc>();
  const rawLaneMatchups = new Map<string, RawLaneAcc>();
  const rawTeams = new Map<
    string,
    {
      team: string;
      series: Set<string>;
      games: number;
      wins: number;
      losses: number;
      blueWins: number;
      blueDecided: number;
      redWins: number;
      redDecided: number;
    }
  >();

  for (const g of games) {
    const seriesKey = getGameSeriesKey(g);
    seriesSet.add(seriesKey);
    const decided = g.winner === "A" || g.winner === "B";
    const blueWon = decided && g.winner === g.blueSideTeam;
    if (decided) {
      if (blueWon) blueWins += 1;
      else redWins += 1;
    }

    const gn = byGameNum.get(g.gameNumber) ?? { total: 0, decided: 0, blueWins: 0, redWins: 0 };
    gn.total += 1;
    if (decided) {
      gn.decided += 1;
      if (blueWon) gn.blueWins += 1;
      else gn.redWins += 1;
    }
    byGameNum.set(g.gameNumber, gn);

    const recordSideTeam = (rawName: string | undefined, isBlueSide: boolean) => {
      const name = rawName?.trim();
      if (!name) return;
      const key = name.toLowerCase();
      const entry = rawTeams.get(key) ?? {
        team: name,
        series: new Set<string>(),
        games: 0,
        wins: 0,
        losses: 0,
        blueWins: 0,
        blueDecided: 0,
        redWins: 0,
        redDecided: 0,
      };
      entry.games += 1;
      entry.series.add(seriesKey);
      if (decided) {
        const won = isBlueSide ? blueWon : !blueWon;
        if (won) entry.wins += 1;
        else entry.losses += 1;
        if (isBlueSide) {
          entry.blueDecided += 1;
          if (won) entry.blueWins += 1;
        } else {
          entry.redDecided += 1;
          if (won) entry.redWins += 1;
        }
      }
      rawTeams.set(key, entry);
    };

    recordSideTeam(g.blueTeamName, true);
    recordSideTeam(g.redTeamName, false);

    const recordSideDraft = (picks: readonly string[], bans: readonly string[], isBlueSide: boolean) => {
      const sideWon = isBlueSide ? blueWon : !blueWon;
      picks.forEach((hero, idx) => {
        totalPickSlots += 1;
        pickCounts.set(hero, (pickCounts.get(hero) ?? 0) + 1);
        const cur: RawHeroAcc = rawHeroes.get(hero) ?? { hero, ...emptyPickCounts(), lanes: {} };
        recordPick(cur, idx, isBlueSide, decided, sideWon);
        const lane = g.pickLanes?.[hero];
        if (lane) recordPick(cur.lanes[lane] ??= emptyPickCounts(), idx, isBlueSide, decided, sideWon);
        rawHeroes.set(hero, cur);
      });

      for (let i = 0; i < picks.length; i++) {
        for (let j = i + 1; j < picks.length; j++) {
          const [a, b] = picks[i] < picks[j] ? [picks[i], picks[j]] : [picks[j], picks[i]];
          const key = `${a}::${b}`;
          const d = rawDuos.get(key) ?? { a, b, games: 0, wins: 0, losses: 0 };
          d.games += 1;
          if (decided) {
            if (sideWon) d.wins += 1;
            else d.losses += 1;
          }
          rawDuos.set(key, d);
        }
      }

      bans.forEach((hero, idx) => {
        const cur = rawBans.get(hero) ?? { hero, total: 0, p1: 0, p2: 0 };
        cur.total += 1;
        if (idx < 2) cur.p1 += 1;
        else cur.p2 += 1;
        rawBans.set(hero, cur);
      });
    };

    recordSideDraft(g.bluePicks, g.blueBans, true);
    recordSideDraft(g.redPicks, g.redBans, false);

    for (const hero of new Set([...g.bluePicks, ...g.redPicks, ...g.blueBans, ...g.redBans])) {
      contestCounts.set(hero, (contestCounts.get(hero) ?? 0) + 1);
    }

    if (g.pickLanes) {
      const recordMatchups = (ourPicks: readonly string[], theirPicks: readonly string[], ourWin: boolean) => {
        const enemyByLane = new Map<LaneKey, string[]>();
        for (const eh of theirPicks) {
          const lane = g.pickLanes?.[eh];
          if (!lane) continue;
          const arr = enemyByLane.get(lane) ?? [];
          arr.push(eh);
          enemyByLane.set(lane, arr);
        }
        for (const ah of ourPicks) {
          const lane = g.pickLanes?.[ah];
          if (!lane) continue;
          for (const eh of enemyByLane.get(lane) ?? []) {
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
              if (ourWin) m.wins += 1;
              else m.losses += 1;
            }
            rawLaneMatchups.set(key, m);
          }
        }
      };
      recordMatchups(g.bluePicks, g.redPicks, blueWon);
      recordMatchups(g.redPicks, g.bluePicks, !blueWon);
    }
  }

  const total = games.length;
  const decided = blueWins + redWins;
  const prior = 0.5;
  const priorK = 8;

  const baseHeroList = summarizeHeroMap(rawHeroes, prior, priorK);
  const heroListMap = new Map<string, HeroPerf>(baseHeroList.map((h) => [h.hero, h]));
  const allHeroNames = new Set([...heroListMap.keys(), ...rawBans.keys()]);
  const heroList: AllTeamsHeroPerf[] = Array.from(allHeroNames).map((hero) => {
    const perf = heroListMap.get(hero) ?? {
      ...summarizePicks(emptyPickCounts(), prior, priorK),
      hero,
      lanes: {},
      flexLaneCount: 0,
    };
    const ban = rawBans.get(hero);
    const contestCount = contestCounts.get(hero) ?? 0;
    return {
      ...perf,
      bans: ban?.total ?? 0,
      banP1: ban?.p1 ?? 0,
      banP2: ban?.p2 ?? 0,
      contestCount,
      contestPct: total > 0 ? (contestCount / total) * 100 : 0,
    };
  });

  const heroWrLookup = new Map<string, number>();
  const heroGamesLookup = new Map<string, number>();
  for (const h of heroList) {
    heroWrLookup.set(h.hero, h.bayesianWr);
    heroGamesLookup.set(h.hero, h.games);
  }

  const { uniqueHeroCount, effectiveHeroPool, poolEvennessPct } = computePoolDiversity(pickCounts, totalPickSlots);

  const teamRows: AllTeamsTeamRow[] = Array.from(rawTeams.values())
    .map((t) => {
      const tDecided = t.wins + t.losses;
      return {
        team: t.team,
        games: t.games,
        seriesCount: t.series.size,
        wins: t.wins,
        losses: t.losses,
        decided: tDecided,
        blueWins: t.blueWins,
        blueDecided: t.blueDecided,
        redWins: t.redWins,
        redDecided: t.redDecided,
        ci: wilsonCi95(t.wins, tDecided),
      };
    })
    .sort((a, b) => {
      const aw = a.decided > 0 ? a.wins / a.decided : -1;
      const bw = b.decided > 0 ? b.wins / b.decided : -1;
      return bw - aw || b.wins - a.wins || b.games - a.games || a.team.localeCompare(b.team);
    });

  const minDuoGames = total >= 20 ? 3 : 2;
  const topDuos = computeDuosFromRaw(rawDuos, heroWrLookup, heroGamesLookup, total * 2, prior, minDuoGames);
  const laneStrengths = computeLaneMatchupsFromRaw(rawLaneMatchups, heroWrLookup, heroWrLookup, prior, prior, priorK)
    .filter((m) => m.counterLiftPct > 0.5 && m.wins > m.losses)
    .sort((a, b) => b.counterLiftPct - a.counterLiftPct || b.zScore - a.zScore);

  const zScore = decided > 0 ? (blueWins - 0.5 * decided) / Math.sqrt(0.25 * decided) : 0;
  const pValue = decided > 0 ? Math.min(1, Math.max(0, erfcApprox(Math.abs(zScore) / Math.SQRT2))) : 1;
  const probBlueBetterPct = clamp(normalCdf(zScore) * 100, 0, 100);
  const sideTest: TwoPropZTestResult = {
    diffPct: decided > 0 ? ((blueWins - redWins) / decided) * 100 : 0,
    zScore,
    pValue,
    significant95: decided >= 10 && pValue < 0.05,
    probGroup1BetterPct: probBlueBetterPct,
    probDominantPct: Math.max(probBlueBetterPct, 100 - probBlueBetterPct),
  };

  return {
    total,
    seriesCount: seriesSet.size,
    decided,
    blueWins,
    redWins,
    blueCi: wilsonCi95(blueWins, decided),
    redCi: wilsonCi95(redWins, decided),
    sideTest,
    uniqueHeroCount,
    effectiveHeroPool,
    poolEvennessPct,
    byGameNum,
    teamRows,
    heroList,
    phase1Top: [...heroList]
      .filter((h) => h.phase1Count > 0)
      .sort((a, b) => b.phase1Count - a.phase1Count || b.bayesianWr - a.bayesianWr),
    phase2Top: [...heroList]
      .filter((h) => h.phase2Count > 0)
      .sort((a, b) => b.phase2Count - a.phase2Count || b.bayesianWr - a.bayesianWr),
    topBans: Array.from(rawBans.values()).sort((a, b) => b.total - a.total),
    topContested: [...heroList]
      .filter((h) => h.contestCount > 0)
      .sort((a, b) => b.contestCount - a.contestCount || b.games - a.games),
    topDuos,
    laneStrengths,
  };
}
