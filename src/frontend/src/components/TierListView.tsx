import { Loader2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { heroMainLane, LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { heroSlug, heroSlugFromPath } from "../utils/heroPages";
import { handleSpaLinkClick, usePathname } from "../utils/navigation";
import { useDropPrerender, usePageMeta } from "../utils/pageMeta";
import { Alert } from "./Alert";
import { HeroCounterPage, HeroLink } from "./HeroCounterPage";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";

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
}

/** The Tier List at /tier and the hero pages at /counter/{slug}. The server sends the same facts in the HTML. */
export function TierListView({ heroes, heroMap, isLoading, unavailable }: TierListViewProps) {
  const { language, t } = useLanguage();
  const [lane, setLane] = useState<LaneKey | null>(null);
  const slug = heroSlugFromPath(usePathname());
  const openHero = slug === null ? undefined : heroes.find((hero) => heroSlug(hero.name) === slug);
  const listScroll = useRef(0);
  usePageMeta(
    openHero ? null : slug !== null ? t("ไม่พบฮีโร่นี้ | MiniDraft") : t("Tier List RoV จากเกมโปรลีก | MiniDraft"),
    "/tier",
  );
  useDropPrerender(!isLoading && !openHero);

  const shown = useMemo(() => {
    // Heroes without a known lane count as off-lane.
    const mainLane = (hero: Hero) => LANE_CYCLE.find((key) => key === heroMainLane(hero)) ?? "DS_Lane";
    return heroes
      .filter((hero) => lane === null || mainLane(hero) === lane)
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
    <main
      // Back from a hero lands where the reader left the list.
      ref={(node) => { if (node) node.scrollTop = listScroll.current; }}
      onScroll={(event) => { listScroll.current = event.currentTarget.scrollTop; }}
      className="min-h-0 flex-1 overflow-y-auto px-2.5 py-4 sm:px-4 sm:py-5"
    >
      <div className="mx-auto max-w-6xl space-y-4">
        <header className="space-y-1">
          <h1 className="font-display text-lg font-bold text-ink sm:text-xl">Tier List RoV</h1>
          <p className="text-xs leading-relaxed text-muted sm:text-sm">{t("Tier ดูจากเกมโปรลีก และปรับเองบางตัว กดที่ฮีโร่เพื่อดูตัวแก้ทาง")}</p>
        </header>

        {isLoading ? (
          <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t("กำลังโหลด…")}
          </p>
        ) : unavailable ? (
          <Alert>{t("โหลดข้อมูลไม่สำเร็จ")}</Alert>
        ) : (
          <>
            <div role="group" aria-label={t("เลน")} className="grid grid-cols-6 gap-1 sm:flex sm:gap-1.5">
              {[null, ...LANE_CYCLE].map((key) => (
                <button
                  key={key ?? "all"}
                  type="button"
                  aria-pressed={lane === key}
                  aria-label={key ? t(LANE_SHORT[key].th) : t("ทั้งหมด")}
                  onClick={() => setLane(key)}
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
                const row = shown.filter((hero) => hero.tier === tier);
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
                            <span className="size-12 shrink-0 overflow-hidden border border-line group-hover:border-gold/60 sm:size-14">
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
  );
}
