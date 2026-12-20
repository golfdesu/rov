import { useLanguage } from "../i18n/language";
import { Ban, ClockAlert, Layers, Pen } from "@keyline-icons/react/sharp";
import { type KeyboardEvent, memo, useEffect, useRef } from "react";
import type { DraftStep, Hero, HeroRecommendation, LaneKey } from "../types/draft";
import { type DraftSlot, LANE_SHORT, laneKey } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { TeamGlobalBanSummary } from "./TeamGlobalBanSummary";
import { EMPTY_LIST, EMPTY_RECORD } from "../utils/emptyDefaults";

interface TeamColumnProps {
  side: "blue" | "red";
  teamName: string;
  picks: string[];
  bans: string[];
  pickLanes?: Record<string, LaneKey>;
  /** Lane to show per pick; heroes left out show their main lane. */
  displayLanes?: Record<string, LaneKey>;
  timedOutHeroes?: Record<string, "late" | "autolock">;
  conflictingSlots?: readonly DraftSlot[];
  editingSlot?: DraftSlot | null;
  banOpensDialog?: boolean;
  onEditSlot?: (slot: DraftSlot) => void;
  usedHeroes?: string[];
  usedHeroOriginGames?: Record<string, number>;
  rawUsedCount?: number;
  gameNumber?: number;
  poolLaneStats?: { lane: LaneKey; remaining: number; total: number }[];
  heroMap: Map<string, Hero>;
  currentStep: DraftStep | null;
  predictedNextPicks?: HeroRecommendation[];
  predictedNextBans?: HeroRecommendation[];
  onLockHero?: (heroName: string) => void;
  onOpenGlobalBanForTeam?: () => void;
  onRemoveUsedHero?: (heroName: string) => void;
  variant?: "full" | "compact";
}

function slotControls(
  activate?: () => void,
  edit?: { label: string; id: string; hasPopup?: boolean; isEditing?: boolean },
) {
  return {
    role: activate ? "button" : undefined,
    tabIndex: activate ? 0 : undefined,
    "aria-label": edit?.label,
    "aria-haspopup": edit?.hasPopup ? ("dialog" as const) : undefined,
    "aria-current": edit?.isEditing ? ("true" as const) : undefined,
    "data-draft-slot": edit?.id,
    onClick: activate,
    onKeyDown: activate ? (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      activate();
    } : undefined,
  };
}

function ConflictOutline() {
  return (
    <span
      aria-hidden="true"
      data-conflict-outline
      className="pointer-events-none absolute inset-0 z-20 border-2 border-red opacity-0 shadow-[inset_0_0_8px_var(--color-red)]"
    />
  );
}

function SplitStampOverlays({ side }: { side: "blue" | "red" }) {
  const isBlue = side === "blue";
  return (
    <>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-1/2 z-20 h-[2px] -translate-y-1/2 origin-center opacity-0 motion-safe:animate-lock-horizon-line ${
          isBlue
            ? "bg-gradient-to-r from-transparent via-blue to-transparent shadow-[0_0_6px_var(--color-blue)]"
            : "bg-gradient-to-r from-transparent via-red to-transparent shadow-[0_0_6px_var(--color-red)]"
        }`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-20 opacity-0 motion-safe:animate-lock-stamp-flash ${
          isBlue
            ? "shadow-[inset_0_0_0_1.5px_var(--color-blue),inset_0_0_14px_color-mix(in_oklab,var(--color-blue)_38%,transparent)]"
            : "shadow-[inset_0_0_0_1.5px_var(--color-red),inset_0_0_14px_color-mix(in_oklab,var(--color-red)_38%,transparent)]"
        }`}
      />
    </>
  );
}

export const TeamColumn = memo(function TeamColumn({
  side,
  teamName,
  picks,
  bans,
  pickLanes = EMPTY_RECORD,
  displayLanes = pickLanes,
  timedOutHeroes = EMPTY_RECORD,
  conflictingSlots = EMPTY_LIST,
  editingSlot = null,
  banOpensDialog = false,
  onEditSlot,
  usedHeroes = EMPTY_LIST,
  usedHeroOriginGames = EMPTY_RECORD,
  rawUsedCount = 0,
  gameNumber = 1,
  poolLaneStats = EMPTY_LIST,
  heroMap,
  currentStep,
  predictedNextPicks = EMPTY_LIST,
  predictedNextBans = EMPTY_LIST,
  onLockHero,
  onOpenGlobalBanForTeam,
  onRemoveUsedHero,
  variant = "full",
}: TeamColumnProps) {
  const { t } = useLanguage();
  // Only animate heroes newly locked while mounted (prevents replay on side-swap or tab switch).
  const prevPicksRef = useRef<readonly string[]>(picks);
  const prevBansRef = useRef<readonly string[]>(bans);
  const animPicksRef = useRef<Set<string>>(new Set());
  const animBansRef = useRef<Set<string>>(new Set());
  const syncSlotAnims = (curr: readonly string[], prev: readonly string[], set: Set<string>) => {
    for (const key of set) {
      const idx = Number(key.split(":", 1)[0]);
      if (curr[idx] !== key.slice(key.indexOf(":") + 1)) set.delete(key);
    }
    curr.forEach((h, i) => {
      if (h && prev[i] !== h) set.add(`${i}:${h}`);
    });
  };
  syncSlotAnims(picks, prevPicksRef.current, animPicksRef.current);
  syncSlotAnims(bans, prevBansRef.current, animBansRef.current);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    prevPicksRef.current = picks;
    prevBansRef.current = bans;
  }, [picks, bans]);
  const isBlue = side === "blue";
  const isMyTurn = !editingSlot && currentStep?.side === side;
  const activePickSlot = !editingSlot && currentStep?.side === side && currentStep?.action === "pick" ? picks.length : -1;
  const activeBanSlot = !editingSlot && currentStep?.side === side && currentStep?.action === "ban" ? bans.length : -1;
  const accent = isBlue ? "text-blue" : "text-red";
  const heroPrimaryLane = (h: Hero) =>
    laneKey(h.main_pro_lane && h.main_pro_lane !== "Unpicked" ? h.main_pro_lane : h.lane);
  const displayedPickLanes = picks.map((name) => {
    const hero = heroMap.get(name);
    return displayLanes[name] ?? (hero ? heroPrimaryLane(hero) : "");
  });
  const laneCounts = new Map<string, number>();
  for (const lane of displayedPickLanes) {
    if (Object.hasOwn(LANE_SHORT, lane)) laneCounts.set(lane, (laneCounts.get(lane) ?? 0) + 1);
  }

  const isReplaceLocked = Boolean(editingSlot);

  const getEdit = (action: DraftSlot["action"], index: number, hero?: string) => {
    if (!hero || !onEditSlot) return undefined;
    const conflict = conflictingSlots.some((slot) => slot.side === side && slot.action === action && slot.index === index);
    const isEditing = Boolean(
      editingSlot && editingSlot.side === side && editingSlot.action === action && editingSlot.index === index,
    );
    const lane = action === "pick" ? displayedPickLanes[index] : "";
    const overlappingLane = (laneCounts.get(lane) ?? 0) > 1;
    const label = t(action === "pick" ? "แก้ Pick {0} ({1})" : "แก้ Ban {0} ({1})", index + 1, displayName(hero));
    return {
      id: `${side}-${action}-${index}`,
      label: [
        label,
        conflict ? t("ติด Global Ban") : "",
        overlappingLane ? t("เลน {0} ซ้ำในทีม", LANE_SHORT[lane].en) : "",
      ].filter(Boolean).join(" · "),
      conflict,
      overlappingLane,
      isEditing,
      hasPopup: action === "pick" ? !isEditing : banOpensDialog,
      activate: isReplaceLocked ? undefined : () => onEditSlot({ side, action, index }),
    };
  };

  if (variant === "compact") {
    const renderCompactBanSlots = (extraClass = "") => (
      <div className={`flex items-center gap-0.5 min-[410px]:gap-1 ${isBlue ? "" : "flex-row-reverse"} ${extraClass}`}>
        {Array.from({ length: 4 }).map((_, i) => {
          const bName = bans[i];
          const animateBan = Boolean(bName && animBansRef.current.has(`${i}:${bName}`));
          const banTimedOut = bName ? timedOutHeroes[bName] : undefined;
          const isBanActive = i === activeBanSlot;
          const ghostBanOffset = i - bans.length;
          const ghostBan =
            !bName && ghostBanOffset >= 0 && ghostBanOffset < 2 ? predictedNextBans[ghostBanOffset] : undefined;
          const canClickGhostBan = Boolean(ghostBan && isBanActive && onLockHero && !isReplaceLocked);
          const edit = getEdit("ban", i, bName);
          const activate = edit?.activate ?? (canClickGhostBan && ghostBan ? () => onLockHero?.(ghostBan.hero_name) : undefined);
          return (
            <div
              key={i}
              {...slotControls(activate, edit)}
              title={edit?.label ?? (
                bName
                  ? `Ban: ${displayName(bName)}${
                      banTimedOut === "autolock"
                        ? t(" · หมดเวลา (Auto-Lock)")
                        : banTimedOut
                          ? t(" · แบนไม่ทันเวลา (0:00)")
                          : ""
                    }`
                  : ghostBan
                    ? t("AI คาดการณ์แบน: {0}", displayName(ghostBan.hero_name))
                    : `Ban ${i + 1}`
              )}
              className={`relative aspect-square h-7 w-7 shrink-0 overflow-hidden clip-chamfer-sm border bg-bg max-[374px]:size-6 min-[410px]:h-8 min-[410px]:w-8 sm:h-9 sm:w-9 ${
                isBanActive
                  ? "border-gold animate-slot-pulse"
                  : edit?.isEditing
                    ? "border-gold ring-2 ring-gold/80 animate-slot-pulse"
                    : banTimedOut || edit?.conflict
                      ? "border-red ring-1 ring-red/70"
                    : ghostBan
                      ? "border-dashed border-red/50"
                      : "border-line"
              } ${isReplaceLocked && !edit?.isEditing ? "opacity-45" : ""} ${i === 2 ? (isBlue ? "ml-0.5 min-[410px]:ml-1" : "mr-0.5 min-[410px]:mr-1") : ""} ${activate ? "cursor-pointer hover:border-gold/60 focus-visible:border-gold" : ""}`}
            >
              {edit?.conflict && <ConflictOutline />}
              {bName ? (
                <div key={bName} className={`relative h-full w-full ${animateBan ? "animate-ban-lock" : ""}`}>
                  <HeroPortrait name={bName} hero={heroMap.get(bName)} className="grayscale opacity-65" />
                  <div
                    className={`pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,transparent_45%,var(--color-red)_46%,var(--color-red)_54%,transparent_55%)] opacity-85 ${
                      animateBan ? "animate-ban-slash" : ""
                    }`}
                  />
                  {banTimedOut && (
                    <>
                      <span className="pointer-events-none absolute top-0.5 right-0.5 z-10 grid h-3 w-3 place-items-center bg-red text-bg shadow sm:h-3.5 sm:w-3.5">
                        <ClockAlert className="h-2 w-2 sm:h-2.5 sm:w-2.5" />
                      </span>
                      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-red/95 py-[1px] text-center font-display text-[7px] font-extrabold leading-none text-bg sm:text-[8px]">
                        {t("ไม่ทัน")}
                      </span>
                    </>
                  )}
                  {edit?.isEditing && (
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gold py-[1px] text-center font-display text-[7px] font-extrabold leading-none text-bg sm:text-[8px]">
                      {t("แก้")}
                    </span>
                  )}
                </div>
              ) : ghostBan ? (
                <div className="h-full w-full opacity-40 transition-opacity duration-200 hover:opacity-75">
                  <div key={ghostBan.hero_name} className={`h-full w-full ${mountedRef.current ? "animate-ghost-enter" : ""}`}>
                    <HeroPortrait
                      name={ghostBan.hero_name}
                      hero={heroMap.get(ghostBan.hero_name)}
                      className="saturate-50"
                    />
                  </div>
                </div>
              ) : (
                <span className="grid h-full place-items-center font-mono text-[10px] font-bold text-dim sm:text-xs">
                  B{i + 1}
                </span>
              )}
            </div>
          );
        })}
      </div>
    );

    return (
      <section
        aria-label={`${side} team compact`}
        className={`flex min-w-0 flex-col gap-1.5 overflow-hidden clip-chamfer surface-card border bg-panel p-1.5 sm:p-2 ${
          isMyTurn ? "border-gold/70" : isBlue ? "border-blue/35" : "border-red/35"
        }`}
      >
        {/* Row 1: Team Name + Active Turn Badge + (iPad Ban Slots) + Global Ban Button */}
        <div className={`flex min-w-0 items-center justify-between gap-1.5 ${isBlue ? "" : "flex-row-reverse"}`}>
          <div className={`flex min-w-0 flex-1 items-center gap-1.5 ${isBlue ? "" : "flex-row-reverse"}`}>
            <div className={`h-4 w-1 shrink-0 ${isBlue ? "bg-blue" : "bg-red"} ${isMyTurn ? "animate-pulse" : ""}`} />
            <span className={`truncate font-brand text-xs font-bold tracking-wider sm:text-sm ${accent}`}>
              {teamName}
            </span>
            {isMyTurn && (
              <span className="shrink-0 animate-fade-in clip-chamfer-sm border border-transparent bg-gold/15 px-2 py-px font-display text-[10px] font-bold text-gold">
                {currentStep?.action === "ban" ? "BAN" : "PICK"}
              </span>
            )}
          </div>

          <div className={`flex shrink-0 items-center gap-1.5 ${isBlue ? "" : "flex-row-reverse"}`}>
            {/* Tablet/iPad (>=sm): inline square ban slots */}
            {renderCompactBanSlots("hidden sm:flex")}

            {onOpenGlobalBanForTeam ? (
              <button
                type="button"
                disabled={isReplaceLocked}
                onClick={onOpenGlobalBanForTeam}
                title={t("Global Ban ของ {0} ({1} ตัว)", teamName, usedHeroes.length)}
                className={`flex h-7 shrink-0 items-center gap-1 clip-chamfer-sm border px-2 font-mono text-[10px] font-bold disabled:cursor-not-allowed disabled:opacity-45 sm:h-9 sm:px-2.5 sm:text-xs ${
                  isBlue
                    ? "border-transparent bg-blue/12 text-blue hover:bg-blue/22"
                    : "border-transparent bg-red/12 text-red hover:bg-red/22"
                }`}
              >
                <Layers className="h-3 w-3 shrink-0 sm:h-4 sm:w-4" />
                <span>{gameNumber === 7 ? "ULT" : usedHeroes.length}</span>
              </button>
            ) : (gameNumber > 1 || usedHeroes.length > 0) ? (
              <span
                title={t("Global Ban ของ {0} ({1} ตัว)", teamName, usedHeroes.length)}
                className={`flex h-7 shrink-0 items-center gap-1 clip-chamfer-sm border px-2 font-mono text-[10px] font-bold sm:h-9 sm:px-2.5 sm:text-xs ${
                  isBlue
                    ? "border-transparent bg-blue/12 text-blue"
                    : "border-transparent bg-red/12 text-red"
                }`}
              >
                <Layers className="h-3 w-3 shrink-0 sm:h-4 sm:w-4" />
                <span>{gameNumber === 7 ? "ULT" : usedHeroes.length}</span>
              </span>
            ) : null}
          </div>
        </div>

        {/* Row 2 (Mobile <sm only): Dedicated 4 Square Ban Slots Row */}
        <div className={`flex items-center justify-between gap-1 sm:hidden ${isBlue ? "" : "flex-row-reverse"}`}>
          <span className="font-mono text-[9px] font-bold tracking-wider text-dim">BANS</span>
          {renderCompactBanSlots()}
        </div>

        {/* 5 Horizontal Pick Slots */}
        <div className={`grid grid-cols-5 gap-1 sm:gap-1.5 ${isBlue ? "" : "[direction:rtl]"}`}>
          {Array.from({ length: 5 }).map((_, i) => {
            const name = picks[i];
            const animatePick = Boolean(name && animPicksRef.current.has(`${i}:${name}`));
            const pickTimedOut = name ? timedOutHeroes[name] : undefined;
            const hero = name ? heroMap.get(name) : undefined;
            const manualLane = name ? pickLanes[name] : undefined;
            const effectiveLane = displayedPickLanes[i] ?? "";
            const isActive = i === activePickSlot;
            const ghostOffset = i - picks.length;
            const ghost = !name && ghostOffset >= 0 && ghostOffset < 2 ? predictedNextPicks[ghostOffset] : undefined;
            const ghostHero = ghost ? heroMap.get(ghost.hero_name) : undefined;
            const canClickGhost = Boolean(ghost && isActive && onLockHero && !isReplaceLocked);
            const edit = getEdit("pick", i, name);
            const activate = edit?.activate ?? (canClickGhost && ghost ? () => onLockHero?.(ghost.hero_name) : undefined);

            return (
              <div
                key={i}
                {...slotControls(activate, edit)}
                title={edit?.label ?? (
                  name
                    ? t("{0} ({1}{2}){3}", displayName(name), LANE_SHORT[effectiveLane]?.en ?? effectiveLane, manualLane ? t(" · กำหนดเอง") : "", pickTimedOut === "autolock"
                          ? t(" · หมดเวลา (Auto-Lock)")
                          : pickTimedOut
                            ? t(" · ดราฟไม่ทันเวลา (0:00)")
                            : "")
                    : ghost
                      ? t("คาดการณ์: {0} ({1}%)", displayName(ghost.hero_name), ghost.probability_pct.toFixed(0))
                      : `Pick ${i + 1}`
                )}
                className={`relative aspect-square w-full min-w-0 overflow-hidden clip-chamfer-sm border bg-bg [direction:ltr] ${
                  isActive
                    ? "border-gold animate-slot-pulse"
                    : edit?.isEditing
                      ? "border-gold ring-2 ring-gold/80 animate-slot-pulse"
                      : pickTimedOut || edit?.conflict || edit?.overlappingLane
                        ? "border-red ring-1 ring-red/70 transition-colors hover:border-gold"
                      : ghost
                        ? "border-dashed border-line-strong"
                        : edit
                          ? "border-line transition-colors hover:border-gold/60"
                          : "border-line"
                } ${isReplaceLocked && !edit?.isEditing ? "opacity-45" : ""} ${activate ? "cursor-pointer focus-visible:border-gold" : ""}`}
              >
                {edit?.conflict && <ConflictOutline />}
                {name ? (
                  <>
                    <div
                      key={name}
                      className={`relative h-full w-full ${
                        animatePick ? "motion-safe:animate-lock-split-stamp" : ""
                      }`}
                    >
                      <div className="h-full w-full overflow-hidden">
                        <HeroPortrait name={name} hero={hero} className={animatePick ? "motion-safe:animate-lock-portrait-settle" : ""} />
                      </div>
                    <div className="hidden sm:block absolute inset-0 bg-gradient-to-t from-bg via-transparent to-transparent" />
                    {hero && (
                      <span
                        className={`absolute top-0.5 left-0.5 z-10 inline-flex max-w-[calc(100%-4px)] items-center gap-0.5 truncate p-0.5 font-mono text-[8px] font-bold sm:px-1 sm:py-0 sm:text-[9px] ${
                          manualLane
                            ? "border border-gold/60 bg-bg/95 text-gold"
                            : `bg-bg/85 ${accent}`
                        }`}
                      >
                        <LaneIcon lane={effectiveLane} className="h-2.5 w-2.5 sm:h-3 sm:w-3" />
                        <span className="hidden sm:inline">
                          {LANE_SHORT[effectiveLane]?.en ?? effectiveLane}
                          {manualLane ? "*" : ""}
                        </span>
                      </span>
                    )}
                    {pickTimedOut && (
                      <>
                        <span className="pointer-events-none absolute top-0.5 right-0.5 z-10 hidden items-center gap-0.5 bg-red/95 px-1 py-0.5 font-display text-[8px] font-extrabold leading-none text-bg shadow sm:inline-flex">
                          <ClockAlert className="h-2.5 w-2.5 shrink-0" />
                          <span>{t("ดราฟไม่ทัน")}</span>
                        </span>
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center justify-center gap-0.5 bg-red/95 py-0.5 font-display text-[8px] font-extrabold leading-none text-bg sm:hidden">
                          <ClockAlert className="h-2.5 w-2.5 shrink-0" />
                          <span>{t("ไม่ทัน")}</span>
                        </span>
                      </>
                    )}
                    {edit?.isEditing && (
                      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gold py-0.5 text-center font-display text-[8px] font-extrabold leading-none text-bg">
                        {t("กำลังแก้")}
                      </span>
                    )}
                    <div className="hidden sm:block absolute inset-x-0 bottom-0 truncate px-0.5 pb-0.5 text-center font-display text-[9px] font-bold leading-tight text-ink sm:px-1 sm:text-xs">
                      {displayName(name)}
                    </div>
                  </div>
                  {animatePick && <SplitStampOverlays key={`split-stamp-${name}`} side={side} />}
                  </>
                ) : ghost ? (
                  <div className="relative h-full w-full opacity-50 transition-opacity duration-200 hover:opacity-85">
                    <div key={ghost.hero_name} className={`relative h-full w-full ${mountedRef.current ? "animate-ghost-enter" : ""}`}>
                      <HeroPortrait name={ghost.hero_name} hero={ghostHero} className="saturate-50" />
                      <span className="absolute top-0.5 right-0.5 max-w-[calc(100%-4px)] truncate bg-bg/90 px-0.5 font-mono text-[8px] font-bold text-gold sm:text-[9px]">
                        {ghost.probability_pct.toFixed(0)}%
                      </span>
                      <div className="hidden sm:block absolute inset-x-0 bottom-0 truncate bg-bg/85 px-0.5 text-center font-display text-[8px] font-bold text-ink sm:text-[9px]">
                        {displayName(ghost.hero_name)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`grid h-full place-items-center font-mono text-[11px] font-bold sm:text-sm ${
                      isActive ? "bg-gold/10 text-gold" : "text-line-strong"
                    }`}
                  >
                    P{i + 1}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section aria-label={`${side} team`} className="flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-y-auto">
      {/* Team header */}
      <div className={`flex shrink-0 items-center justify-between gap-2 ${isBlue ? "" : "flex-row-reverse"}`}>
        <div className={`flex min-w-0 items-center gap-2 ${isBlue ? "" : "flex-row-reverse"}`}>
          <div className={`h-4.5 w-1.5 shrink-0 ${isBlue ? "bg-blue" : "bg-red"} ${isMyTurn ? "animate-pulse" : ""}`} />
          <h2 className={`truncate font-brand text-xs font-bold tracking-[0.12em] sm:text-base ${accent}`}>
            {isBlue ? "BLUE" : "RED"} · <span className="text-ink">{teamName}</span>
          </h2>
        </div>
      </div>

      {/* Ban slots */}
      <div className={`flex shrink-0 items-center gap-1 sm:gap-1.5 ${isBlue ? "" : "flex-row-reverse"}`}>
          <Ban className="hidden h-4 w-4 shrink-0 text-dim sm:block" aria-label="Bans" />
          {Array.from({ length: 4 }).map((_, i) => {
            const name = bans[i];
            const animateBan = Boolean(name && animBansRef.current.has(`${i}:${name}`));
            const banTimedOut = name ? timedOutHeroes[name] : undefined;
            const isActive = i === activeBanSlot;
            const ghostBanOffset = i - bans.length;
            const ghostBan =
              !name && ghostBanOffset >= 0 && ghostBanOffset < 2 ? predictedNextBans[ghostBanOffset] : undefined;
            const canClickGhostBan = Boolean(ghostBan && isActive && onLockHero && !isReplaceLocked);
            const edit = getEdit("ban", i, name);
            const activate = edit?.activate ?? (canClickGhostBan && ghostBan ? () => onLockHero?.(ghostBan.hero_name) : undefined);
            const banTriggers = ghostBan?.triggered_by?.map(displayName) ?? [];

            return (
              <div
                key={i}
                {...slotControls(activate, edit)}
                title={edit?.label ?? (
                  name
                    ? `${displayName(name)}${
                        banTimedOut === "autolock"
                          ? t(" · หมดเวลา (Auto-Lock)")
                          : banTimedOut
                            ? t(" · แบนไม่ทันเวลา (0:00)")
                            : ""
                      }`
                    : ghostBan
                      ? t("AI คาดการณ์แบน #{0}: {1} ({2}%){3}", ghostBanOffset + 1, displayName(ghostBan.hero_name), ghostBan.probability_pct.toFixed(1), banTriggers.length > 0 ? t(" · ป้องกัน {0}", banTriggers.join(", ")) : "")
                      : `Ban ${i + 1}`
                )}
                className={`relative aspect-square h-8.5 shrink-0 overflow-hidden clip-chamfer-sm border bg-panel sm:h-11 lg:h-11 xl:h-12 2xl:h-13 ${
                  isActive
                    ? "border-gold animate-slot-pulse"
                    : edit?.isEditing
                      ? "border-gold ring-2 ring-gold/80 animate-slot-pulse"
                      : banTimedOut || edit?.conflict
                        ? "border-red ring-1 ring-red/75"
                      : ghostBan
                        ? "border-dashed border-red/50"
                        : "border-line"
                } ${isReplaceLocked && !edit?.isEditing ? "opacity-45" : ""} ${i === 2 ? (isBlue ? "ml-1 sm:ml-2" : "mr-1 sm:mr-2") : ""} ${activate ? "cursor-pointer hover:border-gold/60 focus-visible:border-gold" : ""}`}
              >
                {edit?.conflict && <ConflictOutline />}
                {name ? (
                  <div key={name} className={`relative h-full w-full ${animateBan ? "animate-ban-lock" : ""}`}>
                    <HeroPortrait name={name} hero={heroMap.get(name)} className="grayscale opacity-60" />
                    <div
                      className={`pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,transparent_46%,var(--color-red)_47%,var(--color-red)_53%,transparent_54%)] opacity-80 ${
                        animateBan ? "animate-ban-slash" : ""
                      }`}
                    />
                    {banTimedOut && (
                      <>
                        <span className="pointer-events-none absolute top-0.5 right-0.5 z-10 grid h-3.5 w-3.5 place-items-center bg-red text-bg shadow sm:h-4 sm:w-4">
                          <ClockAlert className="h-2.5 w-2.5 sm:h-3 sm:w-3" />
                        </span>
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-red/95 py-0.5 text-center font-display text-[7.5px] font-extrabold leading-none text-bg sm:text-[8.5px]">
                          <span className="sm:hidden">{t("ไม่ทัน")}</span>
                          <span className="hidden sm:inline">{t("แบนไม่ทัน")}</span>
                        </span>
                      </>
                    )}
                    {edit?.isEditing && (
                      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gold py-[1px] text-center font-display text-[8px] font-extrabold leading-none text-bg">
                        {t("กำลังแก้")}
                      </span>
                    )}
                  </div>
                ) : ghostBan ? (
                  <div
                    className={`relative h-full w-full transition-opacity duration-200 ${
                      ghostBanOffset === 0 ? "opacity-45 hover:opacity-85" : "opacity-30 hover:opacity-75"
                    }`}
                  >
                    <div key={ghostBan.hero_name} className={`relative h-full w-full ${mountedRef.current ? "animate-ghost-enter" : ""}`}>
                      <HeroPortrait
                        name={ghostBan.hero_name}
                        hero={heroMap.get(ghostBan.hero_name)}
                        className="saturate-50"
                      />
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-bg/85 px-0.5 py-0.5 text-center font-mono text-[8px] font-bold text-red sm:text-[9px]">
                        {displayName(ghostBan.hero_name)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`grid h-full place-items-center font-mono text-[10px] font-bold sm:text-xs ${
                      isActive ? "text-gold" : "text-dim"
                    }`}
                  >
                    B{i + 1}
                  </div>
                )}
              </div>
            );
          })}
        </div>

      {/* Pick slots — flex-1 min-h-0 scales smoothly to fit any laptop/desktop screen height */}
      <div className="flex min-h-[234px] flex-1 flex-col gap-1.5 xl:gap-2">
        {Array.from({ length: 5 }).map((_, i) => {
          const name = picks[i];
          const animatePick = Boolean(name && animPicksRef.current.has(`${i}:${name}`));
          const pickTimedOut = name ? timedOutHeroes[name] : undefined;
          const hero = name ? heroMap.get(name) : undefined;
          const manualLane = name ? pickLanes[name] : undefined;
          const effectiveLane = displayedPickLanes[i] ?? "";
          const isActive = i === activePickSlot;
          const ghostOffset = i - picks.length;
          const ghost = !name && ghostOffset >= 0 && ghostOffset < 2 ? predictedNextPicks[ghostOffset] : undefined;
          const ghostHero = ghost ? heroMap.get(ghost.hero_name) : undefined;
          const canClickGhost = Boolean(ghost && isActive && onLockHero && !isReplaceLocked);
          const edit = getEdit("pick", i, name);
          const activate = edit?.activate ?? (canClickGhost && ghost ? () => onLockHero?.(ghost.hero_name) : undefined);
          const triggerList = ghost?.triggered_by?.map(displayName) ?? [];
          const triggerFromBans = ghost?.triggered_by?.some((t) => bans.includes(t));
          const triggerLabel =
            ghost?.trigger_reason === "counter"
              ? t("แก้ทาง {0}", triggerList.join(", "))
              : ghost?.trigger_reason === "combo"
                ? t("คู่ {0}", triggerList.join(", "))
                : ghost?.trigger_reason === "protect"
                  ? t("ป้องกัน {0}", triggerList.join(", "))
                  : ghost?.trigger_reason === "ban_unlock"
                    ? t("ปลดล็อก {0}", triggerList.join(", "))
                    : triggerFromBans
                      ? t("แบน {0}", triggerList.join(", "))
                      : t("คู่ {0}", triggerList.join(", "));

          return (
            <div
              key={i}
              {...slotControls(activate, edit)}
              title={edit?.label ?? (
                name
                  ? t("{0} ({1}{2}){3}", displayName(name), LANE_SHORT[effectiveLane]?.en ?? effectiveLane, manualLane ? t(" · กำหนดเอง") : "", pickTimedOut === "autolock"
                        ? t(" · หมดเวลา (Auto-Lock)")
                        : pickTimedOut
                          ? t(" · ดราฟไม่ทันเวลา (0:00)")
                          : "")
                  : ghost
                    ? t("AI คาดการณ์ตัวถัดไป #{0}: {1} ({2}%){3}", ghostOffset + 1, displayName(ghost.hero_name), ghost.probability_pct.toFixed(1), triggerList.length > 0 ? ` · ${triggerLabel}` : "")
                    : undefined
              )}
              className={`group relative min-h-[42px] flex-1 max-h-[96px] overflow-hidden border bg-panel clip-chamfer surface-card ${
                isActive
                  ? "border-gold animate-slot-pulse"
                  : edit?.isEditing
                    ? "border-gold ring-2 ring-gold/80 animate-slot-pulse"
                    : pickTimedOut || edit?.conflict || edit?.overlappingLane
                      ? "border-red/85 transition-colors hover:border-gold"
                    : ghost
                      ? "border-dashed border-line-strong/80"
                      : edit
                        ? "border-line transition-colors hover:border-gold/60"
                        : "border-line"
              } ${isReplaceLocked && !edit?.isEditing ? "opacity-45" : ""} ${activate ? "cursor-pointer focus-visible:border-gold" : ""}`}
            >
              {edit?.conflict && <ConflictOutline />}
              {name ? (
                <>
                  <div
                    key={name}
                    className={`absolute inset-0 flex items-center ${
                      animatePick ? "motion-safe:animate-lock-split-stamp" : ""
                    } ${
                      isBlue ? "" : "flex-row-reverse"
                    } ${
                      isBlue
                        ? "bg-gradient-to-r from-blue-deep/50 to-transparent"
                        : "bg-gradient-to-l from-red-deep/50 to-transparent"
                    }`}
                  >
                  <div className="aspect-square h-full shrink-0 overflow-hidden">
                    <HeroPortrait name={name} hero={hero} className={animatePick ? "motion-safe:animate-lock-portrait-settle" : ""} />
                  </div>
                  <div
                    className={`flex min-w-0 flex-1 flex-col justify-center px-2 sm:px-3 ${
                      animatePick ? (isBlue ? "motion-safe:animate-lock-info-left" : "motion-safe:animate-lock-info-right") : ""
                    } ${isBlue ? "" : "items-end text-right"}`}
                  >
                    <div
                      className={`flex w-full min-w-0 items-center justify-between gap-1.5 ${
                        isBlue ? "" : "flex-row-reverse"
                      }`}
                    >
                      <span className="min-w-0 truncate font-brand text-xs font-bold leading-tight tracking-wide sm:text-base xl:text-lg">
                        {displayName(name)}
                      </span>
                      {edit?.overlappingLane && !edit?.isEditing && (
                        <span className="inline-flex shrink-0 items-center border border-transparent bg-red/20 px-1 py-0.5 font-mono text-[9px] font-bold leading-none text-red">
                          {t("เลนซ้ำ")}
                        </span>
                      )}
                      {edit && !edit.isEditing && !pickTimedOut && !edit.overlappingLane && (
                        <Pen
                          aria-hidden="true"
                          className="h-3 w-3 shrink-0 text-dim opacity-0 transition-opacity group-hover:opacity-75"
                        />
                      )}
                      {edit?.isEditing && (
                        <span className="inline-flex shrink-0 items-center bg-gold px-1.5 py-0.5 font-display text-[9px] font-extrabold leading-none tracking-wide text-bg sm:text-[10px]">
                          {t("กำลังแก้")}
                        </span>
                      )}
                      {pickTimedOut && (
                        <span className="inline-flex shrink-0 items-center gap-1 border border-transparent bg-red/20 px-1.5 py-0.5 font-display text-[9px] font-bold leading-none text-red sm:text-[10px]">
                          <ClockAlert className="h-2.5 w-2.5 shrink-0 sm:h-3 sm:w-3" />
                          <span className="xl:hidden">{t("ไม่ทัน")}</span>
                          <span className="hidden xl:inline">
                            {pickTimedOut === "autolock" ? t("ดราฟไม่ทัน (Auto)") : t("ดราฟไม่ทัน")}
                          </span>
                        </span>
                      )}
                    </div>
                    {hero && (
                      <div className="mt-0.5 flex max-w-full items-center gap-1.5 truncate text-[10px] text-muted sm:text-[11px]">
                        <span
                          className={`inline-flex items-center gap-1 font-mono font-bold ${
                            manualLane
                              ? "border border-transparent bg-gold/15 px-1 text-gold"
                              : accent
                          }`}
                        >
                          <LaneIcon lane={effectiveLane} className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
                          <span className="hidden sm:inline">
                            {LANE_SHORT[effectiveLane]?.en ?? effectiveLane}
                            {manualLane ? "*" : ""}
                          </span>
                        </span>
                        <span className="hidden text-dim sm:inline">·</span>
                        <span className="hidden truncate sm:inline">{hero.role}</span>
                      </div>
                    )}
                  </div>
                  <div className={`absolute inset-y-0 w-0.5 ${isBlue ? "left-0 bg-blue" : "right-0 bg-red"}`} />
                </div>
                {animatePick && <SplitStampOverlays key={`split-stamp-${name}`} side={side} />}
                </>
              ) : ghost ? (
                <div
                  className={`absolute inset-0 transition-opacity duration-200 ${
                    ghostOffset === 0 ? "opacity-50 hover:opacity-85" : "opacity-35 hover:opacity-75"
                  } ${
                    isBlue
                      ? "bg-gradient-to-r from-blue-deep/25 to-transparent"
                      : "bg-gradient-to-l from-red-deep/25 to-transparent"
                  }`}
                >
                  <div
                    key={`ghost-${ghost.hero_name}-${ghostOffset}`}
                    className={`relative flex h-full w-full items-center ${mountedRef.current ? "animate-ghost-enter" : ""} ${isBlue ? "" : "flex-row-reverse"}`}
                  >
                    <div className="aspect-square h-full shrink-0">
                      <HeroPortrait name={ghost.hero_name} hero={ghostHero} className="saturate-75" />
                    </div>
                    <div
                      className={`flex min-w-0 flex-1 flex-col justify-center px-2 sm:px-3 ${
                        isBlue ? "" : "items-end text-right"
                      }`}
                    >
                      <div className="flex max-w-full items-center gap-1">
                        <span
                          className={`shrink-0 font-mono text-[9px] font-semibold tracking-wider uppercase sm:text-[10px] ${
                            isActive ? "text-gold" : accent
                          }`}
                        >
                          {isActive ? t("คาดการณ์") : `#${ghostOffset + 1}`} · {ghost.probability_pct.toFixed(0)}%
                        </span>
                        {triggerList.length > 0 && (
                          <span
                            className={`hidden max-w-full truncate px-1 text-[9px] xl:inline ${
                              ghost.trigger_reason === "counter"
                                ? "border border-transparent bg-red/10 text-red"
                                : ghost.trigger_reason === "combo"
                                  ? "border border-transparent bg-blue/10 text-blue"
                                  : "bg-panel-2 text-gold"
                            }`}
                          >
                            {triggerLabel}
                          </span>
                        )}
                      </div>
                      <div className="max-w-full truncate font-display text-xs font-bold leading-tight tracking-wide text-ink/90 sm:text-base xl:text-lg">
                        {displayName(ghost.hero_name)}
                      </div>
                      <div className="hidden max-w-full items-center gap-1.5 truncate text-[11px] text-muted sm:flex">
                        <span className={`font-mono font-bold ${accent}`}>
                          {LANE_SHORT[laneKey(ghost.primary_lane)]?.en ?? laneKey(ghost.primary_lane)}
                        </span>
                        <span className="text-dim">·</span>
                        <span className="truncate">{ghost.primary_role}</span>
                      </div>
                    </div>
                    <div
                      className={`absolute inset-y-0 w-0.5 opacity-50 ${isBlue ? "left-0 bg-blue" : "right-0 bg-red"}`}
                    />
                  </div>
                </div>
              ) : (
                <div
                  className={`flex h-full items-center gap-2.5 px-2.5 sm:gap-3 sm:px-3.5 ${
                    isBlue ? "" : "flex-row-reverse"
                  } ${isActive ? "bg-gold/5" : ""}`}
                >
                  <span
                    className={`font-mono text-base font-bold sm:text-2xl ${isActive ? "text-gold" : "text-line-strong"}`}
                  >
                    {i + 1}
                  </span>
                  <span
                    className={`truncate font-display text-[11px] font-semibold tracking-[0.18em] sm:text-xs ${
                      isActive ? "text-gold" : "text-dim"
                    }`}
                  >
                    {isActive ? "SELECTING…" : "PICK"}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* On-Board Global Ban & Hero Pool Summary */}
      {(onOpenGlobalBanForTeam || gameNumber > 1 || usedHeroes.length > 0 || poolLaneStats.length > 0) && (
        <TeamGlobalBanSummary
          isBlue={isBlue}
          accent={accent}
          isReplaceLocked={isReplaceLocked}
          teamName={teamName}
          usedHeroes={usedHeroes}
          usedHeroOriginGames={usedHeroOriginGames}
          rawUsedCount={rawUsedCount}
          gameNumber={gameNumber}
          poolLaneStats={poolLaneStats}
          heroMap={heroMap}
          onOpenGlobalBanForTeam={onOpenGlobalBanForTeam}
          onRemoveUsedHero={onRemoveUsedHero}
        />
      )}
    </section>
  );
});
