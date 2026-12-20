import { Check, Search, X } from "lucide-react";
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { LANE_CYCLE, heroLanes, LANE_SHORT } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { Modal } from "./Modal";

export type RankedPickerSide = "enemy" | "ally";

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
  onSwitchSide: (side: RankedPickerSide) => void;
  onSelectLane: (lane: LaneKey) => void;
  onMoveLane?: (toLane: LaneKey) => void;
  onToggle: (name: string) => void;
}

const HERO_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });
const DRAFT_TARGETS = ["enemy", "ally"] as const;
const ACTIVE_TARGET_TONE: Record<RankedPickerSide, string> = {
  enemy: "border-transparent bg-red/10 text-ink",
  ally: "border-transparent bg-blue/10 text-ink",
};

function RankedHeroPickerContent({
  heroes, side, activeLane, sideSlots, reservedLane, selected, unavailable, enemyCount, allyCount,
  onSwitchSide, onSelectLane, onMoveLane, onToggle, titleId, onDismiss,
}: RankedHeroPickerProps & { titleId: string; onDismiss?: () => void }) {
  const { t } = useLanguage();
  const embedded = onDismiss === undefined;
  const [queryState, setQueryState] = useState<{ side: RankedPickerSide; text: string }>({ side, text: "" });
  const query = queryState.side === side ? queryState.text : "";
  const setQuery = (text: string) => setQueryState({ side, text });
  const deferredQuery = useDeferredValue(query);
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
  const limit = side === "enemy" ? 5 : 4;
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const moveKey = activeLane && selected.length > 0 && onMoveLane ? `${side}:${activeLane}:${selected[0]}` : null;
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
      if (activeLane && item.lanes.has(activeLane)) {
        preferred.push(item.hero);
      } else {
        fallback.push(item.hero);
      }
    }
    return preferred.length > 0 ? [...preferred, ...fallback] : fallback;
  }, [activeLane, deferredQuery, indexedHeroes]);
  const laneName = activeLane ? t(LANE_SHORT[activeLane].th) : "";
  const sideName = side === "enemy" ? t("ฝั่งตรงข้าม") : t("ทีมเรา");
  const header = embedded
    ? t("กำลังใส่ {0} · {1}", sideName, laneName)
    : t("เลือกฮีโร่ตำแหน่ง {0}", laneName);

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
        <div className="grid min-w-0 grid-cols-2 gap-1">
            {DRAFT_TARGETS.map((target) => (
              <button
                key={target} type="button" aria-pressed={side === target} disabled={target === "ally" && !reservedLane}
                onClick={() => { setMovingTarget(null); if (target !== side) setQuery(""); onSwitchSide(target); }}
                className={`min-h-10 min-w-0 border px-1 text-xs font-bold disabled:opacity-50 ${side === target
                  ? embedded ? ACTIVE_TARGET_TONE[target] : "border-transparent bg-gold/10 text-gold" : "border-line text-muted hover:text-ink"}`}
              >
                {target === "enemy" ? t("ฝั่งตรงข้าม ({0}/5)", enemyCount) : t("ทีมเรา ({0}/4)", allyCount)}
              </button>
            ))}
        </div>
        <div className="relative min-w-0">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input
            type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t("ค้นหาฮีโร่")} aria-label={t("ค้นหาฮีโร่")}
            className="h-10 w-full min-w-0 border border-transparent bg-line px-3 pl-8 text-base text-ink focus-visible:outline-2 focus-visible:outline-gold sm:text-sm"
          />
        </div>
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto" role="group" aria-label={t("ตำแหน่ง")}>
          {LANE_CYCLE.map((key) => {
            const active = activeLane === key;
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
                  if (isMoveTarget && onMoveLane) {
                    onMoveLane(key);
                    setMovingTarget(null);
                  } else {
                    setMovingTarget(null);
                    onSelectLane(key);
                  }
                }} aria-pressed={active}
                aria-label={label} title={label}
                className={`relative grid size-9 shrink-0 place-items-center border disabled:opacity-45 ${active ? "border-transparent bg-gold/10 text-gold" : isMoveTarget ? "border-transparent bg-gold/10 text-gold" : name ? "border-line-strong" : "border-line text-muted"}`}>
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
              const disabled = !active && unavailable.has(hero.name);
              return (
                <button key={hero.name} type="button" aria-pressed={active} disabled={disabled} onClick={() => {
                  onToggle(hero.name);
                  if (!active) {
                    setQuery("");
                    resultsRef.current?.scrollTo(0, 0);
                  }
                }}
                  className={`group relative grid min-w-0 justify-items-center gap-1 border p-1 text-ink focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-40 ${disabled ? "" : "transition-[transform,scale,background-color] duration-150 motion-safe:active:scale-[0.96]"} ${active ? "border-transparent bg-gold/15" : `border-line bg-bg hover:bg-line-strong ${side === "enemy" ? "enabled:hover:border-red/70" : "enabled:hover:border-blue/70"}`}`}>
                  <span className="aspect-square w-full overflow-hidden clip-chamfer-sm">
                    <HeroPortrait name={hero.name} hero={hero} alt="" className={disabled ? "" : "transition-transform duration-150 ease-out motion-safe:group-hover:scale-[1.06]"} />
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
        <span className="font-mono text-xs text-muted" aria-live="polite">{(side === "enemy" ? enemyCount : allyCount)}/{limit}</span>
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
