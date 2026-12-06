import { Check, Search, X } from "lucide-react";
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import type { RankedPoolMode } from "../api/ranked";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { LANE_CYCLE, heroLanes, LANE_SHORT } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { Modal } from "./Modal";

export type RankedPickerSide = "enemy" | "ally" | "pool";

interface RankedHeroPickerProps {
  heroes: readonly Hero[];
  side: RankedPickerSide;
  activeLane?: LaneKey;
  sideSlots?: Readonly<Partial<Record<LaneKey, string>>>;
  reservedLane: LaneKey | null;
  selected: readonly string[];
  unavailable: ReadonlySet<string>;
  enemyCount: number;
  allyCount: number;
  poolCount: number;
  poolMode: RankedPoolMode;
  poolFallback: boolean;
  onSwitchSide: (side: RankedPickerSide) => void;
  onSelectLane: (lane: LaneKey) => void;
  onMoveLane?: (toLane: LaneKey) => void;
  onChangePoolMode: (mode: RankedPoolMode) => void;
  onToggle: (name: string) => void;
}

const HERO_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });
const DESKTOP_TARGETS = ["enemy", "ally", "pool"] as const;
const DRAFT_TARGETS = ["enemy", "ally"] as const;
const ACTIVE_TARGET_TONE: Record<RankedPickerSide, string> = {
  enemy: "border-red/70 bg-red/10 text-ink",
  ally: "border-blue/70 bg-blue/10 text-ink",
  pool: "border-gold/70 bg-gold/10 text-gold",
};

function RankedHeroPickerContent({
  heroes, side, activeLane, sideSlots, reservedLane, selected, unavailable, enemyCount, allyCount, poolCount,
  poolMode, poolFallback, onSwitchSide, onSelectLane, onMoveLane, onChangePoolMode, onToggle, titleId, onDismiss,
}: RankedHeroPickerProps & { titleId: string; onDismiss?: () => void }) {
  const { t } = useLanguage();
  const embedded = onDismiss === undefined;
  const [queryState, setQueryState] = useState<{ side: RankedPickerSide; text: string }>({ side, text: "" });
  const query = queryState.side === side ? queryState.text : "";
  const setQuery = (text: string) => setQueryState({ side, text });
  const deferredQuery = useDeferredValue(query);
  const [poolFilter, setPoolFilter] = useState<LaneKey | null>(null);
  const [movingState, setMovingState] = useState<{ side: RankedPickerSide; target: string | null }>({ side, target: null });
  const movingTarget = movingState.side === side ? movingState.target : null;
  const setMovingTarget = (target: string | null) => setMovingState({ side, target });
  const resultsRef = useRef<HTMLDivElement>(null);
  const heroMap = useMemo(() => new Map(heroes.map((hero) => [hero.name, hero])), [heroes]);
  const indexedHeroes = useMemo(() => (
    heroes
      .map((hero) => ({
        hero,
        label: displayName(hero.name),
        lanes: new Set([...heroLanes(hero.main_pro_lane || hero.lane), ...heroLanes(hero.lane)]),
      }))
      .sort((a, b) => HERO_COLLATOR.compare(a.label, b.label))
  ), [heroes]);
  const inPool = side === "pool";
  const limit = inPool || side === "enemy" ? 5 : 4;
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const moveKey = !inPool && activeLane && selected.length > 0 && onMoveLane ? `${side}:${activeLane}:${selected[0]}` : null;
  const movingLane = Boolean(moveKey && movingTarget === moveKey);
  useEffect(() => {
    if (embedded) resultsRef.current?.scrollTo(0, 0);
  }, [activeLane, embedded, side]);
  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const preferred: Hero[] = [];
    const fallback: Hero[] = [];
    for (const item of indexedHeroes) {
      if (q && !matchesHeroQuery(item.hero.name, q)) continue;
      if (inPool && poolFilter && !item.lanes.has(poolFilter)) continue;
      if (activeLane && item.lanes.has(activeLane)) {
        preferred.push(item.hero);
      } else {
        fallback.push(item.hero);
      }
    }
    return preferred.length > 0 ? [...preferred, ...fallback] : fallback;
  }, [activeLane, deferredQuery, inPool, indexedHeroes, poolFilter]);
  const laneName = activeLane ? t(LANE_SHORT[activeLane].th) : "";
  const sideName = side === "enemy" ? t("ฝั่งตรงข้าม") : t("ทีมเรา");
  const header = embedded
    ? inPool ? t("ตั้งฮีโร่ถนัด · {0}", reservedLane ? t(LANE_SHORT[reservedLane].th) : "") : t("กำลังใส่ {0} · {1}", sideName, laneName)
    : activeLane ? t("เลือกฮีโร่ตำแหน่ง {0}", laneName) : t("ฮีโร่ถนัด");

  return (
    <>
      <div className="grid min-w-0 shrink-0 gap-2 border-b border-line px-3 py-2.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <h2 id={titleId} className="font-display text-sm font-bold text-ink">
            {header}
          </h2>
          {onDismiss && <button type="button" onClick={onDismiss} aria-label={t("ปิด")} className="grid size-9 place-items-center text-muted hover:text-ink">
            <X className="size-4" aria-hidden="true" />
          </button>}
        </div>
        {(embedded || !inPool) && (
          <div className={`grid min-w-0 gap-1 ${embedded ? "grid-cols-3" : "grid-cols-2"}`}>
            {(embedded ? DESKTOP_TARGETS : DRAFT_TARGETS).map((target) => (
              <button
                key={target} type="button" aria-pressed={side === target} disabled={target === "ally" && !reservedLane}
                onClick={() => { setMovingTarget(null); if (target !== side) setQuery(""); onSwitchSide(target); }}
                className={`min-h-10 min-w-0 border px-1 text-xs font-bold disabled:opacity-50 ${side === target
                  ? ACTIVE_TARGET_TONE[embedded ? target : "pool"] : "border-line text-muted hover:text-ink"}`}
              >
                {target === "enemy" ? t("ฝั่งตรงข้าม ({0}/5)", enemyCount)
                  : target === "ally" ? t("ทีมเรา ({0}/4)", allyCount) : t("ฮีโร่ถนัด ({0}/5)", poolCount)}
              </button>
            ))}
          </div>
        )}
        {inPool && (
          <>
            <div className="grid min-w-0 grid-cols-3 gap-1" role="group" aria-label={t("การใช้ฮีโร่ถนัด")}>
              {([["boost", "เน้นฮีโร่ถนัด"], ["only", "เฉพาะฮีโร่ถนัด"], ["off", "ทั้งหมด"]] as const).map(([value, label]) => (
                <button key={value} type="button" aria-pressed={poolMode === value} onClick={() => onChangePoolMode(value)}
                  className={`min-h-10 min-w-0 border px-1 text-xs font-semibold ${poolMode === value ? "border-gold/70 bg-gold/10 text-gold" : "border-line text-muted hover:text-ink"}`}>
                  {t(label)}
                </button>
              ))}
            </div>
            {poolFallback && <p className="text-xs text-muted">{t("ชุดฮีโร่ถนัดไม่ครบ จึงแสดงตัวสำรองเพิ่ม")}</p>}
          </>
        )}
        <div className="relative min-w-0">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input
            type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t("ค้นหาฮีโร่")} aria-label={t("ค้นหาฮีโร่")}
            className="h-10 w-full min-w-0 border border-line-strong bg-bg px-3 pl-8 text-base text-ink focus-visible:outline-2 focus-visible:outline-gold sm:text-sm"
          />
        </div>
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto" role="group" aria-label={t("ตำแหน่ง")}>
          {inPool && <button type="button" aria-pressed={poolFilter === null} onClick={() => setPoolFilter(null)} className={`h-9 shrink-0 border px-2 text-xs ${poolFilter === null ? "border-gold/60 text-gold" : "border-line text-muted"}`}>
            {t("ทั้งหมด")}
          </button>}
          {LANE_CYCLE.map((key) => {
            const active = (inPool ? poolFilter : activeLane) === key;
            const name = sideSlots?.[key];
            const laneName = t(LANE_SHORT[key].th);
            const laneDisabled = side === "ally" && key === reservedLane;
            const isMoveTarget = movingLane && key !== activeLane && !laneDisabled;
            const label = isMoveTarget
              ? t("ย้ายไป {0}", laneName)
              : name
                ? `${laneName} · ${displayName(name)}`
                : laneName;
            return (
              <button key={key} type="button" disabled={laneDisabled || (movingLane && key === activeLane)}
                onClick={() => {
                  if (inPool) {
                    setPoolFilter(key);
                  } else if (isMoveTarget && onMoveLane) {
                    onMoveLane(key);
                    setMovingTarget(null);
                  } else {
                    setMovingTarget(null);
                    onSelectLane(key);
                  }
                }} aria-pressed={active}
                aria-label={label} title={label}
                className={`relative grid size-9 shrink-0 place-items-center border disabled:opacity-45 ${active ? "border-gold/80 bg-gold/10 text-gold" : isMoveTarget ? "border-gold/65 bg-gold/10 text-gold" : name ? "border-good/65" : "border-line text-muted"}`}>
                {name ? (
                  <>
                    <HeroPortrait name={name} hero={heroMap.get(name)} alt="" />
                    <Check className="absolute right-0.5 top-0.5 size-3.5 bg-bg text-good" aria-hidden="true" />
                  </>
                ) : <LaneIcon lane={key} />}
              </button>
            );
          })}
          {moveKey && (
            <button type="button" aria-pressed={movingLane}
              onClick={() => setMovingTarget(movingLane ? null : moveKey)}
              className={`ml-auto h-9 shrink-0 border px-2 text-xs font-semibold ${movingLane ? "border-gold bg-gold text-bg" : "border-line text-muted hover:text-ink"}`}>
              {t("ย้ายเลน")}
            </button>
          )}
        </div>
        {movingLane && selected[0] && (
          <p className="text-xs text-gold">{t("เลือกเลนปลายทางเพื่อย้าย {0}", displayName(selected[0]))}</p>
        )}
      </div>
      <div ref={resultsRef} className={`min-h-0 min-w-0 overflow-y-auto overscroll-contain p-3 ${embedded ? "flex-1" : ""}`}>
        {filtered.length === 0 ? <p className="py-6 text-center text-sm text-muted">{t("ไม่พบฮีโร่")}</p> : (
          <div className={`grid min-w-0 gap-1.5 ${embedded ? "grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7" : "grid-cols-4 sm:grid-cols-6"}`}>
            {filtered.map((hero) => {
              const active = selectedSet.has(hero.name);
              const disabled = !active && (unavailable.has(hero.name) || (inPool && selected.length >= limit));
              return (
                <button key={hero.name} type="button" aria-pressed={active} disabled={disabled} onClick={() => {
                  onToggle(hero.name);
                  if (!inPool && !active) {
                    setQuery("");
                    resultsRef.current?.scrollTo(0, 0);
                  }
                }}
                  className={`relative grid min-w-0 justify-items-center gap-1 border p-1 text-ink focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-40 ${active ? "border-gold/80 bg-gold/15" : "border-line bg-bg hover:border-gold/50"}`}>
                  <span className="aspect-square w-full overflow-hidden clip-chamfer-sm">
                    <HeroPortrait name={hero.name} hero={hero} alt="" />
                  </span>
                  <span className={`w-full min-w-0 text-center text-[11px] ${embedded ? "min-h-7 wrap-break-word leading-tight" : "truncate"}`}>
                    {displayName(hero.name)}
                  </span>
                  {active && <Check className="absolute right-1 top-1 size-4 bg-bg text-gold" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {onDismiss && <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-3 py-2.5">
        <span className="font-mono text-xs text-muted" aria-live="polite">{(inPool ? selected.length : side === "enemy" ? enemyCount : allyCount)}/{limit}</span>
        <button type="button" onClick={onDismiss} className="min-h-11 border border-gold bg-gold px-4 text-sm font-bold text-bg">
          {t("เสร็จสิ้น")}
        </button>
      </div>}
    </>
  );
}

export function RankedHeroPickerPanel(props: RankedHeroPickerProps) {
  const titleId = useId();
  const { t } = useLanguage();
  return (
    <aside aria-label={t("ตัวเลือกฮีโร่")} className="hidden min-h-0 min-w-0 flex-col overflow-hidden border border-line-strong bg-panel clip-chamfer lg:flex">
      <RankedHeroPickerContent {...props} titleId={titleId} />
    </aside>
  );
}

export function RankedHeroPickerSheet({ onClose, ...props }: RankedHeroPickerProps & { onClose: () => void }) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} mobileSheet className="max-w-xl overflow-hidden" onClose={onClose}>
      {(close) => <RankedHeroPickerContent {...props} titleId={titleId} onDismiss={() => close()} />}
    </Modal>
  );
}
