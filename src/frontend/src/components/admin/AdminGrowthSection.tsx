import { Send } from "@keyline-icons/react/sharp";
import { useMemo, useState } from "react";
import { useLanguage } from "../../i18n/language";
import type { AdminGrowthDay, AdminGrowthResponse, AdminPromoExpiredUser } from "../../types/auth";

// Validated dark-surface categorical pair (dataviz validate_palette.js, surface #0c1322): all checks pass.
const SERIES_RETURNING = "#3b9eff";
const SERIES_NEW = "#b8871a";
const CHART_HEIGHT = 140;
const BAR_GAP = 2;

const nf = new Intl.NumberFormat("en-US");
const fmt = (value: number) => nf.format(value);
const pct = (num: number, den: number) => (den > 0 ? `${((num / den) * 100).toFixed(num / den < 0.01 ? 2 : 1)}%` : "-");
const shortDate = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);

interface DailyBarsProps {
  days: AdminGrowthDay[];
  ariaLabel: string;
  stacked: boolean;
  value: (day: AdminGrowthDay) => number;
  lower?: (day: AdminGrowthDay) => number;
  readout: (day: AdminGrowthDay) => string;
}

/** Vertical daily bars (single series, or two stacked series with a 2px surface gap) with a hover readout. */
function DailyBars({ days, ariaLabel, stacked, value, lower, readout }: DailyBarsProps) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map(value));
  const slot = 100 / Math.max(1, days.length);
  const active = hover !== null ? days[hover] : days[days.length - 1];

  return (
    <div className="grid min-w-0 gap-1.5">
      <p className="min-h-5 font-mono tabular-nums text-xs text-muted" aria-live="polite">
        {active ? readout(active) : "-"}
      </p>
      <div className="relative min-w-0" style={{ height: CHART_HEIGHT }}>
        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 100 ${CHART_HEIGHT}`}
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full"
          onMouseLeave={() => setHover(null)}
        >
          <line x1="0" x2="100" y1={CHART_HEIGHT - 0.5} y2={CHART_HEIGHT - 0.5} stroke="var(--color-line-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          {days.map((day, i) => {
            const total = value(day);
            const totalH = (total / max) * (CHART_HEIGHT - 4);
            const lowH = stacked && lower ? (lower(day) / max) * (CHART_HEIGHT - 4) : totalH;
            const x = i * slot + slot * 0.15;
            const w = slot * 0.7;
            const dim = hover !== null && hover !== i ? 0.45 : 1;
            return (
              <g key={day.date} opacity={dim}>
                <rect x={i * slot} y={0} width={slot} height={CHART_HEIGHT} fill="transparent" onMouseEnter={() => setHover(i)} />
                {lowH > 0 && (
                  <rect x={x} y={CHART_HEIGHT - lowH} width={w} height={lowH} fill={SERIES_RETURNING} pointerEvents="none" />
                )}
                {stacked && totalH - lowH > BAR_GAP && (
                  <rect x={x} y={CHART_HEIGHT - totalH} width={w} height={totalH - lowH - BAR_GAP} fill={SERIES_NEW} pointerEvents="none" />
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <div className="flex justify-between font-mono tabular-nums text-xs text-dim">
        <span>{days[0] ? shortDate(days[0].date) : ""}</span>
        <span>{days.length > 0 ? shortDate(days[Math.floor(days.length / 2)].date) : ""}</span>
        <span>{days.length > 0 ? shortDate(days[days.length - 1].date) : ""}</span>
      </div>
    </div>
  );
}

function LegendSwatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
      <span aria-hidden className="inline-block h-2.5 w-2.5" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

function TrendPanel({ trend }: { trend: AdminGrowthDay[] }) {
  const { t } = useLanguage();
  const lastWeek = trend.slice(-7);
  const prevWeek = trend.slice(-14, -7);
  const avg = (rows: AdminGrowthDay[]) => (rows.length ? rows.reduce((s, d) => s + d.dau, 0) / rows.length : 0);
  const avgNow = avg(lastWeek);
  const avgPrev = avg(prevWeek);
  const change = avgPrev > 0 ? ((avgNow - avgPrev) / avgPrev) * 100 : null;

  return (
    <div className="grid min-w-0 gap-4 border-t-2 border-line-strong pt-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-brand tracking-wide text-sm font-bold text-ink">{t("เครื่องที่เข้าใช้ต่อวัน ({0} วัน)", trend.length)}</h3>
          <div className="flex flex-wrap items-center gap-3">
            <LegendSwatch color={SERIES_RETURNING} label={t("กลับมาซ้ำ")} />
            <LegendSwatch color={SERIES_NEW} label={t("เข้าครั้งแรก")} />
          </div>
        </div>
        <p className="font-mono tabular-nums text-xs text-dim">
          {t("เฉลี่ย 7 วันล่าสุด {0} เครื่อง/วัน", avgNow.toFixed(0))}
          {change !== null && (
            <span className={`whitespace-nowrap ${change < 0 ? "text-red" : "text-good"}`}>
              {" "}
              {t("({0}% จาก 7 วันก่อนหน้า)", `${change > 0 ? "+" : ""}${change.toFixed(0)}`)}
            </span>
          )}
        </p>
        <DailyBars
          days={trend}
          stacked
          ariaLabel={t("กราฟเครื่องที่เข้าใช้ต่อวัน แยกเข้าครั้งแรกกับกลับมาซ้ำ")}
          value={(d) => d.dau}
          lower={(d) => d.returning_clients}
          readout={(d) => t("{0} · รวม {1} · ซ้ำ {2} · ใหม่ {3}", shortDate(d.date), fmt(d.dau), fmt(d.returning_clients), fmt(d.new_clients))}
        />
      </div>
      <div className="grid min-w-0 content-start gap-2 border-t border-line/50 pt-3 lg:border-t-0 lg:pt-0 lg:border-l lg:pl-4">
        <h3 className="font-brand tracking-wide text-sm font-bold text-ink">{t("สมัครสมาชิกใหม่ต่อวัน")}</h3>
        <p className="font-mono tabular-nums text-xs text-dim">
          {t("รวม {0} วัน: {1} คน", trend.length, fmt(trend.reduce((s, d) => s + d.signups, 0)))}
        </p>
        <DailyBars
          days={trend}
          stacked={false}
          ariaLabel={t("กราฟสมัครสมาชิกใหม่ต่อวัน")}
          value={(d) => d.signups}
          readout={(d) => t("{0} · สมัคร {1} · ซื้อ {2} ({3} บาท)", shortDate(d.date), fmt(d.signups), fmt(d.orders_paid), fmt(d.revenue_thb))}
        />
      </div>
      <details className="min-w-0 border-t border-line pt-2 lg:col-span-2">
        <summary className="min-h-8 cursor-pointer font-display text-xs font-semibold text-muted">{t("ดูเป็นตาราง")}</summary>
        <div className="max-h-72 min-w-0 overflow-auto">
          <table className="w-full min-w-[700px] text-right font-mono tabular-nums text-xs">
            <thead className="sticky top-0 bg-panel text-muted">
              <tr className="font-display border-b border-line">
                {[
                  t("วันที่"),
                  t("เครื่อง"),
                  t("ใหม่"),
                  t("ซ้ำ"),
                  t("สมัคร"),
                  t("เริ่มเล่น"),
                  t("เล่นจบ"),
                  t("หน้าแพ็ก"),
                  "Ranked",
                  t("เกม Ranked"),
                  t("สั่งซื้อ"),
                  t("จ่ายแล้ว"),
                  t("บาท"),
                ].map((h, i) => (
                  <th key={h} className={`px-2 py-1.5 font-display font-bold ${i === 0 ? "text-left" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50 text-ink">
              {[...trend].reverse().map((d) => (
                <tr key={d.date}>
                  <td className="px-2 py-1 text-left">{d.date}</td>
                  <td className="px-2 py-1">{fmt(d.dau)}</td>
                  <td className="px-2 py-1">{fmt(d.new_clients)}</td>
                  <td className="px-2 py-1">{fmt(d.returning_clients)}</td>
                  <td className="px-2 py-1">{fmt(d.signups)}</td>
                  <td className="px-2 py-1">{fmt(d.sessions_started)}</td>
                  <td className="px-2 py-1">{fmt(d.games_completed)}</td>
                  <td className="px-2 py-1">{fmt(d.plans_views)}</td>
                  <td className="px-2 py-1">{fmt(d.rank_opens)}</td>
                  <td className="px-2 py-1">{fmt(d.rank_games ?? 0)}</td>
                  <td className="px-2 py-1">{fmt(d.orders_created)}</td>
                  <td className="px-2 py-1">{fmt(d.orders_paid)}</td>
                  <td className="px-2 py-1">{fmt(d.revenue_thb)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function FunnelPanel({ funnel }: { funnel: AdminGrowthResponse["funnel"] }) {
  const { t } = useLanguage();
  const steps = [
    { label: t("เครื่องที่เข้าเว็บ"), value: funnel.visitor_clients },
    { label: t("สมาชิกที่เข้าใช้"), value: funnel.active_members },
    { label: t("เริ่มชำระเงิน"), value: funnel.checkout_users },
    { label: t("จ่ายสำเร็จ"), value: funnel.paid_users },
  ];
  const top = Math.max(1, steps[0].value);

  return (
    <div className="grid min-w-0 content-start gap-2.5 border-t-2 border-line-strong pt-3">
      <div className="flex items-center gap-2">
        <h3 className="font-brand tracking-wide text-sm font-bold text-ink">{t("เส้นทางสู่การจ่ายเงิน ({0} วัน)", funnel.window_days)}</h3>
      </div>
      <ol className="grid min-w-0 gap-2 divide-y divide-line/50">
        {steps.map((step, i) => (
          <li key={step.label} className="grid min-w-0 gap-1 py-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
              <span className="font-semibold text-ink">{step.label}</span>
              <span className="font-mono tabular-nums text-muted">
                <strong className="text-ink">{fmt(step.value)}</strong>
                {i > 0 && ` · ${t("ต่อจากขั้นก่อน {0}", pct(step.value, steps[i - 1].value))}`}
              </span>
            </div>
            <div className="h-2.5 w-full bg-panel-2">
              <div
                className="h-full"
                style={{ width: `${Math.max(step.value > 0 ? 0.8 : 0, (step.value / top) * 100)}%`, backgroundColor: SERIES_RETURNING }}
              />
            </div>
          </li>
        ))}
      </ol>
      <p className="border-t border-line pt-2 font-mono tabular-nums text-xs text-dim">
        {t("รายได้ {0} บาท · เปิดหน้าแพ็ก {1} ครั้ง · เล่นจบ {2} เกม", fmt(funnel.revenue_thb), fmt(funnel.plans_views), fmt(funnel.games_completed))}
      </p>
      <p className="text-xs text-dim">{t("ไม่นับบัญชีและเครื่องของแอดมิน · ขั้นแรกนับเป็นเครื่อง ขั้นอื่นนับเป็นคน")}</p>
    </div>
  );
}

function RankedPanel({ ranked }: { ranked: AdminGrowthResponse["ranked"] }) {
  const { t } = useLanguage();
  const tiles = [
    { label: t("เกม Ranked (7 วัน)"), value: ranked.games_7d ?? 0, note: t("เริ่มนับเมื่อใส่ฮีโร่ตัวแรก") },
    { label: t("เปิด Ranked (7 วัน)"), value: ranked.opens_7d, note: t("{0} ครั้งใน 30 วัน", fmt(ranked.opens_window)) },
    { label: t("ตั้งฮีโร่ถนัดไว้"), value: ranked.pool_users, note: t("แก้ไขใน 7 วัน {0} คน", fmt(ranked.pool_users_updated_7d)) },
    { label: t("ซ่อนฮีโร่ (7 วัน)"), value: ranked.hide_hero_7d, note: t("ครั้ง") },
  ];
  return (
    <div className="grid min-w-0 content-start gap-2.5 border-t-2 border-line-strong pt-3">
      <div className="flex items-center gap-2">
        <h3 className="font-brand tracking-wide text-sm font-bold text-ink">{t("ตัวช่วยลงแร้งก์")}</h3>
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-1">
        {tiles.map((tile) => (
          <div key={tile.label} className="min-w-0 border-t border-line/50 pt-2">
            <div className="text-xs font-semibold text-muted">{tile.label}</div>
            <div className="font-mono tabular-nums text-xl font-extrabold text-ink">{fmt(tile.value)}</div>
            <div className="font-mono tabular-nums text-xs text-dim">{tile.note}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function PageUsagePanel({ usage }: { usage: NonNullable<AdminGrowthResponse["pages_7d"]> }) {
  const { t } = useLanguage();
  const labels: Record<string, string> = {
    draft: t("กระดานดราฟต์"),
    practice: t("ซ้อมดราฟต์บอท"),
    rank: t("ตัวช่วยลงแร้งก์"),
    tier: t("Tier List"),
    analytics: t("วิเคราะห์ซ้อมทีม"),
    plans: t("แพ็ก"),
    profile: t("โปรไฟล์"),
  };
  const max = Math.max(1, ...usage.pages.map((p) => p.clients));
  return (
    <div className="grid min-w-0 content-start gap-2.5 border-t-2 border-line-strong pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="font-brand tracking-wide text-sm font-bold text-ink">{t("คนที่ใช้แต่ละหน้า (7 วันล่าสุด)")}</h3>
        </div>
        <span className="font-mono tabular-nums text-xs text-dim">{t("เครื่อง (สมาชิก)")}</span>
      </div>
      {usage.pages.length === 0 ? (
        <p className="py-2 text-xs text-dim">{t("เริ่มเก็บข้อมูลหลังอัปเดตนี้ รอข้อมูลจากผู้ใช้")}</p>
      ) : (
        <ul className="grid min-w-0 gap-1.5">
          {usage.pages.map((p) => (
            <li key={p.page} className="grid min-w-0 grid-cols-[minmax(0,9rem)_minmax(0,1fr)_5.5rem] items-center gap-2 text-xs">
              <span className="truncate text-muted" title={labels[p.page] ?? p.page}>{labels[p.page] ?? p.page}</span>
              <span className="h-2 bg-panel-2">
                <span className="block h-full" style={{ width: `${(p.clients / max) * 100}%`, backgroundColor: SERIES_RETURNING }} />
              </span>
              <span className="text-right font-mono tabular-nums text-ink">
                {fmt(p.clients)} <span className="text-dim">({fmt(p.members)})</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {usage.tracked_since && (
        <p className="text-xs text-dim">{t("นับไม่ซ้ำต่อเครื่องต่อวัน · ไม่นับแอดมิน · เริ่มเก็บ {0}", usage.tracked_since)}</p>
      )}
    </div>
  );
}

type PromoFilter = "targets" | "not_messaged" | "all" | "converted";

function PromoWinbackPanel({
  promo,
  onCompose,
}: {
  promo: AdminGrowthResponse["promo_expired"];
  onCompose: (user: AdminPromoExpiredUser) => void;
}) {
  const { t } = useLanguage();
  const [filter, setFilter] = useState<PromoFilter>("targets");
  const rows = useMemo(
    () =>
      promo.users.filter((u) => {
        if (filter === "converted") return u.paid || u.has_active_pass;
        const target = !u.paid && !u.has_active_pass && u.days_since_active !== null && u.days_since_active < 7;
        if (filter === "targets") return target;
        if (filter === "not_messaged") return target && u.promo_messages === 0;
        return true;
      }),
    [promo.users, filter],
  );
  const filters: [PromoFilter, string][] = [
    ["targets", t("ควรติดต่อ ({0})", promo.win_back_targets)],
    ["not_messaged", t("ยังไม่เคยส่ง ({0})", promo.win_back_not_messaged)],
    ["converted", t("ซื้อแล้ว ({0})", promo.converted_paid)],
    ["all", t("ทั้งหมด ({0})", promo.total)],
  ];

  return (
    <div className="grid min-w-0 gap-2.5 border-t-2 border-line-strong pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-brand tracking-wide text-sm font-bold text-ink">{t("คนที่ Pro ฟรีหมดอายุแล้ว")}</h3>
          <p className="font-mono tabular-nums text-xs text-dim">
            {t("หมดแล้ว {0} คน · กลับมาหลังหมด {1} · ใช้งานใน 7 วัน {2} · ซื้อแล้ว {3}", fmt(promo.total), fmt(promo.returned_after_expiry), fmt(promo.active_7d), fmt(promo.converted_paid))}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {filters.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`clip-chamfer-sm min-h-8 border px-2.5 font-display text-xs font-semibold ${filter === key ? "border-transparent bg-gold/15 font-bold text-gold" : "border-transparent bg-line text-muted hover:text-ink"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="py-3 text-center text-xs text-dim">{t("ไม่มีรายชื่อในกลุ่มนี้")}</p>
      ) : (
        <div className="max-h-80 min-w-0 overflow-auto">
          <table className="w-full min-w-[660px] text-xs">
            <thead className="sticky top-0 bg-panel text-muted">
              <tr className="font-display border-b border-line text-left">
                <th className="px-2 py-1.5 font-display font-bold">{t("ผู้ใช้")}</th>
                <th className="px-2 py-1.5 font-display font-bold">{t("หมดอายุ")}</th>
                <th className="px-2 py-1.5 font-display font-bold">{t("ใช้ล่าสุด")}</th>
                <th className="px-2 py-1.5 font-display font-bold">{t("สถานะ")}</th>
                <th className="px-2 py-1.5 font-display font-bold">{t("ส่งข้อความล่าสุด")}</th>
                <th className="px-2 py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line/50">
              {rows.map((u) => (
                <tr key={u.user_id}>
                  <td className="max-w-[220px] px-2 py-1.5">
                    <div className="truncate font-semibold text-ink">{u.display_name}</div>
                    <div className="truncate font-mono tabular-nums text-xs text-dim">@{u.username}</div>
                  </td>
                  <td className="px-2 py-1.5 font-mono tabular-nums text-muted">{u.expired_at_th}</td>
                  <td className="px-2 py-1.5 font-mono tabular-nums text-muted">
                    {u.last_active_date
                      ? u.days_since_active === 0
                        ? t("วันนี้")
                        : t("{0} วันก่อน", u.days_since_active ?? 0)
                      : "-"}
                  </td>
                  <td className="px-2 py-1.5">
                    {u.paid || u.has_active_pass ? (
                      <span className="text-good">{t("ซื้อแล้ว")}</span>
                    ) : u.returned_after_expiry ? (
                      <span className="text-gold">{t("ยังใช้อยู่ ยังไม่ซื้อ")}</span>
                    ) : (
                      <span className="text-dim">{t("ไม่กลับมาหลังหมด")}</span>
                    )}
                  </td>
                  <td className="px-2 py-1.5 font-mono tabular-nums text-muted">
                    {u.last_promo_message_th
                      ? u.promo_messages > 1
                        ? t("{0} ({1} ครั้ง)", u.last_promo_message_th, u.promo_messages)
                        : u.last_promo_message_th
                      : <span className="text-dim">{t("ยังไม่เคย")}</span>}
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    {!u.paid && !u.has_active_pass && (
                      <button
                        type="button"
                        onClick={() => onCompose(u)}
                        className="clip-chamfer-sm inline-flex min-h-8 items-center gap-1 border border-transparent bg-line px-2.5 font-display text-xs font-semibold text-ink hover:bg-line-strong hover:text-gold"
                      >
                        <Send className="h-3.5 w-3.5" />
                        {t("ส่งข้อความ")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface AdminGrowthSectionProps {
  growth: AdminGrowthResponse;
  onComposeWinback: (user: AdminPromoExpiredUser) => void;
}

/** Owner growth overview: 30-day trend, member conversion funnel, Ranked usage and expired-promo win-back list. */
export function AdminGrowthSection({ growth, onComposeWinback }: AdminGrowthSectionProps) {
  const { t } = useLanguage();
  return (
    <section className="grid min-w-0 gap-3.5 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="flex items-center gap-2">
        <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">{t("ภาพรวมการเติบโต")}</h2>
      </div>
      <TrendPanel trend={growth.trend} />
      <div className="grid min-w-0 gap-3.5 lg:grid-cols-3">
        <FunnelPanel funnel={growth.funnel} />
        {growth.pages_7d && <PageUsagePanel usage={growth.pages_7d} />}
        <RankedPanel ranked={growth.ranked} />
      </div>
      <PromoWinbackPanel promo={growth.promo_expired} onCompose={onComposeWinback} />
    </section>
  );
}

interface FeatureUsageBarsProps {
  items: { label: string; value: number }[];
}

/** Single-series horizontal bars, sorted descending, values as text beside each bar. */
export function FeatureUsageBars({ items }: FeatureUsageBarsProps) {
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const max = Math.max(1, ...sorted.map((i) => i.value));
  return (
    <ul className="grid min-w-0 gap-1.5">
      {sorted.map((item) => (
        <li key={item.label} className="grid min-w-0 grid-cols-[minmax(0,9rem)_minmax(0,1fr)_3.5rem] items-center gap-2 text-xs">
          <span className="truncate text-muted" title={item.label}>{item.label}</span>
          <span className="h-2 bg-panel-2">
            <span className="block h-full" style={{ width: `${(item.value / max) * 100}%`, backgroundColor: SERIES_RETURNING }} />
          </span>
          <span className="text-right font-mono tabular-nums text-ink">{fmt(item.value)}</span>
        </li>
      ))}
    </ul>
  );
}
