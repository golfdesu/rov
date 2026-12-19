import { Layers, Loader, Search, Swords, TrendingUp, Users } from "@keyline-icons/react/sharp";
import { useEffect, useMemo, useState } from "react";
import {
  fetchMetaExplorer,
  getCachedMetaExplorer,
  type MetaExplorerResponse,
  type MetaLeagueCode,
} from "../api/metaExplorer";
import { useLanguage } from "../i18n/language";
import type { Hero } from "../types/draft";
import { LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { heroSlug } from "../utils/heroPages";
import {
  filterMetaCounters,
  filterMetaDuos,
  filterMetaHeroes,
  type MetaHeroSort,
} from "../utils/metaExplorer";
import { handleSpaLinkClick, navigateTo } from "../utils/navigation";
import { useDropPrerender, usePageMeta } from "../utils/pageMeta";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { wrToneClass } from "./ProTierTable";

type MetaTab = "heroes" | "duos" | "counters" | "flex";

const LEAGUES: readonly MetaLeagueCode[] = ["ALL", "RPL", "GCS", "AOG", "INTL"];

interface MetaExplorerViewProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
}

export function MetaExplorerView({ heroes, heroMap }: MetaExplorerViewProps) {
  const { language, t } = useLanguage();
  const [league, setLeague] = useState<MetaLeagueCode>("ALL");
  const [activeTab, setActiveTab] = useState<MetaTab>("heroes");
  const [lane, setLane] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<MetaHeroSort>("presence");
  const [data, setData] = useState<MetaExplorerResponse | null>(() => getCachedMetaExplorer("ALL"));
  const [loading, setLoading] = useState(() => !getCachedMetaExplorer("ALL"));
  const [error, setError] = useState(false);

  usePageMeta(
    language === "en"
      ? "Pro Meta Explorer — RoV Pick/Ban, Synergy & Counter Matrix | MiniDraft"
      : "Pro Meta Explorer — สถิติเมต้าโปรลีก คู่หู Synergy & Counter | MiniDraft",
    "/meta",
  );
  useDropPrerender(Boolean(data) || error);

  useEffect(() => {
    const cached = getCachedMetaExplorer(league);
    if (cached) {
      setData(cached);
      setLoading(false);
      setError(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setError(false);
    fetchMetaExplorer(league, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) {
          setData(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setError(true);
          setLoading(false);
        }
      });
    return () => ctrl.abort();
  }, [league]);

  const activeData = data && data.league === league ? data : null;
  const heroRows = useMemo(
    () => (activeData ? filterMetaHeroes(activeData.heroes, { lane, query, sortBy }) : []),
    [activeData, lane, query, sortBy],
  );
  const duoRows = useMemo(() => (activeData ? filterMetaDuos(activeData.duos, query) : []), [activeData, query]);
  const counterRows = useMemo(
    () => (activeData ? filterMetaCounters(activeData.counters, query) : []),
    [activeData, query],
  );
  const flexRows = useMemo(
    () => (activeData ? filterMetaHeroes(activeData.flex_picks, { lane, query, sortBy: "pick" }) : []),
    [activeData, lane, query],
  );

  // Keep catalog dependency used so TS doesn't warn and hero slugs resolve cleanly.
  const catalogReady = heroes.length > 0;

  return (
    <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-bg px-3 py-4 sm:px-6 sm:py-5 lg:pb-24">
      <div className="mx-auto max-w-[1440px] space-y-4">
        {/* Header + Tier List / Pro Meta Switcher */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-brand text-lg font-bold tracking-wide text-ink sm:text-xl">
                {t("สำรวจเมต้าโปร")}
              </h1>
              {data && (
                <span className="clip-chamfer-sm border border-transparent bg-panel-2 px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums text-gold">
                  {t("{0} เกม · {1}–{2}", data.total_games, data.years[0], data.years[1])}
                </span>
              )}
            </div>
            <p className="text-xs text-muted">
              {t("วิเคราะห์อัตราเลือก/แบน คู่หู Synergy ตัวเคาน์เตอร์ และตัว Flex จากการแข่งขันจริง")}
            </p>
          </div>
          <nav className="clip-chamfer-sm inline-flex shrink-0 items-center bg-panel p-0.5" aria-label={t("มุมมองเมต้า")}>
            <button
              type="button"
              onClick={() => navigateTo("/tier")}
              className="clip-chamfer-sm min-h-8 border border-transparent px-3 font-display text-xs font-semibold text-muted transition-colors hover:text-ink"
            >
              Tier List
            </button>
            <button
              type="button"
              aria-current="page"
              className="clip-chamfer-sm min-h-8 border border-transparent bg-gold/15 px-3 font-display text-xs font-bold text-gold"
            >
              Pro Meta
            </button>
          </nav>
        </header>

        {/* Controls: League + Search + Sub-tabs */}
        <section className="clip-chamfer surface-card border border-line/60 space-y-2.5 bg-panel p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("เลือกลีก")}>
              {LEAGUES.map((code) => (
                <button
                  key={code}
                  type="button"
                  aria-pressed={league === code}
                  onClick={() => setLeague(code)}
                  className={`clip-chamfer-sm min-h-8 border border-transparent px-2.5 font-display text-xs font-bold transition-colors ${
                    league === code ? "bg-gold/15 text-gold" : "bg-panel-2 text-muted hover:text-ink"
                  }`}
                >
                  {code === "ALL" ? t("ทุกลีก") : code}
                </button>
              ))}
            </div>
            <label className="relative flex min-w-0 basis-full items-center sm:flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 size-3.5 text-dim" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("ค้นหาฮีโร่…")}
                aria-label={t("ค้นหาฮีโร่")}
                className="clip-chamfer-sm min-h-8 min-w-0 w-full border border-transparent bg-panel-2 pl-8 pr-2.5 font-display text-xs text-ink placeholder:text-dim focus-visible:outline-2 focus-visible:outline-gold"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {([
                { id: "heroes", label: "ภาพรวมฮีโร่", icon: TrendingUp },
                { id: "duos", label: "คู่หู Synergy", icon: Users },
                { id: "counters", label: "เคาน์เตอร์", icon: Swords },
                { id: "flex", label: "ตัว Flex", icon: Layers },
              ] as const).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={activeTab === id}
                  onClick={() => setActiveTab(id)}
                  className={`clip-chamfer-sm inline-flex min-h-8 items-center gap-1.5 border border-transparent px-2.5 font-display text-xs font-semibold transition-colors ${
                    activeTab === id ? "bg-gold/15 text-gold" : "bg-panel-2 text-muted hover:text-ink"
                  }`}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{t(label)}</span>
                </button>
              ))}
            </div>

            {(activeTab === "heroes" || activeTab === "flex") && (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  aria-pressed={lane === "ALL"}
                  onClick={() => setLane("ALL")}
                  className={`clip-chamfer-sm min-h-7 border border-transparent px-2 font-display text-[11px] font-semibold ${
                    lane === "ALL" ? "bg-line text-ink" : "bg-panel-2 text-dim hover:text-ink"
                  }`}
                >
                  {t("ทุกเลน")}
                </button>
                {LANE_CYCLE.map((l) => (
                  <button
                    key={l}
                    type="button"
                    aria-pressed={lane === l}
                    onClick={() => setLane(l)}
                    className={`clip-chamfer-sm inline-flex min-h-7 items-center gap-1 border border-transparent px-2 font-display text-[11px] font-semibold ${
                      lane === l ? "bg-gold/15 text-gold" : "bg-panel-2 text-dim hover:text-ink"
                    }`}
                  >
                    <LaneIcon lane={l} className="size-3" />
                    <span>{LANE_SHORT[l][language]}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {loading && !activeData ? (
          <div className="flex items-center justify-center clip-chamfer surface-card border border-line/60 gap-2 bg-panel p-8 text-xs text-muted">
            <Loader className="size-4 animate-spin text-gold" aria-hidden="true" />
            <span>{t("กำลังโหลดข้อมูล {0}…", league)}</span>
          </div>
        ) : error ? (
          <div role="alert" className="clip-chamfer-sm bg-red/10 p-4 text-xs text-red">
            {t("โหลดข้อมูลเมต้าไม่สำเร็จ ลองอีกครั้ง")}
          </div>
        ) : activeData && (
          <>
            {(activeTab === "flex" || (activeTab === "heroes" && lane !== "ALL")) &&
              activeData.lane_sample_games !== undefined &&
              activeData.lane_sample_games < activeData.total_games && (
                <p className="clip-chamfer-sm bg-panel-2 px-3 py-2 font-mono text-[11px] tabular-nums text-muted">
                  {t("ข้อมูลเลนจาก {0}/{1} เกม (เฉพาะเกมที่รู้เลน)", activeData.lane_sample_games, activeData.total_games)}
                </p>
              )}
            {activeTab === "heroes" && (
              <div className="clip-chamfer surface-card border border-line/60 min-w-0 overflow-x-auto bg-panel">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead className="border-b border-line bg-panel-2 font-display text-[11px] uppercase tracking-wider text-muted">
                    <tr>
                      <th className="px-3 py-2 font-semibold">{t("ฮีโร่")}</th>
                      <th className="px-3 py-2 text-right font-semibold">
                        <button type="button" onClick={() => setSortBy("presence")} className={sortBy === "presence" ? "clip-chamfer-sm font-display text-gold" : "clip-chamfer-sm font-display hover:text-ink"}>
                          {t("Presence")}
                        </button>
                      </th>
                      <th className="px-3 py-2 text-right font-semibold">
                        <button type="button" onClick={() => setSortBy("pick")} className={sortBy === "pick" ? "clip-chamfer-sm font-display text-gold" : "clip-chamfer-sm font-display hover:text-ink"}>
                          Pick
                        </button>
                      </th>
                      <th className="px-3 py-2 text-right font-semibold">
                        <button type="button" onClick={() => setSortBy("ban")} className={sortBy === "ban" ? "clip-chamfer-sm font-display text-gold" : "clip-chamfer-sm font-display hover:text-ink"}>
                          Ban
                        </button>
                      </th>
                      <th className="px-3 py-2 text-right font-semibold">
                        <button type="button" onClick={() => setSortBy("win")} className={sortBy === "win" ? "clip-chamfer-sm font-display text-gold" : "clip-chamfer-sm font-display hover:text-ink"}>
                          WR
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60">
                    {heroRows.map((row) => {
                      const path = `/counter/${heroSlug(row.hero)}`;
                      return (
                        <tr key={row.hero} className="hover:bg-panel-2/70">
                          <td className="px-3 py-2">
                            <a
                              href={path}
                              onClick={(e) => catalogReady && handleSpaLinkClick(e, path)}
                              className="flex min-w-0 items-center gap-2 hover:text-gold"
                            >
                              <div className="clip-chamfer-sm size-8 shrink-0 overflow-hidden bg-bg">
                                <HeroPortrait name={row.hero} hero={heroMap.get(row.hero)} />
                              </div>
                              <div className="min-w-0">
                                <p className="truncate font-brand text-xs font-bold text-ink">{displayName(row.hero)}</p>
                                {row.flex_lanes.length >= 2 && (
                                  <p className="font-display text-[10px] text-gold">Flex: {row.flex_lanes.join(" / ")}</p>
                                )}
                              </div>
                            </a>
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold tabular-nums text-gold">{row.presence_pct.toFixed(1)}%</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-ink">{row.pick_rate_pct.toFixed(1)}% <span className="text-dim">({row.picks})</span></td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-muted">{row.ban_rate_pct.toFixed(1)}%</td>
                          <td className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${wrToneClass(row.win_rate_pct)}`}>
                            {row.win_rate_pct !== null ? `${row.win_rate_pct.toFixed(1)}%` : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {activeTab === "duos" && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {duoRows.map((duo) => (
                  <div key={`${duo.hero_a}-${duo.hero_b}`} className="flex min-w-0 flex-col clip-chamfer surface-card border border-line/60 gap-2 bg-panel p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="clip-chamfer-sm size-8 shrink-0 overflow-hidden bg-bg">
                          <HeroPortrait name={duo.hero_a} hero={heroMap.get(duo.hero_a)} />
                        </div>
                        <span className="font-mono tabular-nums text-xs text-dim">+</span>
                        <div className="clip-chamfer-sm size-8 shrink-0 overflow-hidden bg-bg">
                          <HeroPortrait name={duo.hero_b} hero={heroMap.get(duo.hero_b)} />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-brand text-xs font-bold text-ink">
                            {displayName(duo.hero_a)} + {displayName(duo.hero_b)}
                          </p>
                          {duo.lane_pair && <p className="truncate text-[10px] text-dim">{duo.lane_pair}</p>}
                        </div>
                      </div>
                      <span className={`shrink-0 font-mono text-xs font-bold tabular-nums ${wrToneClass(duo.win_rate_pct)}`}>
                        {duo.win_rate_pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                      <span className="font-mono tabular-nums">{duo.wins}W / {duo.games}g</span>
                      {duo.lift_pct > 0 && <span className="font-mono tabular-nums text-good">+{duo.lift_pct.toFixed(1)}%</span>}
                    </div>
                    {duo.mechanism && <p className="break-words text-[11px] text-dim">{duo.mechanism}</p>}
                  </div>
                ))}
              </div>
            )}

            {activeTab === "counters" && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {counterRows.map((c) => (
                  <div key={`${c.counter_hero}-${c.target_hero}`} className="flex min-w-0 flex-col clip-chamfer surface-card border border-line/60 gap-2 bg-panel p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="clip-chamfer-sm size-8 shrink-0 overflow-hidden bg-bg">
                          <HeroPortrait name={c.counter_hero} hero={heroMap.get(c.counter_hero)} />
                        </div>
                        <span className="font-mono tabular-nums text-xs text-good">&gt;</span>
                        <div className="clip-chamfer-sm size-8 shrink-0 overflow-hidden bg-bg">
                          <HeroPortrait name={c.target_hero} hero={heroMap.get(c.target_hero)} />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-brand text-xs font-bold text-ink">
                            {displayName(c.counter_hero)} <span className="text-dim">vs</span> {displayName(c.target_hero)}
                          </p>
                          <p className="font-mono text-[10px] tabular-nums text-dim">{c.wins}W / {c.games}g</p>
                        </div>
                      </div>
                      <span className={`shrink-0 font-mono text-xs font-bold tabular-nums ${wrToneClass(c.win_rate_pct)}`}>
                        {c.win_rate_pct.toFixed(1)}%
                      </span>
                    </div>
                    {c.mechanism && <p className="break-words text-[11px] text-dim">{c.mechanism}</p>}
                  </div>
                ))}
              </div>
            )}

            {activeTab === "flex" && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {flexRows.map((row) => (
                  <div key={row.hero} className="flex min-w-0 items-center justify-between clip-chamfer surface-card border border-line/60 gap-2 bg-panel p-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="clip-chamfer-sm size-9 shrink-0 overflow-hidden bg-bg">
                        <HeroPortrait name={row.hero} hero={heroMap.get(row.hero)} />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate font-brand text-xs font-bold text-ink">{displayName(row.hero)}</p>
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {row.flex_lanes.map((fl) => (
                            <span key={fl} className="clip-chamfer-sm border border-transparent bg-gold/15 px-1.5 py-0.5 font-display text-[10px] font-semibold text-gold">
                              {fl} ({row.lanes[fl] ?? 0})
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-xs tabular-nums text-muted">{row.picks}g</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
