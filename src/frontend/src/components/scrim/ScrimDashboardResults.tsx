import { Activity, ChevronRight, Layers, ShieldBan, Swords, Trophy } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import type { Hero, LaneKey } from "../../types/draft";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import type { ScrimAdvancedStats } from "../../utils/scrimAdvancedStats";
import type { ScrimInsight } from "../../utils/scrimInsights";
import type {
  AllTeamsAnalyticsSummary,
  AllTeamsHeroPerf,
  HeroPerf,
  ScrimAnalyticsSummary,
} from "../../utils/scrimStats";
import { HeroPortrait } from "../HeroPortrait";
import {
  BlindCounterSlotCard,
  CollapsibleCard,
  CompArchetypeCard,
  FlexEffectivenessCard,
  PositionalPoolCard,
  TrioSynergyCard,
} from "./ScrimAdvancedCards";
import {
  CiRangeBar,
  DuosCard,
  EwmaSparkline,
  ExpandScrollButton,
  HeroTableToolbar,
  KpiStrip,
  MethodsReferenceCard,
  PhasePickCard,
  ScrimInsightCards,
  ScrimTabBar,
} from "./ScrimDashboardCards";
import { fmtSignedPct, wrPct, type ScrimDashboardTab } from "./scrimPresentation";

interface ScrimDashboardResultsProps {
  allStats: AllTeamsAnalyticsSummary | null;
  stats: ScrimAnalyticsSummary;
  focusTeam: string;
  opponentFilter: string;
  setOpponentFilter: (opponent: string) => void;
  insights: ScrimInsight[];
  heroMap: Map<string, Hero>;
  advancedStats: ScrimAdvancedStats;
  showAdvanced: boolean;
  activeTab: ScrimDashboardTab;
  setActiveTab: (tab: ScrimDashboardTab) => void;
  openInsight: (insight: ScrimInsight) => void;
  selectSpecificTeam: (teamName: string) => void;
  filteredHeroRows: HeroPerf[];
  filteredAllHeroRows: AllTeamsHeroPerf[];
  heroControls: ComponentProps<typeof HeroTableToolbar>;
  enemyTab: "tough" | "favorable";
  setEnemyTab: (tab: "tough" | "favorable") => void;
  isCardExpanded: (key: string) => boolean;
  toggleCard: (key: string) => void;
  periodDiff: ReactNode;
}

export function ScrimDashboardResults({
  allStats,
  stats,
  focusTeam,
  opponentFilter,
  setOpponentFilter,
  insights,
  heroMap,
  advancedStats,
  showAdvanced,
  activeTab,
  setActiveTab,
  openInsight,
  selectSpecificTeam,
  filteredHeroRows,
  filteredAllHeroRows,
  heroControls,
  enemyTab,
  setEnemyTab,
  isCardExpanded,
  toggleCard,
  periodDiff,
}: ScrimDashboardResultsProps) {
  const { t } = useLanguage();
  const { laneFilter } = heroControls;
  const overallWrPct = stats.decided > 0 ? (stats.wins / stats.decided) * 100 : 0;
  const activeSideTest = allStats ? allStats.sideTest : stats.sideTest;
  const sideVerdict = !activeSideTest.significant95
    ? "ข้อมูลยังไม่พอสรุปว่าฝั่งไหนดีกว่า"
    : activeSideTest.diffPct > 0
      ? "ฝั่ง Blue ชนะบ่อยกว่าในชุดนี้"
      : "ฝั่ง Red ชนะบ่อยกว่าในชุดนี้";

  const tabs = <ScrimTabBar activeTab={activeTab} onSelectTab={setActiveTab} />;
  const draftDetails = (
    <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <BlindCounterSlotCard advanced={advancedStats} heroMap={heroMap} />
      <FlexEffectivenessCard advanced={advancedStats} heroMap={heroMap} />
    </section>
  );

  return (
    <>
      <ScrimInsightCards
        heading={allStats ? t("สรุปภาพรวมทัวร์นาเมนต์") : t("สรุปจุดแข็ง-จุดอ่อนของ {0}", focusTeam || t("ทีมของคุณ"))}
        insights={insights}
        heroMap={heroMap}
        onOpen={openInsight}
      />
      {allStats ? (
        <>
          {/* All Teams Executive KPIs */}
          {showAdvanced ? (
            <section
              id="scrim-overview"
              aria-label={t("ภาพรวมทัวร์นาเมนต์")}
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
            >
              <div className="border border-line bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("จำนวนเกมทั้งหมด")}</p>
                <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
                  {allStats.total}{" "}
                  <span className="text-sm font-normal text-dim">({formatMatchCount(t, allStats.seriesCount)})</span>
                </p>
                <p className="mt-1.5 font-mono text-xs tabular-nums text-muted">
                  {t("ลงผลแล้ว {0}/{1} เกม", allStats.decided, allStats.total)} ·{" "}
                  <strong className="text-gold">{allStats.teamRows.length}</strong> {t("ทีม")}
                </p>
              </div>

              <div className="border border-line bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("อัตราชนะแยกฝั่ง")}</p>
                <div className="mt-2 flex items-baseline justify-between gap-3">
                  <div>
                    <span className="font-mono text-xs font-bold text-blue">BLUE </span>
                    <span className="font-mono text-lg font-extrabold tabular-nums text-ink">
                      {wrPct(allStats.blueWins, allStats.decided)}
                    </span>
                    <p
                      className="font-mono text-[11px] tabular-nums text-dim"
                      title={
                        allStats.blueCi
                          ? t(
                              "ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%",
                              allStats.blueCi[0].toFixed(0),
                              allStats.blueCi[1].toFixed(0),
                            )
                          : undefined
                      }
                    >
                      {allStats.blueWins}/{allStats.decided}
                      {allStats.blueCi ? ` · ${allStats.blueCi[0].toFixed(0)}–${allStats.blueCi[1].toFixed(0)}%` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="font-mono text-xs font-bold text-red">RED </span>
                    <span className="font-mono text-lg font-extrabold tabular-nums text-ink">
                      {wrPct(allStats.redWins, allStats.decided)}
                    </span>
                    <p
                      className="font-mono text-[11px] tabular-nums text-dim"
                      title={
                        allStats.redCi
                          ? t(
                              "ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%",
                              allStats.redCi[0].toFixed(0),
                              allStats.redCi[1].toFixed(0),
                            )
                          : undefined
                      }
                    >
                      {allStats.redWins}/{allStats.decided}
                      {allStats.redCi ? ` · ${allStats.redCi[0].toFixed(0)}–${allStats.redCi[1].toFixed(0)}%` : ""}
                    </p>
                  </div>
                </div>
                <p
                  title={t(allStats.sideTest.significant95 ? "ความต่างชัดเจนตามสถิติ" : "ความต่างยังไม่ชัดเจนตามสถิติ")}
                  className={`mt-2 font-mono text-[11px] ${allStats.sideTest.significant95 ? "font-bold text-gold" : "text-dim"}`}
                >
                  {t(sideVerdict)}
                </p>
              </div>

              <div className="border border-line bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("คลังฮีโร่ที่ใช้")}</p>
                <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
                  {allStats.uniqueHeroCount} <span className="text-sm font-normal text-dim">{t("ตัวที่ใช้จริง")}</span>
                </p>
                <p
                  className="mt-1 font-mono text-xs tabular-nums text-gold"
                  title={t("จำนวนฮีโร่ที่ทีมหมุนใช้งานจริงในระบบ Global Ban")}
                >
                  {t("ตัวหลัก:")} <strong>{allStats.effectiveHeroPool.toFixed(1)}</strong> {t("ตัว")}
                  <span className="text-dim">
                    {" "}
                    · {t("กระจายใช้งาน")} {allStats.poolEvennessPct.toFixed(0)}%
                  </span>
                </p>
              </div>

              <div className="border border-gold/30 bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("ทีมผลงานเด่นสุด")}</p>
                {(() => {
                  const topTeam = allStats.teamRows.find((r) => r.decided >= 2) ?? allStats.teamRows[0];
                  if (!topTeam) return <p className="mt-2 font-mono text-sm text-dim">—</p>;
                  return (
                    <>
                      <div className="mt-1 flex items-baseline justify-between gap-2">
                        <span className="truncate font-display text-xl font-extrabold text-gold">{topTeam.team}</span>
                        <span className="font-mono text-lg font-extrabold tabular-nums text-good">
                          {wrPct(topTeam.wins, topTeam.decided)}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] tabular-nums text-muted">
                        {topTeam.wins}W-{topTeam.losses}L ({formatMatchCount(t, topTeam.seriesCount)})
                      </p>
                      <button
                        type="button"
                        onClick={() => selectSpecificTeam(topTeam.team)}
                        className="mt-2 inline-flex min-h-7 items-center border border-gold/50 bg-gold/10 px-2.5 font-display text-[11px] font-bold text-gold hover:bg-gold hover:text-bg"
                      >
                        {t("เจาะลึกทีม {0}", topTeam.team)}
                      </button>
                    </>
                  );
                })()}
              </div>
            </section>
          ) : (
            <KpiStrip
              label={t("ภาพรวมทัวร์นาเมนต์")}
              items={[
                {
                  label: t("จำนวนเกมทั้งหมด"),
                  value: String(allStats.total),
                  sub: formatMatchCount(t, allStats.seriesCount),
                },
                {
                  label: t("อัตราชนะแยกฝั่ง"),
                  value: `B ${Math.round((allStats.blueWins / Math.max(1, allStats.decided)) * 100)}% · R ${Math.round((allStats.redWins / Math.max(1, allStats.decided)) * 100)}%`,
                },
                { label: t("คลังฮีโร่ที่ใช้"), value: String(allStats.uniqueHeroCount), sub: t("ตัว") },
                { label: t("ทีม"), value: String(allStats.teamRows.length) },
              ]}
            />
          )}

          {tabs}

          {activeTab === "overview" && (
            <div className="space-y-4">
              <section id="scrim-form" className="grid items-start gap-4 lg:grid-cols-12">
                <CollapsibleCard
                  className="min-w-0 lg:col-span-7"
                  icon={<Layers className="size-4 text-gold" />}
                  title={t("สัดส่วนชนะ Blue vs Red แยกตามเกม (G1–G7)")}
                  headerRight={<span className="font-mono text-[11px] text-dim">Blue % / Red %</span>}
                >
                  <div className="flex snap-x gap-1.5 overflow-x-auto pb-1 lg:grid lg:grid-cols-7 lg:overflow-visible lg:pb-0">
                    {[1, 2, 3, 4, 5, 6, 7].map((gNum) => {
                      const row = allStats.byGameNum.get(gNum);
                      const hasData = Boolean(row && row.decided > 0);
                      const bluePct = row && row.decided > 0 ? (row.blueWins / row.decided) * 100 : 50;
                      return (
                        <div
                          key={gNum}
                          className="flex min-w-[82px] shrink-0 snap-start flex-col justify-between border border-line bg-bg p-2 lg:min-w-0"
                        >
                          <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                            <span className="font-bold text-gold">
                              G{gNum}
                              {gNum === 7 ? " Ult" : ""}
                            </span>
                            <span className="text-dim">{row?.total ?? 0}g</span>
                          </div>
                          <div className="my-2 flex h-20 items-end justify-center bg-panel-2/40 px-1 py-1.5">
                            {hasData ? (
                              <div className="flex h-full w-6 flex-col overflow-hidden rounded-t-[1px]">
                                <div className="bg-red/75" style={{ height: `${100 - bluePct}%` }} />
                                <div className="bg-blue/85" style={{ height: `${bluePct}%` }} />
                              </div>
                            ) : (
                              <div className="h-[4%] w-6 bg-line" />
                            )}
                          </div>
                          <div className="flex flex-col items-center gap-0.5 font-mono text-[10px] tabular-nums">
                            <span className={hasData ? "font-bold text-blue" : "text-dim"}>
                              {row && row.decided > 0 ? `B:${bluePct.toFixed(0)}%` : "—"}
                            </span>
                            <span className={hasData ? "font-bold text-red" : "text-dim"}>
                              {row && row.decided > 0 ? `R:${(100 - bluePct).toFixed(0)}%` : "0-0"}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </CollapsibleCard>

                <CollapsibleCard
                  className="min-w-0 lg:col-span-5"
                  icon={<Trophy className="size-4 text-gold" />}
                  title={t("อันดับผลงานแต่ละทีม")}
                  headerRight={<span className="font-mono text-[10px] text-dim">{t("คลิกเพื่อดูรายทีม")}</span>}
                >
                  <div className="max-h-56 overflow-auto border border-line">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 bg-panel-2 font-mono text-[10px] text-muted">
                        <tr>
                          <th className="px-2.5 py-1.5">{t("ทีม")}</th>
                          <th className="px-2.5 py-1.5 text-right">{t("เกม")}</th>
                          <th className="px-2.5 py-1.5 text-right">W - L</th>
                          <th className="px-2.5 py-1.5 text-right">WR%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line bg-bg">
                        {allStats.teamRows.map((row) => (
                          <tr key={row.team} className="transition-colors hover:bg-panel-2/60">
                            <td className="px-2.5 py-1">
                              <button
                                type="button"
                                onClick={() => selectSpecificTeam(row.team)}
                                className="inline-flex min-h-7 w-full items-center gap-1 text-left font-display font-bold text-ink hover:text-gold"
                              >
                                <span className="truncate">{row.team}</span>
                                <span className="font-mono text-[10px] font-normal text-dim">
                                  ({formatMatchCount(t, row.seriesCount)})
                                </span>
                                <ChevronRight className="ml-auto size-3.5 shrink-0 text-dim" aria-hidden="true" />
                              </button>
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-muted">{row.games}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-muted">
                              {row.wins}-{row.losses}
                            </td>
                            <td
                              className={`px-2.5 py-1.5 text-right font-mono font-bold tabular-nums ${row.decided === 0 ? "text-dim" : row.wins / row.decided >= 0.5 ? "text-good" : "text-red"}`}
                            >
                              {wrPct(row.wins, row.decided)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CollapsibleCard>
              </section>

              <PositionalPoolCard advanced={advancedStats} heroMap={heroMap} />
              <CompArchetypeCard advanced={advancedStats} heroMap={heroMap} />
            </div>
          )}

          {activeTab === "draft" && (
            <div className="space-y-4">
              <section id="scrim-draft" className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                <PhasePickCard
                  phase1Top={allStats.phase1Top}
                  phase2Top={allStats.phase2Top}
                  heroMap={heroMap}
                  previewLimit={6}
                  showAdvanced={showAdvanced}
                />

                <CollapsibleCard
                  icon={<ShieldBan className="size-4 text-red" />}
                  title={t("ฮีโร่ที่ถูกแบนบ่อย & Contest Rate")}
                >
                  <div className="space-y-3">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <p className="mb-2 font-mono text-[11px] font-bold text-red">{t("ฮีโร่ที่ถูกแบนบ่อย")}</p>
                        <ul
                          className={
                            isCardExpanded("allBans") ? "max-h-80 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"
                          }
                        >
                          {(isCardExpanded("allBans") ? allStats.topBans : allStats.topBans.slice(0, 6)).map((b) => (
                            <li
                              key={`tb-${b.hero}`}
                              className="flex items-center justify-between gap-2 border border-line bg-bg px-2 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <div className="size-6 shrink-0 overflow-hidden border border-line">
                                  <HeroPortrait name={b.hero} hero={heroMap.get(b.hero)} />
                                </div>
                                <span className="truncate font-semibold text-ink">{displayName(b.hero)}</span>
                              </div>
                              <span className="shrink-0 font-mono text-muted">
                                <strong className="text-red">{b.total}</strong>{" "}
                                <span className="text-[10px] text-dim">
                                  (P1:{b.p1}/P2:{b.p2})
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <p className="mb-2 font-mono text-[11px] font-bold text-gold">{t("Contest Rate สูงสุด")}</p>
                        <ul
                          className={
                            isCardExpanded("allBans") ? "max-h-80 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"
                          }
                        >
                          {(isCardExpanded("allBans") ? allStats.topContested : allStats.topContested.slice(0, 6)).map(
                            (h) => (
                              <li
                                key={`tc-${h.hero}`}
                                className="flex items-center justify-between gap-2 border border-line bg-bg px-2 py-1.5 text-xs"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <div className="size-6 shrink-0 overflow-hidden border border-line">
                                    <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                                  </div>
                                  <span className="truncate font-semibold text-ink">{displayName(h.hero)}</span>
                                </div>
                                <span className="shrink-0 font-mono text-muted">
                                  <strong className="text-gold">{h.contestPct.toFixed(0)}%</strong>{" "}
                                  <span className="text-[10px] text-dim">
                                    ({h.games}P/{h.bans}B)
                                  </span>
                                </span>
                              </li>
                            ),
                          )}
                        </ul>
                      </div>
                    </div>
                    <ExpandScrollButton
                      expanded={isCardExpanded("allBans")}
                      totalCount={Math.max(allStats.topBans.length, allStats.topContested.length)}
                      previewLimit={6}
                      onToggle={() => toggleCard("allBans")}
                    />
                  </div>
                </CollapsibleCard>
              </section>

              {draftDetails}
            </div>
          )}

          {activeTab === "heroes" && (
            <div className="space-y-4">
              <CollapsibleCard
                as="section"
                id="scrim-heroes"
                title={`${t("ตารางผลงานฮีโร่ทั้งหมด")} (${filteredAllHeroRows.length})`}
              >
                <HeroTableToolbar {...heroControls} includeContestSort />
                <div className="max-h-[32rem] overflow-auto border border-line">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-panel-2 font-mono text-[11px] text-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-2">{t("ฮีโร่")}</th>
                        <th className="whitespace-nowrap px-3 py-2">{t(laneFilter === "ALL" ? "เลนหลัก" : "เลน")}</th>
                        <th className="whitespace-nowrap px-3 py-2 text-right">{t("Pick")}</th>
                        <th className="whitespace-nowrap px-3 py-2 text-right">{t("Ban")}</th>
                        <th className="whitespace-nowrap px-3 py-2 text-right">Contest%</th>
                        <th className="whitespace-nowrap px-3 py-2 text-right">W - L</th>
                        <th className="whitespace-nowrap px-3 py-2">{t("Win Rate")}</th>
                        {showAdvanced && (
                          <th
                            className="whitespace-nowrap px-3 py-2 text-right"
                            title={t("ลดความเพี้ยนของฮีโร่ที่เพิ่งเล่นไม่กี่เกม")}
                          >
                            {t("WR ถ่วงน้ำหนัก")}
                          </th>
                        )}
                        <th className="whitespace-nowrap px-3 py-2 text-right">{t("หยิบ P1")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line bg-bg">
                      {filteredAllHeroRows.map((row) => {
                        const topLane =
                          laneFilter === "ALL"
                            ? (Object.entries(row.lanes).sort((a, b) => b[1].games - a[1].games)[0]?.[0] as
                                LaneKey | undefined)
                            : laneFilter;
                        const wr = row.decided > 0 ? (row.wins / row.decided) * 100 : 0;
                        const p1Pct = row.games > 0 ? (row.phase1Count / row.games) * 100 : 0;
                        return (
                          <tr key={row.hero} className="hover:bg-panel-2/40">
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-2">
                                <div className="size-6 shrink-0 overflow-hidden border border-line">
                                  <HeroPortrait name={row.hero} hero={heroMap.get(row.hero)} />
                                </div>
                                <span className="font-semibold text-ink">{displayName(row.hero)}</span>
                                {row.flexLaneCount >= 2 && (
                                  <span className="border border-blue/40 bg-blue/10 px-1 py-0.5 font-mono text-[9px] font-bold text-blue">
                                    FLEX {row.flexLaneCount}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2 font-mono text-muted">
                              {topLane ? (LANE_SHORT[topLane]?.en ?? topLane) : "—"}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-ink">{row.games}</td>
                            <td className="px-3 py-2 text-right font-mono text-red">{row.bans}</td>
                            <td className="px-3 py-2 text-right font-mono text-gold">{row.contestPct.toFixed(0)}%</td>
                            <td className="px-3 py-2 text-right font-mono text-muted">
                              {row.wins}-{row.losses}
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-2">
                                <div className="h-1.5 w-20 bg-panel-2">
                                  <div
                                    className={wr >= 50 ? "h-full bg-good" : "h-full bg-red"}
                                    style={{ width: `${row.decided > 0 ? wr : 0}%` }}
                                  />
                                </div>
                                <span
                                  className={`font-mono font-bold ${row.decided === 0 ? "text-dim" : wr >= 50 ? "text-good" : "text-red"}`}
                                >
                                  {wrPct(row.wins, row.decided)}
                                </span>
                              </div>
                            </td>
                            {showAdvanced && (
                              <td className="px-3 py-2 text-right font-mono font-bold text-ink">
                                {(row.bayesianWr * 100).toFixed(1)}%
                              </td>
                            )}
                            <td className="px-3 py-2 text-right font-mono text-gold">
                              {row.games > 0 ? `${p1Pct.toFixed(0)}%` : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CollapsibleCard>

              {periodDiff}
            </div>
          )}

          {activeTab === "matchups" && (
            <div className="space-y-4">
              <section id="scrim-matchups" className="grid items-start gap-4 lg:grid-cols-2">
                <DuosCard duos={allStats.topDuos} heroMap={heroMap} showAdvanced={showAdvanced} />

                <CollapsibleCard
                  icon={<Swords className="size-4 text-gold" />}
                  title={t("สถิติชนเลนตรง (ตัวต่อตัว)")}
                  badge={
                    allStats.laneStrengths.length > 8 ? (
                      <span className="font-mono text-[11px] text-dim">({allStats.laneStrengths.length})</span>
                    ) : undefined
                  }
                  headerRight={<span className="font-mono text-[10px] text-dim">{t("ความได้เปรียบเลน")}</span>}
                >
                  {allStats.laneStrengths.length === 0 ? (
                    <p className="text-xs text-dim">
                      {t("ยังไม่มีข้อมูลการชนเลนตรง (ต้องลงตำแหน่งเลนของฮีโร่อย่างน้อย 2 เกมต่อคู่)")}
                    </p>
                  ) : (
                    <>
                      <ul
                        className={
                          isCardExpanded("allLane") ? "max-h-96 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"
                        }
                      >
                        {(isCardExpanded("allLane") ? allStats.laneStrengths : allStats.laneStrengths.slice(0, 8)).map(
                          (m) => (
                            <li
                              key={`als-${m.lane}-${m.allyHero}-${m.enemyHero}`}
                              title={t(
                                "มั่นใจ {0}% · ชนะทางเพิ่ม {1}",
                                m.probAdvantagePct.toFixed(0),
                                fmtSignedPct(m.counterLiftPct),
                              )}
                              className="flex flex-wrap items-center justify-between gap-2 border border-line bg-bg px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="shrink-0 font-mono text-[10px] font-bold text-gold">
                                  {LANE_SHORT[m.lane]?.en ?? m.lane}
                                </span>
                                <div className="size-5 shrink-0 overflow-hidden border border-line">
                                  <HeroPortrait name={m.allyHero} hero={heroMap.get(m.allyHero)} />
                                </div>
                                <span className="truncate font-semibold text-good">{displayName(m.allyHero)}</span>
                                <span className="shrink-0 text-[10px] text-dim">{t("ชนะทาง")}</span>
                                <div className="size-5 shrink-0 overflow-hidden border border-line">
                                  <HeroPortrait name={m.enemyHero} hero={heroMap.get(m.enemyHero)} />
                                </div>
                                <span className="truncate font-semibold text-ink">{displayName(m.enemyHero)}</span>
                              </div>
                              <span className="shrink-0 font-mono tabular-nums">
                                <strong className="text-good">{wrPct(m.wins, m.decided)}</strong>{" "}
                                <span className="text-muted">
                                  ({m.wins}W-{m.losses}L)
                                </span>{" "}
                                <span className="text-[10px] text-dim">{fmtSignedPct(m.counterLiftPct)}</span>
                              </span>
                            </li>
                          ),
                        )}
                      </ul>
                      <ExpandScrollButton
                        expanded={isCardExpanded("allLane")}
                        totalCount={allStats.laneStrengths.length}
                        previewLimit={8}
                        onToggle={() => toggleCard("allLane")}
                      />
                    </>
                  )}
                </CollapsibleCard>
              </section>

              <TrioSynergyCard advanced={advancedStats} heroMap={heroMap} />
            </div>
          )}
        </>
      ) : (
        <>
          {/* Team View Executive KPIs */}
          {showAdvanced ? (
            <section id="scrim-overview" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="border border-line bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("จำนวนเกมทั้งหมด")}</p>
                <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
                  {stats.total}{" "}
                  <span className="text-sm font-normal text-dim">({formatMatchCount(t, stats.seriesCount)})</span>
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
                  <span className="text-good">
                    {stats.wins}W - {stats.losses}L
                  </span>
                  {stats.ewmaCurrentPct !== null && (
                    <span
                      className="border border-line bg-bg px-1.5 py-0.5 text-[11px] text-ink"
                      title={t("ดัชนีความต่อเนื่องฟอร์มล่าสุด {0}% (ให้น้ำหนักแมตช์ใหม่มากสุด)", stats.ewmaCurrentPct.toFixed(1))}
                    >
                      {t("ฟอร์มช่วงหลัง:")}{" "}
                      <strong className={stats.ewmaCurrentPct >= 50 ? "text-good" : "text-red"}>
                        {stats.ewmaCurrentPct.toFixed(1)}%
                      </strong>
                    </span>
                  )}
                </div>
              </div>

              <div className="border border-gold/30 bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("Win Rate รวม")}</p>
                <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-gold">
                  {wrPct(stats.wins, stats.decided)}
                </p>
                <p className="mt-1 font-mono text-[11px] tabular-nums text-muted">
                  {t("ลงผลแล้ว {0}/{1} เกม", stats.decided, stats.total)}
                </p>
                {stats.overallCi && <CiRangeBar ratePct={overallWrPct} ci={stats.overallCi} />}
                {stats.draftEdge !== null && (
                  <p
                    className="mt-1.5 font-mono text-[11px] tabular-nums text-muted"
                    title={`${t("ชนะจริง")} ${stats.draftEdge.actualWins} · ${t("AI คาดการณ์")} ${stats.draftEdge.expectedWins.toFixed(1)} (${stats.draftEdge.evaluatedGames}g)`}
                  >
                    {t("เทียบ AI ดราฟต์:")}{" "}
                    <strong className={stats.draftEdge.winsAboveExpected >= 0 ? "text-good" : "text-red"}>
                      {stats.draftEdge.winsAboveExpected >= 0 ? "+" : ""}
                      {stats.draftEdge.winsAboveExpected.toFixed(1)} {t("เกม")}
                    </strong>
                  </p>
                )}
              </div>

              <div className="border border-line bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("อัตราชนะแยกฝั่ง")}</p>
                <div className="mt-2 flex items-baseline justify-between gap-3">
                  <div>
                    <span className="font-mono text-xs font-bold text-blue">BLUE </span>
                    <span className="font-mono text-lg font-extrabold tabular-nums text-ink">
                      {wrPct(stats.blueWins, stats.blueDecided)}
                    </span>
                    <p
                      className="font-mono text-[11px] tabular-nums text-dim"
                      title={
                        stats.blueCi
                          ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", stats.blueCi[0].toFixed(0), stats.blueCi[1].toFixed(0))
                          : undefined
                      }
                    >
                      {stats.blueWins}/{stats.blueDecided}
                      {stats.blueCi ? ` · ${stats.blueCi[0].toFixed(0)}–${stats.blueCi[1].toFixed(0)}%` : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="font-mono text-xs font-bold text-red">RED </span>
                    <span className="font-mono text-lg font-extrabold tabular-nums text-ink">
                      {wrPct(stats.redWins, stats.redDecided)}
                    </span>
                    <p
                      className="font-mono text-[11px] tabular-nums text-dim"
                      title={
                        stats.redCi
                          ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", stats.redCi[0].toFixed(0), stats.redCi[1].toFixed(0))
                          : undefined
                      }
                    >
                      {stats.redWins}/{stats.redDecided}
                      {stats.redCi ? ` · ${stats.redCi[0].toFixed(0)}–${stats.redCi[1].toFixed(0)}%` : ""}
                    </p>
                  </div>
                </div>
                <p
                  title={t(stats.sideTest.significant95 ? "ความต่างชัดเจนตามสถิติ" : "ความต่างยังไม่ชัดเจนตามสถิติ")}
                  className={`mt-2 font-mono text-[11px] ${stats.sideTest.significant95 ? "font-bold text-gold" : "text-dim"}`}
                >
                  {t(sideVerdict)}
                </p>
                {stats.seriesWinProb !== null && (
                  <p
                    className="mt-1 font-mono text-[11px] tabular-nums text-muted"
                    title={`${t("เริ่ม Blue:")} ${stats.seriesWinProb.bo5StartBluePct.toFixed(1)}% · ${t("เริ่ม Red:")} ${stats.seriesWinProb.bo5StartRedPct.toFixed(1)}%`}
                  >
                    {t("โอกาสปิดแมตช์:")} Bo5{" "}
                    <strong className="text-ink">{stats.seriesWinProb.bo5Pct.toFixed(0)}%</strong> · Bo7{" "}
                    <strong className="text-ink">{stats.seriesWinProb.bo7Pct.toFixed(0)}%</strong>
                  </p>
                )}
              </div>

              <div className="border border-line bg-panel p-4 clip-chamfer-sm">
                <p className="font-mono text-xs text-muted">{t("คลังฮีโร่ที่ใช้")}</p>
                <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
                  {stats.uniqueHeroCount} <span className="text-sm font-normal text-dim">{t("ตัวที่ใช้จริง")}</span>
                </p>
                <p
                  className="mt-1 font-mono text-xs tabular-nums text-gold"
                  title={t("จำนวนฮีโร่ที่ทีมหมุนใช้งานจริงในระบบ Global Ban")}
                >
                  {t("ตัวหลัก:")} <strong>{stats.effectiveHeroPool.toFixed(1)}</strong> {t("ตัว")}
                  <span className="text-dim">
                    {" "}
                    · {t("กระจายใช้งาน")} {stats.poolEvennessPct.toFixed(0)}%
                  </span>
                </p>
                <p className="mt-0.5 font-mono text-[11px] tabular-nums text-dim">
                  {t("เฉลี่ย")} {(stats.uniqueHeroCount / 5).toFixed(1)} {t("ตัว/ตำแหน่ง")}
                </p>
              </div>
            </section>
          ) : (
            <KpiStrip
              label={t("ภาพรวมทีม")}
              items={[
                { label: t("จำนวนเกมทั้งหมด"), value: String(stats.total), sub: `${stats.wins}W-${stats.losses}L` },
                { label: t("Win Rate รวม"), value: wrPct(stats.wins, stats.decided), valueClass: "text-gold" },
                {
                  label: t("อัตราชนะแยกฝั่ง"),
                  value: `B ${stats.blueDecided > 0 ? `${Math.round((stats.blueWins / stats.blueDecided) * 100)}%` : "—"} · R ${stats.redDecided > 0 ? `${Math.round((stats.redWins / stats.redDecided) * 100)}%` : "—"}`,
                },
                { label: t("คลังฮีโร่ที่ใช้"), value: String(stats.uniqueHeroCount), sub: t("ตัว") },
              ]}
            />
          )}

          {tabs}

          {activeTab === "overview" && (
            <div className="space-y-4">
              <section id="scrim-form" className="grid items-start gap-4 lg:grid-cols-12">
                <CollapsibleCard
                  className="min-w-0 lg:col-span-7"
                  icon={<Layers className="size-4 text-gold" />}
                  title={t("ผลงานแยกตามลำดับเกมในแมตช์ Global Ban (G1–G7)")}
                  headerRight={
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                      {stats.fatigueSlopePctPerGame !== null ? (
                        <span
                          title={t("แนวโน้มท้ายแมตช์: {0} ต่อเกม", fmtSignedPct(stats.fatigueSlopePctPerGame))}
                          className={`border px-2 py-0.5 ${
                            stats.fatigueSlopePctPerGame >= 0
                              ? "border-good/40 bg-good/10 text-good"
                              : "border-red/40 bg-red/10 text-red"
                          }`}
                        >
                          {stats.fatigueSlopePctPerGame >= 1.5
                            ? t("ท้ายแมตช์แข็งขึ้น ({0}/เกม)", fmtSignedPct(stats.fatigueSlopePctPerGame))
                            : stats.fatigueSlopePctPerGame <= -1.5
                              ? t("ท้ายแมตช์แผ่วลง ({0}/เกม)", fmtSignedPct(stats.fatigueSlopePctPerGame))
                              : t("ท้ายแมตช์คงที่ ({0}/เกม)", fmtSignedPct(stats.fatigueSlopePctPerGame))}
                        </span>
                      ) : (
                        <span className="text-dim">{t("เช็กความแข็งแกร่งช่วงต้นแมตช์ vs เกมตัดสิน G5–G7")}</span>
                      )}
                      {showAdvanced &&
                        [1, 2, 3].some((n) => (stats.byGameNum.get(n)?.decided ?? 0) > 0) &&
                        [4, 5, 6, 7].some((n) => (stats.byGameNum.get(n)?.decided ?? 0) > 0) && (
                          <span className="text-dim">
                            G1–3 vs G4–7: {t("มั่นใจ")} {stats.earlyVsLateTest.probDominantPct.toFixed(0)}%
                          </span>
                        )}
                    </div>
                  }
                >
                  <div className="flex snap-x gap-1.5 overflow-x-auto pb-1 lg:grid lg:grid-cols-7 lg:overflow-visible lg:pb-0">
                    {[1, 2, 3, 4, 5, 6, 7].map((gNum) => {
                      const row = stats.byGameNum.get(gNum);
                      const pct = row && row.decided > 0 ? (row.wins / row.decided) * 100 : 0;
                      const hasData = Boolean(row && row.decided > 0);
                      const ciLabel = row?.ci
                        ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", row.ci[0].toFixed(1), row.ci[1].toFixed(1))
                        : undefined;
                      return (
                        <div
                          key={gNum}
                          title={ciLabel}
                          className="flex min-w-[82px] shrink-0 snap-start flex-col justify-between border border-line bg-bg p-2 lg:min-w-0"
                        >
                          <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                            <span className="font-bold text-gold">
                              G{gNum}
                              {gNum === 7 ? " Ult" : ""}
                            </span>
                            <span className="text-dim">{row?.total ?? 0}g</span>
                          </div>
                          <div className="my-2 flex h-20 items-end justify-center bg-panel-2/40 px-1 py-1.5">
                            <div
                              className={`w-6 rounded-t-[1px] transition-all ${!hasData ? "bg-line" : pct >= 50 ? "bg-good/80" : "bg-red/80"}`}
                              style={{ height: `${hasData ? Math.max(10, pct) : 4}%` }}
                            />
                          </div>
                          <div className="flex flex-col items-center gap-0.5 font-mono tabular-nums">
                            <strong
                              className={`text-xs ${!hasData ? "text-dim" : pct >= 50 ? "text-good" : "text-red"}`}
                            >
                              {row ? wrPct(row.wins, row.decided) : "—"}
                            </strong>
                            <span className="text-[10px] text-muted">
                              {row ? `${row.wins}W-${row.decided - row.wins}L` : "0-0"}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </CollapsibleCard>

                <CollapsibleCard
                  className="lg:col-span-5"
                  icon={<Activity className="size-4 text-gold" />}
                  title={t("ฟอร์มช่วงหลัง")}
                >
                  <EwmaSparkline
                    points={stats.ewmaSeries}
                    currentPct={stats.ewmaCurrentPct}
                    deltaPct={stats.ewmaDeltaPct}
                    showChart={showAdvanced}
                  />
                </CollapsibleCard>
              </section>

              <PositionalPoolCard advanced={advancedStats} heroMap={heroMap} />

              <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                <CollapsibleCard
                  className="min-w-0"
                  title={t("สถิติเจอแต่ละทีม")}
                  headerRight={
                    opponentFilter !== "ALL" ? (
                      <button
                        type="button"
                        onClick={() => setOpponentFilter("ALL")}
                        className="inline-flex min-h-7 items-center border border-gold/40 bg-gold/10 px-2.5 text-xs font-semibold text-gold hover:bg-gold hover:text-bg"
                      >
                        {t("ดูทุกทีม")}
                      </button>
                    ) : undefined
                  }
                >
                  <div className="max-h-72 overflow-auto border border-line">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 bg-panel-2 font-mono text-[10px] text-muted">
                        <tr>
                          <th className="px-2.5 py-1.5">{t("คู่แข่ง")}</th>
                          <th className="px-2.5 py-1.5 text-right">{t("เกม")}</th>
                          <th className="px-2.5 py-1.5 text-right">WR%</th>
                          <th className="px-2.5 py-1.5">{t("ตัวที่เจอบ่อย")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line bg-bg">
                        {stats.opponentRows.map((row) => {
                          const decided = row.wins + row.losses;
                          const active = opponentFilter.toLowerCase() === row.opponent.toLowerCase();
                          const ciTip = row.ci
                            ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", row.ci[0].toFixed(1), row.ci[1].toFixed(1))
                            : undefined;
                          return (
                            <tr
                              key={row.opponent}
                              title={ciTip}
                              className={`transition-colors hover:bg-panel-2/60 ${active ? "bg-gold/10" : ""}`}
                            >
                              <td className="px-2.5 py-1">
                                <button
                                  type="button"
                                  onClick={() => setOpponentFilter(active ? "ALL" : row.opponent)}
                                  className="inline-flex min-h-7 w-full items-center gap-1 text-left font-display font-bold text-ink hover:text-gold [overflow-wrap:anywhere]"
                                >
                                  <span>{row.opponent}</span>
                                  <span className="font-mono text-[10px] font-normal text-dim">
                                    ({formatMatchCount(t, row.seriesCount)})
                                  </span>
                                </button>
                              </td>
                              <td className="px-2.5 py-2 text-right font-mono tabular-nums text-muted">
                                {row.wins}-{row.losses}
                              </td>
                              <td
                                className={`px-2.5 py-2 text-right font-mono font-bold tabular-nums ${
                                  decided === 0 ? "text-dim" : row.wins / decided >= 0.5 ? "text-good" : "text-red"
                                }`}
                              >
                                {wrPct(row.wins, decided)}
                                {row.vsTeamTest.significant95 && (
                                  <span className="ml-1 text-[10px] text-gold" title={t("ความต่างชัดเจนตามสถิติ")}>
                                    *
                                  </span>
                                )}
                              </td>
                              <td className="px-2.5 py-2 text-[11px] text-muted">
                                {row.topEnemies.map(([h]) => displayName(h)).join(", ") || "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </CollapsibleCard>

                <CompArchetypeCard advanced={advancedStats} heroMap={heroMap} />
              </div>
            </div>
          )}

          {activeTab === "draft" && (
            <div className="space-y-4">
              <section id="scrim-draft" className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                <PhasePickCard
                  phase1Top={stats.phase1Top}
                  phase2Top={stats.phase2Top}
                  heroMap={heroMap}
                  previewLimit={9}
                  showAdvanced={showAdvanced}
                />

                <CollapsibleCard
                  icon={<ShieldBan className="size-4 text-red" />}
                  title={t("สถิติการแบน (โดนคู่แข่ง Target Ban vs แบนออกเอง)")}
                >
                  <div className="space-y-3">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <p className="mb-2 font-mono text-[11px] font-bold text-red">{t("โดนคู่แข่งแบนใส่บ่อยสุด")}</p>
                        <ul
                          className={
                            isCardExpanded("teamBans") ? "max-h-80 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"
                          }
                        >
                          {(isCardExpanded("teamBans") ? stats.bansAgainstUs : stats.bansAgainstUs.slice(0, 6)).map(
                            (b) => (
                              <li
                                key={`bu-${b.hero}`}
                                className="flex items-center justify-between gap-2 border border-line bg-bg px-2 py-1.5 text-xs"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <div className="size-6 shrink-0 overflow-hidden border border-line">
                                    <HeroPortrait name={b.hero} hero={heroMap.get(b.hero)} />
                                  </div>
                                  <span className="truncate font-semibold text-ink">{displayName(b.hero)}</span>
                                </div>
                                <span className="shrink-0 font-mono text-muted">
                                  <strong className="text-red">{b.total}</strong>{" "}
                                  <span className="text-[10px] text-dim">
                                    (P1:{b.p1}/P2:{b.p2})
                                  </span>
                                </span>
                              </li>
                            ),
                          )}
                        </ul>
                      </div>
                      <div>
                        <p className="mb-2 font-mono text-[11px] font-bold text-muted">{t("ตัวที่ทีมเราแบนทิ้งบ่อยสุด")}</p>
                        <ul
                          className={
                            isCardExpanded("teamBans") ? "max-h-80 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"
                          }
                        >
                          {(isCardExpanded("teamBans") ? stats.bansByUs : stats.bansByUs.slice(0, 6)).map((b) => (
                            <li
                              key={`bo-${b.hero}`}
                              className="flex items-center justify-between gap-2 border border-line bg-bg px-2 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <div className="size-6 shrink-0 overflow-hidden border border-line">
                                  <HeroPortrait name={b.hero} hero={heroMap.get(b.hero)} />
                                </div>
                                <span className="truncate font-semibold text-ink">{displayName(b.hero)}</span>
                              </div>
                              <span className="shrink-0 font-mono text-muted">
                                <strong className="text-ink">{b.total}</strong>{" "}
                                <span className="text-[10px] text-dim">
                                  (P1:{b.p1}/P2:{b.p2})
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                    <ExpandScrollButton
                      expanded={isCardExpanded("teamBans")}
                      totalCount={Math.max(stats.bansAgainstUs.length, stats.bansByUs.length)}
                      previewLimit={6}
                      onToggle={() => toggleCard("teamBans")}
                    />

                    {stats.protectiveBans.length > 0 && (
                      <div className="border-t border-line pt-2.5">
                        <div className="mb-2">
                          <p className="font-mono text-[11px] font-bold text-gold">
                            {t("คู่แข่งมักแบนตามหลังเราหยิบ (Phase 2)")}
                            {stats.protectiveBans.length > 6 && (
                              <span className="ml-1.5 font-normal text-dim">({stats.protectiveBans.length})</span>
                            )}
                          </p>
                          <p className="text-[11px] text-dim">
                            {t("เมื่อเราหยิบตัวซ้ายใน Phase 1 คู่แข่งมักรีบแบนตัวขวาใน Phase 2")}
                          </p>
                        </div>
                        <div
                          className={
                            isCardExpanded("protectiveBans")
                              ? "flex max-h-64 flex-wrap gap-2 overflow-y-auto pr-1"
                              : "flex flex-wrap gap-2"
                          }
                        >
                          {(isCardExpanded("protectiveBans")
                            ? stats.protectiveBans
                            : stats.protectiveBans.slice(0, 6)
                          ).map((pb) => (
                            <div
                              key={`${pb.pickedHero}-${pb.bannedHero}`}
                              title={t("บ่อยกว่าปกติ {0} เท่า", pb.banLift.toFixed(1))}
                              className="inline-flex max-w-full flex-wrap items-center gap-1.5 border border-line bg-bg px-2.5 py-1.5 text-xs"
                            >
                              <div className="size-6 shrink-0 overflow-hidden border border-line">
                                <HeroPortrait name={pb.pickedHero} hero={heroMap.get(pb.pickedHero)} />
                              </div>
                              <strong className="font-semibold text-ink">{displayName(pb.pickedHero)}</strong>
                              <span className="font-mono text-[11px] text-dim">→ {t("แบน")}</span>
                              <div className="size-6 shrink-0 overflow-hidden border border-red/50">
                                <HeroPortrait name={pb.bannedHero} hero={heroMap.get(pb.bannedHero)} />
                              </div>
                              <strong className="font-semibold text-red">{displayName(pb.bannedHero)}</strong>
                              <span className="ml-0.5 border border-gold/40 bg-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-gold">
                                {t("{0} ครั้ง", pb.coCount)}
                              </span>
                            </div>
                          ))}
                        </div>
                        <ExpandScrollButton
                          expanded={isCardExpanded("protectiveBans")}
                          totalCount={stats.protectiveBans.length}
                          previewLimit={6}
                          onToggle={() => toggleCard("protectiveBans")}
                        />
                      </div>
                    )}
                  </div>
                </CollapsibleCard>
              </section>

              {draftDetails}
            </div>
          )}

          {activeTab === "heroes" && (
            <div className="space-y-4">
              <CollapsibleCard
                as="section"
                id="scrim-heroes"
                title={`${t("ตารางผลงานฮีโร่ทั้งหมดของทีม")} (${filteredHeroRows.length})`}
              >
                <HeroTableToolbar {...heroControls} includeDeltaSort />

                <div className="max-h-[32rem] overflow-auto border border-line">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-panel-2 font-mono text-[11px] text-muted">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-2">{t("ฮีโร่")}</th>
                        <th className="whitespace-nowrap px-3 py-2">{t(laneFilter === "ALL" ? "เลนหลัก" : "เลน")}</th>
                        <th className="whitespace-nowrap px-3 py-2 text-right">{t("เกม")}</th>
                        <th className="whitespace-nowrap px-3 py-2 text-right">W - L</th>
                        <th className="whitespace-nowrap px-3 py-2">{t("Win Rate")}</th>
                        {showAdvanced && (
                          <th
                            className="whitespace-nowrap px-3 py-2 text-right"
                            title={t("อัตราชนะถ่วงน้ำหนักเทียบค่าเฉลี่ยของทีม")}
                          >
                            {t("ฟอร์มเทียบทีม")}
                          </th>
                        )}
                        <th className="whitespace-nowrap px-3 py-2 text-right" title={t("สัดส่วนที่หยิบใน Phase 1 (P1–P3)")}>
                          {t("หยิบ P1")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line bg-bg">
                      {filteredHeroRows.map((row) => {
                        const topLane =
                          laneFilter === "ALL"
                            ? (Object.entries(row.lanes).sort((a, b) => b[1].games - a[1].games)[0]?.[0] as
                                LaneKey | undefined)
                            : laneFilter;
                        const wr = row.decided > 0 ? (row.wins / row.decided) * 100 : 0;
                        const p1Pct = (row.phase1Count / row.games) * 100;
                        const bayWrPct = row.bayesianWr * 100;
                        return (
                          <tr key={row.hero} className="hover:bg-panel-2/40">
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-2">
                                <div className="size-6 shrink-0 overflow-hidden border border-line">
                                  <HeroPortrait name={row.hero} hero={heroMap.get(row.hero)} />
                                </div>
                                <span className="font-semibold text-ink">{displayName(row.hero)}</span>
                                {row.flexLaneCount >= 2 && (
                                  <span className="border border-blue/40 bg-blue/10 px-1 py-0.5 font-mono text-[9px] font-bold text-blue">
                                    FLEX {row.flexLaneCount}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2 font-mono text-muted">
                              {topLane ? (LANE_SHORT[topLane]?.en ?? topLane) : "—"}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-ink">{row.games}</td>
                            <td className="px-3 py-2 text-right font-mono text-muted">
                              {row.wins}-{row.losses}
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-2">
                                <div className="h-1.5 w-20 bg-panel-2">
                                  <div
                                    className={wr >= 50 ? "h-full bg-good" : "h-full bg-red"}
                                    style={{ width: `${row.decided > 0 ? wr : 0}%` }}
                                  />
                                </div>
                                <span
                                  className={`font-mono font-bold ${
                                    row.decided === 0 ? "text-dim" : wr >= 50 ? "text-good" : "text-red"
                                  }`}
                                >
                                  {wrPct(row.wins, row.decided)}
                                </span>
                              </div>
                            </td>
                            {showAdvanced && (
                              <td className="px-3 py-2 text-right font-mono">
                                <strong className="text-ink">{bayWrPct.toFixed(1)}%</strong>{" "}
                                <span
                                  className={`text-[11px] font-bold ${
                                    row.bayesianDeltaPct >= 0 ? "text-good" : "text-red"
                                  }`}
                                >
                                  ({fmtSignedPct(row.bayesianDeltaPct)})
                                </span>
                              </td>
                            )}
                            <td className="px-3 py-2 text-right font-mono">
                              <div className="text-gold">{p1Pct.toFixed(0)}%</div>
                              {(row.b1Count > 0 || row.r5Count > 0) && (
                                <div className="mt-0.5 flex flex-wrap justify-end gap-x-1.5 text-[10px] leading-tight whitespace-nowrap">
                                  {row.b1Count > 0 && (
                                    <span
                                      className="text-blue/90"
                                      title={t("หยิบเปิดตัวแรกสุดฝั่ง Blue {0} เกม", row.b1Count)}
                                    >
                                      {t("เปิดแรก {0}", row.b1Count)}
                                    </span>
                                  )}
                                  {row.b1Count > 0 && row.r5Count > 0 && (
                                    <span className="text-dim" aria-hidden="true">
                                      ·
                                    </span>
                                  )}
                                  {row.r5Count > 0 && (
                                    <span
                                      className="text-red/90"
                                      title={t("หยิบเป็นตัวสุดท้าย (ไม้ปิด) ฝั่ง Red {0} เกม", row.r5Count)}
                                    >
                                      {t("ปิดท้าย {0}", row.r5Count)}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CollapsibleCard>

              {periodDiff}
            </div>
          )}

          {activeTab === "matchups" && (
            <div className="space-y-4">
              <section id="scrim-matchups" className="grid items-start gap-4 lg:grid-cols-2">
                <DuosCard duos={stats.topDuos} heroMap={heroMap} showAdvanced={showAdvanced} />

                {(() => {
                  const isToughTab = enemyTab === "tough";
                  const activeEnemies = isToughTab ? stats.toughestEnemies : stats.favorableEnemies;
                  const enemyExpandKey = isToughTab ? "teamEnemiesTough" : "teamEnemiesFavorable";
                  const enemyExpanded = isCardExpanded(enemyExpandKey);
                  return (
                    <CollapsibleCard
                      icon={<Swords className={`size-4 ${isToughTab ? "text-red" : "text-good"}`} />}
                      title={t("ผลงานเมื่อเจอฮีโร่ฝั่งตรงข้าม")}
                      headerRight={<span className="font-mono text-[10px] text-dim">{t("เทียบ Win Rate เฉลี่ยทีม")}</span>}
                    >
                      <div
                        role="tablist"
                        aria-label={t("ผลงานเมื่อเจอฮีโร่ฝั่งตรงข้าม")}
                        className="mb-3 grid grid-cols-2 gap-1.5 border border-line bg-bg p-1"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isToughTab}
                          onClick={() => setEnemyTab("tough")}
                          className={`flex min-h-8 items-center justify-center gap-1.5 border px-2 font-display text-xs font-bold transition-colors ${
                            isToughTab
                              ? "border-red/60 bg-red/15 text-red"
                              : "border-transparent text-muted hover:text-ink"
                          }`}
                        >
                          <span>{t("ฮีโร่ที่แพ้ทาง")}</span>
                          <span className="font-mono text-[11px] tabular-nums opacity-85">
                            ({stats.toughestEnemies.length})
                          </span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={!isToughTab}
                          onClick={() => setEnemyTab("favorable")}
                          className={`flex min-h-8 items-center justify-center gap-1.5 border px-2 font-display text-xs font-bold transition-colors ${
                            !isToughTab
                              ? "border-good/60 bg-good/15 text-good"
                              : "border-transparent text-muted hover:text-ink"
                          }`}
                        >
                          <span>{t("รับมือได้ดี")}</span>
                          <span className="font-mono text-[11px] tabular-nums opacity-85">
                            ({stats.favorableEnemies.length})
                          </span>
                        </button>
                      </div>
                      {activeEnemies.length === 0 ? (
                        <p className="text-xs text-dim">
                          {t(isToughTab ? "ยังไม่มีฮีโร่ฝั่งตรงข้ามที่แพ้ทางชัดเจน" : "ยังไม่มีฮีโร่ฝั่งตรงข้ามที่ชนะทางชัดเจน")}
                        </p>
                      ) : (
                        <>
                          <ul className={enemyExpanded ? "max-h-96 space-y-2 overflow-y-auto pr-1" : "space-y-2"}>
                            {(enemyExpanded ? activeEnemies : activeEnemies.slice(0, 8)).map((e) => (
                              <li
                                key={`${enemyTab}-${e.hero}`}
                                className="flex flex-wrap items-center justify-between gap-2 border border-line bg-bg px-2.5 py-2 text-xs"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <div className="size-6 shrink-0 overflow-hidden border border-line">
                                    <HeroPortrait name={e.hero} hero={heroMap.get(e.hero)} />
                                  </div>
                                  <span className="truncate font-semibold text-ink">{displayName(e.hero)}</span>
                                </div>
                                <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                                  <span className={`font-bold ${isToughTab ? "text-red" : "text-good"}`}>
                                    {fmtSignedPct(e.threatDeltaPct)}
                                  </span>
                                  <span className="text-ink">{wrPct(e.ourWins, e.decided)}</span>
                                  <span className="text-[11px] text-dim">
                                    ({e.ourWins}W-{e.ourLosses}L
                                    {showAdvanced && (
                                      <>
                                        {" · "}
                                        {t(isToughTab ? "แพ้ทางจริง" : "ชนะทางจริง")}{" "}
                                        {(isToughTab ? e.probThreatPct : 100 - e.probThreatPct).toFixed(0)}%
                                      </>
                                    )}
                                    )
                                  </span>
                                </div>
                              </li>
                            ))}
                          </ul>
                          <ExpandScrollButton
                            expanded={enemyExpanded}
                            totalCount={activeEnemies.length}
                            previewLimit={8}
                            onToggle={() => toggleCard(enemyExpandKey)}
                          />
                        </>
                      )}
                    </CollapsibleCard>
                  );
                })()}

                <CollapsibleCard
                  icon={<Swords className="size-4 text-gold" />}
                  title={t("สถิติชนเลนตรง (ตัวต่อตัว)")}
                  headerRight={<span className="font-mono text-[10px] text-dim">{t("ความได้เปรียบเลน")}</span>}
                >
                  {stats.laneStrengths.length === 0 && stats.laneWeaknesses.length === 0 ? (
                    <p className="text-xs text-dim">
                      {t("ยังไม่มีข้อมูลการชนเลนตรง (ต้องลงตำแหน่งเลนของฮีโร่อย่างน้อย 2 เกมต่อคู่)")}
                    </p>
                  ) : (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="mb-1.5 font-mono text-[11px] font-bold text-good">{t("คู่เลนที่ได้เปรียบ")}</p>
                          <ul
                            className={
                              isCardExpanded("teamLane") ? "max-h-96 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"
                            }
                          >
                            {(isCardExpanded("teamLane") ? stats.laneStrengths : stats.laneStrengths.slice(0, 6)).map(
                              (m) => (
                                <li
                                  key={`ls-${m.lane}-${m.allyHero}-${m.enemyHero}`}
                                  title={t("มั่นใจได้เปรียบ {0}%", m.probAdvantagePct.toFixed(0))}
                                  className="flex flex-wrap items-center justify-between gap-1.5 border border-line bg-bg px-2 py-1.5 text-[11px]"
                                >
                                  <div className="flex min-w-0 items-center gap-1">
                                    <span className="shrink-0 font-mono text-[10px] font-bold text-gold">
                                      {LANE_SHORT[m.lane]?.en ?? m.lane}
                                    </span>
                                    <div className="size-4.5 shrink-0 overflow-hidden border border-line">
                                      <HeroPortrait name={m.allyHero} hero={heroMap.get(m.allyHero)} />
                                    </div>
                                    <span className="truncate font-semibold text-good">{displayName(m.allyHero)}</span>
                                    <span className="shrink-0 text-[10px] text-dim">›</span>
                                    <div className="size-4.5 shrink-0 overflow-hidden border border-line">
                                      <HeroPortrait name={m.enemyHero} hero={heroMap.get(m.enemyHero)} />
                                    </div>
                                    <span className="truncate font-semibold text-ink">{displayName(m.enemyHero)}</span>
                                  </div>
                                  <span className="shrink-0 font-mono tabular-nums text-good">
                                    {fmtSignedPct(m.counterLiftPct)} ({m.wins}W-{m.losses}L)
                                  </span>
                                </li>
                              ),
                            )}
                          </ul>
                        </div>
                        <div>
                          <p className="mb-1.5 font-mono text-[11px] font-bold text-red">{t("คู่เลนที่เสียเปรียบ")}</p>
                          <ul
                            className={
                              isCardExpanded("teamLane") ? "max-h-96 space-y-1.5 overflow-y-auto pr-1" : "space-y-1.5"
                            }
                          >
                            {(isCardExpanded("teamLane") ? stats.laneWeaknesses : stats.laneWeaknesses.slice(0, 6)).map(
                              (m) => (
                                <li
                                  key={`lw-${m.lane}-${m.allyHero}-${m.enemyHero}`}
                                  title={t("โอกาสเสียเปรียบจริง {0}%", (100 - m.probAdvantagePct).toFixed(0))}
                                  className="flex flex-wrap items-center justify-between gap-1.5 border border-line bg-bg px-2 py-1.5 text-[11px]"
                                >
                                  <div className="flex min-w-0 items-center gap-1">
                                    <span className="shrink-0 font-mono text-[10px] font-bold text-gold">
                                      {LANE_SHORT[m.lane]?.en ?? m.lane}
                                    </span>
                                    <div className="size-4.5 shrink-0 overflow-hidden border border-line">
                                      <HeroPortrait name={m.allyHero} hero={heroMap.get(m.allyHero)} />
                                    </div>
                                    <span className="truncate font-semibold text-red">{displayName(m.allyHero)}</span>
                                    <span className="shrink-0 text-[10px] text-dim">‹</span>
                                    <div className="size-4.5 shrink-0 overflow-hidden border border-line">
                                      <HeroPortrait name={m.enemyHero} hero={heroMap.get(m.enemyHero)} />
                                    </div>
                                    <span className="truncate font-semibold text-ink">{displayName(m.enemyHero)}</span>
                                  </div>
                                  <span className="shrink-0 font-mono tabular-nums text-red">
                                    {fmtSignedPct(m.counterLiftPct)} ({m.wins}W-{m.losses}L)
                                  </span>
                                </li>
                              ),
                            )}
                          </ul>
                        </div>
                      </div>
                      <ExpandScrollButton
                        expanded={isCardExpanded("teamLane")}
                        totalCount={Math.max(stats.laneStrengths.length, stats.laneWeaknesses.length)}
                        previewLimit={6}
                        onToggle={() => toggleCard("teamLane")}
                      />
                    </>
                  )}
                </CollapsibleCard>
              </section>

              <TrioSynergyCard advanced={advancedStats} heroMap={heroMap} />
            </div>
          )}
        </>
      )}
      {showAdvanced && <MethodsReferenceCard />}
    </>
  );
}
