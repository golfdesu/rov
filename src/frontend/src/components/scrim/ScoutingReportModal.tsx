import { Check, Copy, FileText, Flame, Layers, Printer, Radio, ShieldAlert, Swords } from "@keyline-icons/react/sharp";
import { useEffect, useMemo, useState } from "react";
import { getHeroPools, type HeroPoolItem } from "../../api/heroPools";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import type { Hero } from "../../types/draft";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import { navigateTo } from "../../utils/navigation";
import {
  buildOpponentPrepPlan,
  formatOpponentPrepText,
  type MustBanReason,
} from "../../utils/opponentPrep";
import {
  buildScoutingReportMarkdown,
  COMP_ARCHETYPE_LABELS,
  type PeriodDiffSummary,
  type ScrimAdvancedStats,
} from "../../utils/scrimAdvancedStats";
import { printScoutingReportPdf } from "../../utils/scoutingReportPdf";
import type { AllTeamsAnalyticsSummary, ScrimAnalyticsSummary } from "../../utils/scrimStats";
import { HeroPortrait } from "../HeroPortrait";
import { LaneIcon } from "../LaneIcon";
import { Modal } from "../Modal";
import { ModalHeader } from "../ui/ModalHeader";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { wrPct } from "./scrimPresentation";

const REASON_LABELS: Record<MustBanReason, string> = {
  high_wr: "วินเรตสูง",
  high_pick: "หยิบบ่อย",
  phase1_staple: "เปิดเฟส 1",
  target_banned: "ถูกแบนประจำ",
};

export function ScoutingReportModal({
  open,
  onClose,
  focusTeam,
  opponentFilter,
  stats,
  allStats,
  advanced,
  periodDiff,
  heroMap,
  isAuthenticated = false,
  defaultOurTeamName,
  onStartPrepDraft,
}: {
  open: boolean;
  onClose: () => void;
  focusTeam: string;
  opponentFilter: string;
  stats: ScrimAnalyticsSummary;
  allStats: AllTeamsAnalyticsSummary | null;
  advanced: ScrimAdvancedStats;
  periodDiff?: PeriodDiffSummary | null;
  heroMap: Map<string, Hero>;
  isAuthenticated?: boolean;
  defaultOurTeamName?: string;
  onStartPrepDraft?: (ourTeamName: string, opponentName: string) => void;
}) {
  const { language, t } = useLanguage();
  const [copyCount, setCopyCount] = useState(0);
  const [printing, setPrinting] = useState(false);
  const [pools, setPools] = useState<HeroPoolItem[]>([]);
  const [selectedPoolId, setSelectedPoolId] = useState<string>("");

  const isAll = !focusTeam.trim() && allStats !== null;

  useEffect(() => {
    if (!open || copyCount === 0) return;
    const timer = window.setTimeout(() => setCopyCount(0), 2000);
    return () => window.clearTimeout(timer);
  }, [copyCount, open]);

  useEffect(() => {
    if (!open || !isAuthenticated || isAll) return;
    const ctrl = new AbortController();
    const oppLower = focusTeam.trim().toLowerCase();
    getHeroPools(ctrl.signal)
      .then((overview) => {
        if (ctrl.signal.aborted) return;
        const all = [...overview.team, ...overview.personal];
        setPools(all);
        setSelectedPoolId((prev) => {
          if (prev && all.some((p) => String(p.id) === prev && p.team_name.trim().toLowerCase() !== oppLower)) {
            return prev;
          }
          const firstOther = all.find((p) => p.team_name.trim().toLowerCase() !== oppLower);
          return firstOther ? String(firstOther.id) : "";
        });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setPools([]);
      });
    return () => ctrl.abort();
  }, [open, isAuthenticated, isAll, focusTeam]);

  const selectedPool = useMemo(
    () => pools.find((p) => String(p.id) === selectedPoolId) ?? null,
    [pools, selectedPoolId],
  );

  const prepPlan = useMemo(
    () =>
      isAll
        ? null
        : buildOpponentPrepPlan({
            opponentName: focusTeam,
            stats,
            advanced,
            ourPool: selectedPool,
          }),
    [isAll, focusTeam, stats, advanced, selectedPool],
  );

  const contestedByLane = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!prepPlan) return map;
    for (const item of prepPlan.laneSqueeze) {
      if (item.contestedHeroes.length > 0) map.set(item.lane, item.contestedHeroes);
    }
    return map;
  }, [prepPlan]);

  const rawOurTeam = (selectedPool?.team_name ?? defaultOurTeamName ?? "").trim();
  const oppNorm = focusTeam.trim().toLowerCase();
  const ourTeamName =
    rawOurTeam && rawOurTeam.toLowerCase() !== oppNorm
      ? rawOurTeam
      : oppNorm === "team a"
        ? "TEAM B"
        : "TEAM A";

  if (!open) return null;

  const copied = copyCount > 0;
  const headerTitle = isAll
    ? t("สรุปแผน: ภาพรวมทุกทีม")
    : `${t("สรุปแผน")}: ${focusTeam}${opponentFilter !== "ALL" ? ` vs ${opponentFilter}` : ""}`;

  const highRiskLanes = advanced.positionalPools.filter((p) => p.squeezeRisk === "high" || p.squeezeRisk === "medium");
  const blindSafe = advanced.blindCounterHeroes.filter((h) => h.classification === "blind_safe").slice(0, 5);
  const counterSpec = advanced.blindCounterHeroes.filter((h) => h.classification === "counter_specialist").slice(0, 5);
  const topFlex = advanced.flexSummary.flexHeroes.slice(0, 6);
  const topOpenings = advanced.compSummary.topOpenings.slice(0, 5);
  const topBans = isAll && allStats ? allStats.topBans.slice(0, 6) : stats.bansAgainstUs.slice(0, 6);
  const topHeroPicks = [...(isAll && allStats ? allStats.heroList : stats.allyList)]
    .filter((h) => h.games > 0)
    .sort((a, b) => b.games - a.games || b.wins - a.wins)
    .slice(0, 8);
  const activeDuos = (isAll && allStats ? allStats.topDuos : stats.topDuos).slice(0, 5);

  async function handleCopy() {
    const markdown = buildScoutingReportMarkdown({
      focusTeam,
      opponentFilter,
      stats,
      allStats,
      advanced,
      t,
    });
    const text =
      prepPlan && prepPlan.mustBans.length > 0
        ? `${formatOpponentPrepText(prepPlan, language, ourTeamName)}\n\n---\n\n${markdown}`
        : markdown;
    try {
      await navigator.clipboard.writeText(text);
      setCopyCount((count) => count + 1);
    } catch {
      // Clipboard API may be blocked in restricted browser contexts.
    }
  }

  async function handlePrintPdf() {
    if (printing) return;
    setPrinting(true);
    try {
      await printScoutingReportPdf({
        focusTeam,
        opponentFilter,
        stats,
        allStats,
        advanced,
        periodDiff,
        heroMap,
        language,
        t,
      });
    } finally {
      setPrinting(false);
    }
  }

  return (
    <Modal labelledBy="scouting-report-title" className="max-w-5xl overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <ModalHeader
            id="scouting-report-title"
            title={headerTitle}
            icon={<FileText className="size-4 shrink-0 text-gold" aria-hidden="true" />}
            onClose={() => requestClose()}
            closeLabel={t("ปิดหน้าต่าง")}
            actions={
              <>
                <Button
                  type="button"
                  onClick={handleCopy}
                  variant="secondary" size="sm" bold
                >
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  <span>{t(copied ? "คัดลอกแล้ว" : "คัดลอกข้อความสรุป")}</span>
                </Button>
                <Button
                  type="button"
                  disabled={printing}
                  onClick={() => void handlePrintPdf()}
                  size="sm" bold
                >
                  <Printer className="size-3.5" />
                  <span>{t(printing ? "กำลังเตรียม PDF…" : "พิมพ์ / บันทึก PDF")}</span>
                </Button>
              </>
            }
          />

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
            {/* Executive KPIs Strip */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="clip-chamfer-sm min-w-0 bg-bg p-2.5">
                <p className="font-display text-[10px] text-dim">{t("ขอบเขตข้อมูล")}</p>
                <p className="mt-0.5 font-mono tabular-nums text-base font-extrabold text-ink">
                  {isAll && allStats
                    ? `${allStats.total}g (${formatMatchCount(t, allStats.seriesCount)})`
                    : `${stats.total}g (${formatMatchCount(t, stats.seriesCount)})`}
                </p>
              </div>
              <div className="clip-chamfer-sm min-w-0 bg-bg p-2.5">
                <p className="font-display text-[10px] text-dim">{isAll ? "Blue vs Red" : t("Win Rate รวม")}</p>
                <p className="mt-0.5 font-mono tabular-nums text-base font-extrabold text-gold">
                  {isAll && allStats
                    ? `${wrPct(allStats.blueWins, allStats.decided)} / ${wrPct(allStats.redWins, allStats.decided)}`
                    : `${wrPct(stats.wins, stats.decided)} (${stats.wins}-${stats.losses})`}
                </p>
              </div>
              <div className="clip-chamfer-sm min-w-0 bg-bg p-2.5">
                <p className="font-display text-[10px] text-dim">{t("แยกฝั่ง Blue / Red")}</p>
                <p className="mt-0.5 font-mono tabular-nums text-sm font-bold text-ink">
                  <span className="text-blue">B {isAll && allStats ? wrPct(allStats.blueWins, allStats.decided) : wrPct(stats.blueWins, stats.blueDecided)}</span>
                  {" · "}
                  <span className="text-red">R {isAll && allStats ? wrPct(allStats.redWins, allStats.decided) : wrPct(stats.redWins, stats.redDecided)}</span>
                </p>
              </div>
              <div className="clip-chamfer-sm min-w-0 bg-bg p-2.5">
                <p className="font-display text-[10px] text-dim">
                  {isAll ? t("คลังฮีโร่รวม") : t("โอกาสปิดแมตช์:")}
                </p>
                <p className="mt-0.5 font-mono tabular-nums text-sm font-bold text-ink">
                  {isAll && allStats
                    ? `${allStats.uniqueHeroCount} ${t("ตัว")} (Eff ${allStats.effectiveHeroPool.toFixed(1)})`
                    : stats.seriesWinProb
                      ? `Bo5 ${stats.seriesWinProb.bo5Pct.toFixed(0)}% · Bo7 ${stats.seriesWinProb.bo7Pct.toFixed(0)}%`
                      : "—"}
                </p>
              </div>
            </div>

            {/* Top 3 Must-Ban & Hero Pool Comparison (single-team mode) */}
            {!isAll && prepPlan && (
              <section className="clip-chamfer surface-card border border-line/60 min-w-0 space-y-2.5 bg-bg p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 font-brand text-xs font-bold uppercase tracking-wider text-red">
                    <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("Top 3 ต้องแบน")}</span>
                  </h3>
                  {pools.length > 0 && (
                    <label className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 font-display text-[11px] font-semibold text-muted">
                        {t("เทียบกับ Hero Pool ของทีมเรา")}
                      </span>
                      <Select
                        value={selectedPoolId}
                        onChange={(e) => setSelectedPoolId(e.target.value)}
                        className="border-transparent"
                      >
                        <option value="">{t("ไม่ใช้ Hero Pool")}</option>
                        {pools.map((pool) => (
                          <option key={pool.id} value={String(pool.id)}>
                            {pool.team_name} ({pool.scope === "team" ? t("ทีม") : t("ส่วนตัว")})
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                </div>
                {prepPlan.mustBans.length === 0 ? (
                  <p className="clip-chamfer-sm bg-panel px-3 py-2 text-xs text-muted">
                    {t("ข้อมูลเกมยังไม่พอสำหรับแนะนำการแบน")}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {prepPlan.mustBans.map((item, idx) => (
                      <div key={item.hero} className="flex min-w-0 flex-col clip-chamfer-sm gap-2 bg-panel p-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="font-mono text-xs font-bold tabular-nums text-red">#{idx + 1}</span>
                          <div className="clip-chamfer-sm size-8 shrink-0 overflow-hidden bg-bg">
                            <HeroPortrait name={item.hero} hero={heroMap.get(item.hero)} />
                          </div>
                          <div className="min-w-0">
                            <p className="truncate font-brand text-xs font-bold text-ink">{displayName(item.hero)}</p>
                            <p className="font-mono text-[10px] tabular-nums text-muted">
                              {item.games > 0
                                ? `${item.games}g · ${item.winRatePct !== null ? `${item.winRatePct.toFixed(0)}%` : "—"}${item.bannedAgainstCount > 0 ? ` · ${t("ถูกแบน {0} เกม", item.bannedAgainstCount)}` : ""}`
                                : t("ถูกแบน {0} เกม", item.bannedAgainstCount)}
                            </p>
                          </div>
                        </div>
                        {item.reasons.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {item.reasons.slice(0, 2).map((reason) => (
                              <span
                                key={reason}
                                className="clip-chamfer-sm border border-transparent bg-red/12 px-1.5 py-0.5 font-display text-[10px] font-semibold text-red"
                              >
                                {t(REASON_LABELS[reason])}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* 5-Lane Positional Pool Snapshot */}
            <section className="clip-chamfer surface-card border border-line/60 min-w-0 bg-bg p-3">
              <h3 className="mb-2 flex items-center gap-1.5 font-brand text-xs font-bold text-gold">
                <Layers className="size-3.5" />
                <span>{t("คลังฮีโร่ 5 เลน & จุดเสี่ยงโดนบีบแบน")}</span>
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                {advanced.positionalPools.map((pool) => (
                  <div key={pool.lane} className="clip-chamfer-sm min-w-0 bg-panel p-2">
                    <div className="flex items-center justify-between gap-1 font-mono tabular-nums text-[11px]">
                      <span className="inline-flex items-center gap-1 font-bold text-ink">
                        <LaneIcon lane={pool.lane} className="size-3.5 text-gold" />
                        {LANE_SHORT[pool.lane]?.en ?? pool.lane}
                      </span>
                      <span className={pool.squeezeRisk === "high" ? "text-red" : pool.squeezeRisk === "medium" ? "text-gold" : "text-good"}>
                        Eff {pool.effectivePool.toFixed(1)}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-[10px] text-muted">
                      {pool.topHeroes.slice(0, 2).map((h) => `${displayName(h.hero)}(${h.games})`).join(", ") || "—"}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* 2-col Scouting Details */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <section className="clip-chamfer surface-card border border-line/60 min-w-0 bg-bg p-3">
                <h3 className="mb-2 flex items-center gap-1.5 font-brand text-xs font-bold text-red">
                  <ShieldAlert className="size-3.5" />
                  <span>{t("จุดเสี่ยงโดนบีบแบน (เลนคลังตื้น)")}</span>
                </h3>
                {highRiskLanes.length === 0 ? (
                  <p className="text-dim">{t("คลังฮีโร่กระจายดีทุกเลน ยังไม่มีเลนเสี่ยง")}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {highRiskLanes.map((p) => {
                      const contested = contestedByLane.get(p.lane);
                      return (
                        <li key={p.lane} className="flex flex-col clip-chamfer-sm gap-1 bg-panel px-2 py-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                              <LaneIcon lane={p.lane} className="size-3.5 text-gold" />
                              <span>{LANE_SHORT[p.lane]?.en ?? p.lane}</span>
                              <span className={p.squeezeRisk === "high" ? "font-mono text-[10px] text-red" : "font-mono text-[10px] text-gold"}>
                                ({p.squeezeRisk === "high" ? t("เสี่ยงโดนบีบสูง") : t("เสี่ยงปานกลาง")})
                              </span>
                            </span>
                            <span className="font-mono tabular-nums text-[11px] text-muted">
                              Eff {p.effectivePool.toFixed(1)} · {p.topHeroes.slice(0, 2).map((h) => displayName(h.hero)).join(", ")}
                            </span>
                          </div>
                          {contested && contested.length > 0 && (
                            <p className="text-[11px] text-gold">
                              {t("ตัวชนกับพูลเรา (แย่งหยิบหรือแบน)")}:{" "}
                              <span className="font-brand font-semibold">{contested.map(displayName).join(", ")}</span>
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="clip-chamfer surface-card border border-line/60 min-w-0 bg-bg p-3">
                <h3 className="mb-2 font-brand text-xs font-bold text-gold">
                  {t("ตัวโดนแบนบ่อย & คู่เปิด Phase 1")}
                </h3>
                {topBans.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {topBans.map((b) => (
                      <span key={b.hero} className="clip-chamfer-sm inline-flex items-center gap-1 border border-transparent bg-red/10 px-1.5 py-0.5 font-brand text-[11px] text-ink">
                        <span className="clip-chamfer-sm block size-4 shrink-0 overflow-hidden">
                          <HeroPortrait name={b.hero} hero={heroMap.get(b.hero)} />
                        </span>
                        <span>{displayName(b.hero)}</span>
                        <strong className="font-mono tabular-nums text-red">{b.total}</strong>
                      </span>
                    ))}
                  </div>
                )}
                {topOpenings.length === 0 ? (
                  <p className="text-dim">{t("ยังไม่มีคู่เปิดเกมซ้ำ")}</p>
                ) : (
                  <ul className="space-y-1">
                    {topOpenings.slice(0, 4).map((op) => (
                      <li key={`${op.a}-${op.b}`} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-brand font-semibold text-ink">{displayName(op.a)} + {displayName(op.b)}</span>
                        <span className="font-mono tabular-nums text-muted">
                          {op.games}g · <strong className="text-good">{wrPct(op.wins, op.decided)}</strong>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="clip-chamfer surface-card border border-line/60 min-w-0 bg-bg p-3">
                <h3 className="mb-2 font-brand text-xs font-bold text-blue">
                  {t("เปิดก่อนคุ้ม / ตัวแก้ทาง / ตัว Flex")}
                </h3>
                <div className="space-y-1.5 text-[11px]">
                  <p>
                    <strong className="text-good">{t("เปิดก่อนคุ้ม:")}</strong>{" "}
                    <span className="text-ink">
                      {blindSafe.length > 0 ? blindSafe.map((h) => `${displayName(h.hero)} (${h.p1WrPct?.toFixed(0)}%)`).join(", ") : "—"}
                    </span>
                  </p>
                  <p>
                    <strong className="text-blue">{t("ตัวแก้ทาง:")}</strong>{" "}
                    <span className="text-ink">
                      {counterSpec.length > 0 ? counterSpec.map((h) => `${displayName(h.hero)} (${h.p2WrPct?.toFixed(0)}%)`).join(", ") : "—"}
                    </span>
                  </p>
                  <p>
                    <strong className="text-gold">{t("Flex:")}</strong>{" "}
                    <span className="text-ink">
                      {topFlex.length > 0 ? topFlex.map((h) => `${displayName(h.hero)} (${h.laneBreakdown.length}L)`).join(", ") : "—"}
                    </span>
                  </p>
                </div>
                {advanced.compSummary.archetypeStats.length > 0 && (
                  <p className="mt-2 border-t border-line/70 pt-1.5 text-[11px] text-muted">
                    <strong className="text-ink">{t("คอมพ์:")}</strong>{" "}
                    {advanced.compSummary.archetypeStats
                      .slice(0, 3)
                      .map((a) => `${t(COMP_ARCHETYPE_LABELS[a.key])} (${a.sharePct.toFixed(0)}%)`)
                      .join(" · ")}
                  </p>
                )}
              </section>

              <section className="clip-chamfer surface-card border border-line/60 min-w-0 bg-bg p-3">
                <h3 className="mb-2 flex items-center gap-1.5 font-brand text-xs font-bold text-good">
                  <Swords className="size-3.5" />
                  <span>{t(isAll ? "สามประสาน & ตัวนิยมสูงสุด" : "ฮีโร่ที่ชนะทางทีมนี้ & สามประสาน")}</span>
                </h3>
                {!isAll && stats.toughestEnemies.length > 0 && (
                  <p className="mb-2 text-[11px] text-ink">
                    <strong className="text-red">{t("แพ้ทางเมื่อเจอ:")}</strong>{" "}
                    {stats.toughestEnemies
                      .slice(0, 4)
                      .map((e) => `${displayName(e.hero)} (${e.ourWins}-${e.ourLosses})`)
                      .join(", ")}
                  </p>
                )}
                {activeDuos.length > 0 && (
                  <p className="mb-1.5 text-[11px] text-ink">
                    <strong className="text-good">{t("คู่คอมโบ:")}</strong>{" "}
                    {activeDuos.slice(0, 3).map((d) => `${displayName(d.a)}+${displayName(d.b)} (${wrPct(d.wins, d.decided)})`).join(", ")}
                  </p>
                )}
                {advanced.trioSummary.coreAxisTrios.length > 0 ? (
                  <ul className="space-y-1 text-[11px]">
                    {advanced.trioSummary.coreAxisTrios.slice(0, 3).map((trio) => (
                      <li key={trio.heroes.join("-")} className="flex items-center justify-between gap-2">
                        <span className="font-brand truncate text-ink">{trio.heroes.map((h) => displayName(h)).join(" + ")}</span>
                        <span className="shrink-0 font-mono tabular-nums text-good">
                          {trio.games}g ({trio.wins}-{trio.losses})
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-dim">{t("ยังไม่มีแกน 3 ตัวซ้ำ")}</p>
                )}
              </section>
            </div>

            {/* Top Priority Heroes Strip */}
            {topHeroPicks.length > 0 && (
              <section className="clip-chamfer surface-card border border-line/60 min-w-0 bg-bg p-3">
                <h3 className="mb-2 flex items-center gap-1.5 font-brand text-xs font-bold text-ink">
                  <Flame className="size-3.5 text-gold" />
                  <span>{t("ฮีโร่หลักที่ใช้บ่อย (Top {0})", topHeroPicks.length)}</span>
                </h3>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {topHeroPicks.map((h) => (
                    <div key={h.hero} className="flex items-center justify-between clip-chamfer-sm gap-1.5 bg-panel px-2 py-1 text-[11px]">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <div className="clip-chamfer-sm size-5 shrink-0 overflow-hidden">
                          <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                        </div>
                        <span className="font-brand truncate font-semibold text-ink">{displayName(h.hero)}</span>
                      </div>
                      <span className="shrink-0 font-mono tabular-nums text-muted">
                        {h.games}g · <strong className={h.decided > 0 && h.wins / h.decided >= 0.5 ? "text-good" : "text-red"}>{wrPct(h.wins, h.decided)}</strong>
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>

          {!isAll && (
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-bg/60 px-4 py-3 sm:px-5">
              <Button
                size="sm"
                icon={Radio}
                onClick={() => {
                  requestClose();
                  navigateTo("/room");
                }}
              >
                {t("สร้างห้องดราฟต์สด")}
              </Button>
              {onStartPrepDraft && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={Swords}
                  bold
                  onClick={() => {
                    requestClose();
                    onStartPrepDraft(ourTeamName, focusTeam);
                  }}
                >
                  {t("เปิดกระดานดราฟต์")}
                </Button>
              )}
            </footer>
          )}
        </>
      )}
    </Modal>
  );
}
