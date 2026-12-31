/** Compares a team's recent games with the period before them. */
import type { RecordedDraftGame, TournamentRef } from "../types/draft";
import { DAY_MS } from "./bangkokTime";
import { recordedGameTime } from "./scrimStats";
import type { PeriodDiffMode, PeriodSummaryMetrics, PeriodHeroDelta, PeriodDiffSummary } from "./scrimAdvancedTypes";
import { extractPerspectives } from "./scrimPerspectives";

export function resolveComparisonTournaments(
  tournamentAId: string,
  tournamentBId: string,
  tournaments: readonly TournamentRef[],
): { idA: string; idB: string } {
  const valid = (id: string) => Boolean(id) && tournaments.some((t) => t.id === id);
  const idA = valid(tournamentAId) ? tournamentAId : (tournaments[tournaments.length - 1]?.id ?? "");
  const idB = valid(tournamentBId) ? tournamentBId : (tournaments[0]?.id ?? "");
  return { idA, idB };
}

export function splitGamesForPeriodDiff(
  scopedGames: readonly RecordedDraftGame[],
  allTournamentGames: readonly RecordedDraftGame[],
  mode: PeriodDiffMode,
  tournamentAId: string,
  tournamentBId: string,
  tournaments: readonly TournamentRef[],
): {
  periodAGames: RecordedDraftGame[];
  periodBGames: RecordedDraftGame[];
  labelA: string;
  labelB: string;
} {
  if (mode === "tournaments" && tournaments.length >= 2) {
    const { idA, idB } = resolveComparisonTournaments(tournamentAId, tournamentBId, tournaments);
    const nameA = tournaments.find((t) => t.id === idA)?.name ?? "Tournament A";
    const nameB = tournaments.find((t) => t.id === idB)?.name ?? "Tournament B";
    return {
      periodAGames: allTournamentGames.filter((g) => (g.tournament?.id ?? "") === idA),
      periodBGames: allTournamentGames.filter((g) => (g.tournament?.id ?? "") === idB),
      labelA: nameA,
      labelB: nameB,
    };
  }

  const ordered = scopedGames
    .map((game, idx) => ({ game, idx, t: recordedGameTime(game) }))
    .sort((a, b) => {
      if (a.t !== null && b.t !== null && a.t !== b.t) return a.t - b.t;
      return b.idx - a.idx;
    })
    .map((x) => x.game);

  if (mode === "last7_vs_prev") {
    const dated = ordered.map((g) => ({ game: g, t: recordedGameTime(g) }));
    const maxTime = dated.reduce((mx, d) => (d.t !== null && d.t > mx ? d.t : mx), -Infinity);
    if (Number.isFinite(maxTime)) {
      const cutoff = maxTime - 7 * DAY_MS;
      const periodAGames = dated.filter((d) => d.t !== null && d.t < cutoff).map((d) => d.game);
      const periodBGames = dated.filter((d) => d.t !== null && d.t >= cutoff).map((d) => d.game);
      if (periodAGames.length > 0 && periodBGames.length > 0) {
        return {
          periodAGames,
          periodBGames,
          labelA: "ก่อน 7 วันล่าสุด",
          labelB: "7 วันล่าสุด",
        };
      }
    }
  }

  const mid = Math.floor(ordered.length / 2);
  return {
    periodAGames: ordered.slice(0, mid),
    periodBGames: ordered.slice(mid),
    labelA: "ช่วงแรก",
    labelB: "ช่วงหลัง",
  };
}

export function summarizePeriod(
  games: readonly RecordedDraftGame[],
  focusTeam: string,
  opponentFilter: string,
  label: string,
) {
  const perspectives = extractPerspectives(games, focusTeam, opponentFilter);
  const focusLower = focusTeam.trim().toLowerCase();
  const oppLower = opponentFilter === "ALL" ? null : opponentFilter.trim().toLowerCase();

  let wins = 0;
  let decided = 0;
  let blueWins = 0;
  let blueDecided = 0;
  let redWins = 0;
  let redDecided = 0;
  let gameCount = 0;

  const heroCounts = new Map<string, { picks: number; bans: number; wins: number; decided: number }>();

  for (const game of games) {
    const bName = game.blueTeamName?.trim().toLowerCase() ?? "";
    const rName = game.redTeamName?.trim().toLowerCase() ?? "";
    if (focusLower) {
      const isB = bName === focusLower;
      const isR = rName === focusLower;
      if (isB === isR) continue;
      if (oppLower && (isB ? rName : bName) !== oppLower) continue;
    }
    gameCount += 1;

    if (!focusLower) {
      for (const bh of new Set([...game.blueBans, ...game.redBans])) {
        const cur = heroCounts.get(bh) ?? { picks: 0, bans: 0, wins: 0, decided: 0 };
        cur.bans += 1;
        heroCounts.set(bh, cur);
      }
    } else {
      const isB = bName === focusLower;
      const theirBans = isB ? game.redBans : game.blueBans;
      const ourBans = isB ? game.blueBans : game.redBans;
      for (const bh of new Set([...theirBans, ...ourBans])) {
        const cur = heroCounts.get(bh) ?? { picks: 0, bans: 0, wins: 0, decided: 0 };
        cur.bans += 1;
        heroCounts.set(bh, cur);
      }
    }
  }

  for (const p of perspectives) {
    if (p.decided) {
      decided += 1;
      if (p.didWin) wins += 1;
      if (p.isBlue) {
        blueDecided += 1;
        if (p.didWin) blueWins += 1;
      } else {
        redDecided += 1;
        if (p.didWin) redWins += 1;
      }
    }
    for (const hero of p.ourPicks) {
      const cur = heroCounts.get(hero) ?? { picks: 0, bans: 0, wins: 0, decided: 0 };
      cur.picks += 1;
      if (p.decided) {
        cur.decided += 1;
        if (p.didWin) cur.wins += 1;
      }
      heroCounts.set(hero, cur);
    }
  }

  const metrics: PeriodSummaryMetrics = {
    label,
    games: gameCount,
    decided,
    wins,
    wrPct: decided > 0 ? (wins / decided) * 100 : null,
    blueWins,
    blueDecided,
    blueWrPct: blueDecided > 0 ? (blueWins / blueDecided) * 100 : null,
    redWins,
    redDecided,
    redWrPct: redDecided > 0 ? (redWins / redDecided) * 100 : null,
  };

  return { metrics, heroCounts, denom: Math.max(1, gameCount) };
}

export function computePeriodDiff(
  periodAGames: readonly RecordedDraftGame[],
  periodBGames: readonly RecordedDraftGame[],
  focusTeam: string,
  opponentFilter: string,
  labelA: string,
  labelB: string,
): PeriodDiffSummary {
  const sumA = summarizePeriod(periodAGames, focusTeam, opponentFilter, labelA);
  const sumB = summarizePeriod(periodBGames, focusTeam, opponentFilter, labelB);
  const allHeroes = new Set([...sumA.heroCounts.keys(), ...sumB.heroCounts.keys()]);
  const teamView = Boolean(focusTeam.trim());

  // Same tie-break as the byte-wise string ordering in server/rov-core/src/analytics/sample/period.rs, so ties list the same heroes.
  const compareCodePoints = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const deltas: PeriodHeroDelta[] = [];
  for (const hero of allHeroes) {
    const a = sumA.heroCounts.get(hero) ?? { picks: 0, bans: 0, wins: 0, decided: 0 };
    const b = sumB.heroCounts.get(hero) ?? { picks: 0, bans: 0, wins: 0, decided: 0 };
    if (a.picks + a.bans + b.picks + b.bans < 2) continue;

    const pickRateAPct = (a.picks / sumA.denom) * 100;
    const pickRateBPct = (b.picks / sumB.denom) * 100;
    const contestRateAPct = Math.min(100, ((a.picks + a.bans) / sumA.denom) * 100);
    const contestRateBPct = Math.min(100, ((b.picks + b.bans) / sumB.denom) * 100);
    const deltaPct = teamView ? pickRateBPct - pickRateAPct : contestRateBPct - contestRateAPct;
    const wrAPct = a.decided > 0 ? (a.wins / a.decided) * 100 : null;
    const wrBPct = b.decided > 0 ? (b.wins / b.decided) * 100 : null;

    deltas.push({
      hero,
      gamesA: a.picks,
      gamesB: b.picks,
      bansA: a.bans,
      bansB: b.bans,
      pickRateAPct,
      pickRateBPct,
      contestRateAPct,
      contestRateBPct,
      deltaPct,
      wrAPct,
      wrBPct,
      wrDeltaPct: wrAPct !== null && wrBPct !== null ? wrBPct - wrAPct : null,
    });
  }

  const risingHeroes = deltas
    .filter((d) => d.deltaPct >= 4)
    .sort((a, b) => b.deltaPct - a.deltaPct || b.gamesB - a.gamesB || compareCodePoints(a.hero, b.hero));

  const fallingHeroes = deltas
    .filter((d) => d.deltaPct <= -4)
    .sort((a, b) => a.deltaPct - b.deltaPct || b.gamesA - a.gamesA || compareCodePoints(a.hero, b.hero));

  return {
    periodA: sumA.metrics,
    periodB: sumB.metrics,
    wrShiftPct:
      sumA.metrics.wrPct !== null && sumB.metrics.wrPct !== null ? sumB.metrics.wrPct - sumA.metrics.wrPct : null,
    risingHeroes,
    fallingHeroes,
  };
}
