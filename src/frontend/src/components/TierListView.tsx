import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTierListViewState } from "../hooks/useTierListViewState";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import type { Hero } from "../types/draft";
import { heroLanes, LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { heroSlug, heroSlugFromPath } from "../utils/heroPages";
import { handleSpaLinkClick, usePathname } from "../utils/navigation";
import { useDropPrerender, usePageMeta } from "../utils/pageMeta";
import { Alert } from "./Alert";
import { HeroCounterPage, HeroLink } from "./HeroCounterPage";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { StableButtonLabel } from "./StableButtonLabel";
import { TierListBuilder } from "./TierListBuilder";

const TIERS: readonly Hero["tier"][] = ["S+", "S", "A", "B", "C"];
const TIER_STYLE: Record<Hero["tier"], string> = {
  "S+": "bg-gold/20 text-gold",
  S: "bg-gold/10 text-gold",
  A: "bg-panel-2 text-ink",
  B: "bg-panel-2 text-muted",
  C: "bg-panel-2 text-dim",
};

interface TierListViewProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isLoading: boolean;
  /** The server list did not load, so the tiers are unknown. */
  unavailable: boolean;
  authUser?: AuthUser | null;
  onOpenPlans?: () => void;
}

/** The Tier List at /tier and the hero pages at /counter/{slug}. The server sends the same facts in the HTML. */
export function TierListView({ heroes, heroMap, isLoading, unavailable, authUser = null, onOpenPlans }: TierListViewProps) {
  const { language, t } = useLanguage();
  const [quickAssignHost, setQuickAssignHost] = useState<HTMLDivElement | null>(null);
  const slug = heroSlugFromPath(usePathname());
  const openHero = slug === null ? undefined : heroes.find((hero) => heroSlug(hero.name) === slug);
  const { mode, selectMode, lane, selectLane, scrollRef, recordScroll } = useTierListViewState(
    slug === null && !isLoading && !unavailable,
  );
  usePageMeta(
    openHero ? null : slug !== null ? t("ไม่พบฮีโร่นี้ | MiniDraft") : t("Tier List RoV จากเกมโปรลีก | MiniDraft"),
    "/tier",
  );
  useDropPrerender(!isLoading && !openHero);

  const shown = useMemo(() => {
    // A hero is listed in every lane pros play it in, as in the hero grid of the draft board.
    return heroes
      .filter((hero) => lane === null || heroLanes(hero.lane).includes(lane))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [heroes, lane]);

  if (openHero) return <HeroCounterPage key={openHero.name} hero={openHero.name} heroMap={heroMap} />;
  if (slug !== null && !isLoading) {
    return (
      <main className="min-h-0 flex-1 overflow-y-auto px-2.5 py-4 sm:px-4 sm:py-5">
        <div className="mx-auto max-w-6xl space-y-2">
          <h1 className="font-display text-lg font-bold text-ink sm:text-xl">{t("ไม่พบฮีโร่นี้")}</h1>
          <a href="/tier" onClick={(event) => handleSpaLinkClick(event, "/tier")}
            className="inline-flex min-h-8 items-center text-sm text-gold underline underline-offset-2">
            {t("ดูฮีโร่ทั้งหมด")}
          </a>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden pt-4 sm:pt-5">
      <div className="shrink-0 px-2.5 sm:px-4">
        <header className="mx-auto grid max-w-6xl items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <h1 id="tier-list-title" className="min-w-0 font-display text-lg font-bold text-ink sm:text-xl">Tier List RoV</h1>
          <div
            role="group"
            aria-label={t("โหมด Tier List")}
            className="inline-grid min-w-0 max-w-full grid-cols-2 justify-self-start border border-line bg-panel p-0.5"
          >
            <span
              aria-hidden="true"
              className={`pointer-events-none col-start-1 row-start-1 bg-gold/15 transition-transform duration-200 ease-out motion-reduce:transition-none ${
                mode === "custom" ? "translate-x-full" : ""
              }`}
            />
            <button
              type="button"
              aria-pressed={mode === "pro"}
              onClick={() => selectMode("pro")}
              className={`relative col-start-1 row-start-1 min-h-8 min-w-0 px-3 font-display text-xs font-semibold transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-gold motion-reduce:transition-none ${
                mode === "pro" ? "text-gold" : "text-muted hover:text-ink"
              }`}
            >
              <StableButtonLabel message="Pro Tier List" />
            </button>
            <button
              type="button"
              aria-pressed={mode === "custom"}
              onClick={() => selectMode("custom")}
              className={`relative col-start-2 row-start-1 min-h-8 min-w-0 px-3 font-display text-xs font-semibold transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-gold motion-reduce:transition-none ${
                mode === "custom" ? "text-gold" : "text-muted hover:text-ink"
              }`}
            >
              <StableButtonLabel message="สร้าง Tier List เอง" />
            </button>
          </div>
        </header>
        {mode === "custom" && <div ref={setQuickAssignHost} className="mx-auto max-w-6xl pt-2 empty:hidden" />}
      </div>
      <main
        key={mode}
        aria-labelledby="tier-list-title"
        ref={scrollRef}
        onScrollCapture={recordScroll}
        className={`min-h-0 min-w-0 flex-1 overflow-y-auto px-2.5 pb-4 sm:px-4 sm:pb-5 ${
          mode === "custom" ? "lg:flex lg:flex-col lg:overflow-hidden" : ""
        }`}
      >
        <div
          className={
            mode === "custom"
              ? "mx-auto w-full min-w-0 max-w-[1920px] space-y-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-3 lg:space-y-0"
              : "mx-auto min-w-0 max-w-6xl space-y-4"
          }
        >
          <p className="shrink-0 text-xs leading-relaxed text-muted sm:text-sm">
            {mode === "custom"
              ? t("จัด Tier List ของคุณเองแล้วบันทึกเป็นรูปแชร์")
              : t("Tier ดูจากเกมโปรลีก กดที่ฮีโร่เพื่อดูตัวแก้ทาง")}
          </p>

          {isLoading ? (
            <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {t("กำลังโหลด…")}
            </p>
          ) : unavailable ? (
            <Alert>{t("โหลดข้อมูลไม่สำเร็จ")}</Alert>
          ) : mode === "custom" ? (
            <TierListBuilder heroes={heroes} heroMap={heroMap} authUser={authUser} onOpenPlans={onOpenPlans} quickAssignHost={quickAssignHost} />
          ) : (
            <>
              <div role="group" aria-label={t("เลน")} className="grid grid-cols-6 gap-1 sm:flex sm:gap-1.5">
                {[null, ...LANE_CYCLE].map((key) => (
                  <button
                    key={key ?? "all"}
                    type="button"
                    aria-pressed={lane === key}
                    aria-label={key ? t(LANE_SHORT[key].th) : t("ทั้งหมด")}
                    onClick={() => selectLane(key)}
                    className={`inline-flex min-h-9 min-w-0 items-center justify-center gap-1 border px-1 font-display text-[11px] font-semibold transition-colors sm:px-3 sm:text-xs ${
                      lane === key ? "border-gold/70 bg-gold/15 text-gold" : "border-line bg-panel text-muted hover:text-ink"
                    }`}
                  >
                    {key ? (
                      <>
                        <span aria-hidden="true" className="hidden sm:inline"><LaneIcon lane={key} className="size-3.5" /></span>
                        <span className="sm:hidden">{LANE_SHORT[key].en}</span>
                        <span className="hidden sm:inline">{language === "en" ? LANE_SHORT[key].en : t(LANE_SHORT[key].th)}</span>
                      </>
                    ) : (
                      t("ทั้งหมด")
                    )}
                  </button>
                ))}
              </div>

              <div data-tier-table className="min-w-0 space-y-1.5">
                {TIERS.map((tier) => {
                  const row = shown.filter((hero) => ((lane && hero.lane_tiers?.[lane]) ?? hero.tier) === tier);
                  if (row.length === 0) return null;
                  return (
                    <div key={tier} data-tier-row={tier} className="flex min-w-0 border border-line bg-panel">
                      <h2 className={`flex w-10 shrink-0 items-center justify-center border-r border-line font-display text-base font-bold sm:w-12 ${TIER_STYLE[tier]}`}>
                        {tier}
                      </h2>
                      <ul className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1 p-1.5 sm:grid-cols-[repeat(auto-fill,minmax(84px,1fr))] sm:p-2">
                        {row.map((hero) => (
                          <li key={hero.name} className="min-w-0">
                            <HeroLink
                              hero={hero.name}
                              className="group flex w-full min-w-0 flex-col items-center gap-1 p-1 transition-colors hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold"
                            >
                              <span className="size-12 shrink-0 overflow-hidden border border-line clip-chamfer-sm group-hover:border-gold/60 sm:size-14">
                                <HeroPortrait name={hero.name} hero={hero} alt="" />
                              </span>
                              <span className="w-full text-center text-[11px] leading-tight wrap-anywhere text-ink sm:text-xs">{displayName(hero.name)}</span>
                            </HeroLink>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
