import type { HeroPoolItem } from "../api/heroPools";
import type { Language } from "../i18n/language";
import type { LaneKey } from "../types/draft";
import { LANE_SHORT } from "./draft";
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

function winPct(wins: number, decided: number): number | null {
  return decided > 0 ? (wins / decided) * 100 : null;
}

const MIN_GAMES_FOR_MUST_BAN = 3;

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
  const banByHero = new Map<string, { hero: string; total: number; p1: number; p2: number }>();
  for (const ban of stats.bansAgainstUs) {
    const key = ban.hero.toLowerCase();
    const prev = banByHero.get(key);
    if (prev) {
      prev.total += ban.total;
      prev.p1 += ban.p1;
      prev.p2 += ban.p2;
    } else {
      banByHero.set(key, { hero: ban.hero, total: ban.total, p1: ban.p1, p2: ban.p2 });
    }
  }

  const blindSafeSet = new Set(
    advanced.blindCounterHeroes
      .filter((h) => h.classification === "blind_safe")
      .map((h) => h.hero.toLowerCase()),
  );

  const totalGames = Math.max(stats.total, 1);

  const mustBans: MustBanItem[] = [];
  if (stats.total >= MIN_GAMES_FOR_MUST_BAN) {
    const seen = new Set<string>();
    const candidates: Array<{
      hero: string;
      games: number;
      wins: number;
      losses: number;
      decided: number;
      phase1Count: number;
      bayesianWr: number | null;
      bannedAgainstCount: number;
      banP1: number;
      banP2: number;
    }> = [];

    for (const h of stats.allyList) {
      if (h.games <= 0) continue;
      const key = h.hero.toLowerCase();
      seen.add(key);
      const ban = banByHero.get(key);
      candidates.push({
        hero: h.hero,
        games: h.games,
        wins: h.wins,
        losses: h.losses,
        decided: h.decided,
        phase1Count: h.phase1Count,
        bayesianWr: h.bayesianWr,
        bannedAgainstCount: ban?.total ?? 0,
        banP1: ban?.p1 ?? 0,
        banP2: ban?.p2 ?? 0,
      });
    }

    for (const [key, ban] of banByHero) {
      if (seen.has(key) || ban.total <= 0) continue;
      candidates.push({
        hero: ban.hero,
        games: 0,
        wins: 0,
        losses: 0,
        decided: 0,
        phase1Count: 0,
        bayesianWr: null,
        bannedAgainstCount: ban.total,
        banP1: ban.p1,
        banP2: ban.p2,
      });
    }

    for (const c of candidates) {
      const wr = winPct(c.wins, c.decided);
      const pickShare = c.games / totalGames;
      const banShare = c.bannedAgainstCount / totalGames;
      // Exclude trap/losing picks unless opponents heavily target-ban them anyway
      if (c.decided >= 3 && wr !== null && wr < 40 && banShare < 0.35) continue;
      // Require meaningful presence (picked >= 2 games or target-banned >= 2 games with >= 25% ban rate)
      if (c.games < 2 && !(c.bannedAgainstCount >= 2 && banShare >= 0.25)) continue;

      const p1Rate = c.phase1Count / totalGames;
      const wrBoost = c.bayesianWr !== null && c.decided > 0 ? (c.bayesianWr - 0.5) * 3.5 : 0;
      const weightedBans = c.banP1 * 1.15 + c.banP2 * 0.85;
      const effectiveBanCount = weightedBans > 0 ? weightedBans : c.bannedAgainstCount;
      const banBoost = Math.min(effectiveBanCount / totalGames, 1) * 4.2;
      const score = pickShare * 4.0 + p1Rate * 1.5 + wrBoost + banBoost;

      const reasons: MustBanReason[] = [];
      if (c.decided >= 3 && wr !== null && wr >= 60) reasons.push("high_wr");
      if (c.games >= 3 && pickShare >= 0.25) reasons.push("high_pick");
      if (c.phase1Count >= 2 && c.games > 0 && c.phase1Count / c.games >= 0.5) reasons.push("phase1_staple");
      if (c.bannedAgainstCount >= 2 && banShare >= 0.25) reasons.push("target_banned");

      mustBans.push({
        hero: c.hero,
        games: c.games,
        wins: c.wins,
        losses: c.losses,
        winRatePct: wr,
        phase1Count: c.phase1Count,
        bannedAgainstCount: c.bannedAgainstCount,
        score,
        reasons,
      });
    }

    mustBans.sort(
      (a, b) =>
        b.score - a.score ||
        b.games + b.bannedAgainstCount - (a.games + a.bannedAgainstCount) ||
        b.wins - a.wins,
    );
    mustBans.splice(3);
  }

  const phase1Comfort: Phase1ComfortItem[] = stats.allyList
    .filter((h) => {
      const wr = winPct(h.wins, h.decided);
      if (h.decided >= 3 && wr !== null && wr < 40) return false;
      return h.phase1Count >= 2 || blindSafeSet.has(h.hero.toLowerCase());
    })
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
      if (item.games === 0) {
        lines.push(
          th
            ? `  ${idx + 1}. ${displayName(item.hero)} (ถูกแบน ${item.bannedAgainstCount} เกม)`
            : `  ${idx + 1}. ${displayName(item.hero)} (banned ${item.bannedAgainstCount}g)`,
        );
      } else {
        const wr = item.winRatePct !== null ? `${item.winRatePct.toFixed(0)}%` : "—";
        const banSuffix =
          item.bannedAgainstCount > 0
            ? th
              ? `, ถูกแบน ${item.bannedAgainstCount}`
              : `, banned ${item.bannedAgainstCount}g`
            : "";
        lines.push(
          th
            ? `  ${idx + 1}. ${displayName(item.hero)} (${item.games} เกม, WR ${wr}${banSuffix})`
            : `  ${idx + 1}. ${displayName(item.hero)} (${item.games}g, WR ${wr}${banSuffix})`,
        );
      }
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
      lines.push(`  - ${LANE_SHORT[lane.lane][language]}: ${tops}${contested}`);
    }
  }

  if (plan.flexWatch.length > 0) {
    lines.push("", th ? "4) ตัว Flex ที่ต้องระวัง:" : "4) Flex Watch:");
    lines.push(`  ${plan.flexWatch.map((h) => displayName(h.hero)).join(", ")}`);
  }

  return lines.join("\n");
}
