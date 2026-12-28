import { ChevronDown, ChevronUp, Users } from "@keyline-icons/react/sharp";
import { useState } from "react";
import { useLanguage } from "../../i18n/language";
import type { Hero } from "../../types/draft";
import { LANE_SHORT } from "../../utils/draft";
import { displayName } from "../../utils/heroNames";
import { heroSlug } from "../../utils/heroPages";
import { handleSpaLinkClick } from "../../utils/navigation";
import type { AggregatedProPlayer } from "../../utils/proPools";
import { HeroPortrait } from "../HeroPortrait";
import { LaneIcon } from "../LaneIcon";
import { wrToneClass } from "../ProTierTable";

interface ProPlayerCardProps {
  entry: AggregatedProPlayer;
  heroMap: Map<string, Hero>;
  onSelectTeam?: (teamCode: string) => void;
}

const DEFAULT_VISIBLE_HEROES = 6;

export function ProPlayerCard({ entry, heroMap, onSelectTeam }: ProPlayerCardProps) {
  const { language, t } = useLanguage();
  const [expanded, setExpanded] = useState(false);

  const visibleHeroes = expanded ? entry.heroes : entry.heroes.slice(0, DEFAULT_VISIBLE_HEROES);
  const hiddenCount = Math.max(0, entry.heroes.length - DEFAULT_VISIBLE_HEROES);
  const hasShared = entry.sharedGames > 0;
  const hasInferred = entry.inferredGames > 0;

  return (
    <article
      data-pro-player={entry.player.id}
      className="flex min-w-0 flex-col gap-2.5 clip-chamfer surface-card border border-line/60 bg-panel p-3"
    >
      {/* Header */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center clip-chamfer-sm border border-line bg-panel-2 text-gold">
            <LaneIcon lane={entry.player.primary_lane} className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="font-brand text-sm font-bold tracking-wide text-ink break-words">
                {entry.player.name}
              </h3>
              <span className="clip-chamfer-sm bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] font-bold text-muted">
                {entry.player.latest_league}
              </span>
              {entry.teams.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => onSelectTeam?.(code)}
                  className="clip-chamfer-sm border border-gold/30 bg-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-gold transition-colors hover:bg-gold/20"
                >
                  {code}
                </button>
              ))}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-muted">
              <span>{entry.lanes.map((l) => LANE_SHORT[l]?.[language] ?? l).join(" / ")}</span>
              <span>·</span>
              <span>{t("{0} ตัว", entry.uniqueHeroes)}</span>
              {hasInferred && (
                <>
                  <span>·</span>
                  <span>
                    {t("{0} เกม", entry.inferredGames)}{" "}
                    <span className={`font-bold ${wrToneClass(entry.inferredWinRatePct)}`}>
                      {entry.inferredWinRatePct !== null ? `${entry.inferredWinRatePct.toFixed(1)}%` : "—"}
                    </span>
                  </span>
                </>
              )}
              {hasShared && (
                <>
                  <span>·</span>
                  <span className="text-amber-300">{t("แชร์เลน {0} เกม", entry.sharedGames)}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {entry.sharedWith.length > 0 && (
        <div className="flex items-center gap-1.5 clip-chamfer-sm border border-amber-400/25 bg-amber-400/8 px-2 py-1 text-[11px] text-amber-200">
          <Users className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {t("แชร์เลนกับ {0}", entry.sharedWith.join(", "))}
          </span>
        </div>
      )}

      {/* Hero pool chips */}
      <div className="grid min-w-0 grid-cols-2 gap-1.5 sm:grid-cols-3">
        {visibleHeroes.map((h) => {
          const slug = heroSlug(h.hero);
          const known = heroMap.has(h.hero);
          const inner = (
            <>
              <div className="size-7 shrink-0 overflow-hidden clip-chamfer-sm bg-bg">
                <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-display text-xs font-semibold text-ink">
                  {displayName(h.hero)}
                </div>
                <div className="flex items-center gap-1.5 font-mono text-[10px] tabular-nums text-muted">
                  <span>{t("{0} เกม", h.games)}</span>
                  {h.winRatePct !== null ? (
                    <span className={`font-bold ${wrToneClass(h.winRatePct)}`}>{h.winRatePct.toFixed(0)}%</span>
                  ) : (
                    <span className="text-amber-300/80">{t("แชร์")}</span>
                  )}
                </div>
              </div>
            </>
          );
          const cls = `flex min-w-0 items-center gap-2 clip-chamfer-sm border px-2 py-1.5 text-left transition-colors ${
            h.matchedQuery
              ? "border-gold/60 bg-gold/12 hover:bg-gold/18"
              : "border-line/60 bg-panel-2/80 hover:border-line-strong hover:bg-panel-2"
          }`;
          return known ? (
            <a
              key={h.hero}
              href={`/counter/${slug}`}
              onClick={(event) => handleSpaLinkClick(event, `/counter/${slug}`)}
              className={cls}
            >
              {inner}
            </a>
          ) : (
            <div key={h.hero} className={cls}>
              {inner}
            </div>
          );
        })}
      </div>

      {/* Expanded tournament stint breakdown */}
      {expanded && entry.stints.length > 0 && (
        <div className="space-y-1 border-t border-line/60 pt-2">
          <div className="font-display text-[11px] font-semibold text-muted">{t("สถิติแยกตามทัวร์นาเมนต์")}</div>
          <div className="flex flex-wrap gap-1.5">
            {entry.stints.map((stint) => (
              <span
                key={`${stint.tournamentId}-${stint.team}-${stint.lane}`}
                className="inline-flex items-center gap-1 clip-chamfer-sm border border-line/60 bg-bg/70 px-2 py-0.5 font-mono text-[10px] tabular-nums text-muted"
              >
                <span className="font-bold text-ink">{stint.tournamentName}</span>
                <span>{stint.team}</span>
                <span>{LANE_SHORT[stint.lane]?.[language] ?? stint.lane}</span>
                <span>{t("{0} เกม", stint.games)}</span>
                {stint.attribution === "shared_lane" && (
                  <span className="text-amber-300">({t("แชร์")})</span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      {(hiddenCount > 0 || entry.stints.length > 1) && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="mt-auto inline-flex min-h-7 items-center justify-center gap-1 clip-chamfer-sm border border-line/60 bg-panel-2/60 px-2 py-1 font-display text-[11px] font-semibold text-muted transition-colors hover:border-line-strong hover:text-ink"
        >
          {expanded ? (
            <>
              <ChevronUp className="size-3.5" aria-hidden="true" />
              {t("ย่อรายการ")}
            </>
          ) : (
            <>
              <ChevronDown className="size-3.5" aria-hidden="true" />
              {hiddenCount > 0 ? t("ดูทั้งหมด {0} ตัว", entry.heroes.length) : t("ดูแยกตามทัวร์นาเมนต์")}
            </>
          )}
        </button>
      )}
    </article>
  );
}
