import { ArrowLeft, BarChart3, FileText, Gift, RotateCcw, Share2, Trophy } from "lucide-react";
import { lazy, Suspense } from "react";
import { getGameSeriesKey } from "../utils/draft";
import { localCalendarDate, recordedGameTime } from "../utils/scrimStats";
import { Alert } from "./Alert";
import { PeriodDiffCard } from "./scrim/ScrimAdvancedCards";
import { SampleSizeNotice } from "./scrim/ScrimDashboardCards";
import { ScrimDashboardResults } from "./scrim/ScrimDashboardResults";
import { FILTER_CONTROL_CLASS, type DatePreset } from "./scrim/scrimFilters";
import { SeriesPicker } from "./scrim/ScrimSeriesPicker";
import { StableButtonLabel } from "./StableButtonLabel";
import { handleSpaLinkClick } from "../utils/navigation";
import { trackTelemetryEvent } from "../utils/telemetry";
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
  onOpenAuthModal,
  onBack,
}: ScrimDashboardViewProps) {
  const {
    t,
    demoPromoActive,
    demoPromoShortDate,
    source,
    setSource,
    enemyTab,
    setEnemyTab,
    activeTab,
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
    selectTab,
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

  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-bg px-3 py-4 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-[1600px] space-y-5">
        {/* Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              aria-label={t("กลับหน้ากระดานดราฟต์")}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 border border-line-strong bg-panel px-2 font-display text-xs font-semibold text-ink transition-colors hover:border-gold/60 hover:text-gold sm:px-3"
            >
              <ArrowLeft className="size-4" />
              <span className="hidden sm:inline"><StableButtonLabel message="กลับหน้ากระดานดราฟต์" /></span>
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <BarChart3 className="size-5 shrink-0 text-gold" />
                <h1 className="font-display text-base font-extrabold tracking-wider text-ink sm:text-xl">
                  {t("วิเคราะห์ซ้อมทีม")}
                </h1>
                <span className="border border-gold/45 bg-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider text-gold uppercase">
                  Beta
                </span>
              </div>
              <p className="text-xs text-muted">
                {t("สรุป Win Rate ตามฝั่ง, ฟอร์มรายเกม, คอมโบ และคู่แข่ง")}
              </p>
            </div>
          </div>

          {displayScopedCount > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {!__DRAFT_ONLY__ && (
                <button
                  type="button"
                  onClick={() => setShareOpen(true)}
                  title={t("แชร์รูปสถิติ")}
                  disabled={!canShareCard}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1.5 border border-line-strong bg-panel px-3 font-display text-xs font-bold text-ink transition-colors enabled:hover:border-gold/60 enabled:hover:text-gold disabled:opacity-50"
                >
                  <Share2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แชร์รูป" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  trackTelemetryEvent("feat_scouting_pdf");
                  setReportOpen(true);
                }}
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 border border-gold/50 bg-gold/10 px-3 font-display text-xs font-bold text-gold hover:bg-gold hover:text-bg"
              >
                <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t("รายงานสเกาต์")}</span>
              </button>
            </div>
          )}
        </header>

        {demoMode ? (
          <section
            aria-label={t("โหมดตัวอย่าง · ดูอย่างเดียว · {0} เกม", sampleTotalCount)}
            className="flex flex-wrap items-center justify-between gap-3 border border-gold/45 bg-gold/10 px-4 py-3"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="flex items-center gap-1.5 font-display text-xs font-bold tracking-wide text-gold sm:text-sm">
                <Trophy className="size-4 shrink-0" aria-hidden="true" />
                <span>{t("โหมดตัวอย่าง · ดูอย่างเดียว · {0} เกม", sampleTotalCount)}</span>
              </p>
              <p className="text-xs text-ink/90">
                {personalGames.length > 0
                  ? t("คุณมีประวัติบันทึกไว้แล้ว {0} เกม — อัปเกรดเป็น Pro, Duo หรือ Business เพื่อวิเคราะห์ข้อมูลจริงของคุณทันที", personalGames.length)
                  : t("ลองกดกรองทีม คู่แข่ง เลน และช่วงวันที่ได้เต็มที่ · อัปเกรดเพื่อวิเคราะห์ข้อมูลดราฟต์ของคุณเองสูงสุด 500 เกม")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {demoPromoActive &&
                (!isAuthenticated && onOpenAuthModal ? (
                  <button
                    type="button"
                    onClick={onOpenAuthModal}
                    className="inline-flex min-h-9 w-full shrink-0 items-center justify-center gap-1.5 border border-gold bg-gold px-4 text-center font-display text-xs font-bold text-bg hover:bg-gold/90 sm:w-auto"
                  >
                    <Gift className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("รับ Pro ฟรีถึง {0}", demoPromoShortDate)}</span>
                  </button>
                ) : (
                  <a
                    href="/plans"
                    onClick={(e) => handleSpaLinkClick(e, "/plans")}
                    className="inline-flex min-h-9 w-full shrink-0 items-center justify-center gap-1.5 border border-gold bg-gold px-4 text-center font-display text-xs font-bold text-bg hover:bg-gold/90 sm:w-auto"
                  >
                    <Gift className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("รับ Pro ฟรีถึง {0}", demoPromoShortDate)}</span>
                  </a>
                ))}
              {!isAuthenticated && onOpenAuthModal ? (
                <button
                  type="button"
                  onClick={onOpenAuthModal}
                  className={`inline-flex min-h-9 w-full shrink-0 items-center justify-center border px-4 text-center font-display text-xs font-bold sm:w-auto ${
                    demoPromoActive
                      ? "border-gold/60 bg-panel text-gold hover:bg-gold/10"
                      : "border-gold bg-gold text-bg hover:bg-gold/90"
                  }`}
                >
                  <StableButtonLabel message="เข้าสู่ระบบ" className="inline-grid text-center" />
                </button>
              ) : (
                <a
                  href="/plans"
                  onClick={(e) => handleSpaLinkClick(e, "/plans")}
                  className={`inline-flex min-h-9 w-full shrink-0 items-center justify-center border px-4 text-center font-display text-xs font-bold sm:w-auto ${
                    demoPromoActive
                      ? "border-gold/60 bg-panel text-gold hover:bg-gold/10"
                      : "border-gold bg-gold text-bg hover:bg-gold/90"
                  }`}
                >
                  <StableButtonLabel message="ดูแพ็ก" className="inline-grid text-center" />
                </a>
              )}
            </div>
          </section>
        ) : source === "sample" && (
          <section
            aria-label={t("ข้อมูลตัวอย่าง")}
            className="flex flex-wrap items-center gap-2 border border-line-strong bg-panel/80 px-4 py-2.5 text-xs text-muted"
          >
            <Trophy className="size-4 shrink-0 text-gold" aria-hidden="true" />
            <span>
              {t("กำลังดูข้อมูลตัวอย่าง ({0} เกม, ดูอย่างเดียว) — เลือกทัวร์นาเมนต์อื่นเพื่อดูข้อมูลจริงของคุณ", sampleTotalCount)}
            </span>
          </section>
        )}

        {(isPaid || demoMode) && (
          <div className="space-y-2.5 border border-line bg-panel/60 p-3">
            <div
              role="group"
              aria-label={t("กรองเกม")}
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:flex lg:flex-wrap lg:items-end"
            >
              {(tournaments.length > 0 || !demoMode) && (
                <label className="col-span-2 grid min-w-0 gap-1 text-xs text-muted sm:col-span-1 lg:min-w-[180px] lg:flex-1">
                  <span className="truncate font-mono text-[11px]">{t("ทัวร์นาเมนต์")}</span>
                  <select
                    className={FILTER_CONTROL_CLASS}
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
                  </select>
                </label>
              )}
              {teamNames.length > 0 && (
                <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[140px] lg:flex-1">
                  <span className="truncate font-mono text-[11px]">{t("ทีม")}</span>
                  <select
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
                    className={`${FILTER_CONTROL_CLASS} font-bold text-gold`}
                  >
                    <option value="">{t("ทุกทีม")}</option>
                    {teamNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!allTeamsMode && teamNames.length > 0 && (
                <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[140px] lg:flex-1">
                  <span className="truncate font-mono text-[11px]">{t("เจอคู่แข่ง")}</span>
                  <select
                    value={opponentFilter}
                    onChange={(e) => setOpponentFilter(e.target.value)}
                    className={FILTER_CONTROL_CLASS}
                  >
                    <option value="ALL">{t("ทุกทีม")}</option>
                    {opponents.map((opp) => (
                      <option key={opp} value={opp}>
                        {opp}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!showSampleData && (
                <div className="col-span-2 min-w-0 sm:col-span-1 lg:min-w-[175px] lg:flex-1">
                  <SeriesPicker options={seriesOptions} selected={activeSeries} onChange={setSeriesFilter} />
                </div>
              )}
              <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[145px] lg:flex-1">
                <span className="truncate font-mono text-[11px]">{t("วันที่บันทึก")}</span>
                <select
                  className={FILTER_CONTROL_CLASS}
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
                </select>
              </label>
              <button
                type="button"
                role="switch"
                aria-checked={showAdvanced}
                onClick={() => setShowAdvanced((value) => !value)}
                title={t("แสดงช่วงความน่าเชื่อถือ กราฟฟอร์ม อัตราชนะถ่วงน้ำหนัก และคำอธิบายค่าสถิติ")}
                className="inline-flex min-h-9 min-w-0 items-center justify-between gap-2 self-end border border-line-strong bg-panel px-2.5 font-display text-xs font-semibold text-ink hover:border-gold/60 focus-visible:outline-2 focus-visible:outline-gold aria-checked:border-gold/60 aria-checked:text-gold lg:flex-none"
              >
                <span className="min-w-0 truncate">{t("สถิติขั้นสูง")}</span>
                <span
                  aria-hidden="true"
                  className={`relative h-4 w-7 shrink-0 border transition-colors ${showAdvanced ? "border-gold bg-gold/30" : "border-line-strong bg-bg"}`}
                >
                  <span
                    className={`absolute top-0.5 size-2.5 transition-all ${showAdvanced ? "left-3.5 bg-gold" : "left-0.5 bg-dim"}`}
                  />
                </span>
              </button>
            </div>

            {!showSampleData && datePreset === "custom" && (
              <div className="grid grid-cols-2 gap-2.5 sm:max-w-md">
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-mono text-[11px]">{t("วันที่บันทึกเริ่มต้น")}</span>
                  <input type="date" className={FILTER_CONTROL_CLASS} value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} />
                </label>
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-mono text-[11px]">{t("วันที่บันทึกสิ้นสุด")}</span>
                  <input type="date" className={FILTER_CONTROL_CLASS} value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} />
                </label>
              </div>
            )}

            {(hasActiveFilters || undatedExcludedCount > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2 text-[11px]">
                <span className="font-mono text-dim">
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
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex min-h-7 items-center gap-1 border border-line-strong bg-panel px-2.5 font-display text-[11px] font-semibold text-gold hover:border-gold"
                  >
                    <RotateCcw className="size-3" />
                    <span><StableButtonLabel message="ล้างตัวกรอง" /></span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {canLoadTeamHistory && teamStatus === "error" && (showTeamHistory || (source === "personal" && !team)) && (
          <Alert className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("โหลดประวัติทีมไม่สำเร็จ")}</span>
            <button type="button" onClick={reloadTeamHistory} className="min-h-8 border border-current px-2.5 font-semibold">
              <StableButtonLabel message="ลองใหม่" />
            </button>
          </Alert>
        )}

        {showSampleData && sampleError ? (
          <Alert className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("โหลดข้อมูลตัวอย่างไม่สำเร็จ")}</span>
            <button type="button" onClick={() => setSampleReload((c) => c + 1)} className="min-h-8 border border-current px-2.5 font-semibold">
              <StableButtonLabel message="ลองใหม่" />
            </button>
          </Alert>
        ) : showSampleData && !sampleData ? (
          <section role="status" className="border border-dashed border-line bg-panel/40 p-8 text-center text-sm text-muted">
            {t("กำลังโหลดข้อมูลตัวอย่าง…")}
          </section>
        ) : !demoMode && showTeamHistory && teamStatus !== "ready" ? (
          teamStatus === "loading" && (
            <section role="status" className="border border-dashed border-line bg-panel/40 p-8 text-center text-sm text-muted">
              {t("กำลังโหลดประวัติทีม")}
            </section>
          )
        ) : !showSampleData && invalidDateRange ? (
          <Alert>{t("วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่มต้น")}</Alert>
        ) : (allTeamsMode ? displayScopedCount : stats.total) === 0 ? (
          <section className="space-y-3 border border-dashed border-line bg-panel/40 p-10 text-center text-sm text-muted">
            <p>
              {showTeamHistory && team && teamGames.length === 0
                ? t("ยังไม่มีเกมในประวัติทีม {0} — เปิด 'ประวัติเกม' บนกระดานดราฟต์เพื่อบันทึกหรือแชร์เกมเข้าทีม", team.owner_username)
                : !showSampleData && activeGames.length === 0
                  ? t("ยังไม่มีเกมที่บันทึกในประวัติสำหรับแสดงสถิติ")
                  : t("ไม่พบเกมตามตัวกรอง")}
            </p>
            {showTeamHistory && team && teamGames.length === 0 ? (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <a
                  href="/"
                  onClick={(e) => handleSpaLinkClick(e, "/")}
                  className="inline-flex min-h-9 items-center border border-gold bg-gold px-4 font-display text-xs font-bold text-bg hover:bg-gold/90"
                >
                  {t("ไปกระดานดราฟต์")}
                </a>
                {team.is_owner && team.members.length === 1 && (
                  <a
                    href="/profile"
                    onClick={(e) => handleSpaLinkClick(e, "/profile")}
                    className="inline-flex min-h-9 items-center border border-blue/50 bg-blue/10 px-4 font-display text-xs font-bold text-blue hover:bg-blue/20"
                  >
                    {t("ชวนเพื่อนเข้าทีม")}
                  </a>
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
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex min-h-9 items-center gap-1.5 border border-gold/60 bg-gold/10 px-4 font-display text-xs font-bold text-gold hover:bg-gold hover:text-bg"
              >
                <RotateCcw className="size-3.5" />
                <span><StableButtonLabel message="ล้างตัวกรอง" /></span>
              </button>
            )}
          </section>
        ) : (
          <div
            aria-busy={showSampleData && sampleLoading}
            className={`space-y-4 transition-opacity ${showSampleData && sampleLoading ? "opacity-75" : ""}`}
          >
            {!showSampleData && (allTeamsMode && allStats ? allStats.decided : stats.decided) < 40 && (
              <SampleSizeNotice decided={allTeamsMode && allStats ? allStats.decided : stats.decided} />
            )}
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
              activeTab={activeTab}
              setActiveTab={selectTab}
              openInsight={openInsight}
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
