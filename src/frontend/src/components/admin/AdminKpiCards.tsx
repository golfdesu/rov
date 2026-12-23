import type { AdminFeedbackResponse, AdminStatsResponse } from "../../types/auth";
import { useLanguage } from "../../i18n/language";

interface AdminKpiCardsProps {
  stats: AdminStatsResponse;
  feedbackReport: AdminFeedbackResponse | null;
}

const LABEL = "font-display text-xs font-semibold text-muted";
const DETAIL = "mt-1 font-mono tabular-nums text-xs leading-snug text-dim wrap-anywhere";

/**
 * The admin headline numbers: total members lead in large type and the other figures sit
 * beside it, with no boxes or icons (DESIGN.md "Lead with the number").
 */
export function AdminKpiCards({ stats, feedbackReport }: AdminKpiCardsProps) {
  const { t } = useLanguage();
  const retention = stats.retention;
  const feedbackTotal = feedbackReport ? feedbackReport.member_total + feedbackReport.guest_total : stats.feedback?.total ?? 0;
  return (
    <dl aria-label={t("ตัวเลขหลัก")} className="grid min-w-0 grid-cols-2 items-start gap-4 md:grid-cols-3 2xl:grid-cols-5 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="min-w-0 max-w-full sm:border-r sm:border-line/50 sm:pr-3">
        <dt className={LABEL}>{t("สมาชิกทั้งหมด")}</dt>
        <dd>
          <span className="block font-mono tabular-nums text-3xl leading-none font-extrabold text-ink">
            {stats.users.total.toLocaleString()}
          </span>
          <span className={`block ${DETAIL}`}>
            {t("วันนี้ +{0} · Google {1} · Discord {2}", stats.users.new_today, stats.users.google, stats.users.discord)}
          </span>
        </dd>
      </div>

      <div className="min-w-0 max-w-full">
        <dt className={LABEL}>{t("กลับมาใช้ซ้ำใน 7 วัน")}</dt>
        <dd>
          <span className="block font-mono tabular-nums text-2xl font-bold text-good">
            {retention ? (retention.active_returning_7d ?? retention.returning_clients).toLocaleString() : "-"}
            {retention && <span className="ml-1.5 font-sans text-sm font-normal text-muted">{t("เครื่อง")}</span>}
          </span>
          <span className={`block ${DETAIL}`}>
            {retention
              ? t(
                  "ขาประจำ 3+ วัน {0} · แวะ 2 วัน {1} · หาย >7 วัน {2}",
                  (retention.active_repeat_3plus_7d ?? 0).toLocaleString(),
                  (retention.active_returned_once_7d ?? 0).toLocaleString(),
                  (retention.dormant_returning ?? 0).toLocaleString(),
                )
              : t("ไม่มีข้อมูล")}
          </span>
          {retention && (
            <span className={`block ${DETAIL}`}>
              {t("วันนี้ {0} (ซ้ำ {1}) · สะสม {2} เครื่อง", retention.today_dau, retention.today_returning, retention.returning_clients)}
            </span>
          )}
        </dd>
      </div>

      <div className="min-w-0">
        <dt className={LABEL}>{t("เบราว์เซอร์วันนี้")}</dt>
        <dd>
          <span className="block font-mono text-2xl font-bold tabular-nums text-ink">
            {retention?.today_dau.toLocaleString() ?? "–"}
          </span>
          {retention?.today_guest_clients != null && (
            <>
              <span className={`block ${DETAIL}`}>
                {t("วันนี้ไม่ล็อกอิน {0} เบราว์เซอร์", retention.today_guest_clients.toLocaleString())}
              </span>
              <span className={`block ${DETAIL}`}>
                {t("ล็อกอิน {0} เบราว์เซอร์", Math.max(0, retention.today_dau - retention.today_guest_clients).toLocaleString())}
              </span>
            </>
          )}
        </dd>
      </div>
      {stats.cloudflare && (
        <div className="min-w-0">
          <dt className={LABEL}>Cloudflare</dt>
          <dd>
            <span className="block font-mono text-2xl font-bold tabular-nums text-ink">
              {stats.cloudflare.today_uniques.toLocaleString()}
            </span>
            <span className={`block ${DETAIL}`}>
              {t("ผู้เข้าชมวันนี้ · ยอดรวม {0}", stats.cloudflare.total_uniques.toLocaleString())}
            </span>
          </dd>
        </div>
      )}

      <div className="min-w-0 max-w-full">
        <dt className={LABEL}>{t("ฟีดแบ็กจากผู้ใช้")}</dt>
        <dd>
          <span className="block font-mono tabular-nums text-2xl font-bold text-ink">
            {feedbackTotal.toLocaleString()}
            <span className="ml-1.5 font-sans text-sm font-normal text-muted">{t("ข้อความ")}</span>
          </span>
          <span className={`block ${DETAIL}`}>
            {t(
              "วันนี้ +{0} · สมาชิก {1} · Guest {2}",
              (feedbackReport?.today ?? stats.feedback?.today ?? 0).toLocaleString(),
              feedbackReport?.member_total ?? 0,
              feedbackReport?.guest_total ?? 0,
            )}
          </span>
        </dd>
      </div>
    </dl>
  );
}
