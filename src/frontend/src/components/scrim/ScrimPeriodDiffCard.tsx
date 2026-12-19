import { TrendingDown, TrendingUp } from "@keyline-icons/react/sharp";
import { useMemo, useState } from "react";
import { useLanguage } from "../../i18n/language";
import type { Hero, RecordedDraftGame, TournamentRef } from "../../types/draft";
import { displayName } from "../../utils/heroNames";
import {
  computePeriodDiff,
  splitGamesForPeriodDiff,
  type PeriodDiffMode,
  type PeriodDiffSummary,
} from "../../utils/scrimAdvancedStats";
import { HeroPortrait } from "../HeroPortrait";
import { fmtSigned } from "./scrimCardFormat";
import { CardExpandButton, CollapsibleCard } from "./ScrimCardShell";

export function PeriodDiffCard({
  scopedGames,
  activeGames,
  tournaments,
  focusTeam,
  opponentFilter,
  heroMap,
  precomputedDiff,
  controlledMode,
  onControlledModeChange,
}: {
  scopedGames: readonly RecordedDraftGame[];
  activeGames: readonly RecordedDraftGame[];
  tournaments: readonly TournamentRef[];
  focusTeam: string;
  opponentFilter: string;
  heroMap: Map<string, Hero>;
  precomputedDiff?: PeriodDiffSummary | null;
  controlledMode?: "split_half" | "last7_vs_prev";
  onControlledModeChange?: (mode: "split_half" | "last7_vs_prev") => void;
}) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<PeriodDiffMode>("split_half");
  const [risingExpanded, setRisingExpanded] = useState(false);
  const [fallingExpanded, setFallingExpanded] = useState(false);
  const [tournA, setTournA] = useState<string>("");
  const [tournB, setTournB] = useState<string>("");
  const isServerDriven = precomputedDiff !== undefined;
  const canCompareTournaments = !isServerDriven && tournaments.length >= 2;
  const activeMode: PeriodDiffMode = isServerDriven
    ? (controlledMode ?? "split_half")
    : mode === "tournaments" && !canCompareTournaments
      ? "split_half"
      : mode;

  const { periodAGames, periodBGames, labelA, labelB } = useMemo(
    () =>
      isServerDriven
        ? { periodAGames: [] as RecordedDraftGame[], periodBGames: [] as RecordedDraftGame[], labelA: "", labelB: "" }
        : splitGamesForPeriodDiff(scopedGames, activeGames, activeMode, tournA, tournB, tournaments),
    [isServerDriven, scopedGames, activeGames, activeMode, tournA, tournB, tournaments],
  );

  const localDiff = useMemo(
    () =>
      isServerDriven
        ? null
        : computePeriodDiff(periodAGames, periodBGames, focusTeam, opponentFilter, labelA, labelB),
    [isServerDriven, periodAGames, periodBGames, focusTeam, opponentFilter, labelA, labelB],
  );
  const diff = precomputedDiff ?? localDiff ?? {
    periodA: { label: "ช่วงแรก", games: 0, decided: 0, wins: 0, wrPct: null, blueWins: 0, blueDecided: 0, blueWrPct: null, redWins: 0, redDecided: 0, redWrPct: null },
    periodB: { label: "ช่วงหลัง", games: 0, decided: 0, wins: 0, wrPct: null, blueWins: 0, blueDecided: 0, blueWrPct: null, redWins: 0, redDecided: 0, redWrPct: null },
    wrShiftPct: null,
    risingHeroes: [],
    fallingHeroes: [],
  };

  const setSelectedMode = (next: "split_half" | "last7_vs_prev") => {
    if (onControlledModeChange) onControlledModeChange(next);
    else setMode(next);
  };

  const resolvedTournA = tournA || tournaments[tournaments.length - 1]?.id || "";
  const resolvedTournB = tournB || tournaments[0]?.id || "";

  return (
    <CollapsibleCard
      title={t("เทียบฟอร์มตามช่วงเวลา")}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={activeMode === "split_half"}
            onClick={() => setSelectedMode("split_half")}
            className="clip-chamfer-sm min-h-8 border border-transparent bg-bg px-2.5 font-display text-xs font-semibold text-muted aria-pressed:bg-gold/15 aria-pressed:text-gold"
          >
            {t("ครึ่งแรก vs ครึ่งหลัง")}
          </button>
          <button
            type="button"
            aria-pressed={activeMode === "last7_vs_prev"}
            onClick={() => setSelectedMode("last7_vs_prev")}
            className="clip-chamfer-sm min-h-8 border border-transparent bg-bg px-2.5 font-display text-xs font-semibold text-muted aria-pressed:bg-gold/15 aria-pressed:text-gold"
          >
            {t("7 วันล่าสุด vs ก่อนหน้า")}
          </button>
          {canCompareTournaments && (
            <button
              type="button"
              aria-pressed={activeMode === "tournaments"}
              onClick={() => setMode("tournaments")}
              className="clip-chamfer-sm min-h-8 border border-transparent bg-bg px-2.5 font-display text-xs font-semibold text-muted aria-pressed:bg-gold/15 aria-pressed:text-gold"
            >
              {t("เทียบ 2 ทัวร์นาเมนต์")}
            </button>
          )}
        </div>

        {activeMode === "tournaments" && canCompareTournaments && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label={t("ช่วง A")}
              value={resolvedTournA}
              onChange={(e) => setTournA(e.target.value)}
              className="clip-chamfer-sm min-h-8 border border-transparent bg-panel-2 px-2 font-display text-ink"
            >
              {tournaments.map((tr) => (
                <option key={`ta-${tr.id}`} value={tr.id}>
                  {tr.name}
                </option>
              ))}
            </select>
            <span className="font-mono tabular-nums text-dim">vs</span>
            <select
              aria-label={t("ช่วง B")}
              value={resolvedTournB}
              onChange={(e) => setTournB(e.target.value)}
              className="clip-chamfer-sm min-h-8 border border-transparent bg-panel-2 px-2 font-display text-ink"
            >
              {tournaments.map((tr) => (
                <option key={`tb-${tr.id}`} value={tr.id}>
                  {tr.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {diff.periodA.games === 0 || diff.periodB.games === 0 ? (
        <p className="text-xs text-dim">{t("ต้องมีเกมในทั้ง 2 ช่วงเวลาเพื่อเปรียบเทียบ")}</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="border-t-2 border-line pt-2.5">
              <p className="font-display text-[11px] text-dim">A · {t(diff.periodA.label)}</p>
              <p className="mt-1 font-mono text-lg font-extrabold tabular-nums text-ink">
                {diff.periodA.wrPct !== null ? `${diff.periodA.wrPct.toFixed(1)}%` : "—"}{" "}
                <span className="text-xs font-normal text-muted">({diff.periodA.games}g)</span>
              </p>
              <p className="font-mono tabular-nums text-[11px] text-dim">
                Blue {diff.periodA.blueWrPct !== null ? `${diff.periodA.blueWrPct.toFixed(0)}%` : "—"} · Red{" "}
                {diff.periodA.redWrPct !== null ? `${diff.periodA.redWrPct.toFixed(0)}%` : "—"}
              </p>
            </div>

            <div className="border-t-2 border-line pt-2.5">
              <p className="font-display text-[11px] text-gold">B · {t(diff.periodB.label)}</p>
              <p className="mt-1 font-mono text-lg font-extrabold tabular-nums text-ink">
                {diff.periodB.wrPct !== null ? `${diff.periodB.wrPct.toFixed(1)}%` : "—"}{" "}
                <span className="text-xs font-normal text-muted">({diff.periodB.games}g)</span>
              </p>
              <p className="font-mono tabular-nums text-[11px] text-dim">
                Blue {diff.periodB.blueWrPct !== null ? `${diff.periodB.blueWrPct.toFixed(0)}%` : "—"} · Red{" "}
                {diff.periodB.redWrPct !== null ? `${diff.periodB.redWrPct.toFixed(0)}%` : "—"}
              </p>
            </div>

            <div className="flex flex-col justify-center border-t-2 border-line pt-2.5">
              <p className="font-mono tabular-nums text-[11px] text-muted">
                {focusTeam.trim() ? t("การเปลี่ยนแปลง Win Rate (B - A)") : t("การเปลี่ยนแปลง Blue WR (B - A)")}
              </p>
              {(() => {
                const shift = focusTeam.trim()
                  ? diff.wrShiftPct
                  : diff.periodA.blueWrPct !== null && diff.periodB.blueWrPct !== null
                    ? diff.periodB.blueWrPct - diff.periodA.blueWrPct
                    : null;
                return (
                  <p className={`mt-1 font-mono text-xl font-extrabold tabular-nums ${shift === null ? "text-dim" : shift >= 0 ? "text-good" : "text-red"}`}>
                    {shift !== null ? fmtSigned(shift) : "—"}
                  </p>
                );
              })()}
              <p className="font-mono tabular-nums text-[11px] text-dim">
                {focusTeam.trim() ? t("เทียบตาม Pick Rate ของทีม") : t("เทียบตาม Contest Rate รวม")}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="border-t-2 border-line pt-2.5">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-good">
                <TrendingUp className="size-3.5" />
                <span>{t("ฮีโร่ที่ความนิยมพุ่งขึ้น")}</span>
              </p>
              {diff.risingHeroes.length === 0 ? (
                <p className="text-xs text-dim">{t("ไม่มีฮีโร่ที่ความนิยมพุ่งขึ้นชัดเจน")}</p>
              ) : (
                <>
                  <ul className={`${risingExpanded ? "max-h-96 overflow-y-auto pr-1" : ""}`}>
                    {(risingExpanded ? diff.risingHeroes : diff.risingHeroes.slice(0, 6)).map((h) => (
                      <li key={`up-${h.hero}`} className="flex items-center justify-between gap-2 border-b border-line/50 px-1 py-1.5 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                            <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                          </div>
                          <span className="font-brand truncate font-semibold text-ink">{displayName(h.hero)}</span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums">
                          <strong className="text-good">{fmtSigned(h.deltaPct, 0)}</strong>{" "}
                          <span className="text-[11px] text-dim">
                            ({h.gamesA}→{h.gamesB}p)
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <CardExpandButton
                    expanded={risingExpanded}
                    totalCount={diff.risingHeroes.length}
                    previewLimit={6}
                    onToggle={() => setRisingExpanded((v) => !v)}
                  />
                </>
              )}
            </div>

            <div className="border-t-2 border-line pt-2.5">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-red">
                <TrendingDown className="size-3.5" />
                <span>{t("ฮีโร่ที่ความนิยมลดลง")}</span>
              </p>
              {diff.fallingHeroes.length === 0 ? (
                <p className="text-xs text-dim">{t("ไม่มีฮีโร่ที่ความนิยมลดลงชัดเจน")}</p>
              ) : (
                <>
                  <ul className={`${fallingExpanded ? "max-h-96 overflow-y-auto pr-1" : ""}`}>
                    {(fallingExpanded ? diff.fallingHeroes : diff.fallingHeroes.slice(0, 6)).map((h) => (
                      <li key={`dn-${h.hero}`} className="flex items-center justify-between gap-2 border-b border-line/50 px-1 py-1.5 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                            <HeroPortrait name={h.hero} hero={heroMap.get(h.hero)} />
                          </div>
                          <span className="font-brand truncate font-semibold text-ink">{displayName(h.hero)}</span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums">
                          <strong className="text-red">{fmtSigned(h.deltaPct, 0)}</strong>{" "}
                          <span className="text-[11px] text-dim">
                            ({h.gamesA}→{h.gamesB}p)
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <CardExpandButton
                    expanded={fallingExpanded}
                    totalCount={diff.fallingHeroes.length}
                    previewLimit={6}
                    onToggle={() => setFallingExpanded((v) => !v)}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </CollapsibleCard>
  );
}
