import type { HeroPoolItem } from "../api/heroPools";
import type { Language } from "../i18n/language";
import type { LaneKey } from "../types/draft";
import { displayName } from "./heroNames";
import type { FlexHeroStat, LaneTopHero, OpeningPairStat, ScrimAdvancedStats, SqueezeRiskLevel } from "./scrimAdvancedTypes";
import type { ScrimAnalyticsSummary } from "./scrimStatsTypes";

export type MustBanReason = "high_wr" | "high_pick" | "phase1_staple" | "target_banned";

export interface MustBanItem {
  hero: string;
  games: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  phase1Count: number;
  bannedAgainstCount: number;
  score: number;
  reasons: MustBanReason[];
}

export interface Phase1ComfortItem {
  hero: string;
  phase1Count: number;
  games: number;
  winRatePct: number | null;
  blindSafe: boolean;
}

export interface LaneSqueezePrepItem {
  lane: LaneKey;
  squeezeRisk: SqueezeRiskLevel;
  effectivePool: number;
  topHeroSharePct: number;
  opponentTopHeroes: LaneTopHero[];
  ourPoolHeroes: string[];
  contestedHeroes: string[];
}

export interface OpponentPrepPlan {
  opponentName: string;
  totalGames: number;
  ourPoolName: string | null;
  mustBans: MustBanItem[];
  phase1Comfort: Phase1ComfortItem[];
  topOpenings: OpeningPairStat[];
  laneSqueeze: LaneSqueezePrepItem[];
  flexWatch: FlexHeroStat[];
}

const LANE_LABEL_TH: Record<LaneKey, string> = {
  DS_Lane: "ออฟเลน",
  Jungle: "ป่า",
  Mid: "เมจ",
  Dragon_Lane: "แครี่",
  Roam: "โรม",
};

const LANE_LABEL_EN: Record<LaneKey, string> = {
  DS_Lane: "DS Lane",
  Jungle: "Jungle",
  Mid: "Mid",
  Dragon_Lane: "Dragon",
  Roam: "Roam",
};

function winPct(wins: number, decided: number): number | null {
  return decided > 0 ? (wins / decided) * 100 : null;
}

export function buildOpponentPrepPlan({
  opponentName,
  stats,
  advanced,
  ourPool,
}: {
  opponentName: string;
  stats: ScrimAnalyticsSummary;
  advanced: ScrimAdvancedStats;
  ourPool: HeroPoolItem | null;
}): OpponentPrepPlan {
  const banCounts = new Map<string, number>();
  for (const ban of stats.bansAgainstUs) {
    banCounts.set(ban.hero.toLowerCase(), ban.total);
  }

  const blindSafeSet = new Set(
    advanced.blindCounterHeroes
      .filter((h) => h.classification === "blind_safe")
      .map((h) => h.hero.toLowerCase()),
  );

  const totalGames = Math.max(stats.total, 1);

  const mustBans: MustBanItem[] = stats.allyList
    .filter((h) => h.games > 0)
    .map((h) => {
      const bannedAgainstCount = banCounts.get(h.hero.toLowerCase()) ?? 0;
      const wr = winPct(h.wins, h.decided);
      const pickShare = h.games / totalGames;
      const p1Share = h.phase1Count / Math.max(h.games, 1);
      const wrBoost = wr !== null ? (wr - 50) * 0.06 : 0;
      const banBoost = Math.min(bannedAgainstCount / totalGames, 0.8) * 1.6;
      const score = pickShare * 4.5 + p1Share * 1.4 + wrBoost + banBoost;

      const reasons: MustBanReason[] = [];
      if (wr !== null && wr >= 60 && h.decided >= 2) reasons.push("high_wr");
      if (pickShare >= 0.25 || h.games >= 3) reasons.push("high_pick");
      if (h.phase1Count >= 2 || p1Share >= 0.6) reasons.push("phase1_staple");
      if (bannedAgainstCount >= 2) reasons.push("target_banned");

      return {
        hero: h.hero,
        games: h.games,
        wins: h.wins,
        losses: h.losses,
        winRatePct: wr,
        phase1Count: h.phase1Count,
        bannedAgainstCount,
        score,
        reasons,
      };
    })
    .sort((a, b) => b.score - a.score || b.games - a.games || b.wins - a.wins)
    .slice(0, 3);

  const phase1Comfort: Phase1ComfortItem[] = stats.allyList
    .filter((h) => h.phase1Count > 0 || blindSafeSet.has(h.hero.toLowerCase()))
    .map((h) => ({
      hero: h.hero,
      phase1Count: h.phase1Count,
      games: h.games,
      winRatePct: winPct(h.wins, h.decided),
      blindSafe: blindSafeSet.has(h.hero.toLowerCase()),
    }))
    .sort((a, b) => {
      if (b.phase1Count !== a.phase1Count) return b.phase1Count - a.phase1Count;
      if (a.blindSafe !== b.blindSafe) return a.blindSafe ? -1 : 1;
      return b.games - a.games;
    })
    .slice(0, 5);

  const laneSqueeze: LaneSqueezePrepItem[] = advanced.positionalPools
    .filter((pool) => pool.squeezeRisk === "high" || pool.squeezeRisk === "medium")
    .sort((a, b) => {
      const rank = (risk: SqueezeRiskLevel) => (risk === "high" ? 0 : 1);
      return rank(a.squeezeRisk) - rank(b.squeezeRisk) || a.effectivePool - b.effectivePool;
    })
    .map((pool) => {
      const opponentTopHeroes = pool.topHeroes.slice(0, 3);
      const ourPoolHeroes = ourPool?.lanes[pool.lane] ?? [];
      const ourLower = new Set(ourPoolHeroes.map((h) => h.toLowerCase()));
      const contestedHeroes = opponentTopHeroes
        .map((item) => item.hero)
        .filter((hero) => ourLower.has(hero.toLowerCase()));
      return {
        lane: pool.lane,
        squeezeRisk: pool.squeezeRisk,
        effectivePool: pool.effectivePool,
        topHeroSharePct: pool.topHeroSharePct,
        opponentTopHeroes,
        ourPoolHeroes,
        contestedHeroes,
      };
    });

  return {
    opponentName,
    totalGames: stats.total,
    ourPoolName: ourPool?.team_name ?? null,
    mustBans,
    phase1Comfort,
    topOpenings: advanced.compSummary.topOpenings.slice(0, 3),
    laneSqueeze,
    flexWatch: advanced.flexSummary.flexHeroes.slice(0, 4),
  };
}

export function formatOpponentPrepText(
  plan: OpponentPrepPlan,
  language: Language,
  ourTeamName?: string,
): string {
  const th = language === "th";
  const laneLabels = th ? LANE_LABEL_TH : LANE_LABEL_EN;
  const lines: string[] = [];

  const title = ourTeamName?.trim()
    ? th
      ? `แผนรับมือ: ${ourTeamName.trim()} vs ${plan.opponentName} (${plan.totalGames} เกม)`
      : `Prep Plan: ${ourTeamName.trim()} vs ${plan.opponentName} (${plan.totalGames} games)`
    : th
      ? `แผนรับมือ ${plan.opponentName} (${plan.totalGames} เกม)`
      : `Prep Plan vs ${plan.opponentName} (${plan.totalGames} games)`;
  lines.push(title);

  if (plan.mustBans.length > 0) {
    lines.push("", th ? "1) Top 3 Must-Ban:" : "1) Top 3 Must-Ban:");
    for (const [idx, item] of plan.mustBans.entries()) {
      const wr = item.winRatePct !== null ? `${item.winRatePct.toFixed(0)}%` : "—";
      lines.push(
        th
          ? `  ${idx + 1}. ${displayName(item.hero)} (${item.games} เกม, WR ${wr})`
          : `  ${idx + 1}. ${displayName(item.hero)} (${item.games}g, WR ${wr})`,
      );
    }
  }

  if (plan.phase1Comfort.length > 0) {
    lines.push("", th ? "2) Comfort Pick เฟส 1:" : "2) Phase 1 Comfort:");
    lines.push(
      `  ${plan.phase1Comfort.map((item) => `${displayName(item.hero)} (P1:${item.phase1Count})`).join(", ")}`,
    );
  }

  if (plan.laneSqueeze.length > 0) {
    lines.push("", th ? "3) เลนเสี่ยงโดนบีบ:" : "3) Lane Squeeze Targets:");
    for (const lane of plan.laneSqueeze) {
      const tops = lane.opponentTopHeroes.map((h) => displayName(h.hero)).join(", ");
      const contested =
        lane.contestedHeroes.length > 0
          ? th
            ? ` | ตัวชนพูลเรา: ${lane.contestedHeroes.map(displayName).join(", ")}`
            : ` | Contested: ${lane.contestedHeroes.map(displayName).join(", ")}`
          : "";
      lines.push(`  - ${laneLabels[lane.lane]}: ${tops}${contested}`);
    }
  }

  if (plan.flexWatch.length > 0) {
    lines.push("", th ? "4) ตัว Flex ที่ต้องระวัง:" : "4) Flex Watch:");
    lines.push(`  ${plan.flexWatch.map((h) => displayName(h.hero)).join(", ")}`);
  }

  return lines.join("\n");
}
