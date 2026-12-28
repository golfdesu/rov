import { useLanguage } from "../i18n/language";
import { Grid2x2, Sparkles } from "@keyline-icons/react/sharp";
import { forwardRef, memo, type ReactNode, useCallback, useDeferredValue, useMemo, useState } from "react";
import type { DraftStep, Hero, HeroRecommendation, LaneKey } from "../types/draft";
import { LANE_SHORT, heroLanes, laneKey, missingLaneKeys, selectRecommendationsForLane } from "../utils/draft";
import { displayName, HERO_COLLATOR, matchesHeroQuery } from "../utils/heroNames";
import { HeroTile } from "./ui/HeroTile";
import { TierBadge } from "./ui/TierBadge";
import { LaneBar } from "./ui/LaneBar";
import { SearchField } from "./ui/SearchField";
import { EmptyState } from "./ui/EmptyState";
import { EMPTY_LIST } from "../utils/emptyDefaults";

interface HeroGridProps {
  heroes: Hero[];
  unavailableHeroes: Set<string>;
  blueUsedHeroes?: string[];
  redUsedHeroes?: string[];
  universalBans?: string[];
  blueTeamName?: string;
  redTeamName?: string;
  recommendedRanks: Map<string, number>;
  /** Full AI recommendations list; when provided, HeroGrid ranks Top 10 for the active lane filter using the same logic as AiPanel. */
  recommendations?: readonly HeroRecommendation[];
  allyPoolHeroes?: ReadonlySet<string>;
  enemyPoolHeroes?: ReadonlySet<string>;
  filterByAllyPool?: boolean;
  /** Optional content rendered at the top of the scrollable hero grid (e.g. mobile quota notice or post-draft summary). */
  gridTopContent?: ReactNode;
  /** Optional mobile detail list rendered when the user switches the lane-bar view toggle to AI detail mode. */
  renderDetailView?: (args: {
    recommendations: HeroRecommendation[];
    selectedLane: LaneKey | null;
    searchQuery: string;
    onLockHero: (name: string, filteredLane?: LaneKey) => void;
  }) => ReactNode;
  missingAllyLanes: string[];
  allyPoolHeroLanes?: Map<string, Set<LaneKey>>;
  currentStep: DraftStep | null;
  allowLock?: boolean;
  isLoading?: boolean;
  isHeroesLoading: boolean;
  compactFiltersOnShortScreens?: boolean;
  replacingHero?: string | null;
  replaceHeader?: ReactNode;
  laneResetKey?: number;
  /** Colors the grid frame with the side whose turn it is for this viewer. */
  turnSide?: "blue" | "red" | null;
  onLockHero: (name: string, filteredLane?: LaneKey) => void | boolean;
}

export const HeroGrid = memo(
  forwardRef<HTMLInputElement, HeroGridProps>(function HeroGrid(
  {
    heroes,
    unavailableHeroes,
    blueUsedHeroes = EMPTY_LIST,
    redUsedHeroes = EMPTY_LIST,
    universalBans = EMPTY_LIST,
    blueTeamName = "BLUE",
    redTeamName = "RED",
    recommendedRanks,
    recommendations,
    allyPoolHeroes,
    enemyPoolHeroes,
    filterByAllyPool = false,
    gridTopContent = null,
    renderDetailView,
    missingAllyLanes,
    allyPoolHeroLanes,
    currentStep,
    allowLock = true,
    isLoading = false,
    isHeroesLoading,
    compactFiltersOnShortScreens = false,
    replacingHero = null,
    replaceHeader = null,
    laneResetKey = 0,
    turnSide = null,
    onLockHero,
  },
  searchRef,
) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [mobileViewMode, setMobileViewMode] = useState<"grid" | "detail">("grid");
  const [laneState, setLaneState] = useState<{ key: number; value: string | null }>({
    key: laneResetKey,
    value: null,
  });
  const lane = laneState.key === laneResetKey ? laneState.value : null;
  const setLane = useCallback((value: string | null) => setLaneState({ key: laneResetKey, value }), [laneResetKey]);
  const showMobileDetail = Boolean(renderDetailView && !replacingHero && mobileViewMode === "detail");

  const lockHeroAndResetLane = useCallback(
    (heroName: string, clearQuery = false, filteredLane?: LaneKey) => {
      if (onLockHero(heroName, filteredLane) === false) return false;
      if (clearQuery) setQuery("");
      setLane(null);
      return true;
    },
    [onLockHero, setLane],
  );

  const handleDetailLock = useCallback(
    (heroName: string, filteredLane?: LaneKey) => {
      lockHeroAndResetLane(heroName, true, filteredLane);
    },
    [lockHeroAndResetLane],
  );

  const hasTurn = currentStep !== null;
  const isBan = currentStep?.action === "ban";
  const isBlueTurn = currentStep?.side !== "red";
  const effectivePickPoolLanes = isBan ? undefined : allyPoolHeroLanes;
  const blueUsedSet = useMemo(() => new Set(blueUsedHeroes), [blueUsedHeroes]);
  const redUsedSet = useMemo(() => new Set(redUsedHeroes), [redUsedHeroes]);
  const univBanSet = useMemo(() => new Set(universalBans), [universalBans]);

  const missing = useMemo(() => {
    const keys = isBan ? new Set<string>() : missingLaneKeys(missingAllyLanes);
    return keys.size >= 5 ? new Set<string>() : keys;
  }, [isBan, missingAllyLanes]);

  const heroPrimaryLane = (h: Hero) =>
    laneKey(h.main_pro_lane && h.main_pro_lane !== "Unpicked" ? h.main_pro_lane : h.lane);

  const heroMap = useMemo(() => new Map(heroes.map((h) => [h.name, h])), [heroes]);

  const parsedHeroMeta = useMemo(
    () =>
      new Map(
        heroes.map((h) => [
          h.name,
          {
            primaryLane: laneKey(h.main_pro_lane && h.main_pro_lane !== "Unpicked" ? h.main_pro_lane : h.lane),
            lanes: heroLanes(h.lane),
            label: displayName(h.name),
          },
        ]),
      ),
    [heroes],
  );

  const { activeRecommendedRanks, activeRecommendedWinRates, detailRecommendations, rankedDetailItems } = useMemo(() => {
    if (replacingHero || !recommendations || recommendations.length === 0) {
      return {
        activeRecommendedRanks: recommendedRanks,
        activeRecommendedWinRates: new Map<string, number>(),
        detailRecommendations: [] as HeroRecommendation[],
        rankedDetailItems: [] as HeroRecommendation[],
      };
    }
    const availableRecs = recommendations.filter((r) => {
      if (unavailableHeroes.has(r.hero_name)) return false;
      if (!lane) return true;
      const poolSet = effectivePickPoolLanes?.get(r.hero_name);
      if (poolSet?.has(lane as LaneKey)) return true;
      const meta = parsedHeroMeta.get(r.hero_name);
      return Boolean(meta && (meta.lanes.includes(lane) || meta.primaryLane === lane));
    });
    const ranked = selectRecommendationsForLane({
      recommendations: availableRecs,
      selectedLane: (lane as LaneKey | null) ?? "ALL",
      isBan,
      missingAllyLanes,
      heroMap,
      allyPoolHeroes,
      allyPoolHeroLanes: effectivePickPoolLanes,
      enemyPoolHeroes,
      filterByAllyPool,
      limit: 10,
    });
    return {
      activeRecommendedRanks: new Map(ranked.map(({ rec }) => [rec.hero_name, rec.rank])),
      activeRecommendedWinRates: new Map(
        ranked
          .filter(({ rec }) => typeof rec.predicted_win_rate_pct === "number" && Number.isFinite(rec.predicted_win_rate_pct))
          .map(({ rec }) => [rec.hero_name, rec.predicted_win_rate_pct]),
      ),
      detailRecommendations: availableRecs,
      rankedDetailItems: ranked.map(({ rec }) => rec),
    };
  }, [
    replacingHero,
    recommendations,
    recommendedRanks,
    unavailableHeroes,
    lane,
    isBan,
    missingAllyLanes,
    heroMap,
    parsedHeroMeta,
    allyPoolHeroes,
    effectivePickPoolLanes,
    enemyPoolHeroes,
    filterByAllyPool,
  ]);

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    // Precompute sort keys once per hero instead of splitting lane strings inside .sort()
    const scores = new Map<string, number>();
    const list: Hero[] = [];
    for (const h of heroes) {
      if (q && !matchesHeroQuery(h.name, q)) continue;
      const meta = parsedHeroMeta.get(h.name);
      const poolSet = effectivePickPoolLanes?.get(h.name);
      if (
        lane &&
        !poolSet?.has(lane as LaneKey) &&
        !(meta ? meta.lanes.includes(lane) : heroLanes(h.lane).includes(lane)) &&
        (meta ? meta.primaryLane : heroPrimaryLane(h)) !== lane
      ) {
        continue;
      }
      let score: number;
      if (unavailableHeroes.has(h.name)) {
        score = 3000;
      } else {
        const rank = activeRecommendedRanks.get(h.name);
        if (rank) {
          score = rank;
        } else {
          const fills =
            poolSet && poolSet.size > 0
              ? Array.from(poolSet).some((l) => missing.has(l))
              : (meta ? meta.lanes : heroLanes(h.lane)).some((l) => missing.has(l)) ||
                missing.has(meta ? meta.primaryLane : heroPrimaryLane(h));
          score = fills ? 1000 : 2000;
        }
      }
      scores.set(h.name, score);
      list.push(h);
    }
    return list.sort(
      (a, b) =>
        (scores.get(a.name) ?? 2000) - (scores.get(b.name) ?? 2000) ||
        HERO_COLLATOR.compare(parsedHeroMeta.get(a.name)?.label ?? a.name, parsedHeroMeta.get(b.name)?.label ?? b.name),
    );
  }, [heroes, parsedHeroMeta, deferredQuery, lane, unavailableHeroes, activeRecommendedRanks, missing, effectivePickPoolLanes]);

  const { topRecommendedHeroes, otherHeroes } = useMemo(() => {
    if (replacingHero || activeRecommendedRanks.size === 0) {
      return { topRecommendedHeroes: EMPTY_LIST as Hero[], otherHeroes: filtered };
    }
    const top: Hero[] = [];
    const rest: Hero[] = [];
    for (const h of filtered) {
      if (!unavailableHeroes.has(h.name) && activeRecommendedRanks.has(h.name)) {
        top.push(h);
      } else {
        rest.push(h);
      }
    }
    return { topRecommendedHeroes: top, otherHeroes: rest };
  }, [replacingHero, activeRecommendedRanks, filtered, unavailableHeroes]);

  const renderHeroTile = (hero: Hero) => {
    const taken = unavailableHeroes.has(hero.name);
    const inBlueUsed = blueUsedSet.has(hero.name);
    const inRedUsed = redUsedSet.has(hero.name);
    const inUnivBan = univBanSet.has(hero.name);

    const actingTeamUsed = isBlueTurn ? inBlueUsed : inRedUsed;
    const opponentTeamUsed = isBlueTurn ? inRedUsed : inBlueUsed;
    const actingTeamName = isBlueTurn ? blueTeamName : redTeamName;
    const opponentTeamName = isBlueTurn ? redTeamName : blueTeamName;

    const lockedByGlobalBan =
      inUnivBan || (hasTurn ? (isBan ? opponentTeamUsed : actingTeamUsed) : inBlueUsed || inRedUsed);
    const canBanToDeny = hasTurn && isBan && !taken && actingTeamUsed && !opponentTeamUsed;
    const usedByOpponentOnly = hasTurn && !isBan && !taken && opponentTeamUsed && !actingTeamUsed;
    const lockedByTeamLabel = !hasTurn
      ? inBlueUsed && inRedUsed
        ? `${blueTeamName} / ${redTeamName}`
        : inBlueUsed
          ? blueTeamName
          : redTeamName
      : actingTeamName;

    const rank = activeRecommendedRanks.get(hero.name);
    const winRate = activeRecommendedWinRates.get(hero.name);
    const meta = parsedHeroMeta.get(hero.name);
    const primaryLane = meta ? meta.primaryLane : heroPrimaryLane(hero);
    // With a lane filter on, the card speaks about that lane.
    const filteredTier = hero.lane_tiers?.[lane as LaneKey];
    const shownLane = lane && filteredTier ? lane : primaryLane;
    const shownTier = filteredTier ?? hero.tier;
    const lanesList = meta ? meta.lanes : heroLanes(hero.lane);
    const heroPoolSet = effectivePickPoolLanes?.get(hero.name);
    const fillsLane =
      !taken &&
      (heroPoolSet && heroPoolSet.size > 0
        ? Array.from(heroPoolSet).some((l) => missing.has(l))
        : lanesList.some((l) => missing.has(l)) || missing.has(primaryLane));
    const disabled = taken || !currentStep || !allowLock;
    const isReplacingCurrent = Boolean(replacingHero && hero.name === replacingHero);
    return (
      <HeroTile
        key={hero.name}
        hero={hero.name}
        heroData={hero}
        label={displayName(hero.name)}
        variant="overlay"
        hoverTone={isBlueTurn ? "blue" : "red"}
        data-grid-hero={hero.name}
        data-recommendation-frame={rank}
        disabled={disabled}
        onClick={() => lockHeroAndResetLane(hero.name, true)}
        title={`${displayName(hero.name)} · ${hero.role} · ${t(LANE_SHORT[shownLane]?.th ?? shownLane)} · Tier ${shownTier}${
          rank && !taken && winRate !== undefined ? ` · AI #${rank} (${winRate.toFixed(1)}% WR)` : ""
        }${
          lockedByGlobalBan
            ? ` · GLOBAL BAN (${inUnivBan ? t("แบนร่วม") : isBan ? t("{0} เคยใช้แล้ว · ไม่ต้องแบน", opponentTeamName) : t("{0} ใช้แล้ว", lockedByTeamLabel)})`
            : canBanToDeny
              ? t(" · {0} เคยเล่นแล้ว · สามารถแบนตัด {1} ได้", actingTeamName, opponentTeamName)
              : usedByOpponentOnly
                ? t(" · {0} ใช้ไปแล้วในเกมก่อน", opponentTeamName)
                : ""
        }`}
        className="focus-visible:border-ink"
        stateClassName={
          isReplacingCurrent
            ? "border-gold bg-gold/10 ring-1 ring-gold/60 opacity-85"
            : lockedByGlobalBan
              ? "border-red/40 opacity-45 grayscale"
              : taken
                ? "border-line/70 opacity-25 grayscale"
                : rank && rank <= 3
                  ? "recommendation-rank-frame"
                  : rank && rank <= 5
                    ? "border-gold/60 ring-1 ring-gold/25"
                    : rank
                      ? "border-indigo-400/45"
                      : fillsLane
                        ? "border-lane-missing/40"
                        : canBanToDeny
                          ? "border-blue/50"
                          : replacingHero
                            ? "border-gold/30"
                            : "border-line"
        }
        labelEnd={
          <span
            className={`hidden shrink-0 font-mono text-[9px] font-bold xl:inline ${fillsLane ? "text-lane-missing" : "text-muted"}`}
          >
            {LANE_SHORT[shownLane]?.en}
          </span>
        }
      >
        {!(rank && !taken) && (
          <span className="pointer-events-none absolute top-1 left-1 z-10 clip-chamfer-sm bg-bg/90">
            <TierBadge tier={shownTier} size="xs" />
          </span>
        )}
        {rank && !taken && winRate !== undefined && (
          <span
            data-recommendation-wr={Math.round(winRate)}
            className={`pointer-events-none absolute top-1 left-1 z-10 clip-chamfer-sm border border-line/70 bg-bg/90 px-1 font-mono text-[9px] font-bold leading-[15px] tabular-nums ${
              winRate >= 50 ? "text-good" : "text-muted"
            }`}
          >
            {winRate.toFixed(0)}%
          </span>
        )}
        {rank && !taken && (
          <span
            data-recommendation-rank={rank}
            className={`pointer-events-none absolute top-1 right-1 z-10 clip-chamfer-sm px-1 font-mono text-[9.5px] font-bold leading-[15px] tabular-nums sm:px-1.5 sm:text-[10px] recommendation-rank-badge ${
              rank <= 3
                ? ""
                : rank <= 5
                  ? "border border-gold/60 bg-bg/90 text-gold"
                  : "border border-line-strong bg-bg/85 text-ink"
            }`}
          >
            #{rank}
          </span>
        )}
        {usedByOpponentOnly && !rank && (
          <span
            className={`absolute top-1 right-1 max-w-[calc(100%-26px)] truncate px-1 font-mono text-[8px] font-bold ${
              isBlueTurn ? "bg-red/85 text-ink" : "bg-blue/85 text-ink"
            }`}
          >
            <span className="hidden sm:inline">{opponentTeamName.slice(0, 4)} </span>{t("ใช้แล้ว")}
          </span>
        )}
        {canBanToDeny && !rank && (
          <span
            className={`absolute top-1 right-1 max-w-[calc(100%-26px)] truncate px-1 font-mono text-[8px] font-bold ${
              isBlueTurn ? "bg-blue/85 text-ink" : "bg-red/85 text-ink"
            }`}
          >
            <span className="hidden sm:inline">{actingTeamName.slice(0, 4)} </span>{t("เคยเล่น")}
          </span>
        )}
        {lockedByGlobalBan && (
          <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 bg-bg/90 py-0.5 text-center border-y border-red/60">
            <div className="font-mono text-[8px] font-bold tracking-wider text-red">GLOBAL BAN</div>
            <div className="truncate px-1 font-display text-[8px] text-muted">
              {inUnivBan
                ? t("แบนทั้งแมตช์")
                : isBan
                  ? t("{0} เคยใช้แล้ว", opponentTeamName)
                  : t("{0} ใช้แล้ว", lockedByTeamLabel)}
            </div>
          </div>
        )}
        {isReplacingCurrent && (
          <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 border-y border-gold bg-bg/90 py-0.5 text-center">
            <div className="font-mono text-[9px] font-bold tracking-wider text-gold">{t("ตัวเดิม")}</div>
          </div>
        )}
        {!disabled && (
          <span
            className={`absolute inset-0 grid place-items-center font-display text-sm font-bold tracking-[0.2em] opacity-0 transition-opacity group-hover:opacity-100 ${
              replacingHero ? "bg-gold/35 text-ink" : isBan ? "bg-red/30 text-ink" : "bg-blue/20 text-ink"
            }`}
          >
            {replacingHero ? t("เปลี่ยน") : isBan ? "BAN" : "LOCK"}
          </span>
        )}
      </HeroTile>
    );
  };
  return (
    <section
      className={`flex min-h-0 flex-1 flex-col clip-chamfer border bg-panel surface-card transition-shadow ${
        replacingHero
          ? "border-gold ring-2 ring-gold/35 shadow-[0_0_24px_rgba(200,155,60,0.2)]"
          : turnSide === "blue"
            ? "border-blue"
            : turnSide === "red"
              ? "border-red"
              : "border-line"
      }`}
    >
      {replaceHeader}
      {/* Filters */}
      <div className={`flex shrink-0 flex-col gap-1.5 border-b border-line p-2 sm:p-2.5 ${compactFiltersOnShortScreens ? "draft-hero-filters" : ""}`}>
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <SearchField
            ref={searchRef}
            value={query}
            onChange={setQuery}
            size="sm"
            className="h-8.5 flex-1"
            inputClassName="sm:text-sm"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && !e.defaultPrevented) e.currentTarget.blur();
              if (e.key === "Enter") {
                e.stopPropagation();
                if ((!replacingHero && isLoading) || !allowLock || !currentStep) return;
                const liveQ = query.trim().toLowerCase();
                const inVisibleMobileDetail =
                  showMobileDetail &&
                  (typeof window === "undefined" ||
                    typeof window.matchMedia !== "function" ||
                    window.matchMedia("(max-width: 767px)").matches);
                if (inVisibleMobileDetail) {
                  const firstDetail = rankedDetailItems.find(
                    (rec) => !unavailableHeroes.has(rec.hero_name) && (!liveQ || matchesHeroQuery(rec.hero_name, liveQ)),
                  );
                  if (firstDetail) {
                    lockHeroAndResetLane(firstDetail.hero_name, true, (lane as LaneKey | null) ?? undefined);
                  }
                  return;
                }
                const first = filtered.find(
                  (h) => !unavailableHeroes.has(h.name) && (!liveQ || matchesHeroQuery(h.name, liveQ)),
                );
                if (first) {
                  lockHeroAndResetLane(first.name, true);
                }
              }
            }}
            placeholder={
              replacingHero
                ? t("ค้นหาฮีโร่ใหม่แทน {0}…", displayName(replacingHero))
                : t("ค้นหาฮีโร่…")
            }
            ariaLabel={t("ค้นหาฮีโร่")}
            rightSlot={!query && (
              <kbd className="hidden shrink-0 clip-chamfer-sm border border-line-strong px-1.5 font-mono text-[9px] text-dim sm:inline-block">
                /
              </kbd>
            )}
          />
          {!showMobileDetail && (
            <span className="hidden font-mono text-[11px] text-dim sm:inline">
              {filtered.length}/{heroes.length}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 pb-0.5">
          <LaneBar
            value={lane ?? "All"}
            onChange={(key) => setLane(key === "All" || lane === key ? null : key)}
            includeAll
            size="sm"
            hideTextOnMobile
            missingLanes={missing}
            ariaLabel={t("เลน")}
            buttonClassName="shrink-0 tracking-wide sm:min-h-7.5 sm:px-3 max-sm:[&_svg]:size-3.5"
            getButtonProps={(key) => key === "All" ? {} : { "data-grid-lane": key }}
          />
          {renderDetailView && !replacingHero && (
            <>
              <fieldset
                data-grid-mode-switch
                aria-label={t("มุมมองรายการฮีโร่")}
                className="draft-grid-mode-pair m-0 ml-auto flex shrink-0 items-center gap-0.5 clip-chamfer-sm border-0 bg-bg/60 p-0.5 md:hidden"
              >
                <button
                  type="button"
                  data-grid-mode="grid"
                  aria-pressed={mobileViewMode === "grid"}
                  aria-label={t("ตารางฮีโร่")}
                  title={t("ตารางฮีโร่")}
                  onClick={() => setMobileViewMode("grid")}
                  className={`inline-flex h-7 min-w-7 items-center justify-center clip-chamfer-sm px-1.5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                    mobileViewMode === "grid"
                      ? "bg-gold text-bg"
                      : "text-muted hover:bg-white/[0.08] hover:text-ink"
                  }`}
                >
                  <Grid2x2 className="size-3.5 shrink-0" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-grid-mode="detail"
                  aria-pressed={mobileViewMode === "detail"}
                  aria-label={t("รายละเอียด AI")}
                  title={t("รายละเอียด AI")}
                  onClick={() => setMobileViewMode("detail")}
                  className={`inline-flex h-7 min-w-7 items-center justify-center clip-chamfer-sm px-1.5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                    mobileViewMode === "detail"
                      ? "bg-gold text-bg"
                      : "text-muted hover:bg-white/[0.08] hover:text-ink"
                  }`}
                >
                  <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                </button>
              </fieldset>
              <button
                type="button"
                data-grid-mode-toggle
                aria-pressed={mobileViewMode === "detail"}
                aria-label={mobileViewMode === "detail" ? t("ตารางฮีโร่") : t("รายละเอียด AI")}
                title={mobileViewMode === "detail" ? t("ตารางฮีโร่") : t("รายละเอียด AI")}
                onClick={() => setMobileViewMode((m) => (m === "detail" ? "grid" : "detail"))}
                className={`draft-grid-mode-single ml-auto hidden h-7 min-w-7 shrink-0 items-center justify-center clip-chamfer-sm px-1.5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold md:hidden ${
                  mobileViewMode === "detail"
                    ? "bg-gold text-bg"
                    : "bg-bg/60 text-muted hover:bg-white/[0.08] hover:text-ink"
                }`}
              >
                {mobileViewMode === "detail" ? (
                  <Grid2x2 className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Grid — fills remaining vertical height and scrolls internally; bottom padding clears the floating nav. */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!showMobileDetail && gridTopContent}
        {showMobileDetail && (
          <div className="md:hidden">
            {renderDetailView!({
              recommendations: detailRecommendations,
              selectedLane: lane as LaneKey | null,
              searchQuery: deferredQuery,
              onLockHero: handleDetailLock,
            })}
          </div>
        )}
        <div
          className={`${
            showMobileDetail ? "hidden md:grid" : "flex flex-col md:grid"
          } md:grid-cols-[repeat(auto-fill,minmax(78px,1fr))] md:gap-1.5 md:p-2 md:pb-24 lg:pb-20 xl:grid-cols-[repeat(auto-fill,minmax(86px,1fr))]`}
        >
          {!isHeroesLoading && topRecommendedHeroes.length > 0 && (
            <div
              data-ai-top10-deck
              className={`max-md:m-1.5 max-md:clip-chamfer-sm max-md:p-[1.5px] max-md:ai-deck-border md:contents ${
                otherHeroes.length === 0 ? "max-md:mb-24" : "max-md:mb-1"
              }`}
            >
              <div className="max-md:clip-chamfer-sm max-md:ai-deck-surface max-md:p-1 md:contents">
                <div className="grid grid-cols-5 gap-1 md:contents">
                  {topRecommendedHeroes.map(renderHeroTile)}
                </div>
              </div>
            </div>
          )}
          {(isHeroesLoading || filtered.length === 0 || otherHeroes.length > 0) && (
            <div
              className={`grid grid-cols-5 gap-1 max-md:pb-24 md:contents ${
                !isHeroesLoading && topRecommendedHeroes.length > 0 ? "max-md:px-2 max-md:pt-1" : "max-md:p-2"
              }`}
            >
              {isHeroesLoading &&
                Array.from({ length: 18 }).map((_, i) => <div key={i} className="aspect-square animate-pulse bg-panel-2" />)}
              {!isHeroesLoading && filtered.length === 0 && (
                <EmptyState className="col-span-full py-10 text-sm">{t("ไม่พบฮีโร่ที่ตรงกับตัวกรอง")}</EmptyState>
              )}
              {!isHeroesLoading && otherHeroes.map(renderHeroTile)}
            </div>
          )}
        </div>
      </div>
    </section>
  );
  }),
);
