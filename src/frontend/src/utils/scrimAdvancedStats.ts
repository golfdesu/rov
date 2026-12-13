import type { Hero, LaneKey, RecordedDraftGame } from "../types/draft";
import type {
  SqueezeRiskLevel,
  LaneTopHero,
  PositionalPoolStat,
  BlindCounterClass,
  HeroBlindCounterStat,
  DraftPickSlotKey,
  DraftSlotStat,
  FlexLaneBreakdown,
  FlexHeroStat,
  TrioStat,
  CompArchetypeKey,
  CompArchetypeStat,
  CompArchetypeMatchup,
  OpeningPairStat,
  ScrimAdvancedStats,
} from "./scrimAdvancedTypes";
import {
  CANONICAL_LANES,
  clamp,
  resolveHeroLane,
  extractPerspectives,
  classifyCompArchetype,
  slotForPick,
} from "./scrimPerspectives";
export { COMP_ARCHETYPE_LABELS, buildScoutingReportMarkdown } from "./scrimScoutingReport";
export { splitGamesForPeriodDiff, computePeriodDiff } from "./scrimPeriodDiff";
export { classifyCompArchetype } from "./scrimPerspectives";
export type {
  SqueezeRiskLevel,
  LaneTopHero,
  PositionalPoolStat,
  BlindCounterClass,
  HeroBlindCounterStat,
  DraftPickSlotKey,
  DraftSlotStat,
  FlexLaneBreakdown,
  FlexHeroStat,
  FlexSummary,
  TrioStat,
  TrioSynergySummary,
  CompArchetypeKey,
  CompArchetypeStat,
  CompArchetypeMatchup,
  OpeningPairStat,
  CompArchetypeSummary,
  ScrimAdvancedStats,
  PeriodDiffMode,
  PeriodSummaryMetrics,
  PeriodHeroDelta,
  PeriodDiffSummary,
} from "./scrimAdvancedTypes";

export function computeScrimAdvancedStats(
  games: readonly RecordedDraftGame[],
  heroMap: Map<string, Hero>,
  focusTeam: string,
  opponentFilter: string,
): ScrimAdvancedStats {
  const perspectives = extractPerspectives(games, focusTeam, opponentFilter);
  const totalPerspectives = perspectives.length;

  let totalWins = 0;
  let totalDecided = 0;
  for (const p of perspectives) {
    if (p.decided) {
      totalDecided += 1;
      if (p.didWin) totalWins += 1;
    }
  }
  const teamPrior = totalDecided > 0 ? clamp(totalWins / totalDecided, 0.15, 0.85) : 0.5;

  // 1. Positional Pool Depth + Lane counts per hero (for Flex)
  const laneHeroMap = new Map<LaneKey, Map<string, LaneTopHero>>();
  for (const lane of CANONICAL_LANES) {
    laneHeroMap.set(lane, new Map());
  }
  const heroLaneBreakdown = new Map<
    string,
    {
      games: number;
      wins: number;
      losses: number;
      lanes: Partial<Record<LaneKey, { games: number; wins: number; losses: number }>>;
    }
  >();

  // 2. Blind vs Counter & Draft Slots
  const heroBlindMap = new Map<
    string,
    {
      hero: string;
      games: number;
      wins: number;
      losses: number;
      p1Games: number;
      p1Wins: number;
      p1Decided: number;
      p2Games: number;
      p2Wins: number;
      p2Decided: number;
    }
  >();

  const slotDefs: readonly { slot: DraftPickSlotKey; side: "blue" | "red"; phase: 1 | 2 }[] = [
    { slot: "B1", side: "blue", phase: 1 },
    { slot: "R1-2", side: "red", phase: 1 },
    { slot: "B2-3", side: "blue", phase: 1 },
    { slot: "R3", side: "red", phase: 1 },
    { slot: "R4", side: "red", phase: 2 },
    { slot: "B4-5", side: "blue", phase: 2 },
    { slot: "R5", side: "red", phase: 2 },
  ];
  const slotAccMap = new Map<
    DraftPickSlotKey,
    {
      games: number;
      wins: number;
      losses: number;
      heroes: Map<string, { hero: string; count: number; wins: number; decided: number }>;
    }
  >();
  for (const def of slotDefs) {
    slotAccMap.set(def.slot, { games: 0, wins: 0, losses: 0, heroes: new Map() });
  }

  // 4. Trio Synergy (Core Axis JGL+MID+SUP & All Trios)
  const rawCoreTrios = new Map<string, { heroes: [string, string, string]; games: number; wins: number; losses: number }>();
  const rawAllTrios = new Map<string, { heroes: [string, string, string]; games: number; wins: number; losses: number }>();

  // 5. Comp Archetype & Opening Predictability
  const compCountMap = new Map<CompArchetypeKey, { games: number; wins: number; losses: number }>();
  const compMatchupMap = new Map<
    string,
    { ourArchetype: CompArchetypeKey; enemyArchetype: CompArchetypeKey; games: number; wins: number; losses: number }
  >();
  const openingPairMap = new Map<string, { a: string; b: string; games: number; wins: number; losses: number }>();
  const p1OpeningHeroCounts = new Map<string, number>();
  let totalP1HeroSlots = 0;

  for (const p of perspectives) {
    const resolvedByLane = new Map<LaneKey, string>();

    const seenSlotsInGame = new Set<DraftPickSlotKey>();
    p.ourPicks.forEach((hero, idx) => {
      // Blind vs Counter tracking
      const bc = heroBlindMap.get(hero) ?? {
        hero,
        games: 0,
        wins: 0,
        losses: 0,
        p1Games: 0,
        p1Wins: 0,
        p1Decided: 0,
        p2Games: 0,
        p2Wins: 0,
        p2Decided: 0,
      };
      bc.games += 1;
      if (p.decided) {
        if (p.didWin) bc.wins += 1;
        else bc.losses += 1;
      }
      if (idx < 3) {
        bc.p1Games += 1;
        if (p.decided) {
          bc.p1Decided += 1;
          if (p.didWin) bc.p1Wins += 1;
        }
        p1OpeningHeroCounts.set(hero, (p1OpeningHeroCounts.get(hero) ?? 0) + 1);
        totalP1HeroSlots += 1;
      } else {
        bc.p2Games += 1;
        if (p.decided) {
          bc.p2Decided += 1;
          if (p.didWin) bc.p2Wins += 1;
        }
      }
      heroBlindMap.set(hero, bc);

      // Draft Slot tracking
      const slot = slotForPick(p.isBlue, idx);
      const slotAcc = slotAccMap.get(slot);
      if (slotAcc) {
        if (!seenSlotsInGame.has(slot)) {
          seenSlotsInGame.add(slot);
          slotAcc.games += 1;
          if (p.decided) {
            if (p.didWin) slotAcc.wins += 1;
            else slotAcc.losses += 1;
          }
        }
        const sh = slotAcc.heroes.get(hero) ?? { hero, count: 0, wins: 0, decided: 0 };
        sh.count += 1;
        if (p.decided) {
          sh.decided += 1;
          if (p.didWin) sh.wins += 1;
        }
        slotAcc.heroes.set(hero, sh);
      }

      // Positional lane tracking
      const lane = resolveHeroLane(hero, p.game.pickLanes, heroMap);
      if (lane) {
        if (!resolvedByLane.has(lane)) resolvedByLane.set(lane, hero);
        const lMap = laneHeroMap.get(lane)!;
        const lEntry = lMap.get(hero) ?? { hero, games: 0, wins: 0, losses: 0, decided: 0 };
        lEntry.games += 1;
        if (p.decided) {
          lEntry.decided += 1;
          if (p.didWin) lEntry.wins += 1;
          else lEntry.losses += 1;
        }
        lMap.set(hero, lEntry);

        const hb = heroLaneBreakdown.get(hero) ?? { games: 0, wins: 0, losses: 0, lanes: {} };
        hb.games += 1;
        if (p.decided) {
          if (p.didWin) hb.wins += 1;
          else hb.losses += 1;
        }
        const hl = hb.lanes[lane] ?? { games: 0, wins: 0, losses: 0 };
        hl.games += 1;
        if (p.decided) {
          if (p.didWin) hl.wins += 1;
          else hl.losses += 1;
        }
        hb.lanes[lane] = hl;
        heroLaneBreakdown.set(hero, hb);
      }
    });

    // Core Axis Trio: Jungle + Mid + Roam
    const jglHero = resolvedByLane.get("Jungle");
    const midHero = resolvedByLane.get("Mid");
    const supHero = resolvedByLane.get("Roam");
    if (jglHero && midHero && supHero) {
      const sorted = [jglHero, midHero, supHero].sort() as [string, string, string];
      const key = sorted.join("::");
      const entry = rawCoreTrios.get(key) ?? { heroes: sorted, games: 0, wins: 0, losses: 0 };
      entry.games += 1;
      if (p.decided) {
        if (p.didWin) entry.wins += 1;
        else entry.losses += 1;
      }
      rawCoreTrios.set(key, entry);
    }

    // All 3-Hero Combos C(5,3)
    const uniquePicks = Array.from(new Set(p.ourPicks));
    if (uniquePicks.length >= 3) {
      for (let i = 0; i < uniquePicks.length; i++) {
        for (let j = i + 1; j < uniquePicks.length; j++) {
          for (let k = j + 1; k < uniquePicks.length; k++) {
            const sorted = [uniquePicks[i], uniquePicks[j], uniquePicks[k]].sort() as [string, string, string];
            const key = sorted.join("::");
            const entry = rawAllTrios.get(key) ?? { heroes: sorted, games: 0, wins: 0, losses: 0 };
            entry.games += 1;
            if (p.decided) {
              if (p.didWin) entry.wins += 1;
              else entry.losses += 1;
            }
            rawAllTrios.set(key, entry);
          }
        }
      }
    }

    // Comp Archetypes
    if (p.ourPicks.length >= 5) {
      const ourArch = classifyCompArchetype(p.ourPicks, heroMap);
      const cEntry = compCountMap.get(ourArch) ?? { games: 0, wins: 0, losses: 0 };
      cEntry.games += 1;
      if (p.decided) {
        if (p.didWin) cEntry.wins += 1;
        else cEntry.losses += 1;
      }
      compCountMap.set(ourArch, cEntry);

      if (p.theirPicks.length >= 5) {
        const enemyArch = classifyCompArchetype(p.theirPicks, heroMap);
        const mKey = `${ourArch}::${enemyArch}`;
        const mEntry = compMatchupMap.get(mKey) ?? {
          ourArchetype: ourArch,
          enemyArchetype: enemyArch,
          games: 0,
          wins: 0,
          losses: 0,
        };
        mEntry.games += 1;
        if (p.decided) {
          if (p.didWin) mEntry.wins += 1;
          else mEntry.losses += 1;
        }
        compMatchupMap.set(mKey, mEntry);
      }
    }

    // Opening Pair (First 2 picks of side: B1+B2 or R1+R2)
    if (p.ourPicks.length >= 2) {
      const [a, b] = p.ourPicks[0] < p.ourPicks[1] ? [p.ourPicks[0], p.ourPicks[1]] : [p.ourPicks[1], p.ourPicks[0]];
      const key = `${a}::${b}`;
      const op = openingPairMap.get(key) ?? { a, b, games: 0, wins: 0, losses: 0 };
      op.games += 1;
      if (p.decided) {
        if (p.didWin) op.wins += 1;
        else op.losses += 1;
      }
      openingPairMap.set(key, op);
    }
  }

  // Finalize 1. Positional Pools
  const positionalPools: PositionalPoolStat[] = CANONICAL_LANES.map((lane) => {
    const heroEntries = Array.from(laneHeroMap.get(lane)!.values()).sort(
      (a, b) => b.games - a.games || b.wins - a.wins || a.hero.localeCompare(b.hero),
    );
    const totalPicks = heroEntries.reduce((sum, h) => sum + h.games, 0);
    const uniqueHeroes = heroEntries.length;
    let hEntropy = 0;
    if (totalPicks > 0) {
      for (const h of heroEntries) {
        const prob = h.games / totalPicks;
        if (prob > 0) hEntropy -= prob * Math.log(prob);
      }
    }
    const effectivePool = uniqueHeroes > 0 ? Math.exp(hEntropy) : 0;
    const evennessPct = uniqueHeroes > 0 ? clamp((effectivePool / uniqueHeroes) * 100, 0, 100) : 0;
    const topHeroSharePct = totalPicks > 0 && heroEntries[0] ? (heroEntries[0].games / totalPicks) * 100 : 0;

    let squeezeRisk: SqueezeRiskLevel = "insufficient";
    if (totalPicks >= 4) {
      if (effectivePool < 3.2 || (totalPicks >= 6 && topHeroSharePct >= 45)) {
        squeezeRisk = "high";
      } else if (effectivePool < 5.0 || topHeroSharePct >= 32) {
        squeezeRisk = "medium";
      } else {
        squeezeRisk = "low";
      }
    }

    return {
      lane,
      totalPicks,
      uniqueHeroes,
      effectivePool,
      evennessPct,
      topHeroSharePct,
      squeezeRisk,
      topHeroes: heroEntries,
    };
  });

  // Finalize 2. Blind vs Counter & Slots
  const blindCounterHeroes: HeroBlindCounterStat[] = Array.from(heroBlindMap.values())
    .filter((h) => h.games >= 2)
    .map((h) => {
      const decided = h.wins + h.losses;
      const p1WrPct = h.p1Decided > 0 ? (h.p1Wins / h.p1Decided) * 100 : null;
      const p2WrPct = h.p2Decided > 0 ? (h.p2Wins / h.p2Decided) * 100 : null;
      const wrDiffP2MinusP1Pct = p1WrPct !== null && p2WrPct !== null ? p2WrPct - p1WrPct : null;

      let classification: BlindCounterClass = "balanced";
      if (
        p2WrPct !== null &&
        h.p2Decided >= 2 &&
        p2WrPct >= 55 &&
        (p1WrPct === null || p2WrPct - p1WrPct >= 12)
      ) {
        classification = "counter_specialist";
      } else if (
        p1WrPct !== null &&
        h.p1Decided >= 2 &&
        p1WrPct >= 55 &&
        (p2WrPct === null || p1WrPct - p2WrPct >= -8)
      ) {
        classification = "blind_safe";
      } else if (p1WrPct !== null && h.p1Decided >= 2 && p1WrPct < 45) {
        classification = "blind_risk";
      }

      return {
        hero: h.hero,
        games: h.games,
        wins: h.wins,
        losses: h.losses,
        decided,
        p1Games: h.p1Games,
        p1Wins: h.p1Wins,
        p1Decided: h.p1Decided,
        p1WrPct,
        p2Games: h.p2Games,
        p2Wins: h.p2Wins,
        p2Decided: h.p2Decided,
        p2WrPct,
        wrDiffP2MinusP1Pct,
        classification,
      };
    })
    .sort((a, b) => b.games - a.games || b.wins - a.wins);

  const draftSlots: DraftSlotStat[] = slotDefs.map((def) => {
    const acc = slotAccMap.get(def.slot)!;
    const decided = acc.wins + acc.losses;
    const topHeroes = Array.from(acc.heroes.values())
      .sort((a, b) => b.count - a.count || b.wins - a.wins || a.hero.localeCompare(b.hero));
    return {
      slot: def.slot,
      side: def.side,
      phase: def.phase,
      games: acc.games,
      wins: acc.wins,
      losses: acc.losses,
      decided,
      wrPct: decided > 0 ? (acc.wins / decided) * 100 : null,
      topHeroes,
    };
  });

  // Finalize 3. Flex Effectiveness
  const flexHeroes: FlexHeroStat[] = [];
  const flexHeroSet = new Set<string>();
  for (const [hero, hb] of heroLaneBreakdown.entries()) {
    const laneList: FlexLaneBreakdown[] = Object.entries(hb.lanes)
      .map(([lane, c]) => {
        const lDecided = c.wins + c.losses;
        return {
          lane: lane as LaneKey,
          games: c.games,
          wins: c.wins,
          losses: c.losses,
          decided: lDecided,
          wrPct: lDecided > 0 ? (c.wins / lDecided) * 100 : null,
        };
      })
      .sort((a, b) => b.games - a.games || b.wins - a.wins);

    const significantLanes = laneList.filter((l) => l.games >= 2 || (hb.games >= 3 && l.games / hb.games >= 0.15));
    if (significantLanes.length >= 2) {
      flexHeroSet.add(hero);
      const decided = hb.wins + hb.losses;
      flexHeroes.push({
        hero,
        games: hb.games,
        wins: hb.wins,
        losses: hb.losses,
        decided,
        wrPct: decided > 0 ? (hb.wins / decided) * 100 : null,
        laneBreakdown: laneList,
      });
    }
  }
  flexHeroes.sort((a, b) => b.games - a.games || (b.wrPct ?? -1) - (a.wrPct ?? -1));

  let withFlexGames = 0;
  let withFlexWins = 0;
  let withFlexDecided = 0;
  let withoutFlexGames = 0;
  let withoutFlexWins = 0;
  let withoutFlexDecided = 0;
  for (const p of perspectives) {
    const hasFlex = p.ourPicks.some((h) => flexHeroSet.has(h));
    if (hasFlex) {
      withFlexGames += 1;
      if (p.decided) {
        withFlexDecided += 1;
        if (p.didWin) withFlexWins += 1;
      }
    } else {
      withoutFlexGames += 1;
      if (p.decided) {
        withoutFlexDecided += 1;
        if (p.didWin) withoutFlexWins += 1;
      }
    }
  }

  // Finalize 4. Trio Synergy
  const summarizeTrios = (
    raw: ReadonlyMap<string, { heroes: [string, string, string]; games: number; wins: number; losses: number }>,
    minGames: number,
  ): TrioStat[] =>
    Array.from(raw.values())
      .filter((t) => t.games >= minGames && t.wins + t.losses > 0)
      .map((t) => {
        const decided = t.wins + t.losses;
        const bayesianWr = (t.wins + 6 * teamPrior) / (decided + 6);
        return {
          ...t,
          decided,
          bayesianWr,
          deltaVsTeamPct: (bayesianWr - teamPrior) * 100,
        };
      })
      .sort((a, b) => b.bayesianWr - a.bayesianWr || b.games - a.games);

  const coreAxisTrios = summarizeTrios(rawCoreTrios, 2).slice(0, 24);
  const minAllTrioGames = totalPerspectives >= 45 ? 3 : 2;
  let allTrios = summarizeTrios(rawAllTrios, minAllTrioGames);
  if (allTrios.length < 4 && minAllTrioGames > 2) {
    allTrios = summarizeTrios(rawAllTrios, 2);
  }
  allTrios = allTrios.slice(0, 24);

  // Finalize 5. Comp Archetype & Predictability
  const totalCompGames = Array.from(compCountMap.values()).reduce((s, v) => s + v.games, 0);
  const archetypeStats: CompArchetypeStat[] = Array.from(compCountMap.entries())
    .map(([key, c]) => {
      const decided = c.wins + c.losses;
      return {
        key,
        games: c.games,
        wins: c.wins,
        losses: c.losses,
        decided,
        sharePct: totalCompGames > 0 ? (c.games / totalCompGames) * 100 : 0,
        wrPct: decided > 0 ? (c.wins / decided) * 100 : null,
      };
    })
    .sort((a, b) => b.games - a.games || (b.wrPct ?? -1) - (a.wrPct ?? -1));

  const archetypeMatchups: CompArchetypeMatchup[] = Array.from(compMatchupMap.values())
    .filter((m) => m.wins + m.losses >= 2)
    .map((m) => {
      const decided = m.wins + m.losses;
      return {
        ...m,
        decided,
        wrPct: decided > 0 ? (m.wins / decided) * 100 : null,
      };
    })
    .sort((a, b) => b.games - a.games || (b.wrPct ?? 0) - (a.wrPct ?? 0));

  let p1Entropy = 0;
  if (totalP1HeroSlots > 0) {
    for (const c of p1OpeningHeroCounts.values()) {
      const prob = c / totalP1HeroSlots;
      if (prob > 0) p1Entropy -= prob * Math.log(prob);
    }
  }
  const uniqueOpeningCount = p1OpeningHeroCounts.size;
  const effP1 = uniqueOpeningCount > 0 ? Math.exp(p1Entropy) : 0;
  const openingDiversityPct = uniqueOpeningCount > 1 ? clamp((effP1 / uniqueOpeningCount) * 100, 0, 100) : 0;
  const openingEntropyLabel =
    totalPerspectives < 4
      ? "insufficient"
      : openingDiversityPct >= 72
        ? "unpredictable"
        : openingDiversityPct >= 52
          ? "moderate"
          : "predictable";

  const topOpenings: OpeningPairStat[] = Array.from(openingPairMap.values())
    .filter((op) => op.games >= 2)
    .map((op) => {
      const decided = op.wins + op.losses;
      return {
        ...op,
        decided,
        wrPct: decided > 0 ? (op.wins / decided) * 100 : null,
      };
    })
    .sort((a, b) => b.games - a.games || (b.wrPct ?? 0) - (a.wrPct ?? 0))
    .slice(0, 16);

  return {
    totalPerspectives,
    positionalPools,
    blindCounterHeroes,
    draftSlots,
    flexSummary: {
      flexHeroes,
      withFlexGames,
      withFlexWins,
      withFlexDecided,
      withoutFlexGames,
      withoutFlexWins,
      withoutFlexDecided,
    },
    trioSummary: {
      coreAxisTrios,
      allTrios,
    },
    compSummary: {
      archetypeStats,
      archetypeMatchups,
      openingDiversityPct,
      openingEntropyLabel,
      uniqueOpeningCount,
      topOpenings,
    },
  };
}
