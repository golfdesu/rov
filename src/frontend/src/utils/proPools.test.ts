import { describe, expect, it } from "vitest";
import type { ProPoolsResponse } from "../api/proPools";
import {
  aggregateProPlayers,
  buildTeamLanePools,
  filterProTeamsByQuery,
  normalizeProSearchText,
  toDraftHeroPoolLanes,
} from "./proPools";

const FIXTURE: ProPoolsResponse = {
  season: 2026,
  source_updated_at: "2026-12-20",
  total_games: 15,
  tournaments: [
    { id: "rpl-2026-summer", league: "RPL", name: "RPL 2026 Summer", games: 10 },
    { id: "rpl-2026-winter", league: "RPL", name: "RPL 2026 Winter", games: 5 },
  ],
  teams: [
    { code: "BRU", name: "Buriram United Esports", league: "RPL" },
    { code: "BOOM", name: "BOOM Esports", league: "AOG" },
  ],
  team_tournaments: [
    {
      tournament_id: "rpl-2026-summer",
      league: "RPL",
      team: "BRU",
      games: 10,
      wins: 6,
      ban_slots_recorded: 39,
      ban_slots_expected: 40,
      opponent_bans: [{ hero: "Tamyn", bans: 4 }],
    },
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BRU",
      games: 5,
      wins: 4,
      ban_slots_recorded: 20,
      ban_slots_expected: 20,
      opponent_bans: [{ hero: "Tamyn", bans: 2 }],
    },
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BOOM",
      games: 5,
      wins: 3,
      ban_slots_recorded: 20,
      ban_slots_expected: 20,
      opponent_bans: [],
    },
  ],
  players: [
    { id: "nunu", name: "NuNu", flag: "th", primary_lane: "Mid", latest_team: "BRU", latest_league: "RPL", teams: ["BRU"] },
    { id: "deawwy", name: "Deawwy", flag: "th", primary_lane: "Roam", latest_team: "BRU", latest_league: "RPL", teams: ["BRU"] },
    { id: "summer", name: "Summer", flag: "th", primary_lane: "Roam", latest_team: "BRU", latest_league: "RPL", teams: ["BRU"] },
    { id: "ductiep", name: "DucTiep", flag: "vn", primary_lane: "DS_Lane", latest_team: "BOOM", latest_league: "AOG", teams: ["BRU", "BOOM"] },
  ],
  lane_pools: [
    {
      tournament_id: "rpl-2026-summer",
      league: "RPL",
      team: "BRU",
      lane: "Mid",
      games: 10,
      wins: 6,
      attribution: "verified",
      player_ids: ["nunu"],
      heroes: [
        { hero: "Iggy", games: 6, wins: 4 },
        { hero: "Florentino", games: 4, wins: 2 },
      ],
    },
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BRU",
      lane: "Mid",
      games: 5,
      wins: 4,
      attribution: "inferred",
      player_ids: ["nunu"],
      heroes: Array.from({ length: 12 }, (_, idx) => ({
        hero: idx === 0 ? "Iggy" : `MidHero${idx}`,
        games: 1,
        wins: 1,
      })),
    },
    {
      tournament_id: "rpl-2026-summer",
      league: "RPL",
      team: "BRU",
      lane: "Roam",
      games: 10,
      wins: 6,
      attribution: "shared_lane",
      player_ids: ["deawwy", "summer"],
      heroes: [{ hero: "Florentino", games: 8, wins: 5 }],
    },
    {
      tournament_id: "rpl-2026-winter",
      league: "RPL",
      team: "BOOM",
      lane: "DS_Lane",
      games: 5,
      wins: 3,
      attribution: "verified",
      player_ids: ["ductiep"],
      heroes: [{ hero: "Florentino", games: 5, wins: 3 }],
    },
  ],
};

describe("proPools pure aggregation", () => {
  it("keeps inferred solo games strictly separate from shared-lane games", () => {
    const players = aggregateProPlayers(FIXTURE, {
      league: "ALL",
      tournamentId: "ALL",
      team: "ALL",
      lane: "ALL",
      query: "",
      minGames: 0,
      sortBy: "games",
    });

    const nunu = players.find((p) => p.player.id === "nunu")!;
    expect(nunu.inferredGames).toBe(15);
    expect(nunu.inferredWins).toBe(10);
    expect(nunu.inferredWinRatePct).toBe(66.7);
    expect(nunu.sharedGames).toBe(0);
    expect(nunu.sharedWith).toEqual([]);

    const deawwy = players.find((p) => p.player.id === "deawwy")!;
    expect(deawwy.inferredGames).toBe(0);
    expect(deawwy.inferredWinRatePct).toBeNull();
    expect(deawwy.sharedGames).toBe(10);
    expect(deawwy.sharedWith).toEqual(["Summer"]);
    expect(deawwy.heroes[0]?.winRatePct).toBeNull();
  });

  it("sorts hero reverse-search results by matching hero appearances first", () => {
    const players = aggregateProPlayers(FIXTURE, {
      league: "ALL",
      tournamentId: "ALL",
      team: "ALL",
      lane: "ALL",
      query: "Florentino",
      minGames: 0,
      sortBy: "games",
    });
    // Deawwy/Summer have 8 games on Florentino vs NuNu's 4 games, so they surface first.
    expect(players[0]?.matchedHeroGames).toBe(8);
    expect(players[0]?.heroes[0]?.hero).toBe("Florentino");
    expect(players[0]?.heroes[0]?.matchedQuery).toBe(true);
    expect(players.at(-1)?.player.id).toBe("nunu");
    expect(players.at(-1)?.matchedHeroGames).toBe(4);
  });

  it("aggregates team opponent bans accurately per tournament and caps draft import at top 10 per lane", () => {
    const all2026 = buildTeamLanePools(FIXTURE, "BRU")!;
    expect(all2026.games).toBe(15);
    expect(all2026.wins).toBe(10);
    expect(all2026.banSlotsRecorded).toBe(59);
    expect(all2026.banSlotsExpected).toBe(60);
    expect(all2026.opponentBans[0]).toEqual({ hero: "Tamyn", bans: 6, banRatePct: 40 });

    const winterOnly = buildTeamLanePools(FIXTURE, "BRU", { tournamentId: "rpl-2026-winter" })!;
    expect(winterOnly.games).toBe(5);
    expect(winterOnly.opponentBans[0]).toEqual({ hero: "Tamyn", bans: 2, banRatePct: 40 });

    const preview = toDraftHeroPoolLanes(all2026, 10);
    expect(preview.lanes.Mid).toHaveLength(10);
    expect(preview.truncatedByLane.Mid).toBe(3); // 13 unique Mid heroes -> 3 truncated
  });

  it("matches Vietnamese diacritics and decomposed accents while preserving Thai marks", () => {
    expect(normalizeProSearchText("ĐứcTiệp")).toBe("ductiep");
    expect(normalizeProSearchText("DucTie\u0302\u0323p")).toBe("ductiep");
    expect(normalizeProSearchText("มอร์ตอส")).toBe("มอร์ตอส");

    for (const q of ["DucTiep", "ĐứcTiệp", "đứctiệp", "DucTie\u0302\u0323p", "duc tiep"]) {
      const hits = aggregateProPlayers(FIXTURE, {
        league: "ALL",
        tournamentId: "ALL",
        team: "ALL",
        lane: "ALL",
        query: "",
        playerQuery: q,
        minGames: 0,
        sortBy: "games",
      });
      expect(hits.map((h) => h.player.id)).toEqual(["ductiep"]);
    }
  });

  it("enforces strict hero-only Card 1 intersection when playerQuery is populated and filters teams by tournament lane_pools", () => {
    // Combined hero ("Florentino") + player ("DucTiep") returns DucTiep.
    const bothHit = aggregateProPlayers(FIXTURE, {
      league: "ALL",
      tournamentId: "ALL",
      team: "ALL",
      lane: "ALL",
      query: "Florentino",
      playerQuery: "DucTiep",
      minGames: 0,
      sortBy: "games",
    });
    expect(bothHit.map((h) => h.player.id)).toEqual(["ductiep"]);

    // When playerQuery is populated, Card 1's query must match a hero (typing a player name in Card 1 won't false-match).
    const noOverlap = aggregateProPlayers(FIXTURE, {
      league: "ALL",
      tournamentId: "ALL",
      team: "ALL",
      lane: "ALL",
      query: "DucTiep",
      playerQuery: "DucTiep",
      minGames: 0,
      sortBy: "games",
    });
    expect(noOverlap).toEqual([]);

    // Historical transfer: DucTiep's global `teams` lists ["BRU", "BOOM"], but in Winter lane_pools he only played on BOOM.
    const winterTeams = filterProTeamsByQuery(FIXTURE, {
      league: "ALL",
      tournamentId: "rpl-2026-winter",
      playerQuery: "ĐứcTiệp",
    });
    expect(winterTeams.map((tm) => tm.code)).toEqual(["BOOM"]);

    // In Summer lane_pools DucTiep did not play -> zero teams match.
    const summerTeams = filterProTeamsByQuery(FIXTURE, {
      league: "ALL",
      tournamentId: "rpl-2026-summer",
      playerQuery: "DucTiep",
    });
    expect(summerTeams).toEqual([]);
  });
});
