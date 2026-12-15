import { ArrowDown, ArrowUp } from "lucide-react";
import { useMemo, useState } from "react";
import type { TierHeroStat } from "../api/tierStats";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { heroLanes, LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { HeroLink } from "./HeroCounterPage";
import { HeroPortrait } from "./HeroPortrait";

const TIER_ORDER: Record<Hero["tier"], number> = { "S+": 0, S: 1, A: 2, B: 3, C: 4 };
const TIER_BADGE: Record<Hero["tier"], string> = {
  "S+": "bg-gold/20 text-gold border-gold/40",
  S: "bg-amber-500/20 text-amber-300 border-amber-400/35",
  A: "bg-sky-500/20 text-sky-300 border-sky-400/35",
  B: "bg-emerald-500/20 text-emerald-300 border-emerald-400/35",
  C: "bg-panel-2 text-dim border-line",
};

type SortKey = "tier" | "presence" | "win" | "pick" | "ban" | "picks";

interface ProTierTableProps {
  heroes: Hero[];
  lane: LaneKey | null;
  stats: Record<string, TierHeroStat> | null;
}

export function wrToneClass(winPct: number | null | undefined): string {
  if (winPct == null) return "text-dim";
  if (winPct >= 52) return "text-good";
  if (winPct <= 47) return "text-red";
  return "text-ink";
}

export function ProTierTable({ heroes, lane, stats }: ProTierTableProps) {
  const { language, t } = useLanguage();
  const [sortKey, setSortKey] = useState<SortKey>("tier");
  const [sortAsc, setSortAsc] = useState(true);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(key === "tier");
    }
  };

  const rows = useMemo(() => {
    const dir = sortAsc ? 1 : -1;
    return heroes
      .map((hero) => {
        const effectiveTier = (lane && hero.lane_tiers?.[lane]) ?? hero.tier;
        const stat = stats?.[hero.name] ?? null;
        return { hero, effectiveTier, stat };
      })
      .sort((a, b) => {
        if (sortKey === "tier") {
          const td = (TIER_ORDER[a.effectiveTier] - TIER_ORDER[b.effectiveTier]) * dir;
          if (td !== 0) return td;
          const pd = (b.stat?.presence_pct ?? -1) - (a.stat?.presence_pct ?? -1);
          if (pd !== 0) return pd;
          return a.hero.name.localeCompare(b.hero.name);
        }
        const val = (item: typeof a): number => {
          if (!item.stat) return -1;
          if (sortKey === "presence") return item.stat.presence_pct;
          if (sortKey === "win") return item.stat.win_pct ?? -1;
          if (sortKey === "pick") return item.stat.pick_pct;
          if (sortKey === "ban") return item.stat.ban_pct;
          return item.stat.picks;
        };
        const av = val(a);
        const bv = val(b);
        if (av !== bv) return (av - bv) * dir;
        return a.hero.name.localeCompare(b.hero.name);
      });
  }, [heroes, lane, sortAsc, sortKey, stats]);

  const sortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortAsc ? <ArrowUp className="inline size-3" aria-hidden="true" /> : <ArrowDown className="inline size-3" aria-hidden="true" />;
  };

  const thButton = (key: SortKey, label: string, align: "left" | "center" | "right" = "right") => (
    <button
      type="button"
      onClick={() => toggleSort(key)}
      className={`inline-flex min-h-8 items-center gap-1 whitespace-nowrap font-display text-[11px] font-bold tracking-wide transition-colors ${
        align === "center" ? "justify-center" : align === "right" ? "ml-auto justify-end" : "justify-start"
      } ${sortKey === key ? "text-gold" : "text-muted hover:text-ink"}`}
    >
      <span>{label}</span>
      {sortIcon(key)}
    </button>
  );

  return (
    <div className="min-w-0 overflow-x-auto border border-line bg-panel">
      <table className="w-full min-w-[540px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-line bg-panel-2/80 text-muted">
            <th className="w-10 px-2.5 py-1.5 text-center font-mono text-[11px]">#</th>
            <th className="px-2.5 py-1.5 font-display text-[11px] font-bold">{t("ฮีโร่")}</th>
            <th className="px-2.5 py-1.5 text-center">{thButton("tier", "Tier", "center")}</th>
            <th className="px-2.5 py-1.5 text-right">{thButton("presence", "P+B%")}</th>
            <th className="px-2.5 py-1.5 text-right">{thButton("win", "Win Rate")}</th>
            <th className="px-2.5 py-1.5 text-right">{thButton("pick", "Pick%")}</th>
            <th className="px-2.5 py-1.5 text-right">{thButton("ban", "Ban%")}</th>
            <th className="px-2.5 py-1.5 text-right">{thButton("picks", t("เกม"))}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/70">
          {rows.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-4 py-8 text-center text-xs text-muted">
                {t("ไม่พบฮีโร่ที่ค้นหา")}
              </td>
            </tr>
          ) : (
            rows.map(({ hero, effectiveTier, stat }, index) => {
              const lanes = heroLanes(hero.lane);
              const mainLane = LANE_SHORT[hero.main_pro_lane ?? lanes[0]] ?? LANE_SHORT[lanes[0]];
              return (
                <tr key={hero.name} className="transition-colors hover:bg-panel-2/60">
                  <td className="px-2.5 py-2 text-center font-mono text-[11px] text-dim tabular-nums">{index + 1}</td>
                  <td className="px-2.5 py-1.5">
                    <HeroLink
                      hero={hero.name}
                      className="group inline-flex min-h-8 items-center gap-2 focus-visible:outline-2 focus-visible:outline-gold"
                    >
                      <span className="size-8 shrink-0 overflow-hidden border border-line clip-chamfer-sm group-hover:border-gold/60">
                        <HeroPortrait name={hero.name} hero={hero} alt="" />
                      </span>
                      <span className="min-w-0">
                        <span className="block font-display text-xs font-bold text-ink group-hover:text-gold">
                          {displayName(hero.name)}
                        </span>
                        <span className="block font-mono text-[10px] text-dim">
                          {language === "en" ? mainLane?.en : t(mainLane?.th ?? "")} · {hero.role}
                        </span>
                      </span>
                    </HeroLink>
                  </td>
                  <td className="px-2.5 py-2 text-center">
                    <span
                      className={`inline-flex min-w-8 items-center justify-center border px-1.5 py-0.5 font-display text-xs font-bold ${TIER_BADGE[effectiveTier]}`}
                    >
                      {effectiveTier}
                    </span>
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono font-bold text-ink tabular-nums">
                    {stat ? `${stat.presence_pct.toFixed(1)}%` : "—"}
                  </td>
                  <td className={`px-2.5 py-2 text-right font-mono font-bold tabular-nums ${wrToneClass(stat?.win_pct)}`}>
                    {stat?.win_pct != null ? `${stat.win_pct.toFixed(1)}%` : "—"}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-muted tabular-nums">
                    {stat ? `${stat.pick_pct.toFixed(1)}%` : "—"}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-muted tabular-nums">
                    {stat ? `${stat.ban_pct.toFixed(1)}%` : "—"}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-dim tabular-nums">
                    {stat ? stat.picks : "—"}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
