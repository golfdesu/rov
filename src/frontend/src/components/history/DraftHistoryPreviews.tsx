import { ChevronDown, Share2 } from "lucide-react";
import { useState } from "react";
import { useLanguage } from "../../i18n/language";
import type { Hero, RecordedDraftGame } from "../../types/draft";
import { displayName } from "../../utils/heroNames";
import { HeroPortrait } from "../HeroPortrait";
import { StableButtonLabel } from "../StableButtonLabel";

export function ShareSeriesButton({ onClick }: { onClick: () => void }) {
  const { t } = useLanguage();
  const label = t("แชร์แมตช์");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="inline-flex h-8 w-8 items-center justify-center gap-1 border border-transparent bg-line text-xs font-semibold text-muted hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold lg:w-auto lg:px-2"
    >
      <Share2 className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="hidden lg:inline"><StableButtonLabel message="แชร์" /></span>
    </button>
  );
}

export function DraftHeroPreview({ game, heroMap }: { game: RecordedDraftGame; heroMap: Map<string, Hero> }) {
  const { t } = useLanguage();
  const sides = [
    { side: "BLUE", name: game.blueTeamName, picks: game.bluePicks, bans: game.blueBans },
    { side: "RED", name: game.redTeamName, picks: game.redPicks, bans: game.redBans },
  ];

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {sides.map(({ side, name, picks, bans }) => {
        const isBlue = side === "BLUE";
        return (
          <div key={side} className={`flex min-w-0 flex-col gap-1.5 border-l-2 bg-bg/50 p-2 lg:p-2.5 ${isBlue ? "border-blue" : "border-red"}`}>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
              <span className={`min-w-0 font-display text-[11px] font-bold break-words lg:text-[13px] ${isBlue ? "text-blue" : "text-red"}`}>
                {side} · {name}
              </span>
              <span className="font-mono text-[10px] text-dim lg:text-xs">
                PICKS ({picks.length}/5) · BANS ({bans.length}/4)
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-2.5">
              {picks.map((hero, index) => (
                <div
                  key={`${index}-${hero}`}
                  title={`Pick ${index + 1}: ${displayName(hero)}`}
                  className={`h-9 w-9 shrink-0 overflow-hidden border bg-panel sm:h-11 sm:w-11 lg:h-12 lg:w-12 ${isBlue ? "border-blue/50" : "border-red/50"}`}
                >
                  <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                </div>
              ))}
              {picks.length === 0 && <span className="text-[11px] text-dim lg:text-xs">{t("ไม่มีตัวที่เลือก")}</span>}
            </div>
            {bans.length > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
                <span className="mr-0.5 font-mono text-[9px] font-bold text-red sm:text-[10px] lg:text-[11px]">BANS:</span>
                {bans.map((hero, index) => (
                  <div
                    key={`${index}-${hero}`}
                    title={`Ban ${index + 1}: ${displayName(hero)}`}
                    className="relative h-7 w-7 overflow-hidden border border-red/40 sm:h-8 sm:w-8 lg:h-9 lg:w-9"
                  >
                    <HeroPortrait name={hero} hero={heroMap.get(hero)} className="grayscale opacity-65" />
                    <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,transparent_45%,var(--color-red)_47%,var(--color-red)_53%,transparent_55%)] opacity-80" />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function TeamGlobalBanPreview({ game, heroMap }: { game: RecordedDraftGame; heroMap: Map<string, Hero> }) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const lists = game.globalBans;
  const teamAIsBlue = game.blueSideTeam === "A";
  const groups = lists ? [
    { label: t("{0} เคยใช้", game.blueTeamName), heroes: teamAIsBlue ? lists.teamAUsed : lists.teamBUsed, color: "text-blue" },
    { label: t("{0} เคยใช้", game.redTeamName), heroes: teamAIsBlue ? lists.teamBUsed : lists.teamAUsed, color: "text-red" },
    { label: t("แบนร่วมทั้งแมตช์"), heroes: lists.universalBans, color: "text-gold" },
  ] : [];

  return (
    <details className="group mt-2 border border-transparent bg-line/50" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 px-2 font-display text-xs font-semibold text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-gold [&::-webkit-details-marker]:hidden">
        <ChevronDown className="size-3.5 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        Global Ban
      </summary>
      {expanded && (
        <div className="border-t border-line p-2">
          {!lists ? (
            <p className="text-xs text-muted">{t("เกมนี้ไม่ได้เก็บข้อมูล Global Ban ไว้")}</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-3">
              {groups.map(({ label, heroes, color }) => (
                <div key={color} className="min-w-0 space-y-1.5">
                  <p className={`font-display text-xs font-semibold break-words ${color}`}>{label}</p>
                  {heroes.length === 0 ? (
                    <p className="text-xs text-muted">{t("ไม่มีฮีโร่")}</p>
                  ) : (
                    <ul className="flex flex-wrap gap-1">
                      {heroes.map((name) => (
                        <li key={name} className="flex max-w-full items-center gap-1 border border-line bg-panel pr-1.5 text-[11px] font-semibold text-ink">
                          <div className="size-6 shrink-0 overflow-hidden">
                            <HeroPortrait name={name} hero={heroMap.get(name)} />
                          </div>
                          <span className="min-w-0 truncate">{displayName(name)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </details>
  );
}
