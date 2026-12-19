import { ChevronRight, } from "@keyline-icons/react/sharp";
import type { ReactNode } from "react";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import type { LaneKey } from "../../types/draft";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import type { ScrimCardToggleProps, ScrimDashboardResultsProps } from "./ScrimDashboardResults";
import { HeroPortrait } from "../HeroPortrait";
import {
  CollapsibleCard,
  CompArchetypeCard,
  PositionalPoolCard,
  TrioSynergyCard,
} from "./ScrimAdvancedCards";
import {
  DuosCard,
  ExpandScrollButton,
  HeroTableToolbar,
  KpiStrip,
  PhasePickCard,
} from "./ScrimDashboardCards";
import { fmtSignedPct, wrPct } from "./scrimPresentation";

type ScrimAllTeamsResultsProps = Pick<
  ScrimDashboardResultsProps,
  | "allStats"
  | "heroMap"
  | "advancedStats"
  | "showAdvanced"
  | "activeTab"
  | "selectSpecificTeam"
  | "filteredAllHeroRows"
  | "heroControls"
  | "periodDiff"
> &
  ScrimCardToggleProps & {
  allStats: NonNullable<ScrimDashboardResultsProps["allStats"]>;
  tabs: ReactNode;
  draftDetails: ReactNode;
  sideVerdict: string;
};

export function ScrimAllTeamsResults({
  allStats,
  heroMap,
  advancedStats,
  showAdvanced,
  activeTab,
  selectSpecificTeam,
  filteredAllHeroRows,
  heroControls,
  isCardExpanded,
  toggleCard,
  periodDiff,
  tabs,
  draftDetails,
  sideVerdict,
}: ScrimAllTeamsResultsProps) {
  const { t } = useLanguage();
  const { laneFilter } = heroControls;

  return (
    <>
      {/* All Teams Executive KPIs */}
      {showAdvanced ? (
        <section
          id="scrim-overview"
          aria-label={t("ภาพรวมทัวร์นาเมนต์")}
          className="grid grid-cols-1 gap-x-8 gap-y-4 border-b border-line pb-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          <div className="min-w-0 border-t border-line/50 pt-3">
            <p className="text-xs font-semibold text-muted">{t("จำนวนเกมทั้งหมด")}</p>
            <p className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-ink">
              {allStats.total}{" "}
              <span className="text-sm font-normal text-dim">({formatMatchCount(t, allStats.seriesCount)})</span>
            </p>
            <p className="mt-1.5 font-mono text-xs tabular-nums text-muted">
              {t("ลงผลแล้ว {0}/{1} เกม", allStats.decided, allStats.total)} ·{" "}
              <strong className="text-gold">{allStats.teamRows.length}</strong> {t("ทีม")}
            </p>
          </div>

          <div className="min-w-0 border-t border-line/50 pt-3">
            <p className="text-xs font-semibold text-muted">{t("อัตราชนะแยกฝั่ง")}</p>
            <div className="mt-2 flex items-baseline justify-between gap-3">
              <div>
                <span className="font-mono tabular-nums text-xs font-bold text-blue">BLUE </span>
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
                <span className="font-mono tabular-nums text-xs font-bold text-red">RED </span>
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
              className={`mt-2 font-mono tabular-nums text-[11px] ${allStats.sideTest.significant95 ? "font-bold text-gold" : "text-dim"}`}
            >
              {t(sideVerdict)}
            </p>
          </div>

          <div className="min-w-0 border-t border-line/50 pt-3">
            <p className="text-xs font-semibold text-muted">{t("คลังฮีโร่ที่ใช้")}</p>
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

          <div className="min-w-0 border-t border-line/50 pt-3">
            <p className="text-xs font-semibold text-muted">{t("ทีมผลงานเด่นสุด")}</p>
            {(() => {
              const topTeam = allStats.teamRows.find((r) => r.decided >= 2) ?? allStats.teamRows[0];
              if (!topTeam) return <p className="mt-2 font-mono tabular-nums text-sm text-dim">—</p>;
              return (
                <>
                  <div className="mt-1 flex items-baseline justify-between gap-2">
                    <span className="truncate font-brand text-xl font-bold text-gold">{topTeam.team}</span>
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
                    className="clip-chamfer-sm mt-2 inline-flex min-h-7 items-center border border-transparent bg-gold/10 px-2.5 font-display text-[11px] font-bold text-gold hover:bg-gold/20"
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
              label: t("ฝั่งน้ำเงินชนะ"),
              value: `${Math.round((allStats.blueWins / Math.max(1, allStats.decided)) * 100)}%`,
              valueClass: "text-blue",
            },
            {
              label: t("ฝั่งแดงชนะ"),
              value: `${Math.round((allStats.redWins / Math.max(1, allStats.decided)) * 100)}%`,
              valueClass: "text-red",
            },
            { label: t("ฮีโร่ที่ใช้"), value: String(allStats.uniqueHeroCount), sub: t("ตัว") },
            { label: t("ทีม"), value: String(allStats.teamRows.length) },
          ]}
        />
      )}

      {tabs}

      {activeTab === "overview" && (
        <div className="space-y-4">
          <section id="scrim-form" className="space-y-4 lg:scroll-mt-16">
            <CollapsibleCard
              className="min-w-0"
              title={t("ฝั่งที่ชนะตามเกมในซีรีส์ (G1–G7)")}
              headerRight={<span className="font-mono tabular-nums text-[11px] text-dim">Blue % / Red %</span>}
            >
              <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
                {[1, 2, 3, 4, 5, 6, 7].map((gNum) => {
                  const row = allStats.byGameNum.get(gNum);
                  const hasData = Boolean(row && row.decided > 0);
                  const bluePct = row && row.decided > 0 ? (row.blueWins / row.decided) * 100 : 50;
                  return (
                    <div
                      key={gNum}
                      className="flex min-w-0 flex-col justify-between border-t-2 border-line pt-2.5"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                        <span className="font-bold text-gold">
                          G{gNum}
                          {gNum === 7 ? " Ult" : ""}
                        </span>
                        <span className="text-dim">{row?.total ?? 0}g</span>
                      </div>
                      <div className="my-2 flex h-20 items-end justify-center px-1 border-b border-line">
                        {hasData ? (
                          <div className="flex h-full w-full max-w-10 flex-col overflow-hidden rounded-t-[1px]">
                            <div className="bg-red/75" style={{ height: `${100 - bluePct}%` }} />
                            <div className="bg-blue/85" style={{ height: `${bluePct}%` }} />
                          </div>
                        ) : (
                          <div className="h-[4%] w-full max-w-10 bg-line" />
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
              className="min-w-0"
              title={t("อันดับทีม")}
              headerRight={<span className="text-xs text-dim">{t("คลิกเพื่อดูรายทีม")}</span>}
            >
              <div className="min-w-0 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 border-b border-line bg-panel font-display text-[11px] text-muted font-semibold">
                    <tr>
                      <th className="px-2.5 py-1.5">{t("ทีม")}</th>
                      <th className="px-2.5 py-1.5 text-right">{t("เกม")}</th>
                      <th className="px-2.5 py-1.5 text-right">W - L</th>
                      <th className="px-2.5 py-1.5 text-right">WR%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/50">
                    {allStats.teamRows.map((row) => (
                      <tr key={row.team} className="transition-colors hover:bg-line">
                        <td className="px-2.5 py-1">
                          <button
                            type="button"
                            onClick={() => selectSpecificTeam(row.team)}
                            className="clip-chamfer-sm inline-flex min-h-7 w-full items-center gap-1 text-left font-display font-bold text-ink hover:text-gold"
                          >
                            <span className="truncate font-brand">{row.team}</span>
                            <span className="font-mono tabular-nums text-[10px] font-normal text-dim">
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
          <section id="scrim-draft" className="grid grid-cols-1 gap-4 lg:scroll-mt-16 lg:grid-cols-2">
            <PhasePickCard
              phase1Top={allStats.phase1Top}
              phase2Top={allStats.phase2Top}
              heroMap={heroMap}
              previewLimit={6}
              showAdvanced={showAdvanced}
            />

            <CollapsibleCard
              title={t("ฮีโร่ที่ถูกแบนและแย่งหยิบ")}
            >
              <div className="space-y-3">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="border-t-2 border-line pt-2.5">
                    <p className="mb-2 text-xs font-semibold text-red">{t("ฮีโร่ที่ถูกแบนบ่อย")}</p>
                    <ul
                      className={
                        isCardExpanded("allBans") ? "max-h-80 overflow-y-auto pr-1" : ""
                      }
                    >
                      {(isCardExpanded("allBans") ? allStats.topBans : allStats.topBans.slice(0, 6)).map((b) => (
                        <li
                          key={`tb-${b.hero}`}
                          className="flex items-center justify-between gap-2 border-b border-line/50 px-1 py-1.5 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                              <HeroPortrait name={b.hero} hero={heroMap.get(b.hero)} />
                            </div>
                            <span className="font-brand truncate font-semibold text-ink">{displayName(b.hero)}</span>
                          </div>
                          <span className="shrink-0 font-mono tabular-nums text-muted">
                            <strong className="text-red">{b.total}</strong>{" "}
                            <span className="text-[10px] text-dim">
                              (P1:{b.p1}/P2:{b.p2})
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="border-t-2 border-line pt-2.5">
                    <p className="mb-2 text-xs font-semibold text-gold">{t("Contest Rate สูงสุด")}</p>
                    <ul
                      className={
                        isCardExpanded("allBans") ? "max-h-80 overflow-y-auto pr-1" : ""
                      }
                    >
                      {(isCardExpanded("allBans") ? allStats.topContested : allStats.topContested.slice(0, 6)).map(
                        (h) => (
                          <li
                            key={`tc-${h.hero}`}
                            className="flex items-center justify-between gap-2 border-b border-line/50 px-1 py-1.5 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                                <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                              </div>
                              <span className="font-brand truncate font-semibold text-ink">{displayName(h.hero)}</span>
                            </div>
                            <span className="shrink-0 font-mono tabular-nums text-muted">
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
            className="lg:scroll-mt-16"
            title={`${t("ฮีโร่ทั้งหมด")} (${filteredAllHeroRows.length})`}
          >
            <HeroTableToolbar {...heroControls} includeContestSort />
            <div className="min-w-0 max-h-[32rem] overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 border-b border-line bg-panel font-display text-[11px] text-muted font-semibold">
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
                <tbody className="divide-y divide-line/50">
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
                            <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                              <HeroPortrait name={row.hero} hero={heroMap.get(row.hero)} />
                            </div>
                            <span className="font-brand font-semibold text-ink">{displayName(row.hero)}</span>
                            {row.flexLaneCount >= 2 && (
                              <span className="clip-chamfer-sm border border-transparent bg-blue/10 px-1 py-0.5 font-display text-[9px] font-bold text-blue">
                                FLEX {row.flexLaneCount}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-muted">
                          {topLane ? (LANE_SHORT[topLane]?.en ?? topLane) : "—"}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-ink">{row.games}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-red">{row.bans}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-gold">{row.contestPct.toFixed(0)}%</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-muted">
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
                              className={`font-mono tabular-nums font-bold ${row.decided === 0 ? "text-dim" : wr >= 50 ? "text-good" : "text-red"}`}
                            >
                              {wrPct(row.wins, row.decided)}
                            </span>
                          </div>
                        </td>
                        {showAdvanced && (
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-ink">
                            {(row.bayesianWr * 100).toFixed(1)}%
                          </td>
                        )}
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-gold">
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
          <section id="scrim-matchups" className="grid gap-4 lg:scroll-mt-16 lg:grid-cols-2">
            <DuosCard duos={allStats.topDuos} heroMap={heroMap} showAdvanced={showAdvanced} />

            <CollapsibleCard
              title={t("การชนเลน")}
              badge={
                allStats.laneStrengths.length > 8 ? (
                  <span className="font-mono tabular-nums text-[11px] text-dim">({allStats.laneStrengths.length})</span>
                ) : undefined
              }
              headerRight={<span className="text-xs text-dim">{t("ความได้เปรียบเลน")}</span>}
            >
              {allStats.laneStrengths.length === 0 ? (
                <p className="text-xs text-dim">
                  {t("ยังไม่มีคู่ฮีโร่ที่ชนเลนกันครบ 2 เกม")}
                </p>
              ) : (
                <>
                  <ul
                    className={
                      isCardExpanded("allLane") ? "max-h-96 overflow-y-auto pr-1" : ""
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
                          className="flex flex-wrap items-center justify-between gap-2 border-b border-line/50 px-1 py-1.5 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="shrink-0 font-mono tabular-nums text-[10px] font-bold text-gold">
                              {LANE_SHORT[m.lane]?.en ?? m.lane}
                            </span>
                            <div className="clip-chamfer-sm size-5 shrink-0 overflow-hidden">
                              <HeroPortrait name={m.allyHero} hero={heroMap.get(m.allyHero)} />
                            </div>
                            <span className="font-brand truncate font-semibold text-good">{displayName(m.allyHero)}</span>
                            <span className="shrink-0 text-[10px] text-dim">{t("ชนะทาง")}</span>
                            <div className="clip-chamfer-sm size-5 shrink-0 overflow-hidden">
                              <HeroPortrait name={m.enemyHero} hero={heroMap.get(m.enemyHero)} />
                            </div>
                            <span className="font-brand truncate font-semibold text-ink">{displayName(m.enemyHero)}</span>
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
  );
}
