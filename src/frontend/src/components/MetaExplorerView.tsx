import { SegmentedControl } from "./ui/SegmentedControl";
import { SearchField } from "./ui/SearchField";
import { Spinner } from "./ui/Spinner";
import { Tabs } from "./ui/Tabs";
import { Grid2x2, Layers, Shield, Swords, Table, TrendingUp, Trophy, Users } from "@keyline-icons/react/sharp";
import { type RefObject, type UIEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchMetaExplorer,
  getCachedMetaExplorer,
  type MetaExplorerResponse,
  type MetaLeagueCode,
} from "../api/metaExplorer";
import {
  fetchProPools,
  getCachedProPools,
  type ProPoolsResponse,
} from "../api/proPools";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import type { Hero, LaneKey } from "../types/draft";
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
import { trackTelemetryEvent } from "../utils/telemetry";
import { HeroPortrait } from "./HeroPortrait";
import { ProHeroPoolsPanel } from "./meta/ProHeroPoolsPanel";
import { LaneBar } from "./ui/LaneBar";
import { ProTierSection } from "./ProTierSection";
import { wrToneClass } from "./ProTierTable";

export type MetaTab = "tier" | "heroes" | "duos" | "counters" | "flex" | "players";

const LEAGUES: readonly MetaLeagueCode[] = ["ALL", "RPL", "GCS", "AOG", "INTL"];

interface MetaExplorerViewProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  initialTab?: MetaTab;
  canonicalPath?: "/tier" | "/meta" | "/pro-pools";
  heroesLoading?: boolean;
  heroesUnavailable?: boolean;
  authUser?: AuthUser | null;
  billingEnabled?: boolean;
  onOpenAuthModal?: () => void;
  scrollRef?: RefObject<HTMLElement | null>;
  onScrollCapture?: (event: UIEvent<HTMLElement>) => void;
}

export function MetaExplorerView({
  heroes,
  heroMap,
  initialTab = "tier",
  canonicalPath = "/meta",
  heroesLoading = false,
  heroesUnavailable = false,
  authUser = null,
  billingEnabled = false,
  onOpenAuthModal,
  scrollRef,
  onScrollCapture,
}: MetaExplorerViewProps) {
  const { language, t } = useLanguage();
  const [league, setLeague] = useState<MetaLeagueCode>("ALL");
  const [activeTab, setActiveTab] = useState<MetaTab>(initialTab);
  const pendingNavTabRef = useRef<MetaTab | null>(null);
  useEffect(() => {
    if (pendingNavTabRef.current !== null) {
      pendingNavTabRef.current = null;
      return;
    }
    setActiveTab(initialTab);
  }, [initialTab, canonicalPath]);
  const [proView, setProView] = useState<"grid" | "table">("grid");
  const [lane, setLane] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<MetaHeroSort>("presence");
  const [data, setData] = useState<MetaExplorerResponse | null>(() => getCachedMetaExplorer("ALL"));
  const [loading, setLoading] = useState(() => !getCachedMetaExplorer("ALL"));
  const [error, setError] = useState(false);
  const [proPoolsData, setProPoolsData] = useState<ProPoolsResponse | null>(() => getCachedProPools());
  const [proPoolsLoading, setProPoolsLoading] = useState(() => !getCachedProPools());
  const [proPoolsError, setProPoolsError] = useState(false);

  const effectiveCanonical = activeTab === "players" ? "/pro-pools" : canonicalPath === "/pro-pools" ? "/meta" : canonicalPath;
  usePageMeta(
    effectiveCanonical === "/pro-pools"
      ? language === "en"
        ? "2026 Pro Player & Team Hero Pools — RoV Pro League, AOG, GCS, APL & AIC | MiniDraft"
        : "Hero Pool นักแข่งโปร RoV 2026 — ค้นหาตามผู้เล่น ทีม 5 เลน และฮีโร่ | MiniDraft"
      : effectiveCanonical === "/tier"
        ? t("Tier List RoV จากเกมโปรลีก | MiniDraft")
        : language === "en"
          ? "Pro Meta Explorer — RoV Pick/Ban, Synergy & Counter Matrix | MiniDraft"
          : "Pro Meta Explorer — สถิติเมต้าโปรลีก คู่หู Synergy & Counter | MiniDraft",
    effectiveCanonical,
  );
  useDropPrerender(
    activeTab === "tier"
      ? !heroesLoading
      : activeTab === "players"
        ? Boolean(proPoolsData) || proPoolsError
        : Boolean(data) || error,
  );

  // Skip fetching /meta/explorer when viewing Pro Tier or Pro Players so each tab loads only its own dataset.
  useEffect(() => {
    if (activeTab === "players" || activeTab === "tier") return;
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
  }, [league, activeTab]);

  useEffect(() => {
    if (activeTab !== "players") return;
    const cached = getCachedProPools();
    if (cached) {
      setProPoolsData(cached);
      setProPoolsLoading(false);
      setProPoolsError(false);
      return;
    }
    const ctrl = new AbortController();
    setProPoolsLoading(true);
    setProPoolsError(false);
    fetchProPools(ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) {
          setProPoolsData(res);
          setProPoolsLoading(false);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setProPoolsError(true);
          setProPoolsLoading(false);
        }
      });
    return () => ctrl.abort();
  }, [activeTab]);

  const handleSelectMetaTab = (next: MetaTab) => {
    setActiveTab(next);
    if (next === "players") {
      trackTelemetryEvent("feat_meta_explorer");
      if (canonicalPath !== "/pro-pools") {
        pendingNavTabRef.current = next;
        navigateTo("/pro-pools");
      }
      return;
    }
    if (canonicalPath === "/pro-pools") {
      pendingNavTabRef.current = next;
      navigateTo(next === "tier" ? "/tier" : "/meta");
    }
  };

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
    <main
      ref={scrollRef}
      onScrollCapture={onScrollCapture}
      aria-labelledby="tier-list-title"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-bg px-3 pb-20 sm:px-6 lg:pb-24"
    >
      <div className="mx-auto max-w-[1440px] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted">
            {t("วิเคราะห์อัตราเลือก/แบน คู่หู Synergy ตัวเคาน์เตอร์ และตัว Flex จากการแข่งขันจริง")}
          </p>
          {activeTab === "players" && proPoolsData ? (
            <span className="clip-chamfer-sm border border-transparent bg-panel-2 px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums text-gold">
              {t("{0} เกม · ปี {1}", proPoolsData.total_games, proPoolsData.season)}
            </span>
          ) : activeTab !== "players" && activeData ? (
            <span className="clip-chamfer-sm border border-transparent bg-panel-2 px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums text-gold">
              {t("{0} เกม · {1}–{2}", activeData.total_games, activeData.years[0], activeData.years[1])}
            </span>
          ) : null}
        </div>

        {/* Controls: Sub-tabs + Search on fixed Row 1 (zero click shift), filters on Row 2 */}
        <section className="clip-chamfer surface-card border border-line/60 space-y-2.5 bg-panel p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              options={([
                { id: "tier", label: "Pro Tier", icon: Trophy },
                { id: "heroes", label: "ภาพรวมฮีโร่", icon: TrendingUp },
                { id: "duos", label: "คู่หู Synergy", icon: Users },
                { id: "counters", label: "เคาน์เตอร์", icon: Swords },
                { id: "flex", label: "ตัว Flex", icon: Layers },
                { id: "players", label: "ผู้เล่นโปร", icon: Shield },
              ] as const).map(({ id, label, icon: Icon }) => ({
                value: id,
                label: t(label),
                icon: <Icon className="size-3.5 shrink-0" aria-hidden="true" />,
              }))}
              value={activeTab}
              onChange={handleSelectMetaTab}
              ariaLabel={t("มุมมองเมต้า")}
              wrap
              className="max-w-full"
            />
            <SearchField
              size="sm"
              value={query}
              onChange={setQuery}
              placeholder={activeTab === "players" ? t("ค้นหานักแข่ง ทีม หรือฮีโร่…") : t("ค้นหาฮีโร่…")}
              ariaLabel={activeTab === "players" ? t("ค้นหานักแข่ง ทีม หรือฮีโร่") : t("ค้นหาฮีโร่")}
              className="basis-full sm:flex-1 sm:max-w-xs"
              inputClassName="font-display"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {activeTab === "tier" ? (
              <Tabs
                items={[
                  { key: "grid", label: <><Grid2x2 className="size-3.5" aria-hidden="true" />{t("การ์ด")}</> },
                  { key: "table", label: <><Table className="size-3.5" aria-hidden="true" />{t("ตาราง")}</> },
                ]}
                value={proView}
                onChange={setProView}
                label={t("รูปแบบการแสดงผล")}
                size="sm"
                className="shrink-0"
              />
            ) : (
              <SegmentedControl
                options={LEAGUES.map((code) => ({ value: code, label: code === "ALL" ? t("ทุกลีก") : code }))}
                value={league}
                onChange={setLeague}
                ariaLabel={t("เลือกลีก")}
                wrap
                className="max-w-full"
              />
            )}

            {(activeTab === "tier" || activeTab === "heroes" || activeTab === "flex" || activeTab === "players") && (
              <LaneBar value={lane} onChange={setLane} includeAll allValue="ALL" allLabel={t("ทุกเลน")} size="sm" ariaLabel={t("เลน")} />
            )}
          </div>
        </section>

        {activeTab === "tier" ? (
          <ProTierSection
            heroes={heroes}
            lane={lane === "ALL" ? null : (lane as LaneKey)}
            query={query}
            view={proView}
            isLoading={heroesLoading}
            unavailable={heroesUnavailable}
          />
        ) : activeTab === "players" ? (
          <ProHeroPoolsPanel
            data={proPoolsData}
            loading={proPoolsLoading}
            error={proPoolsError}
            heroes={heroes}
            heroMap={heroMap}
            league={league}
            lane={lane}
            query={query}
            authUser={authUser}
            billingEnabled={billingEnabled}
            onOpenAuthModal={onOpenAuthModal}
          />
        ) : loading && !activeData ? (
          <div className="flex items-center justify-center clip-chamfer surface-card border border-line/60 gap-2 bg-panel p-8 text-xs text-muted">
            <Spinner size="md" className="text-gold" />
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
