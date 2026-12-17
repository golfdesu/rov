import { Check, Search, Users, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { heroLanes, LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { Modal } from "./Modal";

import { RANK_POOL_LANE_LIMIT } from "./rankPoolLimits";

export { RANK_POOL_LANE_LIMIT };
const NO_HEROES: readonly string[] = [];

export type RankComfortLanes = Partial<Record<LaneKey, string[]>>;

interface RankComfortPoolModalProps {
  heroes: readonly Hero[];
  heroMap: ReadonlyMap<string, Hero>;
  initialLanes: RankComfortLanes;
  initialLane: LaneKey;
  /** Picks per lane this account may add and use (free 5, Pro 10). Extra stored picks stay, dimmed. */
  limit: number;
  onSave: (lanes: RankComfortLanes) => void;
  /** Saves the edits, then opens the plans page. */
  onUpgrade: (lanes: RankComfortLanes) => void;
  onClose: () => void;
}

/** Comfort-pick editor laid out like the tournament Hero Pools editor: lane tabs, chips, search, save. */
export function RankComfortPoolModal({
  heroes, heroMap, initialLanes, initialLane, limit, onSave, onUpgrade, onClose,
}: RankComfortPoolModalProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const [lanes, setLanes] = useState<RankComfortLanes>(() => Object.fromEntries(
    LANE_CYCLE.map((lane) => [lane, [...(initialLanes[lane] ?? [])].slice(0, RANK_POOL_LANE_LIMIT)]),
  ));
  const [activeLane, setActiveLane] = useState<LaneKey>(initialLane);
  const [search, setSearch] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [initialSnapshot] = useState(() => JSON.stringify(LANE_CYCLE.map((lane) => initialLanes[lane] ?? [])));
  const dirty = JSON.stringify(LANE_CYCLE.map((lane) => lanes[lane] ?? [])) !== initialSnapshot;

  const activeLaneHeroes = lanes[activeLane] ?? NO_HEROES;
  const activeLaneHeroSet = new Set(activeLaneHeroes);
  const laneFull = activeLaneHeroes.length >= limit;
  const proLimited = limit < RANK_POOL_LANE_LIMIT;

  const filteredHeroes = useMemo(() => {
    const q = search.trim().toLowerCase();
    const playsLane = (hero: Hero) => heroLanes(hero.main_pro_lane || hero.lane).includes(activeLane);
    return heroes
      .filter((hero) => !q || matchesHeroQuery(hero.name, q))
      .sort((a, b) => {
        const aMain = playsLane(a) ? 0 : 1;
        const bMain = playsLane(b) ? 0 : 1;
        if (aMain !== bMain) return aMain - bMain;
        return displayName(a.name).localeCompare(displayName(b.name));
      });
  }, [heroes, search, activeLane]);

  function toggleHero(heroName: string) {
    setLanes((previous) => {
      const current = previous[activeLane] ?? [];
      if (current.includes(heroName)) return { ...previous, [activeLane]: current.filter((name) => name !== heroName) };
      if (current.length >= limit) return previous;
      return { ...previous, [activeLane]: [...current, heroName] };
    });
  }

  return (
    // Unsaved edits: Esc/backdrop are ignored and ✕/Cancel ask before discarding.
    <Modal labelledBy={titleId} mobileSheet dismissDisabled={dirty} className="h-[92dvh] max-w-4xl overflow-hidden md:h-[85dvh]" onClose={onClose}>
      {(requestClose) => {
        const attemptClose = () => (dirty ? setConfirmDiscard(true) : requestClose());
        return (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2 sm:px-4 sm:py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Users className="h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id={titleId} className="font-display text-sm font-bold tracking-wider text-ink sm:text-base">
                  {t("ฮีโร่ถนัด")}
                </h2>
                <p className="hidden text-[11px] text-dim sm:block">{t("ตั้งฮีโร่ที่เล่นเป็นแยกตามเลน เลนละไม่เกิน {0} ตัว", limit)}</p>
              </div>
            </div>
            <button type="button" onClick={attemptClose} aria-label={t("ปิด")}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-dim hover:bg-panel-2 hover:text-ink">
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              onSave(lanes);
              requestClose();
            }}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-3 sm:gap-3 sm:p-4">
              <div className="grid shrink-0 grid-cols-5 gap-1 border-b border-line pb-2 sm:flex sm:flex-wrap sm:gap-1.5" role="group" aria-label={t("ตำแหน่ง")}>
                {LANE_CYCLE.map((lane) => {
                  const isCurrent = activeLane === lane;
                  const count = Math.min(lanes[lane]?.length ?? 0, limit); // only picks this account can use
                  return (
                    <button key={lane} type="button" aria-pressed={isCurrent} onClick={() => { setActiveLane(lane); setSearch(""); }}
                      className={`inline-flex min-h-8 min-w-0 items-center justify-center gap-0.5 border px-1 font-mono text-[11px] font-bold transition-colors sm:gap-1.5 sm:px-2.5 sm:text-xs ${isCurrent
                        ? "border-transparent bg-gold/15 text-gold"
                        : "border-transparent bg-line text-muted hover:bg-line-strong hover:text-ink"}`}>
                      <LaneIcon lane={lane} className="hidden size-3.5 shrink-0 sm:inline-block" />
                      <span>{LANE_SHORT[lane]?.en ?? lane}</span>
                      <span className={isCurrent ? "text-bg/80" : "text-gold"}>({count})</span>
                    </button>
                  );
                })}
              </div>

              {activeLaneHeroes.length > 0 && (
                <div className="flex max-h-20 shrink-0 flex-wrap gap-1 overflow-y-auto bg-bg/50 p-1.5 sm:max-h-20">
                  {activeLaneHeroes.map((heroName, index) => {
                    // Picks past the account limit (kept from an expired Pro pass) are stored but unused.
                    const unused = index >= limit;
                    const removeLabel = t("คลิกเพื่อลบ {0}", displayName(heroName));
                    return (
                    <button key={heroName} type="button" onClick={() => toggleHero(heroName)}
                      title={removeLabel} aria-label={unused ? `${removeLabel} · ${t("ใช้กับ Pro")}` : removeLabel}
                      className={`inline-flex min-h-7 items-center gap-1 border border-transparent bg-line px-1.5 py-0.5 text-[11px] font-semibold hover:bg-red/10 hover:text-red ${unused ? "text-dim opacity-60" : "text-ink"}`}>
                      <span className="size-4 shrink-0 overflow-hidden">
                        <HeroPortrait name={heroName} hero={heroMap.get(heroName)} alt="" />
                      </span>
                      <span>{displayName(heroName)}</span>
                      {unused && <span className="border border-gold/40 px-1 font-mono text-[9px] text-gold" aria-hidden="true">{t("ใช้กับ Pro")}</span>}
                      <X className="size-3 text-dim" aria-hidden="true" />
                    </button>
                    );
                  })}
                </div>
              )}

              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim" aria-hidden="true" />
                  <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.preventDefault();
                      if (event.key === "Escape" && search) {
                        event.preventDefault();
                        event.stopPropagation();
                        setSearch("");
                      }
                    }}
                    placeholder={t("ค้นหาฮีโร่")} aria-label={t("ค้นหาฮีโร่")}
                    className="min-h-8 w-full border border-transparent bg-bg pr-2.5 pl-8 text-base text-ink focus:border-gold focus:outline-none sm:text-xs" />
                </div>
                {activeLaneHeroes.length > 0 && (
                  <button type="button" onClick={() => setLanes((previous) => ({ ...previous, [activeLane]: [] }))}
                    className="min-h-8 border border-transparent bg-line px-2 text-[11px] text-muted hover:text-red">
                    {t("ล้างเลนนี้")}
                  </button>
                )}
              </div>

              {laneFull && (proLimited ? (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border border-transparent bg-gold/10 px-2 py-1.5" aria-live="polite">
                  <p className="min-w-0 text-[11px] text-ink">{t("ครบ {0} ตัวแล้ว · Pro ตั้งได้เลนละ {1} ตัว", limit, RANK_POOL_LANE_LIMIT)}</p>
                  <button type="button" onClick={() => onUpgrade(lanes)}
                    className="inline-flex min-h-7 shrink-0 items-center border border-gold bg-gold px-2.5 font-display text-[11px] font-bold text-bg hover:bg-gold/90 glow-gold">
                    {t("ดูแพ็กเกจ")}
                  </button>
                </div>
              ) : (
                <p className="shrink-0 text-[11px] text-gold" aria-live="polite">{t("ครบ {0} ตัวแล้ว แตะตัวที่เลือกเพื่อเอาออก", limit)}</p>
              ))}

              <div className="grid min-h-0 flex-1 content-start grid-cols-4 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-6 lg:grid-cols-7">
                {filteredHeroes.map((hero) => {
                  const selected = activeLaneHeroSet.has(hero.name);
                  return (
                    <button key={hero.name} type="button" aria-pressed={selected} disabled={!selected && laneFull}
                      onClick={() => toggleHero(hero.name)}
                      className={`relative flex min-w-0 flex-col items-center gap-1 border p-1.5 text-center transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${selected
                        ? "border-gold bg-gold/15 text-gold"
                        : "border-line bg-bg text-muted enabled:hover:border-line-strong enabled:hover:text-ink"}`}>
                      <span className="relative size-9 overflow-hidden border border-line">
                        <HeroPortrait name={hero.name} hero={hero} alt="" />
                        {selected && (
                          <span className="absolute right-0 bottom-0 grid size-4 place-items-center bg-gold text-bg">
                            <Check className="size-3" strokeWidth={3} aria-hidden="true" />
                          </span>
                        )}
                      </span>
                      <span className="w-full truncate text-[10px] font-semibold">{displayName(hero.name)}</span>
                    </button>
                  );
                })}
                {filteredHeroes.length === 0 && <p className="col-span-full py-6 text-center text-sm text-muted">{t("ไม่พบฮีโร่")}</p>}
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-bg/90 px-3 py-2 sm:px-4 sm:py-2.5">
              {confirmDiscard ? (
                <p role="alert" className="min-w-0 text-xs font-semibold text-gold">{t("ยังไม่ได้บันทึก ทิ้งการแก้ไขไหม?")}</p>
              ) : (
                <span className="font-mono text-xs text-muted" aria-live="polite">
                  {t("เลนนี้ {0}/{1}", Math.min(activeLaneHeroes.length, limit), limit)}
                </span>
              )}
              <div className="flex shrink-0 items-center gap-2">
                {confirmDiscard ? (
                  <button type="button" onClick={() => requestClose()}
                    className="inline-flex min-h-9 items-center border border-transparent bg-red/10 px-3.5 font-display text-xs font-semibold text-red hover:bg-red/25">
                    {t("ทิ้งการแก้ไข")}
                  </button>
                ) : (
                  <button type="button" onClick={attemptClose}
                    className="inline-flex min-h-9 items-center border border-transparent bg-line px-3.5 font-display text-xs font-semibold text-muted hover:text-ink">
                    {t("ยกเลิก")}
                  </button>
                )}
                <button type="submit" className="min-h-9 border border-gold bg-gold px-4 font-display text-xs font-bold text-bg hover:bg-gold/90 glow-gold">
                  {t("บันทึก")}
                </button>
              </div>
            </div>
          </form>
        </>
        );
      }}
    </Modal>
  );
}
