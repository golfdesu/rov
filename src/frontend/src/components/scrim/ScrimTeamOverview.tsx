import { Activity, Layers } from "lucide-react";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import { displayName } from "../../utils/heroNames";
import type { ScrimDashboardResultsProps } from "./ScrimDashboardResults";
import { CollapsibleCard, CompArchetypeCard, PositionalPoolCard } from "./ScrimAdvancedCards";
import { EwmaSparkline } from "./ScrimDashboardCards";
import { fmtSignedPct, wrPct } from "./scrimPresentation";

type ScrimTeamOverviewProps = Pick<
  ScrimDashboardResultsProps,
  | "stats"
  | "opponentFilter"
  | "setOpponentFilter"
  | "heroMap"
  | "advancedStats"
  | "showAdvanced"
>;

export function ScrimTeamOverview({
  stats,
  opponentFilter,
  setOpponentFilter,
  heroMap,
  advancedStats,
  showAdvanced,
}: ScrimTeamOverviewProps) {
  const { t } = useLanguage();

  return (
    <div className="space-y-4">
      <section id="scrim-form" className="space-y-4 lg:scroll-mt-16">
        <CollapsibleCard
          className="min-w-0"
          icon={<Layers className="size-4 text-gold" />}
          title={t("ผลงานแยกตามลำดับเกมในแมตช์ Global Ban (G1–G7)")}
          headerRight={
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
              {stats.fatigueSlopePctPerGame !== null ? (
                <span
                  title={t("แนวโน้มท้ายแมตช์: {0} ต่อเกม", fmtSignedPct(stats.fatigueSlopePctPerGame))}
                  className={`border px-2 py-0.5 ${
                    stats.fatigueSlopePctPerGame >= 0
                      ? "border-good/40 bg-good/10 text-good"
                      : "border-red/40 bg-red/10 text-red"
                  }`}
                >
                  {stats.fatigueSlopePctPerGame >= 1.5
                    ? t("ท้ายแมตช์แข็งขึ้น ({0}/เกม)", fmtSignedPct(stats.fatigueSlopePctPerGame))
                    : stats.fatigueSlopePctPerGame <= -1.5
                      ? t("ท้ายแมตช์แผ่วลง ({0}/เกม)", fmtSignedPct(stats.fatigueSlopePctPerGame))
                      : t("ท้ายแมตช์คงที่ ({0}/เกม)", fmtSignedPct(stats.fatigueSlopePctPerGame))}
                </span>
              ) : (
                <span className="text-dim">{t("เช็กความแข็งแกร่งช่วงต้นแมตช์ vs เกมตัดสิน G5–G7")}</span>
              )}
              {showAdvanced &&
                [1, 2, 3].some((n) => (stats.byGameNum.get(n)?.decided ?? 0) > 0) &&
                [4, 5, 6, 7].some((n) => (stats.byGameNum.get(n)?.decided ?? 0) > 0) && (
                  <span className="text-dim">
                    G1–3 vs G4–7: {t("มั่นใจ")} {stats.earlyVsLateTest.probDominantPct.toFixed(0)}%
                  </span>
                )}
            </div>
          }
        >
          <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
            {[1, 2, 3, 4, 5, 6, 7].map((gNum) => {
              const row = stats.byGameNum.get(gNum);
              const pct = row && row.decided > 0 ? (row.wins / row.decided) * 100 : 0;
              const hasData = Boolean(row && row.decided > 0);
              const ciLabel = row?.ci
                ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", row.ci[0].toFixed(1), row.ci[1].toFixed(1))
                : undefined;
              return (
                <div
                  key={gNum}
                  title={ciLabel}
                  className="flex min-w-0 flex-col justify-between border border-line bg-bg p-2"
                >
                  <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                    <span className="font-bold text-gold">
                      G{gNum}
                      {gNum === 7 ? " Ult" : ""}
                    </span>
                    <span className="text-dim">{row?.total ?? 0}g</span>
                  </div>
                  <div className="my-2 flex h-20 items-end justify-center bg-panel-2/40 px-1 py-1.5">
                    <div
                      className={`w-full max-w-10 rounded-t-[1px] transition-all ${!hasData ? "bg-line" : pct >= 50 ? "bg-good/80" : "bg-red/80"}`}
                      style={{ height: `${hasData ? Math.max(10, pct) : 4}%` }}
                    />
                  </div>
                  <div className="flex flex-col items-center gap-0.5 font-mono tabular-nums">
                    <strong
                      className={`text-xs ${!hasData ? "text-dim" : pct >= 50 ? "text-good" : "text-red"}`}
                    >
                      {row ? wrPct(row.wins, row.decided) : "—"}
                    </strong>
                    <span className="text-[10px] text-muted">
                      {row ? `${row.wins}W-${row.decided - row.wins}L` : "0-0"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </CollapsibleCard>

        <CollapsibleCard
          className="min-w-0"
          icon={<Activity className="size-4 text-gold" />}
          title={t("ฟอร์มช่วงหลัง")}
        >
          <EwmaSparkline
            points={stats.ewmaSeries}
            currentPct={stats.ewmaCurrentPct}
            deltaPct={stats.ewmaDeltaPct}
            showChart={showAdvanced}
          />
        </CollapsibleCard>
      </section>

      <PositionalPoolCard advanced={advancedStats} heroMap={heroMap} />

      <div className="space-y-4">
        <CollapsibleCard
          className="min-w-0"
          title={t("สถิติเจอแต่ละทีม")}
          headerRight={
            opponentFilter !== "ALL" ? (
              <button
                type="button"
                onClick={() => setOpponentFilter("ALL")}
                className="inline-flex min-h-7 items-center border border-gold/40 bg-gold/10 px-2.5 text-xs font-semibold text-gold hover:bg-gold hover:text-bg"
              >
                {t("ดูทุกทีม")}
              </button>
            ) : undefined
          }
        >
          <div className="max-h-72 overflow-auto border border-line">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-panel-2 font-mono text-[10px] text-muted">
                <tr>
                  <th className="px-2.5 py-1.5">{t("คู่แข่ง")}</th>
                  <th className="px-2.5 py-1.5 text-right">{t("เกม")}</th>
                  <th className="px-2.5 py-1.5 text-right">WR%</th>
                  <th className="px-2.5 py-1.5">{t("ตัวที่เจอบ่อย")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line bg-bg">
                {stats.opponentRows.map((row) => {
                  const decided = row.wins + row.losses;
                  const active = opponentFilter.toLowerCase() === row.opponent.toLowerCase();
                  const ciTip = row.ci
                    ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", row.ci[0].toFixed(1), row.ci[1].toFixed(1))
                    : undefined;
                  return (
                    <tr
                      key={row.opponent}
                      title={ciTip}
                      className={`transition-colors hover:bg-panel-2/60 ${active ? "bg-gold/10" : ""}`}
                    >
                      <td className="px-2.5 py-1">
                        <button
                          type="button"
                          onClick={() => setOpponentFilter(active ? "ALL" : row.opponent)}
                          className="inline-flex min-h-7 w-full items-center gap-1 text-left font-display font-bold text-ink hover:text-gold [overflow-wrap:anywhere]"
                        >
                          <span>{row.opponent}</span>
                          <span className="font-mono text-[10px] font-normal text-dim">
                            ({formatMatchCount(t, row.seriesCount)})
                          </span>
                        </button>
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums text-muted">
                        {row.wins}-{row.losses}
                      </td>
                      <td
                        className={`px-2.5 py-2 text-right font-mono font-bold tabular-nums ${
                          decided === 0 ? "text-dim" : row.wins / decided >= 0.5 ? "text-good" : "text-red"
                        }`}
                      >
                        {wrPct(row.wins, decided)}
                        {row.vsTeamTest.significant95 && (
                          <span className="ml-1 text-[10px] text-gold" title={t("ความต่างชัดเจนตามสถิติ")}>
                            *
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-[11px] text-muted">
                        {row.topEnemies.map(([h]) => displayName(h)).join(", ") || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CollapsibleCard>

        <CompArchetypeCard advanced={advancedStats} heroMap={heroMap} />
      </div>
    </div>
  );
}
