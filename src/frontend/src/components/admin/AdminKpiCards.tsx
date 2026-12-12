import { Globe, MessageSquare, Repeat, Users } from "lucide-react";
import type { AdminFeedbackResponse, AdminStatsResponse } from "../../types/auth";

interface AdminKpiCardsProps {
  stats: AdminStatsResponse;
  feedbackReport: AdminFeedbackResponse | null;
  estimatedGuests: number | null;
}

export function AdminKpiCards({ stats, feedbackReport, estimatedGuests }: AdminKpiCardsProps) {
  return (
    <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
      <div className="border border-line bg-panel p-4">
        <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
          <span className="font-display font-bold">สมาชิกทั้งหมด</span>
          <Users className="h-4 w-4 text-blue" />
        </div>
        <div className="mt-1.5 font-mono text-2xl font-extrabold text-ink sm:text-3xl">
          {stats.users.total.toLocaleString()}
        </div>
        <div className="mt-1.5 font-mono text-xs text-dim">
          วันนี้ +{stats.users.new_today} · Google {stats.users.google} · Discord {stats.users.discord}
        </div>
      </div>

      <div className="border border-line bg-panel p-4">
        <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
          <span className="font-display font-bold">กลับมาใช้ซ้ำ (7 วันล่าสุด)</span>
          <Repeat className="h-4 w-4 text-good" />
        </div>
        <div className="mt-1.5 font-mono text-2xl font-extrabold text-good sm:text-3xl">
          {stats.retention
            ? `${(stats.retention.active_returning_7d ?? stats.retention.returning_clients).toLocaleString()} เครื่อง`
            : "-"}
        </div>
        <div className="mt-1.5 font-mono text-xs text-dim">
          {stats.retention
            ? `ขาประจำ 3+ วัน: ${(stats.retention.active_repeat_3plus_7d ?? 0).toLocaleString()} · แวะ 2 วัน: ${(stats.retention.active_returned_once_7d ?? 0).toLocaleString()} · หาย >7 วัน ${(stats.retention.dormant_returning ?? 0).toLocaleString()}`
            : "ไม่มีข้อมูล"}
        </div>
        {stats.retention && (
          <div className="mt-1 font-mono text-[11px] text-dim/90">
            {`วันนี้ ${stats.retention.today_dau} (ซ้ำ ${stats.retention.today_returning}) · สะสมรวม ${stats.retention.returning_clients} เครื่อง`}
          </div>
        )}
      </div>

      <div className="border border-line bg-panel p-4">
        <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
          <span className="font-display font-bold">คนเข้าเว็บทั้งหมด</span>
          <Globe className="h-4 w-4 text-gold" />
        </div>
        <div className="mt-1.5 font-mono text-2xl font-extrabold text-gold sm:text-3xl">
          {stats.cloudflare ? stats.cloudflare.total_uniques.toLocaleString() : "-"}
        </div>
        <div className="mt-1.5 font-mono text-xs text-dim">
          {stats.cloudflare
            ? `วันนี้ ${stats.cloudflare.today_uniques.toLocaleString()} คน · ไม่ล็อกอิน ~${estimatedGuests?.toLocaleString() ?? "-"}`
            : "Cloudflare token ไม่ได้ตั้งค่า"}
        </div>
      </div>

      <div className="border border-line bg-panel p-4">
        <div className="flex items-center justify-between text-xs text-muted sm:text-sm">
          <span className="font-display font-bold">Feedback จากผู้ใช้</span>
          <MessageSquare className="h-4 w-4 text-gold" />
        </div>
        <div className="mt-1.5 font-mono text-2xl font-extrabold text-ink sm:text-3xl">
          {(feedbackReport ? feedbackReport.member_total + feedbackReport.guest_total : stats.feedback?.total ?? 0).toLocaleString()}{" "}
          <span className="text-sm font-normal text-muted">ข้อความ</span>
        </div>
        <div className="mt-1.5 font-mono text-xs text-dim">
          วันนี้ +{(feedbackReport?.today ?? stats.feedback?.today ?? 0).toLocaleString()} · สมาชิก{" "}
          {feedbackReport?.member_total ?? 0} · Guest {feedbackReport?.guest_total ?? 0}
        </div>
      </div>
    </section>
  );
}
