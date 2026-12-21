import { useEffect, useState } from "react";
import { BANGKOK_TIME_ZONE } from "../utils/bangkokTime";
import { getJson } from "../api/client";
import type { components } from "../api/generated";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import { usePlanCatalog } from "../utils/planCatalog";
import { SegmentedControl } from "./ui/SegmentedControl";

type UserUsage = components["schemas"]["UserUsageResponse"];
type Metric = "predict" | "draft_saves" | "practice" | "ranked_games";

const METRIC_LABELS: Record<Metric, string> = {
  predict: "คำแนะนำ AI",
  draft_saves: "บันทึกดราฟต์",
  practice: "ฝึกดราฟต์",
  ranked_games: "เกม Ranked",
};
const METRICS = Object.keys(METRIC_LABELS) as Metric[];

/** The account's own usage: this week against its quotas, all-time totals and the last eight weeks. */
export function ProfileUsageCard({ user }: { user: AuthUser }) {
  const { language, t } = useLanguage();
  const { limits } = usePlanCatalog();
  const [usage, setUsage] = useState<UserUsage | null>(null);
  const [failed, setFailed] = useState(false);
  const [metric, setMetric] = useState<Metric>("predict");

  useEffect(() => {
    const ctrl = new AbortController();
    getJson<UserUsage>("/auth/me/usage", ctrl.signal).then(setUsage, () => {
      if (!ctrl.signal.aborted) setFailed(true);
    });
    return () => ctrl.abort();
  }, [user.id]);

  const locale = language === "th" ? "th-TH" : "en-GB";
  const shortDate = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: BANGKOK_TIME_ZONE });
  const weekDate = (start: string) => shortDate.format(new Date(`${start}T00:00:00+07:00`));
  const thisWeek = usage?.weeks.at(-1);
  // A null limit means no weekly cap: a paid plan, or quotas not in force.
  const limited = user.predict_weekly_limit != null;
  const quotas = [
    { label: "คำแนะนำ AI", used: user.predict_weekly_used ?? thisWeek?.predict ?? 0, limit: user.predict_weekly_limit ?? null },
    { label: "ฝึกดราฟต์", used: user.practice_weekly_used ?? thisWeek?.practice ?? 0, limit: user.practice_weekly_limit ?? null },
    { label: "แผนการเล่น", used: usage?.game_plan_week_used ?? 0, limit: limited ? limits.free_weekly_game_plan : null },
  ];
  const peak = Math.max(1, ...(usage?.weeks ?? []).map((week) => week[metric]));

  return (
    <section aria-labelledby="profile-usage-title" className="clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="profile-usage-title" className="font-brand text-sm font-bold tracking-wide text-ink">{t("การใช้งานของฉัน")}</h2>
        {usage && (
          <p className="text-xs text-muted">{t("รีเซ็ต {0}", shortDate.format(new Date(usage.reset_at * 1000)))}</p>
        )}
      </div>

      {failed && !usage ? (
        <output className="block text-sm text-muted">{t("โหลดการใช้งานไม่สำเร็จ")}</output>
      ) : (
        <div className="space-y-5">
          <div>
            <h3 className="mb-2 font-display text-xs font-semibold text-muted">{t("สัปดาห์นี้")}</h3>
            <ul className="grid gap-2 sm:grid-cols-3">
              {quotas.map(({ label, used, limit }) => {
                const full = limit !== null && used >= limit;
                return (
                  <li key={label} className="min-w-0 clip-chamfer-sm bg-panel-2 px-3 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-xs text-muted">{t(label)}</span>
                      <span className={`shrink-0 font-mono text-sm font-bold tabular-nums ${full ? "text-red" : "text-ink"}`}>
                        {used}
                        <span className="text-xs font-normal text-dim">{limit === null ? ` · ${t("ไม่จำกัด")}` : ` / ${limit}`}</span>
                      </span>
                    </div>
                    {limit !== null && (
                      <div aria-hidden="true" className="mt-2 h-1 overflow-hidden bg-line">
                        <div
                          className={`h-full origin-left ${full ? "bg-red" : "bg-gold"}`}
                          style={{ transform: `scaleX(${Math.min(1, used / limit)})` }}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          <div>
            <h3 className="mb-2 font-display text-xs font-semibold text-muted">{t("รวมทั้งหมด")}</h3>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {METRICS.map((key) => (
                <div key={key} className="min-w-0 clip-chamfer-sm bg-panel-2 px-3 py-2.5">
                  <dt className="truncate text-xs text-muted">{t(METRIC_LABELS[key])}</dt>
                  <dd className="font-mono text-lg font-bold text-ink tabular-nums">
                    {usage ? usage.totals[key].toLocaleString(locale) : "–"}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-xs font-semibold text-muted">{t("8 สัปดาห์ล่าสุด")}</h3>
              <SegmentedControl
                ariaLabel={t("8 สัปดาห์ล่าสุด")}
                value={metric}
                onChange={setMetric}
                options={METRICS.map((key) => ({ value: key, label: t(METRIC_LABELS[key]) }))}
              />
            </div>
            {/* One series, so one colour and no legend; each week's value is in its label and tooltip. */}
            <ol className="flex h-28 items-end gap-0.5 border-b border-line">
              {(usage?.weeks ?? []).map((week, index, weeks) => {
                const value = week[metric];
                const current = index === weeks.length - 1;
                const label = t("สัปดาห์ของ {0}: {1}", weekDate(week.week_start), value.toLocaleString(locale));
                return (
                  <li key={week.week_start} title={label} className="group relative flex h-full min-w-0 flex-1 flex-col justify-end">
                    <span className="sr-only">{label}</span>
                    <span
                      aria-hidden="true"
                      className={`mb-0.5 text-center font-mono text-[10px] tabular-nums text-muted ${current || value === peak ? "" : "opacity-0 group-hover:opacity-100"}`}
                    >
                      {value}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`block rounded-t-[4px] bg-gold ${value === 0 ? "opacity-0" : current ? "" : "opacity-70 group-hover:opacity-100"}`}
                      style={{ height: `${(value / peak) * 80}%`, minHeight: value > 0 ? 2 : 0 }}
                    />
                  </li>
                );
              })}
            </ol>
            {usage && (
              <div aria-hidden="true" className="mt-1 flex justify-between font-mono text-[10px] text-dim">
                <span>{weekDate(usage.weeks[0].week_start)}</span>
                <span>{t("สัปดาห์นี้")}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
