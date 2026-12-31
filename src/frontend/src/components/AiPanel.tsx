import { useLanguage } from "../i18n/language";
import {
  Flame,
  Link2,
  Shield,
  Sparkles,
  Swords,
  Trophy,
  Zap,
} from "@keyline-icons/react/sharp";
import { Spinner } from "./ui/Spinner";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { DraftStep, Hero, HeroRecommendation, LaneKey, PredictQuota } from "../types/draft";
import { LANE_SHORT, missingLaneKeys, selectRecommendationsForLane } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { formatMatchupExplanations } from "../utils/matchupReasons";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { LaneBar } from "./ui/LaneBar";
import { EMPTY_LIST } from "../utils/emptyDefaults";
import { PredictQuotaCounter, PredictQuotaNotice } from "./PredictQuotaNotice";
import { draftTurningPoints } from "../utils/draftTurningPoints";

type LaneFilter = LaneKey | "ALL";

interface AiPanelProps {
  recommendations: HeroRecommendation[];
  banUnlockedHeroes?: HeroRecommendation[];
  missingAllyLanes: string[];
  currentStep: DraftStep | null;
  heroMap: Map<string, Hero>;
  isLoading: boolean;
  blueWinRate: number;
  winHistory: number[];
  /** Hero locked at each draft step; once the draft ends the full panel lists its biggest win-rate swings. */
  stepHeroes?: readonly (string | null)[];
  allowLock?: boolean;
  /** `filteredLane` is set when the card was picked under a lane filter. */
  onLockHero: (name: string, filteredLane?: LaneKey) => void;
  variant?: "full" | "ribbon";
  /** Renders borderless inside HeroGrid's scroll container on mobile without duplicating its lane bar. */
  embeddedList?: boolean;
  /** Syncs the lane filter to an external LaneBar (such as HeroGrid). */
  externalLane?: LaneKey | "ALL";
  /** Maximum recommendations shown (defaults to 5). */
  maxItems?: number;
  /** Optional hero search filter applied after ranking so original ranks and confidence bars are preserved. */
  searchQuery?: string;
  allyPoolName?: string;
  allyPoolHeroes?: Set<string>;
  allyPoolHeroLanes?: Map<string, Set<LaneKey>>;
  enemyPoolName?: string;
  enemyPoolHeroes?: Set<string>;
  filterByAllyPool?: boolean;
  quota?: PredictQuota | null;
  quotaBlocked?: boolean;
  onSignIn?: () => void;
}

function Sparkline({ values }: { values: number[] }) {
  const pts = values
    .map((v, i) => [i, v] as const)
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v));
  if (pts.length < 2) return null;
  const w = 240;
  const h = 36;
  const maxStep = Math.max(9, ...pts.map(([i]) => i));
  const x = (i: number) => (i / maxStep) * w;
  const y = (v: number) => h - ((v - 30) / 40) * h;
  const d = pts.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(Math.min(Math.max(v, 30), 70)).toFixed(1)}`);
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-8 w-full" aria-label="Blue win probability over the draft">
      <line x1="0" x2={w} y1={h / 2} y2={h / 2} stroke="var(--color-line-strong)" strokeDasharray="2 3" />
      <path d={d.join(" ")} fill="none" stroke="var(--color-gold)" strokeWidth="1.5" />
      <circle cx={x(last[0])} cy={y(Math.min(Math.max(last[1], 30), 70))} r="2.5" fill="var(--color-gold)" />
    </svg>
  );
}

export const AiPanel = memo(function AiPanel({
  recommendations,
  banUnlockedHeroes = EMPTY_LIST,
  missingAllyLanes,
  currentStep,
  heroMap,
  isLoading,
  blueWinRate,
  winHistory,
  stepHeroes = EMPTY_LIST,
  allowLock = true,
  onLockHero,
  variant = "full",
  embeddedList = false,
  externalLane,
  maxItems = 5,
  searchQuery = "",
  allyPoolName,
  allyPoolHeroes,
  allyPoolHeroLanes,
  enemyPoolName,
  enemyPoolHeroes,
  filterByAllyPool = false,
  quota,
  quotaBlocked,
  onSignIn,
}: AiPanelProps) {
  const { language, t } = useLanguage();
  const confidenceLabel = t("ความมั่นใจของ AI");
  const [laneFilterState, setLaneFilterState] = useState<{ step: number | undefined; lane: LaneFilter }>({
    step: currentStep?.step,
    lane: "ALL",
  });
  const selectedLane: LaneFilter =
    externalLane !== undefined
      ? externalLane
      : laneFilterState.step === currentStep?.step
        ? laneFilterState.lane
        : "ALL";
  const prevBatchKeysRef = useRef<Set<string> | null>(null);
  const currentBatchKeys = useMemo(
    () => new Set(recommendations.map((r) => `${currentStep?.step}-${selectedLane}-${r.hero_name}`)),
    [recommendations, currentStep?.step, selectedLane],
  );
  const hasBatch = prevBatchKeysRef.current !== null;
  const isNewRecKey = (key: string) => hasBatch && !prevBatchKeysRef.current!.has(key);
  useEffect(() => {
    if (recommendations.length > 0) prevBatchKeysRef.current = currentBatchKeys;
  }, [recommendations.length, currentBatchKeys]);
  const filteredLane = selectedLane === "ALL" ? undefined : selectedLane;
  const toggleLane = (key: LaneFilter) => {
    setLaneFilterState((prev) => {
      const current = prev.step === currentStep?.step ? prev.lane : "ALL";
      return {
        step: currentStep?.step,
        lane: current === key && key !== "ALL" ? "ALL" : key,
      };
    });
  };

  const isBan = currentStep?.action === "ban";
  const sideText = currentStep?.side === "blue" ? "text-blue" : "text-red";
  const missing = useMemo(
    () => (isBan ? new Set<string>() : missingLaneKeys(missingAllyLanes)),
    [isBan, missingAllyLanes],
  );
  const { shown, maxProb } = useMemo(() => {
    const nextShown = selectRecommendationsForLane({
      recommendations,
      selectedLane,
      isBan,
      missingAllyLanes,
      heroMap,
      allyPoolHeroes,
      allyPoolHeroLanes,
      enemyPoolHeroes,
      filterByAllyPool,
      limit: maxItems,
    });
    return {
      shown: nextShown,
      maxProb: Math.max(...nextShown.map(({ rec }) => rec.probability_pct), 1),
    };
  }, [
    isBan,
    enemyPoolHeroes,
    allyPoolHeroes,
    allyPoolHeroLanes,
    filterByAllyPool,
    recommendations,
    selectedLane,
    missingAllyLanes,
    heroMap,
    maxItems,
  ]);

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const visibleShown = useMemo(
    () => (trimmedSearch ? shown.filter(({ rec }) => matchesHeroQuery(rec.hero_name, trimmedSearch)) : shown),
    [shown, trimmedSearch],
  );

  if (quotaBlocked && quota) {
    return <PredictQuotaNotice quota={quota} onSignIn={onSignIn} />;
  }
  const quotaCounter = quota && <PredictQuotaCounter quota={quota} />;

  if (!currentStep) {
    const blueWins = blueWinRate >= 50;
    if (variant === "ribbon") {
      return (
        <section className="flex shrink-0 items-center justify-between gap-2 clip-chamfer border border-line bg-panel px-3 py-1.5 surface-card">
          <div className="flex items-center gap-2">
            <Trophy className={`h-4 w-4 ${blueWins ? "text-blue" : "text-red"}`} />
            <span className="font-display text-xs font-bold tracking-wider text-gold">DRAFT COMPLETE</span>
          </div>
          <div className={`font-mono text-xs font-bold tabular-nums ${blueWins ? "text-blue" : "text-red"}`}>
            {blueWins ? "BLUE" : "RED"} FAVOURED ({(blueWins ? blueWinRate : 100 - blueWinRate).toFixed(1)}%)
          </div>
        </section>
      );
    }
    // The score bar already shows who is favoured, so the finished draft lists the picks and bans that swung it.
    const turningPoints = draftTurningPoints(stepHeroes, winHistory);
    if (turningPoints.length === 0) return null;
    return (
      <section className="flex shrink-0 flex-col gap-2 clip-chamfer border border-line bg-panel px-3 py-2.5 surface-card sm:px-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-display text-[11px] font-semibold tracking-[0.2em] text-muted">
            <Flame className="h-4 w-4 text-gold" aria-hidden="true" />
            {t("จุดเปลี่ยนของดราฟต์")}
          </h2>
          <div className="hidden w-full max-w-[200px] sm:block">
            <Sparkline values={winHistory} />
          </div>
        </div>
        <ol className="grid gap-1.5 sm:grid-cols-3">
          {turningPoints.map(({ step, hero, swing }) => {
            const side = step.side === "blue" ? "text-blue" : "text-red";
            const swingText = `${swing > 0 ? "+" : "−"}${Math.abs(swing).toFixed(1)}%`;
            return (
              <li
                key={step.step}
                className="flex min-w-0 items-center gap-2 border border-line bg-bg/40 p-1.5 clip-chamfer-sm"
                aria-label={`${displayName(hero)} · ${step.side.toUpperCase()} ${step.action.toUpperCase()} · ${t(
                  "อัตราชนะของ {0} เปลี่ยน {1}",
                  step.side === "blue" ? "BLUE" : "RED",
                  swingText,
                )}`}
              >
                <div className={`relative size-9 shrink-0 overflow-hidden clip-chamfer-sm border border-line ${step.action === "ban" ? "grayscale" : ""}`}>
                  <HeroPortrait name={hero} hero={heroMap.get(hero)} alt="" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-sm font-bold text-ink">{displayName(hero)}</div>
                  <div className={`font-mono text-[10px] font-bold tracking-wider ${side}`}>
                    {step.side.toUpperCase()} {step.action.toUpperCase()}
                  </div>
                </div>
                <div className={`shrink-0 font-mono text-sm font-bold tabular-nums ${swing > 0 ? "text-good" : "text-dim"}`}>
                  {swingText}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    );
  }

  if (variant === "ribbon") {
    return (
      <section className="min-w-0 shrink-0 clip-chamfer border border-line bg-panel surface-card">
      {quotaCounter}
      <div className="flex min-w-0 items-center gap-1.5 px-2 py-1">
        <div className="flex shrink-0 items-center gap-1 pr-1 border-r border-line">
          <Sparkles className="h-3 w-3 text-gold" />
          <span className="font-display text-[10.5px] font-bold tracking-wider">
            AI <span className={sideText}>{isBan ? "BAN" : "PICK"}</span>
          </span>
          {isLoading && <Spinner size="xs" className="text-muted" />}
        </div>

        <div
          className={`flex min-w-0 flex-1 items-center gap-1 overflow-x-auto transition-opacity ${
            isLoading ? "opacity-50" : ""
          }`}
        >
          {isLoading && shown.length === 0 ? (
            Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-7 w-20 shrink-0 animate-pulse bg-panel-2" />
            ))
          ) : shown.length === 0 ? (
            <span className="py-1 font-mono text-[10px] text-muted">{t("ไม่มีคำแนะนำ")}</span>
          ) : (
            <>
              {shown.map(({ rec, lane, fillsLane }, idx) => {
                const hero = heroMap.get(rec.hero_name);
                const win = rec.predicted_win_rate_pct;
                const laneText =
                  language === "en" ? (LANE_SHORT[lane]?.en ?? lane) : (LANE_SHORT[lane]?.th ?? lane);
                const laneHint = fillsLane ? t("เติมเลนที่ยังขาด: {0}", laneText) : undefined;
                const ribbonDetail =
                  rec.trigger_reason === "counter"
                    ? formatMatchupExplanations(rec.matchup_explanations, t)
                    : "";
                const baseRibbonTitle = `#${rec.rank} ${displayName(rec.hero_name)} (${LANE_SHORT[lane]?.en ?? lane} · ${win.toFixed(1)}%)`;
                const ribbonTitle = ribbonDetail ? `${baseRibbonTitle} — ${ribbonDetail}` : baseRibbonTitle;
                const recKey = `${currentStep.step}-${selectedLane}-${rec.hero_name}`;
                const shouldAnimate = isNewRecKey(recKey);
                return (
                  <button
                    type="button"
                    key={recKey}
                    disabled={!allowLock}
                    onClick={() => onLockHero(rec.hero_name, filteredLane)}
                    title={ribbonTitle}
                    aria-description={laneHint}
                    style={shouldAnimate ? { animationDelay: `${idx * 35}ms` } : undefined}
                    className={`flex h-7 shrink-0 items-center gap-1 clip-chamfer-sm border px-2 transition-transform duration-150 motion-safe:enabled:hover:-translate-y-0.5 disabled:cursor-not-allowed ${
                      shouldAnimate ? "animate-ai-card-enter" : ""
                    } ${
                      idx === 0
                        ? "border-transparent bg-gold/15 enabled:hover:bg-gold/25"
                        : "border-transparent bg-panel-2 enabled:hover:bg-line-strong"
                    }`}
                  >
                    <span
                      data-recommendation-rank={rec.rank}
                      className="clip-chamfer-sm px-1 font-mono text-[9px] font-bold text-muted recommendation-rank-badge"
                    >
                      #{rec.rank}
                    </span>
                    <div
                      data-recommendation-frame={rec.rank}
                      className="h-4.5 w-4.5 shrink-0 overflow-hidden clip-chamfer-sm border border-line recommendation-rank-frame"
                    >
                      <HeroPortrait name={rec.hero_name} hero={hero} />
                    </div>
                    <span className="max-w-[68px] truncate font-brand text-[10.5px] font-bold text-ink">
                      {displayName(rec.hero_name)}
                    </span>
                    {!isBan && allyPoolHeroes?.has(rec.hero_name) && (
                      <span className="border border-transparent bg-gold/15 px-1 font-mono text-[8px] font-bold text-gold">
                        POOL
                      </span>
                    )}
                    {isBan && enemyPoolHeroes?.has(rec.hero_name) && (
                      <span
                        title={enemyPoolName ? `${enemyPoolName}` : undefined}
                        className="max-w-[72px] truncate border border-transparent bg-red/15 px-1 font-mono text-[8px] font-bold text-red"
                      >
                        {enemyPoolName ? enemyPoolName : "TARGET"}
                      </span>
                    )}
                    {laneHint && (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-lane-missing"
                        title={laneHint}
                      />
                    )}
                    <span
                      className={`font-mono text-[11px] font-semibold tabular-nums ${
                        win >= 50 ? "text-good" : "text-muted"
                      }`}
                    >
                      {win.toFixed(0)}% WR
                    </span>
                  </button>
                );
              })}
              {banUnlockedHeroes.slice(0, 2).map((u) => (
                <button
                  type="button"
                  key={`unlock-${u.hero_name}`}
                  disabled={!allowLock}
                  onClick={() => onLockHero(u.hero_name)}
                  className="flex h-7 shrink-0 items-center gap-1 border border-transparent bg-line px-1.5 font-display text-[10px] font-semibold text-ink transition-colors enabled:hover:bg-line-strong enabled:hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed"
                >
                  <Flame className="h-3 w-3 shrink-0" />
                  <span className="max-w-[96px] truncate">{displayName(u.hero_name)}</span>
                </button>
              ))}
            </>
          )}
        </div>
      </div>
      </section>
    );
  }

  return (
    <section
      className={
        embeddedList
          ? "flex flex-col pb-24"
          : "flex min-h-0 flex-col overflow-hidden clip-chamfer border border-line bg-panel surface-card"
      }
    >
      {quotaCounter}
      {/* Compact Header with Inline Lane Filter Tabs, Missing Lanes & Unlocked Heroes */}
      {!embeddedList && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-2.5 py-1 lg:flex-nowrap xl:px-3.5 xl:py-1.5">
          <div className="flex min-w-0 items-center gap-2 lg:flex-1">
            <Sparkles className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
            <h2 className="truncate font-brand text-xs font-bold tracking-wider sm:text-base xl:shrink-0 xl:overflow-visible">
              {isBan ? t("AI แนะนำแบน") : t("AI แนะนำพิก")}
              <span className={`ml-1.5 ${sideText}`}>· {currentStep.side.toUpperCase()}</span>
            </h2>
            <span className="hidden min-w-0 truncate text-[11px] text-dim sm:inline">{t("% = ความมั่นใจของ AI")}</span>
            {isLoading && <Spinner size="sm" className="text-muted" />}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 lg:shrink-0 lg:flex-nowrap">
            {/* Interactive Lane Filter Tabs */}
            <LaneBar
              value={selectedLane}
              onChange={toggleLane}
              includeAll
              allValue="ALL"
              size="sm"
              hideTextOnMobile
              missingLanes={missing.size < 5 ? missing : undefined}
              ariaLabel={t("กรองตำแหน่งที่แนะนำ")}
              className="gap-1.5 sm:gap-1 lg:flex-nowrap"
              buttonClassName="shrink-0 touch-manipulation max-sm:min-h-8 max-sm:px-2.5 max-sm:[&_svg]:size-3.5"
              getButtonProps={(key) => key === "ALL" ? { title: t("แสดงคำแนะนำทุกตำแหน่ง") } : {}}
            />
          </div>
        </div>
      )}

      {/* Ban-Unlocked Heroes strip */}
      {/* On desktop the strip keeps its row while empty, so the panel does not change height between steps. */}
      {!embeddedList && banUnlockedHeroes.length === 0 && (
        <div aria-hidden="true" className="hidden h-[37px] shrink-0 border-b border-line lg:block" />
      )}
      {banUnlockedHeroes.length > 0 && (
        <div className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-line px-2.5 py-1 sm:gap-2 lg:h-[37px] xl:px-3.5">
          <span className="flex shrink-0 items-center gap-1 text-[10px] font-semibold text-gold sm:text-[11px]">
            <Flame className="h-3.5 w-3.5 shrink-0" />
            {t("ตัวหลุดแบน:")}
          </span>
          {banUnlockedHeroes.slice(0, 4).map((u) => {
            const triggers = (u.triggered_by ?? []).map(displayName).join(", ");
            return (
              <button
                type="button"
                key={u.hero_name}
                disabled={!allowLock}
                onClick={() => onLockHero(u.hero_name)}
                title={triggers ? t("เก่งขึ้นเพราะแบน {0}", triggers) : undefined}
                className="flex min-h-7 shrink-0 items-center gap-1.5 border border-transparent bg-line px-2 py-1 text-left transition-colors enabled:hover:bg-line-strong focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed"
              >
                <div className="h-4.5 w-4.5 shrink-0 overflow-hidden">
                  <HeroPortrait name={u.hero_name} hero={heroMap.get(u.hero_name)} />
                </div>
                <span className="font-display text-[11px] font-bold whitespace-nowrap text-ink">
                  {displayName(u.hero_name)}
                </span>
                {triggers && <span className="font-mono text-[9px] whitespace-nowrap text-gold">{t("← แบน")} {triggers}</span>}
              </button>
            );
          })}
        </div>
      )}

      {/* Recommendation list: vertical on Mobile/iPad, 5-column horizontal deck on Laptop/Desktop (lg+) */}
      <ol
        className={`${
          embeddedList
            ? "divide-y divide-line transition-opacity"
            : "min-h-0 flex-1 divide-y divide-line overflow-y-auto transition-opacity lg:grid lg:grid-cols-5 lg:divide-x lg:divide-y-0 lg:overflow-hidden"
        } ${isLoading ? "opacity-50" : ""}`}
      >
        {isLoading && shown.length === 0 &&
          Array.from({ length: 5 }).map((_, i) => (
            <li key={i} className="flex h-[60px] items-center gap-3 px-3 lg:h-[112px] lg:flex-col lg:justify-center xl:h-[145px]">
              <div className="h-11 w-11 animate-pulse bg-panel-2" />
              <div className="h-3.5 w-24 animate-pulse bg-panel-2" />
            </li>
          ))}
        {!isLoading && visibleShown.length === 0 && (
          <li className="col-span-5 flex h-[60px] items-center justify-center p-4 font-mono text-xs text-muted lg:h-[112px] xl:h-[145px]">
            {trimmedSearch ? t("ไม่พบฮีโร่ที่ตรงกับตัวกรอง") : t("ไม่มีคำแนะนำสำหรับตำแหน่งนี้")}
          </li>
        )}
        {visibleShown.map(({ rec, lane, fillsLane }, idx) => {
          const hero = heroMap.get(rec.hero_name);
          const triggerNames = (rec.triggered_by ?? []).map(displayName);
          const matchupDetail =
            rec.trigger_reason === "counter"
              ? formatMatchupExplanations(rec.matchup_explanations, t)
              : "";
          const baseTriggerTitle =
            rec.trigger_reason === "counter"
              ? t("แก้ทาง {0}", triggerNames.join(", "))
              : rec.trigger_reason === "combo"
                ? t("คอมโบกับ {0}", triggerNames.join(", "))
                : isBan || rec.trigger_reason === "protect"
                  ? t("เซฟ {0}", triggerNames.join(", "))
                  : t("ไร้ตัวแก้จากการแบน {0}", triggerNames.join(", "));
          const triggerTitle = matchupDetail ? `${baseTriggerTitle} — ${matchupDetail}` : baseTriggerTitle;

          const triggerBadgeText =
            rec.trigger_reason === "counter"
              ? t("ชนะทาง {0}", triggerNames.join(", "))
              : rec.trigger_reason === "combo"
                ? t("คู่ {0}", triggerNames.join(", "))
                : isBan || rec.trigger_reason === "protect"
                  ? t("เซฟ {0}", triggerNames.join(", "))
                  : t("ไร้ตัวแก้ ({0})", triggerNames.join(", "));

          const TriggerIcon =
            rec.trigger_reason === "counter"
              ? Swords
              : rec.trigger_reason === "combo"
                ? Link2
                : isBan || rec.trigger_reason === "protect"
                  ? Shield
                  : Zap;

          const triggerBadgeClass =
            rec.trigger_reason === "counter"
              ? "border-transparent bg-red/10 text-red"
              : rec.trigger_reason === "combo"
                ? "border-transparent bg-blue/10 text-blue"
                : "border-transparent bg-gold/10 text-gold";

          const recKey = `${currentStep.step}-${selectedLane}-${rec.hero_name}`;
          const shouldAnimate = isNewRecKey(recKey);
          return (
            <li
              key={recKey}
              className={`relative min-w-0 overflow-hidden ${shouldAnimate ? "animate-ai-card-enter" : ""}`}
              style={shouldAnimate ? { animationDelay: `${idx * 35}ms` } : undefined}
            >
              <button
                type="button"
                disabled={!allowLock}
                title={triggerNames.length > 0 ? triggerTitle : undefined}
                onClick={() => onLockHero(rec.hero_name, filteredLane)}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  e.currentTarget.style.setProperty("--mx", `${e.clientX - rect.left}px`);
                  e.currentTarget.style.setProperty("--my", `${e.clientY - rect.top}px`);
                }}
                className={`group flex h-full w-full min-w-0 items-center gap-2.5 overflow-hidden clip-chamfer-sm px-3 py-2 text-left transition-transform duration-150 motion-safe:enabled:hover:-translate-y-0.5 enabled:hover:bg-panel-2 enabled:hover:surface-spotlight focus-visible:-outline-offset-2 disabled:cursor-not-allowed sm:px-3.5 sm:py-2.5 lg:flex-col lg:items-stretch lg:justify-between lg:gap-1 lg:p-1.5 xl:gap-1.5 xl:p-2.5 ${
                  rec.rank === 1 ? "bg-gold/[0.06]" : ""
                }`}
              >
                {/* 1. Desktop Layout (lg+): Vertical Stack, Full-Width Trigger Badge & Probability Bar */}
                <div className="hidden w-full min-w-0 flex-col items-center gap-1 lg:flex xl:gap-1.5">
                  {/* Portrait + Rank */}
                  <div
                    data-recommendation-frame={rec.rank}
                    className="relative h-9 w-9 shrink-0 overflow-hidden clip-chamfer-sm border border-line recommendation-rank-frame xl:h-13 xl:w-13"
                  >
                    <HeroPortrait name={rec.hero_name} hero={hero} />
                    <span
                      data-recommendation-rank={rec.rank}
                      className="absolute top-0.5 left-0.5 clip-chamfer-sm bg-bg/90 px-1 font-mono text-[9px] font-bold text-ink recommendation-rank-badge"
                    >
                      #{rec.rank}
                    </span>
                    {/* Pool tag sits on the portrait, so cards keep one height whether a pool is on or not. */}
                    {(isBan ? enemyPoolHeroes : allyPoolHeroes)?.has(rec.hero_name) && (
                      <span
                        title={
                          isBan ? `ENEMY POOL${enemyPoolName ? ` · ${enemyPoolName}` : ""}` : `POOL${allyPoolName ? ` · ${allyPoolName}` : ""}`
                        }
                        className={`absolute inset-x-0 bottom-0 text-center font-mono text-[8px] font-bold leading-[11px] text-bg ${
                          isBan ? "bg-red" : "bg-gold"
                        }`}
                      >
                        POOL
                      </span>
                    )}
                  </div>

                  {/* Name + Lane */}
                  <div className="flex w-full min-w-0 items-baseline justify-between gap-1">
                    <span className="truncate font-brand text-[11px] font-bold leading-tight text-ink xl:text-sm">
                      {displayName(rec.hero_name)}
                    </span>
                    <span
                      className={`shrink-0 border px-1 font-mono text-[9px] font-bold ${
                        fillsLane ? "border-lane-missing/45 bg-lane-missing/10 text-lane-missing" : "border-transparent text-muted"
                      }`}
                      title={fillsLane ? t("เติมเลนที่ยังขาด: {0}", LANE_SHORT[lane]?.th ?? lane) : undefined}
                    >
                      {fillsLane && "+"}
                      {LANE_SHORT[lane]?.en ?? lane}
                    </span>
                  </div>

                  {/* Full-width Trigger Badge */}
                  {triggerNames.length > 0 ? (
                    <div className="w-full min-w-0" title={triggerTitle}>
                      <span
                        className={`flex h-[18px] w-full items-center justify-center gap-1 clip-chamfer-sm border px-1.5 font-mono text-[9px] leading-tight ${triggerBadgeClass}`}
                      >
                        <TriggerIcon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{triggerBadgeText}</span>
                      </span>
                    </div>
                  ) : (
                    <div className="h-[18px] w-full truncate text-center font-mono text-[10px] leading-[18px] text-dim">{rec.primary_role}</div>
                  )}

                  {/* Probability Bar */}
                  <div className="flex w-full items-center gap-1 pt-0.5">
                    <div className="h-1.5 min-w-0 flex-1 overflow-hidden clip-chamfer-sm bg-panel-2" title={confidenceLabel}>
                      <div
                        className={rec.rank === 1 ? "h-full bg-gold" : "h-full bg-muted/60"}
                        style={{ width: `${(rec.probability_pct / maxProb) * 100}%` }}
                      />
                    </div>
                    <span className="shrink-0 font-mono text-[11px] font-bold tabular-nums text-ink">
                      {rec.probability_pct.toFixed(0)}%
                    </span>
                  </div>
                </div>

                {/* 2. Mobile & Tablet Layout (<lg): Horizontal Row */}
                <div className="flex w-full min-w-0 items-center gap-2.5 lg:hidden">
                  <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
                    <span
                      data-recommendation-rank={rec.rank}
                      className="inline-grid min-h-4 w-3.5 shrink-0 place-items-center font-mono text-xs font-bold text-dim recommendation-rank-badge sm:w-4 sm:text-sm"
                    >
                      {rec.rank}
                    </span>
                    <div
                      data-recommendation-frame={rec.rank}
                      className="relative h-10 w-10 shrink-0 overflow-hidden clip-chamfer-sm border border-line recommendation-rank-frame sm:h-11 sm:w-11"
                    >
                      <HeroPortrait name={rec.hero_name} hero={hero} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-brand text-sm font-bold leading-tight tracking-wide sm:text-base">
                          {displayName(rec.hero_name)}
                        </span>
                        {!isBan && allyPoolHeroes?.has(rec.hero_name) && (
                          <span className="shrink-0 border border-transparent bg-gold/10 px-1 font-mono text-[8.5px] font-bold text-gold">
                            POOL
                          </span>
                        )}
                        {isBan && enemyPoolHeroes?.has(rec.hero_name) && (
                          <span
                            title={enemyPoolName ? `${enemyPoolName}` : undefined}
                            className="max-w-[72px] shrink-0 truncate border border-transparent bg-red/10 px-1 font-mono text-[8.5px] font-bold text-red"
                          >
                            {enemyPoolName ? enemyPoolName : "TARGET"}
                          </span>
                        )}
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 font-mono text-[9.5px] font-bold sm:text-[10px] ${
                            fillsLane ? "border border-lane-missing/45 bg-lane-missing/10 p-0.5 text-lane-missing sm:px-1 sm:py-0" : "text-muted"
                          }`}
                          title={fillsLane ? t("เติมเลนที่ยังขาด: {0}", LANE_SHORT[lane]?.th ?? lane) : LANE_SHORT[lane]?.th ?? lane}
                          aria-label={LANE_SHORT[lane]?.th ?? lane}
                        >
                          <LaneIcon lane={lane} className="h-3 w-3 shrink-0" />
                          <span className="hidden sm:inline">
                            {fillsLane && "+"}
                            {LANE_SHORT[lane]?.en ?? lane}
                          </span>
                        </span>
                        <span
                          className={`ml-auto shrink-0 font-mono text-[11px] font-bold tabular-nums ${
                            rec.predicted_win_rate_pct >= 50 ? "text-good" : "text-muted"
                          }`}
                        >
                          {rec.predicted_win_rate_pct.toFixed(0)}% WR
                        </span>
                      </div>

                      {/* Trigger badge */}
                      {triggerNames.length > 0 ? (
                        <div className="mt-0.5 min-w-0" title={triggerTitle}>
                          <span
                            className={`inline-flex max-w-full items-center gap-1 border px-1 py-0.5 font-mono text-[9px] leading-tight ${triggerBadgeClass}`}
                          >
                            <TriggerIcon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{triggerBadgeText}</span>
                          </span>
                          {matchupDetail && (
                            <span className="mt-0.5 block text-[10.5px] leading-snug wrap-anywhere text-muted">
                              {matchupDetail}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="mt-0.5 truncate text-[10.5px] text-dim">{rec.primary_role}</div>
                      )}

                      {/* Probability bar */}
                      <div className="mt-1 flex items-center gap-1.5">
                        <div className="h-1.5 min-w-0 flex-1 overflow-hidden clip-chamfer-sm bg-panel-2" title={confidenceLabel}>
                          <div
                            className={rec.rank === 1 ? "h-full bg-gold" : "h-full bg-muted/60"}
                            style={{ width: `${(rec.probability_pct / maxProb) * 100}%` }}
                          />
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-muted tabular-nums">
                          {rec.probability_pct.toFixed(0)}%
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </button>
            </li>
          );
        })}
      </ol>

      {winHistory.filter((v) => v !== undefined).length >= 2 && (
        <div className="shrink-0 border-t border-line px-3 pt-1.5 pb-1 lg:hidden">
          <div className="flex items-center justify-between font-display text-[9px] tracking-wider text-dim">
            <span>BLUE WIN TREND</span>
            <span>50%</span>
          </div>
          <Sparkline values={winHistory} />
        </div>
      )}
    </section>
  );
});
