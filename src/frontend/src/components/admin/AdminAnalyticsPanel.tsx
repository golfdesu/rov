import { ShieldCheck } from "@keyline-icons/react/sharp";
import { useLanguage } from "../../i18n/language";
import type { AdminAnalyticsResponse, GuardrailPowerSummary, KaplanMeierPoint } from "../../types/auth";
import { FeatureUsageBars } from "./AdminGrowthSection";
import { TABLE_HEAD_CLASS } from "../ui/tableStyles";

const FEATURE_LABELS_TH: Record<string, string> = {
  active_days: "เข้าเว็บซ้ำ (2+ วัน)",
  predict_calls: "กดเรียก AI ช่วยคิด (5+ ครั้ง)",
  draft_games: "เซฟเกมดราฟต์ไว้ (1+ เกม)",
  practice_games: "เล่นโหมดซ้อม vs AI (1+ เกม)",
  oauth_linked: "ล็อกอิน Google / Discord",
  tenure_days: "สมัครมานานกว่า 1 วัน",
};

const MARKOV_STATE_LABELS_TH: Record<string, string> = {
  "New (D0)": "เข้าเว็บวันแรก",
  "Active (D1+)": "เคยกลับมาใช้แล้ว",
  Dormant: "เคยเงียบหายไป",
};

function PowerBadge({ summary }: { summary?: GuardrailPowerSummary }) {
  if (!summary) return null;
  let label = `ข้อมูลยังไม่พอสรุป (ต้องรอ ~${summary.required_n_per_arm_mde10} คน/กลุ่ม)`;
  let cls = "border-transparent bg-gold/10 text-gold";
  if (summary.status === "reliable_significant") {
    label = `มั่นใจได้ทางสถิติ (${summary.achieved_power_pct}%)`;
    cls = "border-transparent bg-good/15 text-good";
  } else if (summary.status === "significant_moderate_power") {
    label = `ผลเริ่มชัด (p=${summary.p_value ?? "-"})`;
    cls = "border-transparent bg-blue/15 text-blue";
  } else if (summary.status === "no_material_effect") {
    label = "ข้อมูลพอแล้ว: แทบไม่ต่างกัน";
    cls = "border-transparent bg-line text-muted";
  }
  return <span className={`inline-block clip-chamfer-sm border px-2 py-0.5 font-display text-xs font-bold ${cls}`}>{label}</span>;
}

function ConfidenceIntervalBar({
  label,
  ratePct,
  ci,
  bayesPct,
  n,
  willing,
  accentClass = "bg-gold",
}: {
  label: string;
  ratePct: number;
  ci: [number, number];
  bayesPct?: number;
  n: number;
  willing: number;
  accentClass?: string;
}) {
  const lo = Math.max(0, Math.min(100, ci[0]));
  const hi = Math.max(lo, Math.min(100, ci[1]));
  const pt = Math.max(0, Math.min(100, ratePct));
  return (
    <div className="flex flex-col gap-1.5 border-b border-line/50 pb-2.5 font-mono tabular-nums text-xs sm:text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-ink">{label}</span>
        <span className="text-muted">
          <strong className="text-ink">{ratePct}%</strong> ({willing}/{n} คน)
          {bayesPct !== undefined && <span className="text-xs text-dim"> · ปรับฐาน {bayesPct}%</span>}
        </span>
      </div>
      <div className="relative h-3 w-full bg-bg">
        <div
          className="absolute top-1/2 h-1.5 -translate-y-1/2 bg-line-strong"
          style={{ left: `${lo}%`, width: `${Math.max(1.5, hi - lo)}%` }}
        />
        <div
          className={`absolute top-1/2 h-3 w-2 -translate-x-1/2 -translate-y-1/2 ${accentClass}`}
          style={{ left: `${pt}%` }}
        />
      </div>
      <div className="flex justify-between text-xs text-dim">
        <span>0%</span>
        <span>
          ค่าจริงที่น่าจะเป็นไปได้: [{lo}% – {hi}%]
        </span>
        <span>100%</span>
      </div>
    </div>
  );
}

function KaplanMeierChart({ member, guest }: { member: KaplanMeierPoint[]; guest: KaplanMeierPoint[] }) {
  const maxDay = Math.max(1, member[member.length - 1]?.day ?? 0, guest[guest.length - 1]?.day ?? 0);
  const W = 460;
  const H = 175;
  const padL = 42;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const toX = (day: number) => padL + (day / maxDay) * plotW;
  const toY = (pct: number) => padT + ((100 - Math.max(0, Math.min(100, pct))) / 100) * plotH;

  const buildPolyline = (pts: KaplanMeierPoint[]) =>
    pts.map((p) => `${toX(p.day).toFixed(1)},${toY(p.survival_pct).toFixed(1)}`).join(" ");

  const buildBand = (pts: KaplanMeierPoint[]) => {
    if (pts.length < 2) return "";
    const upper = pts.map((p) => `${toX(p.day).toFixed(1)},${toY(p.ci_high).toFixed(1)}`);
    const lower = [...pts].reverse().map((p) => `${toX(p.day).toFixed(1)},${toY(p.ci_low).toFixed(1)}`);
    return [...upper, ...lower].join(" ");
  };

  const dayTicks = Array.from({ length: maxDay + 1 }, (_, i) => i).filter(
    (d) => maxDay <= 7 || d === 0 || d === maxDay || d % Math.ceil(maxDay / 5) === 0,
  );

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-44 w-full select-none"
      role="img"
      aria-label="กราฟสัดส่วนคนที่ยังกลับมาใช้งานเทียบ สมาชิก vs Guest"
    >
      {[0, 25, 50, 75, 100].map((yVal) => {
        const y = toY(yVal);
        return (
          <g key={yVal}>
            <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 3" />
            <text x={padL - 6} y={y + 4} textAnchor="end" fill="#a2aec0" fontSize="11" fontFamily="monospace">
              {yVal}%
            </text>
          </g>
        );
      })}
      {dayTicks.map((d) => {
        const x = toX(d);
        return (
          <text key={d} x={x} y={H - 7} textAnchor="middle" fill="#a2aec0" fontSize="11" fontFamily="monospace">
            วันที่ {d}
          </text>
        );
      })}

      {guest.length >= 2 && <polygon points={buildBand(guest)} fill="rgba(201,158,64,0.12)" />}
      {member.length >= 2 && <polygon points={buildBand(member)} fill="rgba(56,152,236,0.14)" />}

      {guest.length >= 2 && (
        <polyline fill="none" stroke="#c99e40" strokeWidth="2.2" strokeDasharray="4 2" points={buildPolyline(guest)} />
      )}
      {member.length >= 2 && <polyline fill="none" stroke="#3898ec" strokeWidth="2.5" points={buildPolyline(member)} />}

      {guest.map((p) => (
        <circle key={`g-${p.day}`} cx={toX(p.day)} cy={toY(p.survival_pct)} r="3.2" fill="#c99e40" />
      ))}
      {member.map((p) => (
        <circle key={`m-${p.day}`} cx={toX(p.day)} cy={toY(p.survival_pct)} r="3.4" fill="#3898ec" />
      ))}
    </svg>
  );
}

interface AdminAnalyticsPanelProps {
  analytics: AdminAnalyticsResponse;
}

export function AdminAnalyticsPanel({ analytics }: AdminAnalyticsPanelProps) {
  const { t } = useLanguage();
  const btyd = analytics.btyd_alive;
  const btydTotal = Math.max(1, btyd?.total_clients ?? 1);
  const kmMember = analytics.kaplan_meier_survival?.member ?? [];
  const kmGuest = analytics.kaplan_meier_survival?.guest ?? [];
  const aiTrustLiftVsRandom =
    analytics.ai_trust.random_top5_baseline_pct > 0
      ? (analytics.ai_trust.top5_pct / analytics.ai_trust.random_top5_baseline_pct).toFixed(1)
      : null;

  return (
    <section className="flex min-w-0 flex-col gap-4 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">
            พฤติกรรมผู้ใช้
          </h2>
        </div>
      </div>

      {/* Row 1: Compact AI Usage & Trust summary cards (balanced 2-column row) */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="min-w-0 border-t-2 border-line-strong pt-3 font-mono tabular-nums text-xs sm:text-sm">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-brand text-[13px] tracking-wide font-bold text-ink">
            <span className="flex items-center gap-1.5">
              ยอดเรียก AI
            </span>
            <span
              className={`clip-chamfer-sm flex items-center gap-1 border px-2 py-0.5 font-display text-xs font-bold ${
                analytics.experiment_guardrails?.latency_sla.status === "pass"
                  ? "border-transparent bg-good/15 text-good"
                  : analytics.experiment_guardrails?.latency_sla.status === "warn"
                    ? "border-transparent bg-red/15 text-red"
                    : "border-transparent bg-line text-muted"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {analytics.experiment_guardrails?.latency_sla.status === "pass"
                ? `ตอบเร็วมาก (${analytics.latency.p95_ms} ms)`
                : analytics.experiment_guardrails?.latency_sla.status === "warn"
                  ? "ช้าเกิน 500 ms"
                  : "รอเก็บข้อมูล"}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-muted">
            <span>
              สมาชิก: <strong className="text-blue">{analytics.guest_vs_member_predicts.member}</strong> (
              {analytics.guest_vs_member_predicts.member_share_pct}%)
            </span>
            <span>
              Guest: <strong className="text-gold">{analytics.guest_vs_member_predicts.guest}</strong> (
              {analytics.guest_vs_member_predicts.guest_share_pct}%)
            </span>
          </div>
          <div className="mt-2 text-xs text-dim">
            รวม {analytics.latency.total_requests} ครั้ง · เฉลี่ย{" "}
            <strong className="text-ink">{analytics.latency.mean_ms} ms</strong> · ปกติ{" "}
            <strong className="text-good">{analytics.latency.p50_ms} ms</strong>
          </div>
        </div>

        <div className="min-w-0 border-t-2 border-line-strong pt-3 font-mono tabular-nums text-xs sm:text-sm">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-brand text-[13px] tracking-wide font-bold text-ink">
            <span className="flex items-center gap-1.5">
              คนเชื่อคำแนะนำ AI แค่ไหน
            </span>
            <span className="font-mono tabular-nums text-xs text-dim">{analytics.ai_trust.total_logged_picks} ตัวที่หยิบ</span>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
            <span>
              หยิบตัวอันดับ #1: <strong className="text-good">{analytics.ai_trust.top1_pct}%</strong>
            </span>
            <span>
              ติด Top 5: <strong className="text-gold">{analytics.ai_trust.top5_pct}%</strong>
            </span>
            <span>
              ติด Top 10: <strong className="text-ink">{analytics.ai_trust.top10_pct}%</strong>
            </span>
          </div>
          <div className="mt-2 text-xs text-dim">
            {analytics.ai_trust.total_logged_picks > 0
              ? `เลือกตาม Top-5 สูงกว่าเดาสุ่ม (3.85%) ถึง ${aiTrustLiftVsRandom ?? "-"} เท่า`
              : "กำลังรอเก็บข้อมูลการกดหยิบฮีโร่หลัง Deploy"}
          </div>
        </div>
      </div>

      {/* Row 2: Cumulative feature usage (full-width balanced 2-column split) */}
      <div className="min-w-0 border-t-2 border-line-strong pt-3 font-mono tabular-nums text-xs sm:text-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 font-brand text-[13px] tracking-wide font-bold text-ink">
          <span className="flex items-center gap-1.5">
            {t("การใช้ฟีเจอร์สะสม (ครั้ง)")}
          </span>
          <span className="font-mono tabular-nums text-xs text-dim">
            {t(
              "เริ่ม/จบ 18 ตัว: ดราฟต์ {0}/{1} · ซ้อม {2}/{3}",
              analytics.feature_usage.draft_started ?? "-",
              analytics.feature_usage.draft_completed_18,
              analytics.feature_usage.practice_started ?? "-",
              analytics.feature_usage.practice_completed_18,
            )}
          </span>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)] lg:items-start">
          <div className="min-w-0 space-y-4">
            <div className="grid min-w-0 gap-2 border-b border-line pb-3">
              <h3 className="font-display font-semibold text-ink">{t("รูปแบบแมตช์ซ้อมกับ AI (ครั้ง)")}</h3>
              <FeatureUsageBars items={Object.entries(analytics.feature_usage.practice_modes ?? {}).map(([mode, value]) => ({
                label: mode.toUpperCase(), value,
              }))} />
            </div>
            <div className="grid min-w-0 gap-2">
              <h3 className="font-display font-semibold text-ink">{t("การเปิดหน้า (ครั้ง)")}</h3>
              <FeatureUsageBars
                items={[
                  { label: t("แท็บซ้อมกับ AI"), value: analytics.feature_usage.tabs?.practice ?? 0 },
                  { label: t("แท็บลงแร้งก์"), value: analytics.feature_usage.tabs?.rank ?? 0 },
                  { label: t("แท็บดวล"), value: analytics.feature_usage.tabs?.room ?? 0 },
                  { label: t("แท็บ Tier"), value: analytics.feature_usage.tabs?.tier ?? 0 },
                  { label: t("แท็บวิเคราะห์"), value: analytics.feature_usage.tabs?.analytics ?? 0 },
                  { label: t("แท็บแพ็กเกจ"), value: analytics.feature_usage.tabs?.plans ?? 0 },
                  { label: t("แท็บโปรไฟล์"), value: analytics.feature_usage.tabs?.profile ?? 0 },
                ]}
              />
            </div>
            <div className="border-t border-line/50 pt-2.5 text-xs text-dim">
              {(() => {
                const tools = analytics.feature_usage.tools;
                const up = tools.game_plan_vote_up ?? 0;
                const down = tools.game_plan_vote_down ?? 0;
                const total = up + down;
                const pct = total > 0 ? Math.round((up / total) * 100) : null;
                return (
                  <div className="mb-1.5 flex flex-col gap-0.5 text-muted">
                    <div>
                      {pct !== null
                        ? t("โหวตแผนการเล่น: ชอบ {0} · ไม่ชอบ {1} ({2}% ชอบ)", up, down, pct)
                        : t("โหวตแผนการเล่น: ชอบ {0} · ไม่ชอบ {1}", up, down)}
                    </div>
                    <div>
                      {t(
                        "Paywall: ชนลิมิตเซฟ {0} · CTA แพ็ก {1}/{2} · CTA แร้งก์ {3}/{4}",
                        tools.draft_save_limit_blocked ?? 0,
                        tools.plans_cta_clicked ?? 0,
                        tools.plans_cta_shown ?? 0,
                        tools.rank_upgrade_cta_clicked ?? 0,
                        tools.rank_upgrade_toast_shown ?? 0,
                      )}
                    </div>
                    <div>
                      {t(
                        "Ranked ลึก: โต้ตอบ {0} · ดูรายละเอียด {1} · โหลดพลาด {2}",
                        tools.rank_engaged ?? 0,
                        tools.rank_inspect_opened ?? 0,
                        tools.rank_results_failed ?? 0,
                      )}
                    </div>
                    <div>
                      {t(
                        "แชร์รูป: ดราฟต์/Tier {0} · ทีม {1} · Error หน้าเว็บ: UI {2} / JS {3}",
                        tools.feat_share_card ?? 0,
                        tools.feat_share_scrim_card ?? 0,
                        tools.ui_error_boundary ?? 0,
                        tools.client_runtime_error ?? 0,
                      )}
                    </div>
                  </div>
                );
              })()}
              มือถือ {analytics.feature_usage.devices.mobile} / คอม {analytics.feature_usage.devices.desktop} · ลีก:{" "}
              {Object.entries(analytics.feature_usage.leagues)
                .map(([k, v]) => `${k}:${v}`)
                .join(" · ")}
            </div>
          </div>

          <div className="min-w-0 border-t border-line pt-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
            <h3 className="mb-2 font-display font-semibold text-ink">{t("การใช้เครื่องมือ (ครั้ง)")}</h3>
            <FeatureUsageBars
              columns={2}
              items={[
                { label: t("สลับฮีโร่"), value: analytics.feature_usage.tools.replace_hero },
                { label: t("เลือกเลน"), value: analytics.feature_usage.tools.pick_lane },
                { label: "Global Ban", value: analytics.feature_usage.tools.global_ban ?? 0 },
                { label: t("ปิดคำใบ้ตอนซ้อม"), value: analytics.feature_usage.tools.practice_hints_off ?? 0 },
                { label: t("ประวัติการซ้อม"), value: analytics.feature_usage.tools.practice_history ?? 0 },
                { label: t("รีวิวซ้อมบอท"), value: analytics.feature_usage.tools.practice_review ?? 0 },
                { label: t("จับเวลา"), value: analytics.feature_usage.tools.timer_start },
                { label: t("ฮีโร่พูล"), value: analytics.feature_usage.tools.hero_pools ?? 0 },
                { label: t("รายงาน PDF"), value: analytics.feature_usage.tools.scouting_pdf ?? 0 },
                { label: t("รายงานสเก๊าต์"), value: analytics.feature_usage.tools.scouting_report ?? 0 },
                { label: t("แผนรับมือคู่แข่ง"), value: analytics.feature_usage.tools.opponent_prep ?? 0 },
                { label: "Game Plan", value: analytics.feature_usage.tools.game_plan ?? 0 },
                { label: t("ดู Replay"), value: analytics.feature_usage.tools.replay_open ?? 0 },
                { label: t("AI วิเคราะห์ Replay"), value: analytics.feature_usage.tools.replay_review_ai ?? 0 },
                { label: t("ห้องดวล (สร้าง)"), value: analytics.feature_usage.tools.room_created ?? 0 },
                { label: t("ห้องดวล (จบเกม)"), value: analytics.feature_usage.tools.room_game_completed ?? 0 },
                { label: t("AI ในห้องดวล"), value: analytics.feature_usage.tools.room_ai_predict ?? 0 },
                { label: t("AI แร้งก์"), value: analytics.feature_usage.tools.predict_ranked ?? 0 },
                { label: t("จัด Tier เอง"), value: analytics.feature_usage.tools.tier_custom ?? 0 },
                { label: "Pro Meta", value: analytics.feature_usage.tools.meta_explorer ?? 0 },
                { label: t("บันทึก Tier List"), value: analytics.feature_usage.tools.tier_list_save ?? 0 },
                { label: t("ส่งออกประวัติ"), value: analytics.feature_usage.tools.history_export ?? 0 },
                { label: t("นำเข้าประวัติ"), value: analytics.feature_usage.tools.history_import ?? 0 },
                { label: t("ปรับแต่งธีม/กรอบชื่อ"), value: analytics.feature_usage.tools.appearance_save ?? 0 },
                { label: t("กดเข้าแบบ Guest"), value: analytics.feature_usage.funnel?.auth_skip_guest ?? 0 },
              ]}
            />
          </div>
        </div>
      </div>

      {/* Advanced statistics (collapsed by default) */}
      <details className="border-t border-line/60 pt-2.5">
        <summary className="flex min-h-8 cursor-pointer items-center gap-2 font-display text-xs font-bold text-ink select-none hover:text-gold sm:text-sm">
          <span>{t("สถิติขั้นสูง: โอกาสกลับมา, กลุ่มผู้ใช้ และความเต็มใจจ่าย")}</span>
        </summary>
        <div className="mt-3 flex flex-col gap-4">
        {/* Row 1: 3 Core Plain-Thai Insight Cards */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          {/* Card 1: Tomorrow Return Probability */}
          <div className="flex min-w-0 flex-col gap-3 border-t-2 border-line-strong pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-brand tracking-wide text-sm font-bold text-good sm:text-base">
                1. โอกาสที่คนจะกลับมาใช้วันพรุ่งนี้
              </span>
              <span className="font-mono tabular-nums text-xs text-dim">
                14 วันข้างหน้าใช้เฉลี่ย{" "}
                {analytics.markov_retention.expected_active_days_14d ??
                  analytics.markov_retention.expected_active_streak_days}{" "}
                วัน
              </span>
            </div>

            {analytics.markov_retention.matrix_3x3 ? (
              <div className="min-w-0 overflow-x-auto">
              <table className="w-full min-w-[320px] border-collapse font-mono tabular-nums text-xs sm:text-sm">
                <thead>
                  <tr className={TABLE_HEAD_CLASS}>
                    <th className="px-2.5 py-2 text-left">กลุ่มผู้ใช้เดิม</th>
                    <th className="px-2.5 py-2 text-right">วัดจาก</th>
                    <th className="px-2.5 py-2 text-right text-good">กลับมาวันถัดไป</th>
                    <th className="px-2.5 py-2 text-right text-dim">เงียบหายไป</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/50">
                  {analytics.markov_retention.matrix_3x3.map((row) => (
                    <tr key={row.from_state} className="bg-panel/40">
                      <td className="px-2.5 py-2 font-bold text-ink">
                        {MARKOV_STATE_LABELS_TH[row.from_state] ?? row.from_state}
                      </td>
                      <td className="px-2.5 py-2 text-right text-dim">{row.sample}</td>
                      <td
                        className="px-2.5 py-2 text-right font-bold text-good"
                        style={{ backgroundColor: `rgba(74, 222, 128, ${Math.min(0.28, row.to_active_pct / 220)})` }}
                      >
                        {row.to_active_pct}%
                      </td>
                      <td
                        className="px-2.5 py-2 text-right text-muted"
                        style={{ backgroundColor: `rgba(255, 255, 255, ${Math.min(0.08, row.to_dormant_pct / 900)})` }}
                      >
                        {row.to_dormant_pct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            ) : null}

            <div className="border-l-2 border-good/60 bg-panel/60 px-3 py-2 font-mono tabular-nums text-xs leading-relaxed text-ink sm:text-sm">
              <strong className="text-good">สรุป:</strong> คนเข้าวันแรก 100 คน จะกลับมาพรุ่งนี้ ~
              {Math.round(analytics.markov_retention.transitions.new_to_active_pct)} คน · แต่ถ้ากลับมาแล้ว โอกาสใช้ต่อจะเพิ่มเป็น{" "}
              <strong className="text-good">{analytics.markov_retention.transitions.retained_to_active_pct}%</strong>{" "}
              (ระยะยาวเหลือแอคทีฟ ~{analytics.markov_retention.steady_state_active_pct ?? 0}%)
            </div>
          </div>

          {/* Card 2: Do Heavy Users Actually Want to Pay More? */}
          <div className="flex min-w-0 flex-col gap-3 border-t-2 border-line-strong pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-brand tracking-wide text-sm font-bold text-gold sm:text-base">
                2. คนที่ใช้เว็บจริง ยอมจ่ายมากกว่าขาจรไหม?
              </span>
              <PowerBadge summary={analytics.experiment_guardrails?.wtp_engaged_vs_casual} />
            </div>

            <ConfidenceIntervalBar
              label="กลุ่มใช้จริง (เข้าซ้ำ 2+ วัน / เล่นเกม / เรียก AI 10+)"
              ratePct={analytics.bayesian_wtp.engaged.empirical_pct}
              ci={analytics.bayesian_wtp.engaged.wilson_ci_95}
              bayesPct={analytics.bayesian_wtp.engaged.bayes_posterior_pct}
              n={analytics.bayesian_wtp.engaged.n}
              willing={analytics.bayesian_wtp.engaged.willing}
              accentClass="bg-good"
            />
            <ConfidenceIntervalBar
              label="กลุ่มขาจร (เพิ่งลองเข้าครั้งแรก)"
              ratePct={analytics.bayesian_wtp.casual.empirical_pct}
              ci={analytics.bayesian_wtp.casual.wilson_ci_95}
              bayesPct={analytics.bayesian_wtp.casual.bayes_posterior_pct}
              n={analytics.bayesian_wtp.casual.n}
              willing={analytics.bayesian_wtp.casual.willing}
              accentClass="bg-blue"
            />

            <div className="border-l-2 border-gold/60 bg-panel/60 px-3 py-2 font-mono tabular-nums text-xs leading-relaxed text-ink sm:text-sm">
              <strong className="text-gold">สรุป:</strong>{" "}
              {analytics.bayesian_wtp.engaged_vs_casual_test.significant_95
                ? `กลุ่มใช้จริงพร้อมจ่ายสูงกว่าขาจรอย่างชัดเจน (+${analytics.bayesian_wtp.engaged_vs_casual_test.diff_pct}%)`
                : `ผลต่างยังไม่ชัดเจนทางสถิติ (p=${analytics.bayesian_wtp.engaged_vs_casual_test.p_value}) · Guest พร้อมจ่าย ${analytics.bayesian_wtp.guests.empirical_pct}%`}
            </div>
          </div>

          {/* Card 3: Active Users Remaining + Member vs Guest Loyalty */}
          <div className="flex min-w-0 flex-col gap-3 border-t-2 border-line-strong pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-brand tracking-wide text-sm font-bold text-blue sm:text-base">
                3. เหลือคนใช้งานอยู่จริงกี่เครื่อง &amp; สมาชิกติดเว็บแค่ไหน?
              </span>
              <PowerBadge summary={analytics.experiment_guardrails?.member_vs_guest_retention} />
            </div>

            {btyd && (
              <div className="flex flex-col gap-2 border-b border-line/50 pb-3 font-mono tabular-nums text-xs sm:text-sm">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-bold text-ink">
                    คาดว่ายังไม่เลิกใช้: <strong className="text-good">{btyd.expected_alive_clients}</strong> /{" "}
                    {btyd.total_clients} เครื่อง
                  </span>
                  <span className="text-xs text-dim">7 วันหน้า ~{btyd.expected_7d_repeat_visits} ครั้ง</span>
                </div>
                <div className="flex h-3 w-full overflow-hidden bg-bg">
                  <div
                    className="bg-blue"
                    style={{ width: `${(btyd.segments.new_today / btydTotal) * 100}%` }}
                    title={`เข้าใหม่วันนี้: ${btyd.segments.new_today}`}
                  />
                  <div
                    className="bg-good"
                    style={{ width: `${(btyd.segments.active_core / btydTotal) * 100}%` }}
                    title={`ขาประจำ (>=70%): ${btyd.segments.active_core}`}
                  />
                  <div
                    className="bg-gold"
                    style={{ width: `${(btyd.segments.slipping / btydTotal) * 100}%` }}
                    title={`กำลังจะหาย (30-69%): ${btyd.segments.slipping}`}
                  />
                  <div
                    className="bg-line-strong"
                    style={{ width: `${(btyd.segments.dormant / btydTotal) * 100}%` }}
                    title={`หายไปแล้ว (<30%): ${btyd.segments.dormant}`}
                  />
                </div>
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-dim">
                  <span className="text-blue">ใหม่วันนี้ {btyd.segments.new_today}</span>
                  <span className="text-good">ขาประจำ {btyd.segments.active_core}</span>
                  <span className="text-gold">ใกล้หาย {btyd.segments.slipping}</span>
                  <span>หายแล้ว {btyd.segments.dormant}</span>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-x-4 gap-y-2 font-mono tabular-nums text-xs sm:grid-cols-2 sm:text-sm">
              <div className="border-t border-line/50 pt-2">
                <div className="text-xs text-dim">สมาชิก vs คนไม่ล็อกอิน</div>
                <div className="mt-0.5 font-extrabold text-blue">
                  กลับมาบ่อยกว่า {analytics.member_vs_guest_retention.relative_risk} เท่า
                </div>
                <div className="mt-0.5 text-xs text-dim">
                  สมาชิก {analytics.member_vs_guest_retention.member.rate_pct}% vs Guest{" "}
                  {analytics.member_vs_guest_retention.guest.rate_pct}%
                </div>
              </div>
              <div className="border-t border-line/50 pt-2">
                <div className="text-xs text-dim">ยอดใช้งานกระจุกตัวสูง</div>
                <div className="mt-0.5 font-extrabold text-gold">
                  Top 10% สร้าง {analytics.usage_distribution.top_10pct_share_pct}% เกม
                </div>
                <div className="mt-0.5 text-xs text-dim">
                  พรุ่งนี้คาดว่าเข้า ~<strong className="text-good">{analytics.load_forecast.dau_next_day.expected_next_day}</strong> คน
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Row 2: Retention Survival Chart + What Behavior Drives WTP? */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Card 4: Visual Survival Curve */}
          <div className="flex min-w-0 flex-col gap-3 border-t-2 border-line-strong pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-brand tracking-wide text-[15px] font-bold text-ink">
                4. กราฟความอยู่รอด: ผ่านไปกี่วันคนถึงเลิกเข้าเว็บ?
              </span>
              <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-xs">
                <span className="flex items-center gap-1.5 text-blue">
                  <span className="inline-block h-2 w-3.5 bg-blue" /> สมาชิก ({kmMember[0]?.at_risk ?? 0})
                </span>
                <span className="flex items-center gap-1.5 text-gold">
                  <span className="inline-block h-2 w-3.5 bg-gold" /> ไม่ล็อกอิน ({kmGuest[0]?.at_risk ?? 0})
                </span>
              </div>
            </div>

            <div className="bg-panel/70 px-2 pt-2 pb-1">
              <KaplanMeierChart member={kmMember} guest={kmGuest} />
            </div>

            <div className="font-mono tabular-nums text-xs leading-relaxed text-dim">
              เส้นยิ่งอยู่สูง = คนยังอยู่เยอะ · อัตรากลับมาใช้ซ้ำจริง:{" "}
              {analytics.markov_retention.survival_curve
                .map((s) => `วันที่ ${s.day}: ${s.pct}% (${s.survived}/${s.eligible})`)
                .join(" · ")}
            </div>
          </div>

          {/* Card 5: Which Behavior Makes People Willing to Pay? */}
          <div className="flex min-w-0 flex-col gap-3 border-t-2 border-line-strong pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-brand tracking-wide text-[15px] font-bold text-ink">
                5. พฤติกรรมแบบไหน ทำให้คนอยากจ่ายเงินมากที่สุด?
              </span>
              <span className="font-mono tabular-nums text-xs text-dim">
                {analytics.bayesian_wtp.spearman_engagement_vs_wtp.p_value < 0.05
                  ? "ภาพรวมการใช้งานสัมพันธ์กับการพร้อมจ่าย"
                  : "ภาพรวม: ความถี่ใช้งานยังไม่ค่อยตรงกับปุ่มพร้อมจ่าย"}
              </span>
            </div>

            <div className="min-w-0 overflow-x-auto bg-panel/70">
              <table className="w-full border-collapse font-mono tabular-nums text-xs sm:text-sm">
                <thead>
                  <tr className={TABLE_HEAD_CLASS}>
                    <th className="px-2.5 py-2 text-left">พฤติกรรมการใช้งาน</th>
                    <th className="px-2.5 py-2 text-left">ความเชื่อมโยง</th>
                    <th className="px-2.5 py-2 text-right">กลุ่มทำบ่อย</th>
                    <th className="px-2.5 py-2 text-right">กลุ่มไม่ทำ</th>
                    <th className="px-2.5 py-2 text-right">ต่างกัน</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/50">
                  {(analytics.behavioral_signals ?? []).map((sig) => {
                    let statusText = "ยังไม่ชัด (คนตอบน้อย)";
                    let statusClass = "text-dim";
                    if (sig.p_value < 0.05) {
                      statusText = sig.rho >= 0 ? "ยิ่งทำยิ่งอยากจ่าย" : "ยิ่งทำยิ่งไม่อยากจ่าย";
                      statusClass = "font-bold text-good";
                    } else if (Math.abs(sig.rho) >= 0.1) {
                      statusText = sig.rho >= 0 ? "เริ่มมีแนวโน้ม +" : "เริ่มมีแนวโน้ม -";
                      statusClass = "text-gold";
                    }
                    return (
                      <tr key={sig.key} className="hover:bg-panel-2/40">
                        <td className="px-2.5 py-2 text-ink">{FEATURE_LABELS_TH[sig.key] ?? sig.label}</td>
                        <td className={`px-2.5 py-2 ${statusClass}`} title={`rho=${sig.rho}, p=${sig.p_value}`}>
                          {statusText}
                        </td>
                        <td className="px-2.5 py-2 text-right text-ink">
                          {sig.high_wtp_pct}% <span className="text-xs text-dim">({sig.high_n})</span>
                        </td>
                        <td className="px-2.5 py-2 text-right text-dim">
                          {sig.low_wtp_pct}% ({sig.low_n})
                        </td>
                        <td className="px-2.5 py-2 text-right font-bold text-gold">
                          {sig.lift > 0 ? `${sig.lift} เท่า` : "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        </div>
      </details>

      {/* Collapsible Deep Math / Citations Reference for Optional Reading */}
      <details className="border-t border-line/60 pt-2.5 font-mono tabular-nums text-xs leading-relaxed text-muted">
        <summary className="flex cursor-pointer items-center gap-2 font-display text-xs font-bold text-ink select-none hover:text-gold sm:text-sm">
          <span>วิธีคำนวณ</span>
        </summary>
        <div className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
          <div className="border-t border-line/50 pt-3">
            <strong className="text-ink">1. BTYD P(Alive) &amp; Gamma-Poisson (Fader, Hardie &amp; Lee 2005, 2009):</strong>{" "}
            ใช้ความถี่การเข้า, วันที่ล่าสุด และอายุบัญชี คำนวณโอกาสที่ผู้ใช้ยังไม่เลิกใช้แบบ Non-contractual
          </div>
          <div className="border-t border-line/50 pt-3">
            <strong className="text-ink">2. Markov Retention (Pfeifer &amp; Carraway 2000):</strong>{" "}
            ตาราง 3×3 คำนวณโอกาสย้ายสถานะรายวัน (เข้าใหม่ / แอคทีฟ / หายไป) และคาดการณ์จำนวนวันที่เข้าใน 14 วัน
          </div>
          <div className="border-t border-line/50 pt-3">
            <strong className="text-ink">3. Kaplan–Meier Survival (Kaplan &amp; Meier 1958):</strong>{" "}
            เส้นอัตราอยู่รอดที่หักลบคนที่เพิ่งเข้ามาใหม่ไม่ให้ตัวหารเพี้ยน พร้อมช่วงความเชื่อมั่น 95% Greenwood
          </div>
          <div className="border-t border-line/50 pt-3">
            <strong className="text-ink">4. Wilson (1927), Katz (1978), Kohavi (2020) &amp; Sifa (2015):</strong>{" "}
            ช่วงความเชื่อมั่นสำหรับ sample เล็ก, การคำนวณ Power กันด่วนสรุป และอันดับพฤติกรรมที่สัมพันธ์กับ WTP
          </div>
        </div>
      </details>
    </section>
  );
}
