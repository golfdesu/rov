import { StableButtonLabel } from "./StableButtonLabel";
import { useLanguage } from "../i18n/language";
import { ChevronRight, Layers, Plus, X } from "lucide-react";
import type { Hero, LaneKey } from "../types/draft";
import { LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";

interface TeamGlobalBanSummaryProps {
  isBlue: boolean;
  accent: string;
  isReplaceLocked: boolean;
  teamName: string;
  usedHeroes: string[];
  usedHeroOriginGames: Record<string, number>;
  rawUsedCount: number;
  gameNumber: number;
  poolLaneStats: { lane: LaneKey; remaining: number; total: number }[];
  heroMap: Map<string, Hero>;
  onOpenGlobalBanForTeam?: () => void;
  onRemoveUsedHero?: (heroName: string) => void;
}

/** On-board Global Ban and Hero Pool summary under a team's pick slots. */
export function TeamGlobalBanSummary({
  isBlue,
  accent,
  isReplaceLocked,
  teamName,
  usedHeroes,
  usedHeroOriginGames,
  rawUsedCount,
  gameNumber,
  poolLaneStats,
  heroMap,
  onOpenGlobalBanForTeam,
  onRemoveUsedHero,
}: TeamGlobalBanSummaryProps) {
  const { t } = useLanguage();
  const showGlobalBanSection = Boolean(onOpenGlobalBanForTeam || gameNumber > 1 || usedHeroes.length > 0);
  return (
    <div
      className={`flex min-h-0 max-h-[132px] shrink flex-col overflow-hidden border bg-panel/90 p-1.5 sm:p-2 xl:max-h-[168px] ${
        isBlue ? "border-blue/35" : "border-red/35"
      }`}
    >
      {showGlobalBanSection && (
        <>
          {onOpenGlobalBanForTeam ? (
            <button
              type="button"
              disabled={isReplaceLocked}
              onClick={onOpenGlobalBanForTeam}
              title={t("Global Ban ของ {0} ({1} ตัว)", teamName, usedHeroes.length)}
              className={`flex min-h-8 w-full min-w-0 items-center justify-between gap-1.5 px-1.5 py-1 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45 md:hidden ${
                isBlue ? "hover:bg-blue/10" : "hover:bg-red/10"
              }`}
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <Layers className={`h-3.5 w-3.5 shrink-0 ${accent}`} />
                <span className="min-w-0 flex-1 truncate font-display text-[10px] font-bold tracking-wide text-ink">
                  GLOBAL BAN
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <span
                  className={`px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                    gameNumber === 7
                      ? "bg-gold/20 text-gold"
                      : usedHeroes.length > 0
                        ? isBlue
                          ? "bg-blue/20 text-blue"
                          : "bg-red/20 text-red"
                        : "bg-panel-2 text-dim"
                  }`}
                >
                  {gameNumber === 7 ? "ULT" : usedHeroes.length}
                </span>
                {usedHeroes.length > 0 || gameNumber === 7 ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-dim" />
                ) : (
                  <Plus className={`h-3.5 w-3.5 shrink-0 ${accent}`} />
                )}
              </span>
            </button>
          ) : (
            <div className="flex min-h-7 w-full min-w-0 items-center justify-between gap-1.5 px-1 py-0.5 md:hidden">
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <Layers className={`h-3.5 w-3.5 shrink-0 ${accent}`} />
                <span className="min-w-0 flex-1 truncate font-display text-[10px] font-bold tracking-wide text-ink">
                  GLOBAL BAN
                </span>
              </span>
              <span
                className={`shrink-0 px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  gameNumber === 7
                    ? "bg-gold/20 text-gold"
                    : usedHeroes.length > 0
                      ? isBlue
                        ? "bg-blue/20 text-blue"
                        : "bg-red/20 text-red"
                      : "bg-panel-2 text-dim"
                }`}
              >
                {gameNumber === 7 ? "ULT" : usedHeroes.length}
              </span>
            </div>
          )}

          <div className="hidden min-h-0 flex-1 flex-col md:flex">
            <div className="mb-1.5 flex min-w-0 items-center justify-between gap-1.5">
              <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-1.5">
                <Layers className={`h-3.5 w-3.5 shrink-0 ${accent}`} />
                <span className="min-w-0 flex-1 truncate font-display text-[10px] font-bold tracking-wide text-ink sm:text-[11px]">
                  <span className="block truncate xl:hidden">GLOBAL BAN</span>
                  <span className="hidden w-full truncate xl:block">GLOBAL BAN · {teamName}</span>
                </span>
                <span
                  className={`shrink-0 px-1 py-0.5 font-mono text-[9px] font-bold sm:px-1.5 sm:text-[10px] ${
                    usedHeroes.length > 0
                      ? isBlue
                        ? "bg-blue/20 text-blue"
                        : "bg-red/20 text-red"
                      : "bg-panel-2 text-dim"
                  }`}
                >
                  {usedHeroes.length}
                </span>
              </div>

              {onOpenGlobalBanForTeam && (usedHeroes.length > 0 || gameNumber === 7) && (
                <button
                  type="button"
                  disabled={isReplaceLocked}
                  onClick={onOpenGlobalBanForTeam}
                  title={t("Global Ban ของ {0} ({1} ตัว)", teamName, usedHeroes.length)}
                  className={`flex min-h-6.5 shrink-0 items-center gap-1 border px-1.5 py-0.5 font-display text-[10px] font-bold tracking-wide transition-colors disabled:cursor-not-allowed disabled:opacity-45 sm:px-2 ${
                    isBlue
                      ? "border-blue/50 bg-blue/10 text-blue hover:bg-blue hover:text-bg"
                      : "border-red/50 bg-red/10 text-red hover:bg-red hover:text-bg"
                  }`}
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span className="hidden xl:inline"><StableButtonLabel message="เลือกตัวที่เคยใช้" /></span>
                  <span className="xl:hidden"><StableButtonLabel message="เลือก" /></span>
                </button>
              )}
            </div>

            {gameNumber === 7 ? (
              <div className="truncate border border-gold/40 bg-gold/10 px-1.5 py-1 text-center font-display text-[10px] font-semibold text-gold sm:text-[11px]">
                <span>{t("G7 · ใช้ฮีโร่ได้ทุกตัว")} ({rawUsedCount})</span>
              </div>
            ) : usedHeroes.length === 0 ? (
              onOpenGlobalBanForTeam ? (
                <button
                  type="button"
                  disabled={isReplaceLocked}
                  onClick={onOpenGlobalBanForTeam}
                  title={t("Global Ban ของ {0} ({1} ตัว)", teamName, usedHeroes.length)}
                  className={`flex min-h-8 w-full min-w-0 items-center justify-center gap-1.5 border border-dashed px-2 py-1.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    isBlue
                      ? "border-blue/35 text-blue/90 hover:border-blue hover:bg-blue/10"
                      : "border-red/35 text-red/90 hover:border-red hover:bg-red/10"
                  }`}
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate"><StableButtonLabel message="เพิ่มฮีโร่ที่ใช้แล้ว" /></span>
                </button>
              ) : (
                <div className="flex w-full min-w-0 items-center justify-center border border-dashed border-line px-1.5 py-1.5 text-[10px] text-dim sm:text-[11px]">
                  <span className="truncate">{t("ไม่มีตัวที่เลือก")}</span>
                </div>
              )
            ) : (
              <div className="flex min-h-0 flex-1 flex-wrap content-start gap-1 overflow-y-auto pr-0.5">
                {usedHeroes.map((name) => {
                  const hero = heroMap.get(name);
                  const originGame = usedHeroOriginGames[name];
                  if (!onRemoveUsedHero) {
                    return (
                      <div
                        key={name}
                        title={`${displayName(name)} (${teamName}${originGame ? ` · Game ${originGame}` : ""})`}
                        className="flex min-h-6.5 max-w-full items-center gap-1 border border-line-strong bg-bg py-0.5 pr-1.5 pl-0.5 text-[10px] text-muted sm:text-[11px]"
                      >
                        <div className="h-4.5 w-4.5 shrink-0 overflow-hidden sm:h-5 sm:w-5">
                          <HeroPortrait name={name} hero={hero} className="grayscale" />
                        </div>
                        <span className="max-w-[56px] truncate font-medium sm:max-w-[68px]">{displayName(name)}</span>
                        {originGame !== undefined && (
                          <span className="shrink-0 font-mono text-[9px] font-bold text-gold/80">G{originGame}</span>
                        )}
                      </div>
                    );
                  }
                  return (
                    <button
                      key={name}
                      type="button"
                      disabled={isReplaceLocked}
                      onClick={() => onRemoveUsedHero(name)}
                      title={t("{0} ({1} ใช้แล้ว{2} — คลิกเพื่อนำออก)", displayName(name), teamName, originGame ? t("ใน Game {0}", originGame) : "")}
                      className="group flex min-h-6.5 max-w-full items-center gap-1 border border-line-strong bg-bg py-0.5 pr-1.5 pl-0.5 text-[10px] text-muted transition-colors hover:border-red/60 hover:bg-red/10 hover:text-ink disabled:cursor-not-allowed disabled:opacity-45 sm:text-[11px]"
                    >
                      <div className="h-4.5 w-4.5 shrink-0 overflow-hidden sm:h-5 sm:w-5">
                        <HeroPortrait name={name} hero={hero} className="grayscale group-hover:grayscale-0" />
                      </div>
                      <span className="max-w-[56px] truncate font-medium sm:max-w-[68px]">{displayName(name)}</span>
                      {originGame !== undefined && (
                        <span className="shrink-0 font-mono text-[9px] font-bold text-gold/80">G{originGame}</span>
                      )}
                      <X className="h-2.5 w-2.5 shrink-0 text-dim group-hover:text-red" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {poolLaneStats.length > 0 && (
        <div
          title={t("Hero Pool คงเหลือของ {0}", teamName)}
          className={`flex flex-wrap items-center gap-1 ${showGlobalBanSection ? "mt-1.5 border-t border-gold/25 pt-1.5" : ""}`}
        >
          <span className="font-mono text-[9px] font-bold tracking-wider text-gold">POOL</span>
          {poolLaneStats.map(({ lane, remaining, total }) => (
            <span
              key={lane}
              className={`border px-1 py-0.5 font-mono text-[9.5px] leading-none ${
                remaining <= 1 ? "border-red/60 bg-red/10 text-red" : "border-line bg-bg text-ink"
              }`}
            >
              {LANE_SHORT[lane]?.en ?? lane} {remaining}/{total}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
