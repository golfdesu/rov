import { Grid2x2, Loader, Search, Table, TrendingUp } from "@keyline-icons/react/sharp";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { getCachedTierStats, getTierStats, type TierStatsResponse } from "../api/tierStats";
import { useTierListViewState } from "../hooks/useTierListViewState";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import type { Hero } from "../types/draft";
import { heroLanes, LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { heroSlug, heroSlugFromPath } from "../utils/heroPages";
import { handleSpaLinkClick, usePathname } from "../utils/navigation";
import { useDropPrerender, usePageMeta } from "../utils/pageMeta";
import { decodeTierListShareParam } from "../utils/tierShareLink";
import { Alert } from "./Alert";
import { HeroCounterPage, HeroLink } from "./HeroCounterPage";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { ProTierTable, wrToneClass } from "./ProTierTable";
import { StableButtonLabel } from "./StableButtonLabel";
import { TierListBuilder } from "./TierListBuilder";

const MetaExplorerView = lazy(() =>
  import("./MetaExplorerView").then((m) => ({ default: m.MetaExplorerView })),
);

const TIERS: readonly Hero["tier"][] = ["S+", "S", "A", "B", "C"];
const TIER_STYLE: Record<Hero["tier"], string> = {
  "S+": "bg-gold/20 text-gold",
  S: "bg-amber-500/20 text-amber-300",
  A: "bg-sky-500/20 text-sky-300",
  B: "bg-emerald-500/20 text-emerald-300",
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
  const [proSearch, setProSearch] = useState("");
  const [proView, setProView] = useState<"grid" | "table">("grid");
  const [tierStats, setTierStats] = useState<TierStatsResponse | null>(() => getCachedTierStats());
  const [shareQuery, setShareQuery] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("share");
  });

  const pathname = usePathname();
  const isMetaRoute = pathname.replace(/\/+$/, "") === "/meta";
  const slug = heroSlugFromPath(pathname);
  const openHero = slug === null ? undefined : heroes.find((hero) => heroSlug(hero.name) === slug);
  const { mode, selectMode, lane, selectLane, scrollRef, recordScroll } = useTierListViewState(
    !isMetaRoute && slug === null && !isLoading && !unavailable,
    shareQuery ? "custom" : undefined,
  );
  const sharedBoard = useMemo(
    () => (shareQuery && heroes.length > 0 ? decodeTierListShareParam(shareQuery, heroes) : null),
    [heroes, shareQuery],
  );
  const dismissShared = () => {
    setShareQuery(null);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("share")) {
        url.searchParams.delete("share");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    }
  };

  useEffect(() => {
    if (isMetaRoute || mode !== "pro" || openHero || getCachedTierStats()) return;
    const controller = new AbortController();
    void getTierStats(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setTierStats(res);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [isMetaRoute, mode, openHero]);

  usePageMeta(
    isMetaRoute || openHero ? null : slug !== null ? t("ไม่พบฮีโร่นี้ | MiniDraft") : t("Tier List RoV จากเกมโปรลีก | MiniDraft"),
    "/tier",
  );
  useDropPrerender(!isMetaRoute && !isLoading && !openHero);

  const shown = useMemo(() => {
    // A hero is listed in every lane pros play it in, as in the hero grid of the draft board.
    const q = proSearch.trim().toLowerCase();
    return heroes
      .filter((hero) => lane === null || heroLanes(hero.lane).includes(lane))
      .filter((hero) => !q || matchesHeroQuery(hero.name, q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [heroes, lane, proSearch]);

  if (isMetaRoute) {
    return (
      <Suspense fallback={<div className="flex flex-1 items-center justify-center p-6 text-xs text-muted">{t("กำลังโหลด…")}</div>}>
        <MetaExplorerView heroes={heroes} heroMap={heroMap} />
      </Suspense>
    );
  }
  if (openHero) return <HeroCounterPage key={openHero.name} hero={openHero.name} heroMap={heroMap} />;
  if (slug !== null && !isLoading) {
    return (
      <main className="min-h-0 flex-1 overflow-y-auto px-2.5 py-4 sm:px-4 sm:py-5 lg:pb-24">
        <div className="mx-auto max-w-6xl space-y-2">
          <h1 className="font-brand text-lg font-bold tracking-wide text-ink sm:text-xl">{t("ไม่พบฮีโร่นี้")}</h1>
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
          <h1 id="tier-list-title" className="min-w-0 font-brand text-lg font-bold tracking-wide text-ink sm:text-xl">Tier List RoV</h1>
          <div className="flex flex-wrap items-center gap-2 justify-self-start">
          <a
            href="/meta"
            onClick={(event) => handleSpaLinkClick(event, "/meta")}
            className="clip-chamfer-sm inline-flex min-h-8 items-center gap-1.5 border border-transparent bg-panel px-3 font-display text-xs font-semibold text-muted transition-colors hover:bg-panel-2 hover:text-gold"
          >
            <TrendingUp className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Pro Meta</span>
          </a>
          <div
            role="group"
            aria-label={t("โหมด Tier List")}
            className="clip-chamfer-sm inline-grid min-w-0 max-w-full grid-cols-2 justify-self-start bg-panel p-0.5"
          >
            <span
              aria-hidden="true"
              className={`clip-chamfer-sm pointer-events-none col-start-1 row-start-1 bg-gold/15 transition-transform duration-200 ease-out motion-reduce:transition-none ${
                mode === "custom" ? "translate-x-full" : ""
              }`}
            />
            <button
              type="button"
              aria-pressed={mode === "pro"}
              onClick={() => selectMode("pro")}
              className={`clip-chamfer-sm relative col-start-1 row-start-1 min-h-8 min-w-0 px-3 font-display text-xs font-semibold transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-gold motion-reduce:transition-none ${
                mode === "pro" ? "text-gold" : "text-muted hover:text-ink"
              }`}
            >
              <StableButtonLabel message="Pro Tier List" />
            </button>
            <button
              type="button"
              aria-pressed={mode === "custom"}
              onClick={() => selectMode("custom")}
              className={`clip-chamfer-sm relative col-start-2 row-start-1 min-h-8 min-w-0 px-3 font-display text-xs font-semibold transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-gold motion-reduce:transition-none ${
                mode === "custom" ? "text-gold" : "text-muted hover:text-ink"
              }`}
            >
              <StableButtonLabel message="สร้าง Tier List เอง" />
            </button>
          </div>
          </div>
        </header>
        {mode === "custom" && <div ref={setQuickAssignHost} className="mx-auto max-w-[1920px] pt-2 empty:hidden" />}
      </div>
      <main
        key={mode}
        aria-labelledby="tier-list-title"
        ref={scrollRef}
        onScrollCapture={recordScroll}
        className={`min-h-0 min-w-0 flex-1 overflow-y-auto px-2.5 pb-4 sm:px-4 sm:pb-5 lg:pb-24 ${
          mode === "custom" ? "lg:flex lg:flex-col lg:overflow-hidden" : ""
        }`}
      >
        <div
          className={
            mode === "custom"
              ? "mx-auto w-full min-w-0 max-w-[1920px] space-y-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-3 lg:space-y-0"
              : "mx-auto min-w-0 max-w-6xl space-y-3 sm:space-y-4"
          }
        >
          <p className="shrink-0 text-xs leading-relaxed text-muted sm:text-sm">
            {mode === "custom"
              ? t("จัด Tier List ของคุณเองแล้วบันทึกเป็นรูปแชร์")
              : tierStats
                ? t(
                    "จาก {0} เกมโปรลีก ({1}–{2}) · อัปเดต {3} · กดที่ฮีโร่เพื่อดูตัวแก้ทาง",
                    tierStats.games.toLocaleString(),
                    tierStats.first_year,
                    tierStats.last_year,
                    tierStats.last_game ?? "-",
                  )
                : t("Tier ดูจากเกมโปรลีก กดที่ฮีโร่เพื่อดูตัวแก้ทาง")}
          </p>
          {mode !== "custom" && (
            <p className="-mt-1 shrink-0 text-xs leading-relaxed text-dim">
              {t("Tier จัดตามอัตราหยิบ+แบน · ตัวเลขใต้รูป: อัตราชนะ · อัตราหยิบ+แบน")}
            </p>
          )}

          {isLoading ? (
            <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted">
              <Loader className="size-4 animate-spin" aria-hidden="true" />
              {t("กำลังโหลด…")}
            </p>
          ) : unavailable ? (
            <Alert>{t("โหลดข้อมูลไม่สำเร็จ")}</Alert>
          ) : mode === "custom" ? (
            <TierListBuilder
              heroes={heroes}
              heroMap={heroMap}
              authUser={authUser}
              onOpenPlans={onOpenPlans}
              quickAssignHost={quickAssignHost}
              sharedBoard={sharedBoard}
              onDismissShared={dismissShared}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div role="group" aria-label={t("เลน")} className="grid w-full grid-cols-6 gap-1 sm:flex sm:w-auto sm:gap-1.5">
                  {[null, ...LANE_CYCLE].map((key) => (
                    <button
                      key={key ?? "all"}
                      type="button"
                      aria-pressed={lane === key}
                      aria-label={key ? t(LANE_SHORT[key].th) : t("ทั้งหมด")}
                      onClick={() => selectLane(key)}
                      className={`clip-chamfer-sm inline-flex min-h-9 min-w-0 items-center justify-center gap-1 border px-1 font-display text-[11px] font-semibold transition-colors sm:px-3 sm:text-xs ${
                        lane === key ? "border-transparent bg-gold/15 text-gold" : "border-transparent bg-line text-muted hover:text-ink"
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

                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <label className="relative min-w-0 flex-1 sm:w-52 sm:flex-none">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim" aria-hidden="true" />
                    <input
                      type="search"
                      value={proSearch}
                      onChange={(event) => setProSearch(event.target.value)}
                      placeholder={t("ค้นหาฮีโร่…")}
                      aria-label={t("ค้นหาฮีโร่ใน Tier List")}
                      className="clip-chamfer-sm min-h-9 w-full border border-transparent bg-panel pr-2.5 pl-8 font-display text-xs text-ink placeholder:text-dim focus:border-gold focus:outline-none"
                    />
                  </label>
                  <div
                    role="tablist"
                    aria-label={t("รูปแบบการแสดงผล")}
                    className="clip-chamfer-sm inline-grid shrink-0 grid-cols-2 bg-panel p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={proView === "grid"}
                      onClick={() => setProView("grid")}
                      className={`clip-chamfer-sm inline-flex min-h-8 items-center gap-1 px-2.5 font-display text-xs font-semibold transition-colors ${
                        proView === "grid" ? "bg-gold/15 text-gold" : "text-muted hover:text-ink"
                      }`}
                    >
                      <Grid2x2 className="size-3.5" aria-hidden="true" />
                      <span>{t("การ์ด")}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={proView === "table"}
                      onClick={() => setProView("table")}
                      className={`clip-chamfer-sm inline-flex min-h-8 items-center gap-1 px-2.5 font-display text-xs font-semibold transition-colors ${
                        proView === "table" ? "bg-gold/15 text-gold" : "text-muted hover:text-ink"
                      }`}
                    >
                      <Table className="size-3.5" aria-hidden="true" />
                      <span>{t("ตาราง")}</span>
                    </button>
                  </div>
                </div>
              </div>

              {proView === "table" ? (
                <ProTierTable heroes={shown} lane={lane} stats={tierStats?.heroes ?? null} />
              ) : (
                <div data-tier-table className="min-w-0 space-y-1.5">
                  {TIERS.map((tier) => {
                    const row = shown.filter((hero) => ((lane && hero.lane_tiers?.[lane]) ?? hero.tier) === tier);
                    if (row.length === 0) return null;
                    return (
                      <div key={tier} data-tier-row={tier} className="clip-chamfer surface-card flex min-w-0 border border-line/60 bg-panel">
                        <h2 className={`flex w-10 shrink-0 flex-col items-center justify-center border-r border-line py-2 font-brand text-base font-bold sm:w-12 ${TIER_STYLE[tier]}`}>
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
                                  <span className="font-brand mt-0.5 w-full text-center text-[11px] font-semibold leading-tight wrap-anywhere text-ink sm:text-xs">{displayName(hero.name)}</span>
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
            </>
          )}
        </div>
      </main>
    </div>
  );
}
