import { emptyPoolLanes, POOL_LANES, type HeroPoolLanes } from "../api/heroPools";
import type {
  ProPoolsLeague,
  ProPoolsPlayer,
  ProPoolsResponse,
  ProPoolsTeam,
} from "../api/proPools";
import type { LaneKey } from "../types/draft";
import { matchesHeroQuery } from "./heroNames";

export type ProPlayerSort = "games" | "winRate" | "depth";

export interface ProPlayerHeroRollup {
  hero: string;
  games: number;
  wins: number;
  inferredGames: number;
  inferredWins: number;
  sharedGames: number;
  winRatePct: number | null;
  matchedQuery: boolean;
}

export type ProPoolAttribution = "verified" | "inferred" | "shared_lane" | "unknown";

export interface ProPlayerStintSummary {
  tournamentId: string;
  tournamentName: string;
  league: ProPoolsResponse["tournaments"][number]["league"];
  team: string;
  lane: LaneKey;
  games: number;
  wins: number;
  attribution: ProPoolAttribution;
  sharedWith: string[];
}

export interface AggregatedProPlayer {
  player: ProPoolsPlayer;
  lanes: LaneKey[];
  teams: string[];
  /** Games where this player is the sole listed starter in the lane (never mixed with shared-lane games). */
  inferredGames: number;
  inferredWins: number;
  inferredWinRatePct: number | null;
  /** Games in lanes shared with another active player on the tournament roster. */
  sharedGames: number;
  sharedWins: number;
  totalObservedGames: number;
  sharedWith: string[];
  uniqueHeroes: number;
  matchedHeroGames: number;
  heroes: ProPlayerHeroRollup[];
  stints: ProPlayerStintSummary[];
}

export interface ProPlayerFilterOptions {
  league: ProPoolsLeague;
  tournamentId: string;
  team: string;
  lane: string;
  query: string;
  playerQuery?: string;
  minGames: number;
  sortBy: ProPlayerSort;
}

export interface TeamLanePoolSummary {
  lane: LaneKey;
  games: number;
  wins: number;
  winRatePct: number | null;
  attribution: ProPoolAttribution;
  players: ProPoolsPlayer[];
  heroes: { hero: string; games: number; wins: number; winRatePct: number | null }[];
}

export interface TeamOpponentBanSummary {
  hero: string;
  bans: number;
  banRatePct: number;
}

export interface AggregatedTeamPool {
  team: ProPoolsTeam;
  games: number;
  wins: number;
  winRatePct: number | null;
  banSlotsRecorded: number;
  banSlotsExpected: number;
  opponentBans: TeamOpponentBanSummary[];
  lanes: TeamLanePoolSummary[];
}

export interface DraftImportPreview {
  lanes: HeroPoolLanes;
  totalHeroes: number;
  truncatedByLane: Partial<Record<LaneKey, number>>;
}

function pct1(wins: number, games: number): number | null {
  if (games <= 0) return null;
  return Math.round((wins / games) * 1000) / 10;
}

/** Fold case and Latin/Vietnamese diacritics (including đ/Đ) without altering Thai combining marks. */
export function normalizeProSearchText(raw: string): string {
  return raw
    .trim()
    .replace(/[đĐ]/g, "d")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function matchesProPlayerQuery(
  player: Pick<ProPoolsPlayer, "id" | "name">,
  query: string,
): boolean {
  const normQ = normalizeProSearchText(query);
  if (!normQ) return true;
  const compactQ = normQ.replace(/\s+/g, "");
  const normName = normalizeProSearchText(player.name);
  const normId = normalizeProSearchText(player.id);
  return (
    normName.includes(normQ) ||
    normId.includes(normQ) ||
    (compactQ.length > 0 &&
      (normName.replace(/\s+/g, "").includes(compactQ) || normId.replace(/-/g, "").includes(compactQ)))
  );
}

export function filterProTeamsByQuery(
  data: ProPoolsResponse,
  opts: { league?: ProPoolsLeague; tournamentId?: string; playerQuery?: string } = {},
): ProPoolsTeam[] {
  const leagueFilter = opts.league ?? "ALL";
  const tournamentFilter = opts.tournamentId ?? "ALL";
  const validCodes = new Set<string>();
  for (const tt of data.team_tournaments) {
    if (leagueFilter !== "ALL" && tt.league !== leagueFilter) continue;
    if (tournamentFilter !== "ALL" && tt.tournament_id !== tournamentFilter) continue;
    validCodes.add(tt.team);
  }
  const baseTeams = data.teams.filter((tm) => validCodes.has(tm.code));
  const rawPQ = (opts.playerQuery ?? "").trim();
  const normPQ = normalizeProSearchText(rawPQ);
  if (!normPQ) return baseTeams;

  const playerById = new Map(data.players.map((p) => [p.id, p]));
  const matchingCodes = new Set<string>();
  for (const tm of baseTeams) {
    if (
      normalizeProSearchText(tm.code).includes(normPQ) ||
      normalizeProSearchText(tm.name).includes(normPQ)
    ) {
      matchingCodes.add(tm.code);
    }
  }
  for (const lp of data.lane_pools) {
    if (!validCodes.has(lp.team)) continue;
    if (leagueFilter !== "ALL" && lp.league !== leagueFilter) continue;
    if (tournamentFilter !== "ALL" && lp.tournament_id !== tournamentFilter) continue;
    if (matchingCodes.has(lp.team)) continue;
    for (const pid of lp.player_ids) {
      const player = playerById.get(pid);
      if (player && matchesProPlayerQuery(player, rawPQ)) {
        matchingCodes.add(lp.team);
        break;
      }
    }
  }
  return baseTeams.filter((tm) => matchingCodes.has(tm.code));
}

export function aggregateProPlayers(
  data: ProPoolsResponse,
  opts: ProPlayerFilterOptions,
): AggregatedProPlayer[] {
  const playerById = new Map(data.players.map((p) => [p.id, p]));
  const teamByCode = new Map(data.teams.map((t) => [t.code, t]));
  const tourById = new Map(data.tournaments.map((t) => [t.id, t]));

  const rawQ = opts.query.trim();
  const heroQ = rawQ.toLowerCase();
  const normQ = normalizeProSearchText(rawQ);
  const rawPQ = (opts.playerQuery ?? "").trim();
  const normPQ = normalizeProSearchText(rawPQ);

  interface Acc {
    player: ProPoolsPlayer;
    lanes: Set<LaneKey>;
    teams: Set<string>;
    inferredGames: number;
    inferredWins: number;
    sharedGames: number;
    sharedWins: number;
    sharedWith: Set<string>;
    heroes: Map<string, { games: number; wins: number; inferredGames: number; inferredWins: number; sharedGames: number }>;
    stints: ProPlayerStintSummary[];
  }

  const accByPlayer = new Map<string, Acc>();

  for (const lp of data.lane_pools) {
    if (opts.league !== "ALL" && lp.league !== opts.league) continue;
    if (opts.tournamentId !== "ALL" && lp.tournament_id !== opts.tournamentId) continue;
    if (opts.team !== "ALL" && lp.team !== opts.team) continue;
    if (opts.lane !== "ALL" && lp.lane !== opts.lane) continue;

    const isShared = lp.attribution !== "verified" && lp.attribution !== "inferred";
    const tourName = tourById.get(lp.tournament_id)?.name ?? lp.tournament_id;

    for (const pid of lp.player_ids) {
      const player = playerById.get(pid);
      if (!player) continue;
      let acc = accByPlayer.get(pid);
      if (!acc) {
        acc = {
          player,
          lanes: new Set(),
          teams: new Set(),
          inferredGames: 0,
          inferredWins: 0,
          sharedGames: 0,
          sharedWins: 0,
          sharedWith: new Set(),
          heroes: new Map(),
          stints: [],
        };
        accByPlayer.set(pid, acc);
      }

      const lane = lp.lane as LaneKey;
      acc.lanes.add(lane);
      acc.teams.add(lp.team);
      if (isShared) {
        acc.sharedGames += lp.games;
        acc.sharedWins += lp.wins;
      } else {
        acc.inferredGames += lp.games;
        acc.inferredWins += lp.wins;
      }

      const coPlayers = lp.player_ids
        .filter((otherId) => otherId !== pid)
        .map((otherId) => playerById.get(otherId)?.name ?? otherId);
      for (const co of coPlayers) acc.sharedWith.add(co);

      acc.stints.push({
        tournamentId: lp.tournament_id,
        tournamentName: tourName,
        league: lp.league,
        team: lp.team,
        lane,
        games: lp.games,
        wins: lp.wins,
        attribution: lp.attribution,
        sharedWith: coPlayers,
      });

      for (const h of lp.heroes) {
        const cur = acc.heroes.get(h.hero) ?? {
          games: 0,
          wins: 0,
          inferredGames: 0,
          inferredWins: 0,
          sharedGames: 0,
        };
        cur.games += h.games;
        cur.wins += h.wins;
        if (isShared) {
          cur.sharedGames += h.games;
        } else {
          cur.inferredGames += h.games;
          cur.inferredWins += h.wins;
        }
        acc.heroes.set(h.hero, cur);
      }
    }
  }

  const results: AggregatedProPlayer[] = [];
  for (const acc of accByPlayer.values()) {
    const totalObservedGames = acc.inferredGames + acc.sharedGames;
    if (totalObservedGames < opts.minGames) continue;

    if (normPQ) {
      const playerHit = matchesProPlayerQuery(acc.player, rawPQ);
      const teamHit = Array.from(acc.teams).some((code) => {
        const full = normalizeProSearchText(teamByCode.get(code)?.name ?? "");
        return normalizeProSearchText(code).includes(normPQ) || full.includes(normPQ);
      });
      if (!playerHit && !teamHit) continue;
    }

    const fallbackPlayerHit = !rawQ || matchesProPlayerQuery(acc.player, rawQ);
    const fallbackTeamHit =
      !rawQ ||
      Array.from(acc.teams).some((code) => {
        const full = normalizeProSearchText(teamByCode.get(code)?.name ?? "");
        return normalizeProSearchText(code).includes(normQ) || full.includes(normQ);
      });

    let matchedHeroGames = 0;
    const heroes: ProPlayerHeroRollup[] = Array.from(acc.heroes.entries()).map(([hero, st]) => {
      const matched = Boolean(heroQ) && matchesHeroQuery(hero, heroQ);
      if (matched) matchedHeroGames += st.games;
      // Only compute solo WR from inferred (unshared) games when present; otherwise null to avoid ambiguous WR.
      const wr = st.inferredGames > 0 && st.sharedGames === 0 ? pct1(st.inferredWins, st.inferredGames) : null;
      return {
        hero,
        games: st.games,
        wins: st.wins,
        inferredGames: st.inferredGames,
        inferredWins: st.inferredWins,
        sharedGames: st.sharedGames,
        winRatePct: wr,
        matchedQuery: matched,
      };
    });

    // When the dedicated player search box is active, Card 1's query filters strictly by hero to avoid overlap.
    if (rawQ) {
      if (normPQ) {
        if (matchedHeroGames === 0) continue;
      } else if (!fallbackPlayerHit && !fallbackTeamHit && matchedHeroGames === 0) {
        continue;
      }
    }

    heroes.sort((a, b) => {
      if (a.matchedQuery !== b.matchedQuery) return a.matchedQuery ? -1 : 1;
      return b.games - a.games || b.wins - a.wins || a.hero.localeCompare(b.hero);
    });

    const lanes = POOL_LANES.filter((l) => acc.lanes.has(l));
    results.push({
      player: acc.player,
      lanes,
      teams: Array.from(acc.teams),
      inferredGames: acc.inferredGames,
      inferredWins: acc.inferredWins,
      inferredWinRatePct: pct1(acc.inferredWins, acc.inferredGames),
      sharedGames: acc.sharedGames,
      sharedWins: acc.sharedWins,
      totalObservedGames,
      sharedWith: Array.from(acc.sharedWith).sort((a, b) => a.localeCompare(b)),
      uniqueHeroes: heroes.length,
      matchedHeroGames,
      heroes,
      stints: acc.stints,
    });
  }

  const isHeroReverseSearch = Boolean(rawQ) && results.some((r) => r.matchedHeroGames > 0);
  results.sort((a, b) => {
    if (isHeroReverseSearch && a.matchedHeroGames !== b.matchedHeroGames) {
      return b.matchedHeroGames - a.matchedHeroGames;
    }
    if (opts.sortBy === "winRate") {
      const wa = a.inferredGames >= 5 && a.inferredWinRatePct !== null ? a.inferredWinRatePct : -1;
      const wb = b.inferredGames >= 5 && b.inferredWinRatePct !== null ? b.inferredWinRatePct : -1;
      if (wb !== wa) return wb - wa;
    } else if (opts.sortBy === "depth") {
      if (b.uniqueHeroes !== a.uniqueHeroes) return b.uniqueHeroes - a.uniqueHeroes;
    }
    return (
      b.totalObservedGames - a.totalObservedGames ||
      b.inferredGames - a.inferredGames ||
      a.player.name.localeCompare(b.player.name)
    );
  });

  return results;
}

export function buildTeamLanePools(
  data: ProPoolsResponse,
  teamCode: string,
  opts: { league?: ProPoolsLeague; tournamentId?: string } = {},
): AggregatedTeamPool | null {
  const team = data.teams.find((t) => t.code === teamCode);
  if (!team) return null;

  const leagueFilter = opts.league ?? "ALL";
  const tournamentFilter = opts.tournamentId ?? "ALL";
  const playerById = new Map(data.players.map((p) => [p.id, p]));

  let games = 0;
  let wins = 0;
  let banSlotsRecorded = 0;
  let banSlotsExpected = 0;
  const oppBansMap = new Map<string, number>();

  for (const tt of data.team_tournaments) {
    if (tt.team !== teamCode) continue;
    if (leagueFilter !== "ALL" && tt.league !== leagueFilter) continue;
    if (tournamentFilter !== "ALL" && tt.tournament_id !== tournamentFilter) continue;
    games += tt.games;
    wins += tt.wins;
    banSlotsRecorded += tt.ban_slots_recorded;
    banSlotsExpected += tt.ban_slots_expected;
    for (const b of tt.opponent_bans) {
      oppBansMap.set(b.hero, (oppBansMap.get(b.hero) ?? 0) + b.bans);
    }
  }

  const laneAccs = new Map<
    LaneKey,
    {
      games: number;
      wins: number;
      playerGames: Map<string, number>;
      hasShared: boolean;
      allVerified: boolean;
      heroes: Map<string, { games: number; wins: number }>;
    }
  >();
  for (const lane of POOL_LANES) {
    laneAccs.set(lane, { games: 0, wins: 0, playerGames: new Map(), hasShared: false, allVerified: true, heroes: new Map() });
  }

  for (const lp of data.lane_pools) {
    if (lp.team !== teamCode) continue;
    if (leagueFilter !== "ALL" && lp.league !== leagueFilter) continue;
    if (tournamentFilter !== "ALL" && lp.tournament_id !== tournamentFilter) continue;
    const lane = lp.lane as LaneKey;
    const acc = laneAccs.get(lane);
    if (!acc) continue;
    acc.games += lp.games;
    acc.wins += lp.wins;
    if (lp.attribution === "shared_lane") acc.hasShared = true;
    if (lp.attribution !== "verified") acc.allVerified = false;
    for (const pid of lp.player_ids) {
      acc.playerGames.set(pid, (acc.playerGames.get(pid) ?? 0) + lp.games);
    }
    for (const h of lp.heroes) {
      const cur = acc.heroes.get(h.hero) ?? { games: 0, wins: 0 };
      cur.games += h.games;
      cur.wins += h.wins;
      acc.heroes.set(h.hero, cur);
    }
  }

  const lanes: TeamLanePoolSummary[] = POOL_LANES.map((lane) => {
    const acc = laneAccs.get(lane)!;
    const players = Array.from(acc.playerGames.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id]) => playerById.get(id))
      .filter((p): p is ProPoolsPlayer => Boolean(p));
    const attribution: TeamLanePoolSummary["attribution"] =
      players.length === 0
        ? "unknown"
        : acc.hasShared
          ? "shared_lane"
          : acc.allVerified
            ? "verified"
            : players.length > 1
              ? "shared_lane"
              : "inferred";
    const heroes = Array.from(acc.heroes.entries())
      .map(([hero, st]) => ({
        hero,
        games: st.games,
        wins: st.wins,
        winRatePct: pct1(st.wins, st.games),
      }))
      .sort((a, b) => b.games - a.games || b.wins - a.wins || a.hero.localeCompare(b.hero));
    return {
      lane,
      games: acc.games,
      wins: acc.wins,
      winRatePct: pct1(acc.wins, acc.games),
      attribution,
      players,
      heroes,
    };
  });

  const opponentBans: TeamOpponentBanSummary[] = Array.from(oppBansMap.entries())
    .map(([hero, bans]) => ({
      hero,
      bans,
      banRatePct: games > 0 ? Math.round((bans / games) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.bans - a.bans || a.hero.localeCompare(b.hero));

  return {
    team,
    games,
    wins,
    winRatePct: pct1(wins, games),
    banSlotsRecorded,
    banSlotsExpected,
    opponentBans,
    lanes,
  };
}

export function toDraftHeroPoolLanes(
  teamPool: AggregatedTeamPool,
  maxPerLane = 10,
): DraftImportPreview {
  const lanes = emptyPoolLanes();
  const truncatedByLane: Partial<Record<LaneKey, number>> = {};
  let totalHeroes = 0;

  for (const laneSummary of teamPool.lanes) {
    const picked = laneSummary.heroes.slice(0, maxPerLane).map((h) => h.hero);
    lanes[laneSummary.lane] = picked;
    totalHeroes += picked.length;
    if (laneSummary.heroes.length > maxPerLane) {
      truncatedByLane[laneSummary.lane] = laneSummary.heroes.length - maxPerLane;
    }
  }

  return { lanes, totalHeroes, truncatedByLane };
}
