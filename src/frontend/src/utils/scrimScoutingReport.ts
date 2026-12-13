/** Markdown scouting report built from the scrim analytics. */
import { formatMatchCount } from "../i18n/language";
import { displayName } from "./heroNames";
import { getGameSeriesKey, LANE_SHORT } from "./draft";
import { type AllTeamsAnalyticsSummary, type ScrimAnalyticsSummary } from "./scrimStats";
import type { CompArchetypeKey, ScrimAdvancedStats } from "./scrimAdvancedTypes";

export const COMP_ARCHETYPE_LABELS: Record<CompArchetypeKey, string> = {
  frontline_teamfight: "ไฟต์ชนหน้า-หลัง",
  dive_pick: "คอมพ์ล้วง",
  double_carry_poke: "แครี่คู่ / ตอดไกล",
  protect_utility: "เลี้ยงแครี่ / ซัพคู่",
  balanced: "สมดุล",
};

export function buildScoutingReportMarkdown({
  focusTeam,
  opponentFilter,
  stats,
  allStats,
  advanced,
  t,
}: {
  focusTeam: string;
  opponentFilter: string;
  stats: ScrimAnalyticsSummary;
  allStats: AllTeamsAnalyticsSummary | null;
  advanced: ScrimAdvancedStats;
  t: (msg: string, ...args: (string | number)[]) => string;
}): string {
  const isAll = !focusTeam.trim() && allStats !== null;
  const title = isAll
    ? t("สรุปรายงาน Scouting: ภาพรวมเมต้าทุกทีม ({0} เกม / {1})", allStats.total, formatMatchCount(t, allStats.seriesCount))
    : t(
        "สรุปรายงาน Scouting: {0}{1} ({2} เกม / {3})",
        focusTeam,
        opponentFilter !== "ALL" ? ` vs ${opponentFilter}` : "",
        stats.total,
        formatMatchCount(t, stats.seriesCount),
      );

  const lines: string[] = [`# ${title}`, ""];

  if (isAll && allStats) {
    const blueWr = allStats.decided > 0 ? ((allStats.blueWins / allStats.decided) * 100).toFixed(1) : "—";
    const redWr = allStats.decided > 0 ? ((allStats.redWins / allStats.decided) * 100).toFixed(1) : "—";
    lines.push(
      `- ${t("ฝั่ง Blue vs Red")}: Blue ${blueWr}% (${allStats.blueWins}/${allStats.decided}) · Red ${redWr}% (${allStats.redWins}/${allStats.decided})`,
    );
    lines.push(
      `- ${t("คลังฮีโร่")}: ${allStats.uniqueHeroCount} ${t("ตัวที่ใช้จริง")} (${t("ตัวหลัก:")} ${allStats.effectiveHeroPool.toFixed(1)})`,
    );
  } else {
    const overallWr = stats.decided > 0 ? ((stats.wins / stats.decided) * 100).toFixed(1) : "—";
    const blueWr = stats.blueDecided > 0 ? ((stats.blueWins / stats.blueDecided) * 100).toFixed(1) : "—";
    const redWr = stats.redDecided > 0 ? ((stats.redWins / stats.redDecided) * 100).toFixed(1) : "—";
    lines.push(`- ${t("Win Rate รวม")}: ${overallWr}% (${stats.wins}W-${stats.losses}L)`);
    lines.push(`- Blue: ${blueWr}% (${stats.blueWins}/${stats.blueDecided}) · Red: ${redWr}% (${stats.redWins}/${stats.redDecided})`);
    if (stats.seriesWinProb) {
      lines.push(`- ${t("โอกาสปิดแมตช์:")} Bo5 ${stats.seriesWinProb.bo5Pct.toFixed(0)}% · Bo7 ${stats.seriesWinProb.bo7Pct.toFixed(0)}%`);
    }
    if (stats.fatigueSlopePctPerGame !== null) {
      lines.push(`- G1–G7 Slope: ${stats.fatigueSlopePctPerGame >= 0 ? "+" : ""}${stats.fatigueSlopePctPerGame.toFixed(1)}%/game`);
    }
  }

  lines.push("", `## ${t("1. คลังฮีโร่รายเลน & จุดเสี่ยงโดนบีบแบน")}`);
  for (const pool of advanced.positionalPools) {
    const laneLabel = LANE_SHORT[pool.lane]?.en ?? pool.lane;
    const riskTxt =
      pool.squeezeRisk === "high"
        ? t("เสี่ยงโดนบีบสูง")
        : pool.squeezeRisk === "medium"
          ? t("เสี่ยงปานกลาง")
          : pool.squeezeRisk === "low"
            ? t("คลังลึก")
            : t("ข้อมูลน้อย");
    const tops = pool.topHeroes
      .slice(0, 3)
      .map((h) => `${displayName(h.hero)}(${h.games})`)
      .join(", ");
    lines.push(`- ${laneLabel}: ${pool.uniqueHeroes} ${t("ตัว")} (Eff ${pool.effectivePool.toFixed(1)}) [${riskTxt}] — ${tops || "—"}`);
  }

  const blindSafe = advanced.blindCounterHeroes.filter((h) => h.classification === "blind_safe").slice(0, 4);
  const counterSpec = advanced.blindCounterHeroes.filter((h) => h.classification === "counter_specialist").slice(0, 4);
  if (blindSafe.length > 0 || counterSpec.length > 0) {
    lines.push("", `## ${t("2. เปิดก่อนคุ้ม & ตัวแก้ทาง")}`);
    if (blindSafe.length > 0) {
      lines.push(
        `- Blind Safe (P1–P3): ${blindSafe.map((h) => `${displayName(h.hero)} ${h.p1WrPct?.toFixed(0)}%`).join(", ")}`,
      );
    }
    if (counterSpec.length > 0) {
      lines.push(
        `- Counter Pick (P4–P5): ${counterSpec.map((h) => `${displayName(h.hero)} ${h.p2WrPct?.toFixed(0)}%`).join(", ")}`,
      );
    }
  }

  if (advanced.flexSummary.flexHeroes.length > 0) {
    lines.push("", `## ${t("3. ตัว Flex ที่ต้องระวัง")}`);
    for (const f of advanced.flexSummary.flexHeroes.slice(0, 5)) {
      const lanesStr = f.laneBreakdown
        .map((l) => `${LANE_SHORT[l.lane]?.en ?? l.lane}:${l.games}`)
        .join("/");
      lines.push(`- ${displayName(f.hero)} (${f.games}g, ${f.wrPct !== null ? `${f.wrPct.toFixed(0)}%` : "—"}) [${lanesStr}]`);
    }
  }

  if (advanced.compSummary.topOpenings.length > 0) {
    lines.push("", `## ${t("4. คู่เปิด Phase 1 ยอดฮิต")}`);
    for (const op of advanced.compSummary.topOpenings.slice(0, 5)) {
      lines.push(
        `- ${displayName(op.a)} + ${displayName(op.b)}: ${op.games}g (${op.wins}W-${op.losses}L · ${op.wrPct !== null ? `${op.wrPct.toFixed(0)}%` : "—"})`,
      );
    }
  }

  if (!isAll && stats.toughestEnemies.length > 0) {
    lines.push("", `## ${t("5. ฮีโร่ที่ทีมนี้แพ้ทาง")}`);
    for (const e of stats.toughestEnemies.slice(0, 5)) {
      lines.push(`- ${displayName(e.hero)}: ${e.threatDeltaPct.toFixed(1)}% (${e.ourWins}W-${e.ourLosses}L)`);
    }
  }

  if (advanced.trioSummary.coreAxisTrios.length > 0) {
    lines.push("", `## ${t("6. สามประสานคุมเกม (ป่า+เมจ+โรม)")}`);
    for (const trio of advanced.trioSummary.coreAxisTrios.slice(0, 4)) {
      lines.push(
        `- ${trio.heroes.map((h) => displayName(h)).join(" + ")}: ${trio.games}g (${trio.wins}W-${trio.losses}L)`,
      );
    }
  }

  // Silence unused import lint if getGameSeriesKey isn't needed directly here
  void getGameSeriesKey;
  return lines.join("\n");
}
