import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { heroMainLane, LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { Alert } from "./Alert";
import { HeroCounterModal } from "./HeroCounterModal";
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

/** Tier List inside the app. /meta is the public copy for search engines; both use the same tiers and lanes. */
export function TierListView({ heroes, heroMap, isLoading, unavailable }: TierListViewProps) {
  const { language, t } = useLanguage();
  const [lane, setLane] = useState<LaneKey | null>(null);
  const [openHero, setOpenHero] = useState<string | null>(null);

  const byLane = useMemo(() => {
    const groups = new Map<LaneKey, Hero[]>(LANE_CYCLE.map((key) => [key, []]));
    for (const hero of [...heroes].sort((a, b) => a.name.localeCompare(b.name))) {
      (groups.get(heroMainLane(hero) as LaneKey) ?? groups.get("DS_Lane"))?.push(hero);
    }
    return groups;
  }, [heroes]);

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-2.5 py-4 sm:px-4 sm:py-5">
      <div className="mx-auto max-w-6xl space-y-4">
        <header className="space-y-1">
          <h1 className="font-display text-lg font-bold text-ink sm:text-xl">{t("Tier List ตามเลน")}</h1>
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

            {(lane ? [lane] : LANE_CYCLE).map((key) => (
              <section key={key} data-tier-lane={key} aria-label={t(LANE_SHORT[key].th)} className="min-w-0 space-y-1.5">
                <h2 className="flex items-center gap-2 font-display text-sm font-bold text-ink sm:text-base">
                  <span aria-hidden="true" className="text-gold"><LaneIcon lane={key} className="size-4" /></span>
                  {t(LANE_SHORT[key].th)}
                </h2>
                {TIERS.map((tier) => {
                  const row = byLane.get(key)?.filter((hero) => hero.tier === tier) ?? [];
                  if (row.length === 0) return null;
                  return (
                    <div key={tier} data-tier-row={tier} className="flex min-w-0 border border-line bg-panel">
                      <h3 className={`flex w-10 shrink-0 items-center justify-center border-r border-line font-display text-base font-bold sm:w-12 ${TIER_STYLE[tier]}`}>
                        {tier}
                      </h3>
                      <ul className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1 p-1.5 sm:grid-cols-[repeat(auto-fill,minmax(84px,1fr))] sm:p-2">
                        {row.map((hero) => (
                          <li key={hero.name} className="min-w-0">
                            <button
                              type="button"
                              data-tier-hero={hero.name}
                              onClick={() => setOpenHero(hero.name)}
                              className="group flex w-full min-w-0 flex-col items-center gap-1 p-1 transition-colors hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold"
                            >
                              <span className="size-12 shrink-0 overflow-hidden border border-line group-hover:border-gold/60 sm:size-14">
                                <HeroPortrait name={hero.name} hero={hero} alt="" />
                              </span>
                              <span className="w-full text-center text-[11px] leading-tight wrap-anywhere text-ink sm:text-xs">{displayName(hero.name)}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </section>
            ))}
          </>
        )}
      </div>
      {openHero && (
        <HeroCounterModal hero={openHero} heroMap={heroMap} onSelectHero={setOpenHero} onClose={() => setOpenHero(null)} />
      )}
    </main>
  );
}
