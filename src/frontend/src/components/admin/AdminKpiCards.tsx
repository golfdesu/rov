import type { AdminFeedbackResponse, AdminStatsResponse } from "../../types/auth";

interface AdminKpiCardsProps {
  stats: AdminStatsResponse;
  feedbackReport: AdminFeedbackResponse | null;
  estimatedGuests: number | null;
}

const LABEL = "font-display text-xs font-semibold text-muted";
const DETAIL = "mt-1 font-mono tabular-nums text-xs leading-snug text-dim wrap-anywhere";

/**
 * The admin headline numbers: total members lead in large type and the other figures sit
 * beside it, with no boxes or icons (DESIGN.md "Lead with the number").
 */
export function AdminKpiCards({ stats, feedbackReport, estimatedGuests }: AdminKpiCardsProps) {
  const retention = stats.retention;
  const feedbackTotal = feedbackReport ? feedbackReport.member_total + feedbackReport.guest_total : stats.feedback?.total ?? 0;
  return (
    <dl aria-label="ตัวเลขหลัก" className="flex min-w-0 flex-wrap items-start gap-x-12 gap-y-5 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="min-w-0 max-w-full sm:border-r sm:border-line/50 sm:pr-12">
        <dt className={LABEL}>สมาชิกทั้งหมด</dt>
        <dd>
          <span className="block font-mono tabular-nums text-5xl leading-none font-extrabold text-ink">
            {stats.users.total.toLocaleString()}
          </span>
          <span className={`block ${DETAIL}`}>
            วันนี้ +{stats.users.new_today} · Google {stats.users.google} · Discord {stats.users.discord}
          </span>
        </dd>
      </div>

      <div className="min-w-0 max-w-full">
        <dt className={LABEL}>กลับมาใช้ซ้ำใน 7 วัน</dt>
        <dd>
          <span className="block font-mono tabular-nums text-2xl font-bold text-good">
            {retention ? (retention.active_returning_7d ?? retention.returning_clients).toLocaleString() : "-"}
            {retention && <span className="ml-1.5 font-sans text-sm font-normal text-muted">เครื่อง</span>}
          </span>
          <span className={`block ${DETAIL}`}>
            {retention
              ? `ขาประจำ 3+ วัน ${(retention.active_repeat_3plus_7d ?? 0).toLocaleString()} · แวะ 2 วัน ${(retention.active_returned_once_7d ?? 0).toLocaleString()} · หาย >7 วัน ${(retention.dormant_returning ?? 0).toLocaleString()}`
              : "ไม่มีข้อมูล"}
          </span>
          {retention && (
            <span className={`block ${DETAIL}`}>
              {`วันนี้ ${retention.today_dau} (ซ้ำ ${retention.today_returning}) · สะสม ${retention.returning_clients} เครื่อง`}
            </span>
          )}
        </dd>
      </div>

      <div className="min-w-0 max-w-full">
        <dt className={LABEL}>คนเข้าเว็บทั้งหมด</dt>
        <dd>
          <span className="block font-mono tabular-nums text-2xl font-bold text-ink">
            {stats.cloudflare ? stats.cloudflare.total_uniques.toLocaleString() : "-"}
          </span>
          <span className={`block ${DETAIL}`}>
            {stats.cloudflare
              ? `วันนี้ ${stats.cloudflare.today_uniques.toLocaleString()} คน · ไม่ล็อกอิน ~${estimatedGuests?.toLocaleString() ?? "-"}`
              : "ยังไม่ได้ตั้งค่า Cloudflare token"}
          </span>
        </dd>
      </div>

      <div className="min-w-0 max-w-full">
        <dt className={LABEL}>ฟีดแบ็กจากผู้ใช้</dt>
        <dd>
          <span className="block font-mono tabular-nums text-2xl font-bold text-ink">
            {feedbackTotal.toLocaleString()}
            <span className="ml-1.5 font-sans text-sm font-normal text-muted">ข้อความ</span>
          </span>
          <span className={`block ${DETAIL}`}>
            วันนี้ +{(feedbackReport?.today ?? stats.feedback?.today ?? 0).toLocaleString()} · สมาชิก{" "}
            {feedbackReport?.member_total ?? 0} · Guest {feedbackReport?.guest_total ?? 0}
          </span>
        </dd>
      </div>
    </dl>
  );
}
