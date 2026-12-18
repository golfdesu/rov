import type { AdminFeedbackResponse, AdminStatsResponse } from "../../types/auth";

interface AdminKpiCardsProps {
  stats: AdminStatsResponse;
  feedbackReport: AdminFeedbackResponse | null;
  estimatedGuests: number | null;
}

const LABEL = "text-xs font-semibold text-muted";
const DETAIL = "mt-1 text-xs leading-snug text-dim tabular-nums";

/**
 * The admin headline numbers: total members lead in large type and the other figures sit
 * beside it, with no boxes or icons (DESIGN.md "Lead with the number").
 */
export function AdminKpiCards({ stats, feedbackReport, estimatedGuests }: AdminKpiCardsProps) {
  const retention = stats.retention;
  const feedbackTotal = feedbackReport ? feedbackReport.member_total + feedbackReport.guest_total : stats.feedback?.total ?? 0;
  return (
    <dl aria-label="ตัวเลขหลัก" className="flex flex-wrap items-start gap-x-12 gap-y-5 border-b border-line pb-5">
      <div className="min-w-0 sm:border-r sm:border-line/50 sm:pr-12">
        <dt className={LABEL}>สมาชิกทั้งหมด</dt>
        <dd>
          <span className="block font-display text-5xl leading-none font-extrabold text-ink tabular-nums">
            {stats.users.total.toLocaleString()}
          </span>
          <span className={`block ${DETAIL}`}>
            วันนี้ +{stats.users.new_today} · Google {stats.users.google} · Discord {stats.users.discord}
          </span>
        </dd>
      </div>

      <div className="min-w-0">
        <dt className={LABEL}>กลับมาใช้ซ้ำใน 7 วัน</dt>
        <dd>
          <span className="block font-mono text-2xl font-bold text-good tabular-nums">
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

      <div className="min-w-0">
        <dt className={LABEL}>คนเข้าเว็บทั้งหมด</dt>
        <dd>
          <span className="block font-mono text-2xl font-bold text-ink tabular-nums">
            {stats.cloudflare ? stats.cloudflare.total_uniques.toLocaleString() : "-"}
          </span>
          <span className={`block ${DETAIL}`}>
            {stats.cloudflare
              ? `วันนี้ ${stats.cloudflare.today_uniques.toLocaleString()} คน · ไม่ล็อกอิน ~${estimatedGuests?.toLocaleString() ?? "-"}`
              : "ยังไม่ได้ตั้งค่า Cloudflare token"}
          </span>
        </dd>
      </div>

      <div className="min-w-0">
        <dt className={LABEL}>ฟีดแบ็กจากผู้ใช้</dt>
        <dd>
          <span className="block font-mono text-2xl font-bold text-ink tabular-nums">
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
