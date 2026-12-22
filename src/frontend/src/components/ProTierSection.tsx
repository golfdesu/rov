import { useEffect, useMemo, useState } from "react";
import { getCachedTierStats, getTierStats, type TierStatsResponse } from "../api/tierStats";
import { useLanguage } from "../i18n/language";
import { HERO_TIERS, type Hero, type LaneKey } from "../types/draft";
import { TIER_STYLE, heroLanes } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { Alert } from "./Alert";
import { HeroLink } from "./HeroCounterPage";
import { HeroPortrait } from "./HeroPortrait";
import { ProTierTable, wrToneClass } from "./ProTierTable";
import { Spinner } from "./ui/Spinner";

interface ProTierSectionProps {
  heroes: Hero[];
  lane: LaneKey | null;
  query: string;
  view: "grid" | "table";
  isLoading?: boolean;
  unavailable?: boolean;
}

export function ProTierSection({
  heroes,
  lane,
  query,
  view,
  isLoading = false,
  unavailable = false,
}: ProTierSectionProps) {
  const { t } = useLanguage();
  const [tierStats, setTierStats] = useState<TierStatsResponse | null>(() => getCachedTierStats());

  useEffect(() => {
    if (getCachedTierStats()) return;
    const controller = new AbortController();
    void getTierStats(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setTierStats(res);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const shown = useMemo(() => {
    // A hero is listed in every lane pros play it in, as in the hero grid of the draft board.
    const q = query.trim().toLowerCase();
    return heroes
      .filter((hero) => lane === null || heroLanes(hero.lane).includes(lane))
      .filter((hero) => !q || matchesHeroQuery(hero.name, q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [heroes, lane, query]);

  if (isLoading) {
    return (
      <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted">
        <Spinner size="md" />
        {t("กำลังโหลด…")}
      </p>
    );
  }
  if (unavailable) {
    return <Alert>{t("โหลดข้อมูลไม่สำเร็จ")}</Alert>;
  }

  return (
    <div className="min-w-0 space-y-3">
      <div className="space-y-0.5">
        <p className="text-xs leading-relaxed text-muted">
          {tierStats
            ? t(
                "จาก {0} เกมโปรลีก ({1}–{2}) · อัปเดต {3} · กดที่ฮีโร่เพื่อดูตัวแก้ทาง",
                tierStats.games.toLocaleString(),
                tierStats.first_year,
                tierStats.last_year,
                tierStats.last_game ?? "-",
              )
            : t("Tier ดูจากเกมโปรลีก กดที่ฮีโร่เพื่อดูตัวแก้ทาง")}
        </p>
        <p className="text-xs leading-relaxed text-dim">
          {t("Tier จัดตามอัตราหยิบ+แบน · ตัวเลขใต้รูป: อัตราชนะ · อัตราหยิบ+แบน")}
        </p>
      </div>

      {view === "table" ? (
        <ProTierTable heroes={shown} lane={lane} stats={tierStats?.heroes ?? null} />
      ) : (
        <div data-tier-table className="min-w-0 space-y-1.5">
          {HERO_TIERS.map((tier) => {
            const row = shown.filter((hero) => ((lane && hero.lane_tiers?.[lane]) ?? hero.tier) === tier);
            if (row.length === 0) return null;
            return (
              <div key={tier} data-tier-row={tier} className="clip-chamfer surface-card flex min-w-0 border border-line/60 bg-panel">
                <h2 className={`flex w-10 shrink-0 flex-col items-center justify-center border-r py-2 font-brand text-base font-bold sm:w-12 ${TIER_STYLE[tier]}`}>
                  <span>{tier}</span>
                  <span className="font-mono tabular-nums text-[10px] font-normal opacity-75">{row.length}</span>
                </h2>
                <ul className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(66px,1fr))] gap-1 p-1.5 sm:grid-cols-[repeat(auto-fill,minmax(88px,1fr))] sm:p-2">
                  {row.map((hero) => {
                    const stat = tierStats?.heroes[hero.name];
                    return (
                      <li key={hero.name} className="min-w-0">
                        <HeroLink
                          hero={hero.name}
                          className="clip-chamfer-sm group flex w-full min-w-0 flex-col items-center gap-0.5 p-1 transition-colors hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold"
                        >
                          <span className="size-12 shrink-0 overflow-hidden border border-line clip-chamfer-sm group-hover:border-gold/60 sm:size-14">
                            <HeroPortrait name={hero.name} hero={hero} alt="" />
                          </span>
                          <span className="font-brand mt-0.5 w-full text-center text-[11px] font-semibold leading-tight wrap-anywhere text-ink sm:text-xs">
                            {displayName(hero.name)}
                          </span>
                          {stat && (
                            <span
                              title={
                                stat.win_pct != null
                                  ? `Win Rate ${stat.win_pct.toFixed(1)}% · P+B ${stat.presence_pct.toFixed(1)}%`
                                  : `P+B ${stat.presence_pct.toFixed(1)}%`
                              }
                              className="font-mono text-[11px] leading-tight whitespace-nowrap tabular-nums"
                            >
                              {stat.win_pct != null ? (
                                <>
                                  <span className={wrToneClass(stat.win_pct)}>{stat.win_pct.toFixed(0)}%</span>
                                  <span className="text-dim"> · {stat.presence_pct.toFixed(0)}%</span>
                                </>
                              ) : (
                                <span className="text-dim">P+B {stat.presence_pct.toFixed(0)}%</span>
                              )}
                            </span>
                          )}
                        </HeroLink>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          {shown.length === 0 && (
            <p className="clip-chamfer surface-card border border-line/60 bg-panel py-8 text-center text-xs text-muted">
              {t("ไม่พบฮีโร่ที่ค้นหา")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
