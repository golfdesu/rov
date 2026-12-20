import { useLanguage } from "../i18n/language";
import { Search, X } from "@keyline-icons/react/sharp";
import { forwardRef, memo, type ReactNode, useDeferredValue, useMemo, useState } from "react";
import type { DraftStep, Hero, LaneKey } from "../types/draft";
import { LANE_SHORT, TIER_STYLE, heroLanes, laneKey, missingLaneKeys } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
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
  onLockHero: (name: string) => void | boolean;
}

const LANE_KEYS = Object.keys(LANE_SHORT);
const HERO_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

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
    onLockHero,
  },
  searchRef,
) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [laneState, setLaneState] = useState<{ key: number; value: string | null }>({
    key: laneResetKey,
    value: null,
  });
  const lane = laneState.key === laneResetKey ? laneState.value : null;
  const setLane = (value: string | null) => setLaneState({ key: laneResetKey, value });

  const lockHeroAndResetLane = (heroName: string, clearQuery = false) => {
    if (onLockHero(heroName) === false) return false;
    if (clearQuery) setQuery("");
    setLane(null);
    return true;
  };

  const hasTurn = currentStep !== null;
  const isBan = currentStep?.action === "ban";
  const isBlueTurn = currentStep?.side !== "red";
  const blueUsedSet = useMemo(() => new Set(blueUsedHeroes), [blueUsedHeroes]);
  const redUsedSet = useMemo(() => new Set(redUsedHeroes), [redUsedHeroes]);
  const univBanSet = useMemo(() => new Set(universalBans), [universalBans]);

  const missing = useMemo(() => {
    const keys = isBan ? new Set<string>() : missingLaneKeys(missingAllyLanes);
    return keys.size >= 5 ? new Set<string>() : keys;
  }, [isBan, missingAllyLanes]);

  const heroPrimaryLane = (h: Hero) =>
    laneKey(h.main_pro_lane && h.main_pro_lane !== "Unpicked" ? h.main_pro_lane : h.lane);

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

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    // Precompute sort keys once per hero instead of splitting lane strings inside .sort()
    const scores = new Map<string, number>();
    const list: Hero[] = [];
    for (const h of heroes) {
      if (q && !matchesHeroQuery(h.name, q)) continue;
      const meta = parsedHeroMeta.get(h.name);
      const poolSet = allyPoolHeroLanes?.get(h.name);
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
        const rank = recommendedRanks.get(h.name);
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
  }, [heroes, parsedHeroMeta, deferredQuery, lane, unavailableHeroes, recommendedRanks, missing, allyPoolHeroLanes]);
  const chip = (active: boolean) =>
    `relative h-7 shrink-0 clip-chamfer-sm border px-2.5 font-display text-[10px] font-semibold tracking-wide transition-colors sm:h-7.5 sm:px-3 sm:text-[11px] ${
      active
        ? "border-transparent bg-ink text-bg"
        : "border-transparent bg-panel-2 text-muted hover:bg-line-strong hover:text-ink"
    }`;

  return (
    <section
      className={`flex min-h-0 flex-1 flex-col clip-chamfer border bg-panel surface-card transition-shadow ${
        replacingHero
          ? "border-gold ring-2 ring-gold/35 shadow-[0_0_24px_rgba(200,155,60,0.2)]"
          : "border-line"
      }`}
    >
      {replaceHeader}
      {/* Filters */}
      <div className={`flex shrink-0 flex-col gap-1.5 border-b border-line p-2 sm:p-2.5 ${compactFiltersOnShortScreens ? "draft-hero-filters" : ""}`}>
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <label className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (query) {
                    e.stopPropagation();
                    setQuery("");
                    return;
                  }
                  e.currentTarget.blur();
                }
                if (e.key === "Enter") {
                  e.stopPropagation();
                  if ((!replacingHero && isLoading) || !allowLock) return;
                  const first = filtered.find((h) => !unavailableHeroes.has(h.name));
                  if (first && currentStep) {
                    lockHeroAndResetLane(first.name, true);
                  }
                }
              }}
              placeholder={
                replacingHero
                  ? t("ค้นหาฮีโร่ใหม่แทน {0}…", displayName(replacingHero))
                  : t("ค้นหาฮีโร่…")
              }
              aria-label={t("ค้นหาฮีโร่")}
              className="h-8.5 w-full clip-chamfer-sm border border-line bg-bg pr-8 pl-9 text-xs text-ink placeholder:text-dim focus:border-line-strong focus:outline-none sm:pr-12 sm:text-sm"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  if (typeof searchRef !== "function") searchRef?.current?.focus();
                }}
                aria-label={t("ล้างคำค้นหา")}
                className="absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center clip-chamfer-sm text-dim hover:bg-panel-2 hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <kbd className="hidden sm:inline-block absolute top-1/2 right-2.5 -translate-y-1/2 clip-chamfer-sm border border-line-strong px-1.5 font-mono text-[9px] text-dim">
                /
              </kbd>
            )}
          </label>
          <span className="hidden font-mono text-[11px] text-dim sm:inline">
            {filtered.length}/{heroes.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1 pb-0.5">
          <button type="button" aria-pressed={lane === null} className={chip(lane === null)} onClick={() => setLane(null)}>
            {t("ทั้งหมด")}
          </button>
          {LANE_KEYS.map((k) => {
            const isMissingLane = !isBan && missing.size < 5 && missing.has(k);
            const laneName = t(LANE_SHORT[k].th);
            const laneStatus = isMissingLane ? t(" (เลนที่ทีมยังขาด)") : undefined;
            return (
              <button
                key={k}
                type="button"
                data-grid-lane={k}
                aria-pressed={lane === k}
                title={`${laneName}${laneStatus ?? ""}`}
                aria-label={laneName}
                aria-description={laneStatus?.trim()}
                className={`${chip(lane === k)} inline-flex items-center gap-1`}
                onClick={() => setLane(lane === k ? null : k)}
              >
                <LaneIcon lane={k} className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                <span className="hidden sm:inline">{LANE_SHORT[k].en}</span>
                {isMissingLane && (
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-lane-missing" />
                )}
              </button>
            );
          })}
          <span className="ml-auto shrink-0 pl-2 font-mono text-[11px] whitespace-nowrap text-dim">
            {t("#1 = AI แนะนำ · S+–C = Tier")}
          </span>
        </div>
      </div>

      {/* Grid — fills remaining vertical height and scrolls internally */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="grid grid-cols-5 gap-1 p-2 sm:grid-cols-[repeat(auto-fill,minmax(78px,1fr))] sm:gap-1.5 lg:pb-20 xl:grid-cols-[repeat(auto-fill,minmax(86px,1fr))]">
          {isHeroesLoading &&
            Array.from({ length: 18 }).map((_, i) => <div key={i} className="aspect-square animate-pulse bg-panel-2" />)}
          {!isHeroesLoading && filtered.length === 0 && (
            <div className="col-span-full py-10 text-center text-sm text-muted">{t("ไม่พบฮีโร่ที่ตรงกับตัวกรอง")}</div>
          )}
          {filtered.map((hero) => {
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

            const rank = recommendedRanks.get(hero.name);
            const meta = parsedHeroMeta.get(hero.name);
            const primaryLane = meta ? meta.primaryLane : heroPrimaryLane(hero);
            // With a lane filter on, the card speaks about that lane.
            const filteredTier = hero.lane_tiers?.[lane as LaneKey];
            const shownLane = lane && filteredTier ? lane : primaryLane;
            const shownTier = filteredTier ?? hero.tier;
            const lanesList = meta ? meta.lanes : heroLanes(hero.lane);
            const heroPoolSet = allyPoolHeroLanes?.get(hero.name);
            const fillsLane =
              !taken &&
              (heroPoolSet && heroPoolSet.size > 0
                ? Array.from(heroPoolSet).some((l) => missing.has(l))
                : lanesList.some((l) => missing.has(l)) || missing.has(primaryLane));
            const disabled = taken || !currentStep || !allowLock;
            const isReplacingCurrent = Boolean(replacingHero && hero.name === replacingHero);
            return (
              <button
                key={hero.name}
                type="button"
                data-grid-hero={hero.name}
                data-recommendation-frame={rank}
                disabled={disabled}
                onClick={() => lockHeroAndResetLane(hero.name, true)}
                title={`${displayName(hero.name)} · ${hero.role} · ${t(LANE_SHORT[shownLane]?.th ?? shownLane)} · Tier ${shownTier}${
                  lockedByGlobalBan
                    ? ` · GLOBAL BAN (${inUnivBan ? t("แบนร่วม") : isBan ? t("{0} เคยใช้แล้ว · ไม่ต้องแบน", opponentTeamName) : t("{0} ใช้แล้ว", lockedByTeamLabel)})`
                    : canBanToDeny
                      ? t(" · {0} เคยเล่นแล้ว · สามารถแบนตัด {1} ได้", actingTeamName, opponentTeamName)
                      : usedByOpponentOnly
                        ? t(" · {0} ใช้ไปแล้วในเกมก่อน", opponentTeamName)
                        : ""
                }`}
                className={`group relative aspect-square overflow-hidden clip-chamfer-sm border text-left transition-[transform,scale,opacity] duration-150 focus-visible:border-ink ${
                  isReplacingCurrent
                    ? "border-gold bg-gold/10 ring-1 ring-gold/60 opacity-85"
                    : lockedByGlobalBan
                      ? "border-red/40 opacity-45 grayscale"
                      : taken
                        ? "border-line/70 opacity-25 grayscale"
                        : rank && rank <= 3
                          ? "recommendation-rank-frame"
                          : rank && rank <= 5
                            ? "border-gold/45"
                            : fillsLane
                              ? "border-lane-missing/40"
                              : canBanToDeny
                                ? "border-blue/50"
                                : replacingHero
                                  ? "border-gold/30"
                                  : "border-line"
                } ${disabled ? "cursor-not-allowed" : `motion-safe:active:scale-[0.96] ${isBlueTurn ? "enabled:hover:border-blue/70" : "enabled:hover:border-red/70"}`}`}
              >
                <div className="absolute inset-0 overflow-hidden">
                  <HeroPortrait
                    name={hero.name}
                    hero={hero}
                    className={disabled ? "" : "transition-transform duration-150 ease-out motion-safe:group-hover:scale-[1.06]"}
                  />
                </div>
                <div className="absolute inset-0 bg-gradient-to-t from-bg/95 via-bg/45 to-transparent" />
                <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 px-1.5 pb-1">
                  <span className="truncate font-brand text-[11px] font-bold leading-tight tracking-wide">
                    {displayName(hero.name)}
                  </span>
                  <span
                    className={`hidden shrink-0 font-mono text-[9px] font-bold xl:inline ${fillsLane ? "text-lane-missing" : "text-muted"}`}
                  >
                    {LANE_SHORT[shownLane]?.en}
                  </span>
                </div>
                {!(rank && !taken) && (
                  <span className="pointer-events-none absolute top-1 left-1 z-10 clip-chamfer-sm bg-bg/90">
                    <span className={`block clip-chamfer-sm border px-1.5 font-mono text-[9px] font-bold ${TIER_STYLE[shownTier] ?? TIER_STYLE.B}`}>
                      {shownTier}
                    </span>
                  </span>
                )}
                {rank && !taken && (
                  <span
                    data-recommendation-rank={rank}
                    className={`pointer-events-none absolute top-1 right-1 z-10 clip-chamfer-sm px-1.5 font-mono text-[10px] font-bold tabular-nums recommendation-rank-badge ${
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
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
  }),
);
