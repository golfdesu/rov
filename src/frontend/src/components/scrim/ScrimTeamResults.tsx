import type { ReactNode } from "react";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import type { ScrimCardToggleProps, ScrimDashboardResultsProps } from "./ScrimDashboardResults";
import { HeroPortrait } from "../HeroPortrait";
import { AnimatedMetric } from "../ui/AnimatedMetric";
import {
  CollapsibleCard,
  TrioSynergyCard,
} from "./ScrimAdvancedCards";
import {
  CiRangeBar,
  DuosCard,
  ExpandScrollButton,
  HeroTableToolbar,
  KpiStrip,
  PhasePickCard,
} from "./ScrimDashboardCards";
import { fmtSignedPct, resolveTopLane, wrPct } from "./scrimPresentation";
import {
  HeroNameCell,
  ScrimBanListColumn,
  SideWinRateBlock,
  WinRateBarCell,
} from "./ScrimSharedSections";
import { ScrimTeamOverview } from "./ScrimTeamOverview";
import { Tabs } from "../ui/Tabs";

type ScrimTeamResultsProps = Pick<
  ScrimDashboardResultsProps,
  | "stats"
  | "opponentFilter"
  | "setOpponentFilter"
  | "heroMap"
  | "advancedStats"
  | "showAdvanced"
  | "filteredHeroRows"
  | "heroControls"
  | "enemyTab"
  | "setEnemyTab"
  | "periodDiff"
> &
  ScrimCardToggleProps & {
  draftDetails: ReactNode;
  sideVerdict: string;
  overallWrPct: number;
};

export function ScrimTeamResults({
  stats,
  opponentFilter,
  setOpponentFilter,
  heroMap,
  advancedStats,
  showAdvanced,
  filteredHeroRows,
  heroControls,
  enemyTab,
  setEnemyTab,
  isCardExpanded,
  toggleCard,
  periodDiff,
  draftDetails,
  sideVerdict,
  overallWrPct,
}: ScrimTeamResultsProps) {
  const { t } = useLanguage();
  const { laneFilter } = heroControls;

  return (
    <>
      {/* Team View Executive KPIs */}
      {showAdvanced ? (
        <section id="scrim-overview" className="grid grid-cols-1 gap-x-8 gap-y-4 border-b border-line pb-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="min-w-0 border-t border-line/50 pt-3">
            <p className="text-xs font-semibold text-muted">{t("จำนวนเกมทั้งหมด")}</p>
            <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
              <AnimatedMetric value={stats.total} />{" "}
              <span className="text-sm font-normal text-dim">({formatMatchCount(t, stats.seriesCount)})</span>
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
              <span className="text-good">
                {stats.wins}W - {stats.losses}L
              </span>
              {stats.ewmaCurrentPct !== null && (
                <span
                  className="clip-chamfer-sm bg-bg px-1.5 py-0.5 text-[11px] text-ink"
                  title={t("ฟอร์มต่อเนื่องล่าสุด {0}%", stats.ewmaCurrentPct.toFixed(1))}
                >
                  {t("ฟอร์มล่าสุด")}:{" "}
                  <strong className={stats.ewmaCurrentPct >= 50 ? "text-good" : "text-red"}>
                    {stats.ewmaCurrentPct.toFixed(1)}%
                  </strong>
                </span>
              )}
            </div>
          </div>

          <div className="min-w-0 border-t border-line/50 pt-3">
            <p className="text-xs font-semibold text-muted">{t("อัตราชนะรวม")}</p>
            <p className="mt-1 font-mono text-5xl leading-none font-extrabold tabular-nums text-gold">
              {stats.decided > 0 ? (
                <AnimatedMetric value={(stats.wins / stats.decided) * 100} format={(n) => `${n.toFixed(1)}%`} />
              ) : (
                wrPct(stats.wins, stats.decided)
              )}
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

          <SideWinRateBlock
            blueWins={stats.blueWins}
            blueDecided={stats.blueDecided}
            blueCi={stats.blueCi}
            redWins={stats.redWins}
            redDecided={stats.redDecided}
            redCi={stats.redCi}
            significant95={stats.sideTest.significant95}
            sideVerdict={sideVerdict}
            animate
            footer={
              stats.seriesWinProb !== null ? (
                <p
                  className="mt-1 font-mono text-[11px] tabular-nums text-muted"
                  title={`${t("เริ่ม Blue:")} ${stats.seriesWinProb.bo5StartBluePct.toFixed(1)}% · ${t("เริ่ม Red:")} ${stats.seriesWinProb.bo5StartRedPct.toFixed(1)}%`}
                >
                  {t("โอกาสปิดแมตช์:")} Bo5{" "}
                  <strong className="text-ink">{stats.seriesWinProb.bo5Pct.toFixed(0)}%</strong> · Bo7{" "}
                  <strong className="text-ink">{stats.seriesWinProb.bo7Pct.toFixed(0)}%</strong>
                </p>
              ) : undefined
            }
          />

          <div className="min-w-0 border-t border-line/50 pt-3">
            <p className="text-xs font-semibold text-muted">{t("คลังฮีโร่ที่ใช้")}</p>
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
            {
              label: t("อัตราชนะรวม"),
              value: stats.decided > 0 ? (
                <AnimatedMetric value={(stats.wins / stats.decided) * 100} format={(n) => `${n.toFixed(1)}%`} />
              ) : (
                wrPct(stats.wins, stats.decided)
              ),
              sub: `${stats.wins}W-${stats.losses}L`,
              valueClass: "text-gold",
            },
            { label: t("จำนวนเกม"), value: <AnimatedMetric value={stats.total} />, sub: formatMatchCount(t, stats.seriesCount) },
            {
              label: t("ฝั่งน้ำเงิน"),
              value: stats.blueDecided > 0 ? (
                <AnimatedMetric value={(stats.blueWins / stats.blueDecided) * 100} format={(n) => `${Math.round(n)}%`} />
              ) : "—",
              sub: `${stats.blueWins}/${stats.blueDecided}`,
              valueClass: "text-blue",
            },
            {
              label: t("ฝั่งแดง"),
              value: stats.redDecided > 0 ? (
                <AnimatedMetric value={(stats.redWins / stats.redDecided) * 100} format={(n) => `${Math.round(n)}%`} />
              ) : "—",
              sub: `${stats.redWins}/${stats.redDecided}`,
              valueClass: "text-red",
            },
            { label: t("ฮีโร่ที่ใช้"), value: <AnimatedMetric value={stats.uniqueHeroCount} />, sub: t("ตัว") },
          ]}
        />
      )}

      <div data-report="overview" tabIndex={-1} className="space-y-4 scroll-mt-14 outline-none xl:scroll-mt-4">
        <ScrimTeamOverview
          stats={stats}
          opponentFilter={opponentFilter}
          setOpponentFilter={setOpponentFilter}
          heroMap={heroMap}
          advancedStats={advancedStats}
          showAdvanced={showAdvanced}
        />
      </div>

      <div data-report="draft" tabIndex={-1} className="space-y-4 scroll-mt-14 outline-none xl:scroll-mt-4">
        <section id="scrim-draft" className="grid grid-cols-1 gap-4 lg:scroll-mt-16 lg:grid-cols-2">
            <PhasePickCard
              phase1Top={stats.phase1Top}
              phase2Top={stats.phase2Top}
              heroMap={heroMap}
              previewLimit={9}
              showAdvanced={showAdvanced}
            />

            <CollapsibleCard
              title={t("การแบน")}
            >
              <div className="space-y-3">
                <div className="grid gap-4 sm:grid-cols-2">
                  <ScrimBanListColumn
                    title={t("โดนคู่แข่งแบนใส่บ่อยสุด")}
                    titleClass="text-red"
                    expanded={isCardExpanded("teamBans")}
                    heroMap={heroMap}
                    items={stats.bansAgainstUs.map((b) => ({
                      key: `bu-${b.hero}`,
                      hero: b.hero,
                      primary: String(b.total),
                      primaryClass: "text-red",
                      secondary: `(P1:${b.p1}/P2:${b.p2})`,
                    }))}
                  />
                  <ScrimBanListColumn
                    title={t("ตัวที่ทีมเราแบนทิ้งบ่อยสุด")}
                    titleClass="text-muted"
                    expanded={isCardExpanded("teamBans")}
                    heroMap={heroMap}
                    items={stats.bansByUs.map((b) => ({
                      key: `bo-${b.hero}`,
                      hero: b.hero,
                      primary: String(b.total),
                      primaryClass: "text-ink",
                      secondary: `(P1:${b.p1}/P2:${b.p2})`,
                    }))}
                  />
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
                      <p className="text-xs font-semibold text-gold">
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
                          ? "grid max-h-64 grid-cols-1 gap-x-6 overflow-y-auto pr-1 sm:grid-cols-2"
                          : "grid grid-cols-1 gap-x-6 sm:grid-cols-2"
                      }
                    >
                      {(isCardExpanded("protectiveBans")
                        ? stats.protectiveBans
                        : stats.protectiveBans.slice(0, 6)
                      ).map((pb) => (
                        <div
                          key={`${pb.pickedHero}-${pb.bannedHero}`}
                          title={t("บ่อยกว่าปกติ {0} เท่า", pb.banLift.toFixed(1))}
                          className="inline-flex max-w-full flex-wrap items-center gap-1.5 border-b border-line/50 py-1.5 text-xs"
                        >
                          <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                            <HeroPortrait name={pb.pickedHero} hero={heroMap.get(pb.pickedHero)} />
                          </div>
                          <strong className="font-brand font-semibold text-ink">{displayName(pb.pickedHero)}</strong>
                          <span className="font-mono tabular-nums text-[11px] text-dim">→ {t("แบน")}</span>
                          <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden border border-red/50">
                            <HeroPortrait name={pb.bannedHero} hero={heroMap.get(pb.bannedHero)} />
                          </div>
                          <strong className="font-brand font-semibold text-red">{displayName(pb.bannedHero)}</strong>
                          <span className="ml-0.5 font-mono tabular-nums text-[11px] font-bold text-gold">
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

      <div data-report="heroes" tabIndex={-1} className="space-y-4 scroll-mt-14 outline-none xl:scroll-mt-4">
        <CollapsibleCard
          as="section"
          id="scrim-heroes"
            className="lg:scroll-mt-16"
            title={`${t("ฮีโร่ทั้งหมดของทีม")} (${filteredHeroRows.length})`}
          >
            <HeroTableToolbar {...heroControls} includeDeltaSort />

            <div className="min-w-0 max-h-[32rem] overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 border-b border-line bg-panel font-display text-[11px] text-muted font-semibold">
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
                <tbody className="divide-y divide-line/50">
                  {filteredHeroRows.map((row) => {
                    const topLane = resolveTopLane(row.lanes, laneFilter);
                    const p1Pct = (row.phase1Count / row.games) * 100;
                    const bayWrPct = row.bayesianWr * 100;
                    return (
                      <tr key={row.hero} className="hover:bg-panel-2/40">
                        <HeroNameCell hero={row.hero} flexLaneCount={row.flexLaneCount} heroMap={heroMap} />
                        <td className="px-3 py-2 font-mono tabular-nums text-muted">
                          {topLane ? (LANE_SHORT[topLane]?.en ?? topLane) : "—"}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-ink">{row.games}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-muted">
                          {row.wins}-{row.losses}
                        </td>
                        <WinRateBarCell wins={row.wins} decided={row.decided} />
                        {showAdvanced && (
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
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
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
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

      <div data-report="matchups" tabIndex={-1} className="space-y-4 scroll-mt-14 outline-none xl:scroll-mt-4">
        <section id="scrim-matchups" className="grid gap-4 lg:scroll-mt-16 lg:grid-cols-2">
            <DuosCard duos={stats.topDuos} heroMap={heroMap} showAdvanced={showAdvanced} />

            {(() => {
              const isToughTab = enemyTab === "tough";
              const activeEnemies = isToughTab ? stats.toughestEnemies : stats.favorableEnemies;
              const enemyExpandKey = isToughTab ? "teamEnemiesTough" : "teamEnemiesFavorable";
              const enemyExpanded = isCardExpanded(enemyExpandKey);
              return (
                <CollapsibleCard
                  title={t("เจอฮีโร่ฝั่งตรงข้าม")}
                  headerRight={<span className="text-xs text-dim">{t("เทียบ Win Rate เฉลี่ยทีม")}</span>}
                >
                  <Tabs
                    size="sm"
                    label={t("เจอฮีโร่ฝั่งตรงข้าม")}
                    value={isToughTab ? "tough" : "favorable"}
                    onChange={setEnemyTab}
                    className="mb-3"
                    items={[
                      { key: "tough", tone: "red", label: <><span>{t("ฮีโร่ที่แพ้ทาง")}</span><span className="font-mono text-[11px] tabular-nums opacity-85"> ({stats.toughestEnemies.length}) </span></> },
                      { key: "favorable", tone: "good", label: <><span>{t("รับมือได้ดี")}</span><span className="font-mono text-[11px] tabular-nums opacity-85"> ({stats.favorableEnemies.length}) </span></> },
                    ]}
                  />
                  {activeEnemies.length === 0 ? (
                    <p className="text-xs text-dim">
                      {t(isToughTab ? "ยังไม่มีฮีโร่ฝั่งตรงข้ามที่แพ้ทางชัดเจน" : "ยังไม่มีฮีโร่ฝั่งตรงข้ามที่ชนะทางชัดเจน")}
                    </p>
                  ) : (
                    <>
                      <ul className={enemyExpanded ? "max-h-96 overflow-y-auto pr-1" : ""}>
                        {(enemyExpanded ? activeEnemies : activeEnemies.slice(0, 8)).map((e) => (
                          <li
                            key={`${enemyTab}-${e.hero}`}
                            className="flex flex-wrap items-center justify-between gap-2 border-b border-line/50 px-1 py-2 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                                <HeroPortrait name={e.hero} hero={heroMap.get(e.hero)} />
                              </div>
                              <span className="font-brand truncate font-semibold text-ink">{displayName(e.hero)}</span>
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
          </section>

          <CollapsibleCard
            title={t("การชนเลน")}
            headerRight={<span className="text-xs text-dim">{t("ความได้เปรียบเลน")}</span>}
          >
            {stats.laneStrengths.length === 0 && stats.laneWeaknesses.length === 0 ? (
              <p className="text-xs text-dim">
                {t("ยังไม่มีคู่ฮีโร่ที่ชนเลนกันครบ 2 เกม")}
              </p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="border-t-2 border-line pt-2.5">
                    <p className="mb-1.5 text-xs font-semibold text-good">{t("คู่เลนที่ได้เปรียบ")}</p>
                    <ul
                      className={
                        isCardExpanded("teamLane") ? "max-h-96 overflow-y-auto pr-1" : ""
                      }
                    >
                      {(isCardExpanded("teamLane") ? stats.laneStrengths : stats.laneStrengths.slice(0, 6)).map(
                        (m) => (
                          <li
                            key={`ls-${m.lane}-${m.allyHero}-${m.enemyHero}`}
                            title={t("มั่นใจได้เปรียบ {0}%", m.probAdvantagePct.toFixed(0))}
                            className="flex flex-wrap items-center justify-between gap-1.5 border-b border-line/50 px-1 py-1.5 text-[11px]"
                          >
                            <div className="flex min-w-0 items-center gap-1">
                              <span className="shrink-0 font-mono tabular-nums text-[10px] font-bold text-gold">
                                {LANE_SHORT[m.lane]?.en ?? m.lane}
                              </span>
                              <div className="clip-chamfer-sm size-4.5 shrink-0 overflow-hidden">
                                <HeroPortrait name={m.allyHero} hero={heroMap.get(m.allyHero)} />
                              </div>
                              <span className="font-brand truncate font-semibold text-good">{displayName(m.allyHero)}</span>
                              <span className="shrink-0 text-[10px] text-dim">›</span>
                              <div className="clip-chamfer-sm size-4.5 shrink-0 overflow-hidden">
                                <HeroPortrait name={m.enemyHero} hero={heroMap.get(m.enemyHero)} />
                              </div>
                              <span className="font-brand truncate font-semibold text-ink">{displayName(m.enemyHero)}</span>
                            </div>
                            <span className="shrink-0 font-mono tabular-nums text-good">
                              {fmtSignedPct(m.counterLiftPct)} ({m.wins}W-{m.losses}L)
                            </span>
                          </li>
                        ),
                      )}
                    </ul>
                  </div>
                  <div className="border-t-2 border-line pt-2.5">
                    <p className="mb-1.5 text-xs font-semibold text-red">{t("คู่เลนที่เสียเปรียบ")}</p>
                    <ul
                      className={
                        isCardExpanded("teamLane") ? "max-h-96 overflow-y-auto pr-1" : ""
                      }
                    >
                      {(isCardExpanded("teamLane") ? stats.laneWeaknesses : stats.laneWeaknesses.slice(0, 6)).map(
                        (m) => (
                          <li
                            key={`lw-${m.lane}-${m.allyHero}-${m.enemyHero}`}
                            title={t("โอกาสเสียเปรียบจริง {0}%", (100 - m.probAdvantagePct).toFixed(0))}
                            className="flex flex-wrap items-center justify-between gap-1.5 border-b border-line/50 px-1 py-1.5 text-[11px]"
                          >
                            <div className="flex min-w-0 items-center gap-1">
                              <span className="shrink-0 font-mono tabular-nums text-[10px] font-bold text-gold">
                                {LANE_SHORT[m.lane]?.en ?? m.lane}
                              </span>
                              <div className="clip-chamfer-sm size-4.5 shrink-0 overflow-hidden">
                                <HeroPortrait name={m.allyHero} hero={heroMap.get(m.allyHero)} />
                              </div>
                              <span className="font-brand truncate font-semibold text-red">{displayName(m.allyHero)}</span>
                              <span className="shrink-0 text-[10px] text-dim">‹</span>
                              <div className="clip-chamfer-sm size-4.5 shrink-0 overflow-hidden">
                                <HeroPortrait name={m.enemyHero} hero={heroMap.get(m.enemyHero)} />
                              </div>
                              <span className="font-brand truncate font-semibold text-ink">{displayName(m.enemyHero)}</span>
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

          <TrioSynergyCard advanced={advancedStats} heroMap={heroMap} />
      </div>
    </>
  );
}
