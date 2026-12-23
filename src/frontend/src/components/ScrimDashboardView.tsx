import { FileText, Gift, RotateCcw, Share2 } from "@keyline-icons/react/sharp";
import { lazy, Suspense, useRef, useState } from "react";
import { getGameSeriesKey } from "../utils/draft";
import { localCalendarDate, recordedGameTime } from "../utils/scrimStats";
import { Alert } from "./Alert";
import { PeriodDiffCard } from "./scrim/ScrimAdvancedCards";
import { SampleSizeNotice } from "./scrim/ScrimDashboardCards";
import { ScrimDashboardResults } from "./scrim/ScrimDashboardResults";
import { FILTER_CONTROL_CLASS, type DatePreset } from "./scrim/scrimFilters";
import { SCRIM_TABS } from "./scrim/scrimPresentation";
import { SeriesPicker } from "./scrim/ScrimSeriesPicker";
import { StableButtonLabel } from "./StableButtonLabel";
import { Button, ButtonLink } from "./ui/Button";
import { findActiveReportSection, scrollToReportSection, SectionJumpNav } from "./ui/SectionJumpNav";
import { Select } from "./ui/Select";
import { TextInput } from "./ui/TextInput";
import { EmptyState } from "./ui/EmptyState";
import { handleSpaLinkClick } from "../utils/navigation";
import { trackTelemetryEvent } from "../utils/telemetry";
import { usePlanCatalog } from "../utils/planCatalog";
import { useScrimDashboard, type ScrimDashboardViewProps, ALL_TOURNAMENTS, resolveSampleDatasetId } from "./scrim/useScrimDashboard";

const ScoutingReportModal = lazy(() =>
  import("./scrim/ScoutingReportModal").then((m) => ({ default: m.ScoutingReportModal })),
);
const ScrimShareModal = lazy(() =>
  import("./scrim/ScrimShareModal").then((m) => ({ default: m.ScrimShareModal })),
);

function isSampleTournamentId(value: string): boolean {
  return value === "rpl-2026-winter" || value === "rpl-2026-summer" || value === "sample-league-2026";
}

export function ScrimDashboardView({
  personalGames,
  heroMap,
  isPaid,
  isAuthenticated = true,
  teamHistoryEnabled,
  freePromoUntil,
  defaultTeamName,
  onStartPrepDraft,
  onOpenAuthModal,
}: ScrimDashboardViewProps) {
  const { limits: { paid_history: paidHistoryLimit } } = usePlanCatalog();
  const scrollRoot = useRef<HTMLElement | null>(null);
  const [activeSection, setActiveSection] = useState<string>("overview");
  const {
    t,
    demoPromoActive,
    demoPromoShortDate,
    source,
    setSource,
    enemyTab,
    setEnemyTab,
    reportOpen,
    setReportOpen,
    shareOpen,
    setShareOpen,
    team,
    teamGames,
    teamStatus,
    setSelectedTeam,
    setAllTeamsSelected,
    opponentFilter,
    setOpponentFilter,
    tournamentFilter,
    setTournamentFilter,
    setSeriesFilter,
    datePreset,
    setDatePreset,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    availableTags,
    tagFilter,
    setTagFilter,
    noteSearch,
    setNoteSearch,
    setToday,
    laneFilter,
    setLaneFilter,
    heroSearch,
    setHeroSearch,
    sortBy,
    setSortBy,
    showAdvanced,
    setShowAdvanced,
    samplePeriodMode,
    setSamplePeriodMode,
    setSampleReload,
    demoMode,
    showSampleData,
    canLoadTeamHistory,
    showTeamHistory,
    activeSampleDataset,
    sampleData,
    sampleTournamentOptions,
    sampleLoading,
    sampleError,
    reloadTeamHistory,
    activeGames,
    personalTournaments,
    teamTournaments,
    personalHasUnassigned,
    teamHasUnassigned,
    tournaments,
    activeTournament,
    tournamentGames,
    teamNames,
    focusTeam,
    allTeamsMode,
    opponents,
    seriesOptions,
    activeSeries,
    invalidDateRange,
    scopeMatchesTeam,
    scopedGames,
    undatedExcludedCount,
    stats,
    allStats,
    advancedStats,
    displayScopedCount,
    sampleTotalCount,
    modalPeriodDiff,
    effectiveSortBy,
    filteredHeroRows,
    filteredAllHeroRows,
    insights,
    openInsight,
    hasActiveFilters,
    resetFilters,
    enterSampleSource,
    selectSpecificTeam,
    canShareCard,
    shareCardData,
  } = useScrimDashboard({
    personalGames,
    heroMap,
    isPaid,
    teamHistoryEnabled,
    freePromoUntil,
  });

  const scrimSections = [
    ...SCRIM_TABS.map(([id, label]) => ({ id, title: t(label) })),
    ...(showAdvanced ? [{ id: "methods", title: t("วิธีคำนวณ") }] : []),
  ];
  const currentSection = scrimSections.some((s) => s.id === activeSection) ? activeSection : "overview";
  const jumpToSection = (id: string) => {
    scrollToReportSection(scrollRoot.current, id);
    setActiveSection(id);
  };
  const handleOpenInsight = (insight: Parameters<typeof openInsight>[0]) => {
    openInsight(insight);
    setActiveSection(insight.tab);
    scrollToReportSection(scrollRoot.current, insight.tab);
  };

  return (
    <main
      ref={scrollRoot}
      onScroll={(event) => setActiveSection(findActiveReportSection(event.currentTarget, "overview"))}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-bg px-3 pt-4 pb-20 sm:px-6 sm:pt-5 lg:pb-24"
    >
      <div className="mx-auto max-w-[1600px] space-y-5">
        {/* Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-brand text-base font-bold tracking-wide text-ink sm:text-xl">
                  {t("วิเคราะห์ซ้อมทีม")}
                </h1>
                <span className="text-[11px] font-semibold text-dim">
                  Beta
                </span>
              </div>
              <p className="text-xs text-muted">
                {t("อัตราชนะ ฟอร์ม คอมโบ และคู่แข่งของทีม")}
              </p>
            </div>

          {displayScopedCount > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {!__DRAFT_ONLY__ && (
                <Button size="sm" icon={Share2} onClick={() => setShareOpen(true)} title={t("แชร์รูปสถิติ")} disabled={!canShareCard}>
                  <StableButtonLabel message="แชร์รูป" />
                </Button>
              )}
              {/* The page's one gold action is the match brief, unless the sample banner below offers the upgrade. */}
              <Button
                size="sm"
                variant={demoMode ? "secondary" : "primary"}
                icon={FileText}
                bold
                onClick={() => {
                  trackTelemetryEvent("feat_scouting_pdf");
                  trackTelemetryEvent("feat_scouting_report");
                  setReportOpen(true);
                }}
              >
                <StableButtonLabel message="สรุปแผน" />
              </Button>
            </div>
          )}
        </header>

        {demoMode ? (
          <section
            aria-label={t("โหมดตัวอย่าง · ดูอย่างเดียว · {0} เกม", sampleTotalCount)}
            className="clip-chamfer-sm flex flex-wrap items-center justify-between gap-3 bg-gold/[0.07] px-4 py-3"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="font-display text-sm font-bold text-gold">
                {t("โหมดตัวอย่าง · ดูอย่างเดียว · {0} เกม", sampleTotalCount)}
              </p>
              <p className="text-xs text-muted">
                {personalGames.length > 0
                  ? t("คุณมีประวัติบันทึกไว้แล้ว {0} เกม — อัปเกรดเป็น Pro, Duo หรือ Business เพื่อวิเคราะห์ข้อมูลจริงของคุณทันที", personalGames.length)
                  : t("ลองกดกรองทีม คู่แข่ง เลน และช่วงวันที่ได้เต็มที่ · อัปเกรดเพื่อวิเคราะห์ข้อมูลดราฟต์ของคุณเองสูงสุด {0} เกม", paidHistoryLimit)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {demoPromoActive &&
                (!isAuthenticated && onOpenAuthModal ? (
                  <Button size="sm" variant="primary" icon={Gift} onClick={onOpenAuthModal} className="w-full px-4 sm:w-auto">
                    <span>{t("รับ Pro ฟรีถึง {0}", demoPromoShortDate)}</span>
                  </Button>
                ) : (
                  <ButtonLink
                    href="/plans"
                    onClick={(e) => handleSpaLinkClick(e, "/plans")}
                    size="sm"
                    variant="primary"
                    icon={Gift}
                    className="w-full px-4 sm:w-auto"
                  >
                    <span>{t("รับ Pro ฟรีถึง {0}", demoPromoShortDate)}</span>
                  </ButtonLink>
                ))}
              {!isAuthenticated && onOpenAuthModal ? (
                <Button
                  size="sm"
                  variant={demoPromoActive ? "ghost" : "primary"}
                  bold
                  onClick={onOpenAuthModal}
                  className="w-full px-4 sm:w-auto"
                >
                  <StableButtonLabel message="เข้าสู่ระบบ" className="inline-grid text-center" />
                </Button>
              ) : (
                <ButtonLink
                  href="/plans"
                  onClick={(e) => handleSpaLinkClick(e, "/plans")}
                  size="sm"
                  variant={demoPromoActive ? "ghost" : "primary"}
                  bold
                  className="w-full px-4 sm:w-auto"
                >
                  <StableButtonLabel message="ดูแพ็ก" className="inline-grid text-center" />
                </ButtonLink>
              )}
            </div>
          </section>
        ) : source === "sample" && (
          <section
            aria-label={t("ข้อมูลตัวอย่าง")}
            className="clip-chamfer-sm bg-gold/[0.07] px-4 py-2.5 text-xs text-muted"
          >
            <span>
              {t("กำลังดูข้อมูลตัวอย่าง ({0} เกม, ดูอย่างเดียว) — เลือกทัวร์นาเมนต์อื่นเพื่อดูข้อมูลจริงของคุณ", sampleTotalCount)}
            </span>
          </section>
        )}

        {(isPaid || demoMode) && (
          <div className="relative isolate z-30 min-w-0 space-y-2.5 p-3 before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:clip-chamfer before:surface-card before:border before:border-line/60 before:bg-panel">
            <div
              role="group"
              aria-label={t("กรองเกม")}
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:flex lg:flex-wrap lg:items-end"
            >
              {(tournaments.length > 0 || !demoMode) && (
                <label className="col-span-2 grid min-w-0 gap-1 text-xs text-muted sm:col-span-1 lg:min-w-[180px] lg:flex-1">
                  <span className="truncate font-display text-[11px] font-semibold">{t("ทัวร์นาเมนต์")}</span>
                  <Select
                    className="w-full border-transparent"
                    value={showSampleData ? activeSampleDataset : `${showTeamHistory ? "team" : "personal"}:${activeTournament}`}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (!demoMode) {
                        if (isSampleTournamentId(value)) {
                          const nextDataset = resolveSampleDatasetId(value);
                          if (source !== "sample") enterSampleSource(nextDataset);
                          else setTournamentFilter(nextDataset);
                          return;
                        }
                        const nextSource: "personal" | "team" = value.startsWith("team:") ? "team" : "personal";
                        const nextTour = value.slice(nextSource.length + 1);
                        const nextSourceGames = nextSource === "team" ? teamGames : personalGames;
                        const nextGames =
                          nextTour === ALL_TOURNAMENTS
                            ? nextSourceGames
                            : nextSourceGames.filter((game) => (game.tournament?.id ?? "") === nextTour);
                        setSource(nextSource);
                        setTournamentFilter(nextTour);
                        const currentLower = focusTeam.trim().toLowerCase();
                        const hasCurrentTeam =
                          Boolean(currentLower) &&
                          nextGames.some(
                            (g) =>
                              g.blueTeamName?.trim().toLowerCase() === currentLower ||
                              g.redTeamName?.trim().toLowerCase() === currentLower,
                          );
                        if (hasCurrentTeam) {
                          setAllTeamsSelected(false);
                          setSelectedTeam(focusTeam);
                        } else {
                          setAllTeamsSelected(true);
                          setSelectedTeam("");
                          if (sortBy === "delta") setSortBy("games");
                        }
                        setSeriesFilter([]);
                        setOpponentFilter("ALL");
                        return;
                      }
                      setTournamentFilter(resolveSampleDatasetId(value));
                    }}
                  >
                    {!demoMode ? (
                      <>
                        <optgroup label={t("ประวัติส่วนตัว ({0})", personalGames.length)}>
                          <option value={`personal:${ALL_TOURNAMENTS}`}>{t("ทุกทัวร์นาเมนต์ (ส่วนตัว)")}</option>
                          {(personalHasUnassigned || (!showTeamHistory && !showSampleData && activeTournament === "")) && (
                            <option value="personal:">{t("ไม่สังกัดทัวร์นาเมนต์")}</option>
                          )}
                          {personalTournaments.map(({ id, name }) => (
                            <option key={`personal:${id}`} value={`personal:${id}`}>
                              {name}
                            </option>
                          ))}
                        </optgroup>
                        {canLoadTeamHistory && team && (
                          <optgroup label={t("ประวัติทีม · {0} ({1})", team.owner_username, teamGames.length)}>
                            <option value={`team:${ALL_TOURNAMENTS}`}>{t("ทุกทัวร์นาเมนต์ (ทีม)")}</option>
                            {(teamHasUnassigned || (showTeamHistory && activeTournament === "")) && (
                              <option value="team:">{t("ไม่สังกัดทัวร์นาเมนต์ (ทีม)")}</option>
                            )}
                            {teamTournaments.map(({ id, name }) => (
                              <option key={`team:${id}`} value={`team:${id}`}>
                                {t("{0} (ทีม)", name)}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label={t("ข้อมูลตัวอย่าง")}>
                          {sampleTournamentOptions.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} ({item.totalGames})
                            </option>
                          ))}
                        </optgroup>
                      </>
                    ) : (
                      sampleTournamentOptions.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} ({item.totalGames})
                        </option>
                      ))
                    )}
                  </Select>
                </label>
              )}
              {teamNames.length > 0 && (
                <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[140px] lg:flex-1">
                  <span className="truncate font-display text-[11px] font-semibold">{t("ทีม")}</span>
                  <Select
                    value={focusTeam}
                    onChange={(e) => {
                      const value = e.target.value;
                      setAllTeamsSelected(value === "");
                      setSelectedTeam(value);
                      setOpponentFilter("ALL");
                      setSeriesFilter([]);
                      if (value === "" && sortBy === "delta") setSortBy("games");
                      if (value !== "" && sortBy === "contest") setSortBy("games");
                    }}
                    className="w-full border-transparent font-bold text-gold"
                  >
                    <option value="">{t("ทุกทีม")}</option>
                    {teamNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              {!allTeamsMode && teamNames.length > 0 && (
                <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[140px] lg:flex-1">
                  <span className="truncate font-display text-[11px] font-semibold">{t("เจอคู่แข่ง")}</span>
                  <Select
                    value={opponentFilter}
                    onChange={(e) => setOpponentFilter(e.target.value)}
                    className="w-full border-transparent"
                  >
                    <option value="ALL">{t("ทุกทีม")}</option>
                    {opponents.map((opp) => (
                      <option key={opp} value={opp}>
                        {opp}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              {!showSampleData && (
                <div className="col-span-2 min-w-0 sm:col-span-1 lg:min-w-[175px] lg:flex-1">
                  <SeriesPicker options={seriesOptions} selected={activeSeries} onChange={setSeriesFilter} />
                </div>
              )}
              <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[145px] lg:flex-1">
                <span className="truncate font-display text-[11px] font-semibold">{t("วันที่บันทึก")}</span>
                <Select
                  className="w-full border-transparent"
                  value={showSampleData && datePreset === "custom" ? "all" : datePreset}
                  onChange={(event) => {
                    const nextPreset = event.target.value as DatePreset;
                    const currentToday = localCalendarDate(new Date());
                    setToday(currentToday);
                    if (nextPreset === "custom") {
                      if (!dateFrom && !dateTo) {
                        let minTime = Infinity;
                        let maxTime = -Infinity;
                        for (const game of tournamentGames) {
                          if (activeSeries.size > 0 && !activeSeries.has(getGameSeriesKey(game))) continue;
                          if (!scopeMatchesTeam(game)) continue;
                          const time = recordedGameTime(game);
                          if (time === null) continue;
                          if (time < minTime) minTime = time;
                          if (time > maxTime) maxTime = time;
                        }
                        const fallbackFrom = Number.isFinite(minTime)
                          ? localCalendarDate(new Date(minTime))
                          : currentToday;
                        const maxDatedDay = Number.isFinite(maxTime)
                          ? localCalendarDate(new Date(maxTime))
                          : currentToday;
                        setDateFrom(fallbackFrom);
                        setDateTo(maxDatedDay > currentToday ? maxDatedDay : currentToday);
                      }
                    } else {
                      setDateFrom("");
                      setDateTo("");
                    }
                    setDatePreset(nextPreset);
                  }}
                >
                  <option value="all">{t("ทุกช่วงเวลา")}</option>
                  <option value="last7">{t("7 วันล่าสุด")}</option>
                  <option value="last30">{t("30 วันล่าสุด")}</option>
                  {!showSampleData && <option value="custom">{t("กำหนดวันที่เอง")}</option>}
                </Select>
              </label>
              <button
                type="button"
                role="switch"
                aria-checked={showAdvanced}
                onClick={() => setShowAdvanced((value) => !value)}
                title={t("แสดงช่วงความน่าเชื่อถือ กราฟฟอร์ม อัตราชนะถ่วงน้ำหนัก และคำอธิบายค่าสถิติ")}
                className="clip-chamfer-sm inline-flex min-h-9 min-w-0 items-center justify-between gap-2 self-end border border-transparent bg-line px-2.5 font-display text-xs font-semibold text-ink transition-colors hover:bg-line-strong focus-visible:outline-2 focus-visible:outline-gold aria-checked:bg-gold/10 aria-checked:text-gold lg:flex-none"
              >
                <span className="min-w-0 truncate">{t("สถิติขั้นสูง")}</span>
                <span
                  aria-hidden="true"
                  className={`clip-chamfer-sm relative h-4 w-7 shrink-0 border transition-colors ${showAdvanced ? "border-gold bg-gold/30" : "border-line-strong bg-bg"}`}
                >
                  <span
                    className={`clip-chamfer-sm absolute top-0.5 size-2.5 transition-all ${showAdvanced ? "left-3.5 bg-gold" : "left-0.5 bg-dim"}`}
                  />
                </span>
              </button>
            </div>

            {!showSampleData && (
              <div className="grid grid-cols-2 gap-2.5 sm:max-w-lg">
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-display text-[11px] font-semibold">{t("แท็ก")}</span>
                  <Select
                    className="w-full border-transparent"
                    value={tagFilter}
                    onChange={(event) => setTagFilter(event.target.value)}
                  >
                    <option value="ALL">{t("ทุกแท็ก")}</option>
                    {availableTags.map((tag) => (
                      <option key={tag} value={tag}>{tag}</option>
                    ))}
                  </Select>
                </label>
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-display text-[11px] font-semibold">{t("ค้นหาโน้ต")}</span>
                  <TextInput
                    type="search"
                    className="w-full border-transparent bg-panel-2"
                    value={noteSearch}
                    onChange={(event) => setNoteSearch(event.target.value)}
                    placeholder={t("ค้นหาในโน้ตหรือแท็ก")}
                  />
                </label>
              </div>
            )}

            {!showSampleData && datePreset === "custom" && (
              <div className="grid grid-cols-2 gap-2.5 sm:max-w-md">
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-display text-[11px] font-semibold">{t("วันที่บันทึกเริ่มต้น")}</span>
                  <input type="date" className={`${FILTER_CONTROL_CLASS} clip-chamfer-sm`} value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} />
                </label>
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-display text-[11px] font-semibold">{t("วันที่บันทึกสิ้นสุด")}</span>
                  <input type="date" className={`${FILTER_CONTROL_CLASS} clip-chamfer-sm`} value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} />
                </label>
              </div>
            )}

            {(hasActiveFilters || undatedExcludedCount > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2 text-[11px]">
                <span className="font-mono tabular-nums text-dim">
                  {!invalidDateRange && (
                    <>
                      {allTeamsMode
                        ? t("กำลังแสดงภาพรวมทุกทีม ({0} เกม)", displayScopedCount)
                        : t("กำลังแสดงข้อมูลทีม {0} ({1} เกม)", focusTeam, stats.total)}
                      {undatedExcludedCount > 0 && (
                        <span className="ml-2 text-gold">
                          · {t("หมายเหตุ: ไม่รวม {0} เกมที่ไม่ได้บันทึกวันที่", undatedExcludedCount)}
                        </span>
                      )}
                    </>
                  )}
                </span>
                {hasActiveFilters && (
                  <Button size="sm" icon={RotateCcw} onClick={resetFilters}>
                    <StableButtonLabel message="ล้างตัวกรอง" />
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        {canLoadTeamHistory && teamStatus === "error" && (showTeamHistory || (source === "personal" && !team)) && (
          <Alert className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("โหลดประวัติทีมไม่สำเร็จ")}</span>
            <button type="button" onClick={reloadTeamHistory} className="clip-chamfer-sm min-h-8 border border-current px-2.5 font-display font-semibold">
              <StableButtonLabel message="ลองใหม่" />
            </button>
          </Alert>
        )}

        {showSampleData && sampleError ? (
          <Alert className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("โหลดข้อมูลตัวอย่างไม่สำเร็จ")}</span>
            <button type="button" onClick={() => setSampleReload((c) => c + 1)} className="clip-chamfer-sm min-h-8 border border-current px-2.5 font-display font-semibold">
              <StableButtonLabel message="ลองใหม่" />
            </button>
          </Alert>
        ) : showSampleData && !sampleData ? (
          <EmptyState variant="card">{t("กำลังโหลดข้อมูลตัวอย่าง…")}</EmptyState>
        ) : !demoMode && showTeamHistory && teamStatus !== "ready" ? (
          teamStatus === "loading" && (
            <EmptyState variant="card">{t("กำลังโหลดประวัติทีม")}</EmptyState>
          )
        ) : !showSampleData && invalidDateRange ? (
          <Alert>{t("วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่มต้น")}</Alert>
        ) : (allTeamsMode ? displayScopedCount : stats.total) === 0 ? (
          <EmptyState variant="card" className="space-y-3 p-10">
            <p>
              {showTeamHistory && team && teamGames.length === 0
                ? t("ยังไม่มีเกมในประวัติทีม {0} — เปิด 'ประวัติเกม' บนกระดานดราฟต์เพื่อบันทึกหรือแชร์เกมเข้าทีม", team.owner_username)
                : !showSampleData && activeGames.length === 0
                  ? t("ยังไม่มีเกมที่บันทึกในประวัติสำหรับแสดงสถิติ")
                  : t("ไม่พบเกมตามตัวกรอง")}
            </p>
            {showTeamHistory && team && teamGames.length === 0 ? (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <ButtonLink href="/" onClick={(e) => handleSpaLinkClick(e, "/")} size="sm" variant="primary" className="px-4">
                  {t("ไปกระดานดราฟต์")}
                </ButtonLink>
                {team.is_owner && team.members.length === 1 && (
                  <ButtonLink href="/profile" onClick={(e) => handleSpaLinkClick(e, "/profile")} size="sm" bold className="px-4">
                    {t("ชวนเพื่อนเข้าทีม")}
                  </ButtonLink>
                )}
              </div>
            ) : (
              !showSampleData && activeGames.length === 0 && (
                <p className="text-xs text-dim">
                  {t("แนะนำบันทึกอย่างน้อย 40 เกมที่มีผลแพ้-ชนะ เพื่อให้สถิติทีมและเมต้าวิเคราะห์ได้แม่นยำ")}
                </p>
              )
            )}
            {(showSampleData || activeGames.length > 0) && hasActiveFilters && (
              <Button size="sm" variant="secondary" icon={RotateCcw} onClick={resetFilters} className="mx-auto px-4">
                <StableButtonLabel message="ล้างตัวกรอง" />
              </Button>
            )}
          </EmptyState>
        ) : (
          <div
            aria-busy={showSampleData && sampleLoading}
            className={`space-y-4 transition-opacity ${showSampleData && sampleLoading ? "opacity-75" : ""}`}
          >
            {!showSampleData && (allTeamsMode && allStats ? allStats.decided : stats.decided) < 40 && (
              <SampleSizeNotice decided={allTeamsMode && allStats ? allStats.decided : stats.decided} />
            )}
            <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[11rem_minmax(0,1fr)]">
              <SectionJumpNav
                sections={scrimSections}
                activeId={currentSection}
                onSelect={jumpToSection}
                navLabel={t("หมวดรายงาน")}
                selectLabel={t("เลือกหมวดรายงาน")}
              />
              <div className="min-w-0 space-y-5">
                <ScrimDashboardResults
                  // Remount per scope so card-local View All state does not carry over to another team or dataset.
                  key={`${source}|${tournamentFilter}|${focusTeam}|${opponentFilter}`}
                  allStats={allStats}
                  stats={stats}
                  focusTeam={focusTeam}
                  opponentFilter={opponentFilter}
                  setOpponentFilter={setOpponentFilter}
                  insights={insights}
                  heroMap={heroMap}
                  advancedStats={advancedStats}
                  showAdvanced={showAdvanced}
                  openInsight={handleOpenInsight}
                  selectSpecificTeam={selectSpecificTeam}
                  filteredHeroRows={filteredHeroRows}
                  filteredAllHeroRows={filteredAllHeroRows}
                  heroControls={{
                    laneFilter,
                    onLaneChange: setLaneFilter,
                    heroSearch,
                    onSearchChange: setHeroSearch,
                    sortBy: effectiveSortBy,
                    onSortChange: setSortBy,
                    showAdvanced,
                  }}
                  enemyTab={enemyTab}
                  setEnemyTab={setEnemyTab}
                  periodDiff={(
                    <PeriodDiffCard
                      scopedGames={scopedGames}
                      activeGames={activeGames}
                      tournaments={tournaments}
                      focusTeam={focusTeam}
                      opponentFilter={opponentFilter}
                      heroMap={heroMap}
                      precomputedDiff={showSampleData ? (sampleData?.periodDiff ?? null) : undefined}
                      controlledMode={showSampleData ? samplePeriodMode : undefined}
                      onControlledModeChange={showSampleData ? setSamplePeriodMode : undefined}
                    />
                  )}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {reportOpen && (
        <Suspense fallback={null}>
          <ScoutingReportModal
            open={reportOpen}
            onClose={() => setReportOpen(false)}
            focusTeam={focusTeam}
            opponentFilter={opponentFilter}
            stats={stats}
            allStats={allStats}
            advanced={advancedStats}
            periodDiff={modalPeriodDiff}
            heroMap={heroMap}
            isAuthenticated={isAuthenticated}
            defaultOurTeamName={defaultTeamName}
            onStartPrepDraft={onStartPrepDraft}
          />
        </Suspense>
      )}
      {!__DRAFT_ONLY__ && shareOpen && shareCardData && (
        <Suspense fallback={null}>
          <ScrimShareModal
            data={shareCardData}
            onClose={() => setShareOpen(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
