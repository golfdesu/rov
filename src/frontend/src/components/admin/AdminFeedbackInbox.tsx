import { Search } from "@keyline-icons/react/sharp";
import type { Dispatch, SetStateAction } from "react";
import { useLanguage } from "../../i18n/language";
import type { SentInboxMessage } from "../../types/inbox";
import type { AdminFeedbackItem, AdminFeedbackResponse } from "../../types/auth";
import { AdminInboxComposer } from "../AdminInboxComposer";

interface AdminFeedbackInboxProps {
  feedbackReport: AdminFeedbackResponse;
  filteredFeedbacks: AdminFeedbackItem[];
  feedbackQuery: string;
  onFeedbackQueryChange: (value: string) => void;
  feedbackFilter: "all" | "member" | "guest";
  onFeedbackFilterChange: (value: "all" | "member" | "guest") => void;
  loading: boolean;
  replyId: number | null;
  setReplyId: Dispatch<SetStateAction<number | null>>;
  onInboxSent: (sent: SentInboxMessage) => void;
  inboxDates: Intl.DateTimeFormat;
}

export function AdminFeedbackInbox({
  feedbackReport,
  filteredFeedbacks,
  feedbackQuery,
  onFeedbackQueryChange,
  feedbackFilter,
  onFeedbackFilterChange,
  loading,
  replyId,
  setReplyId,
  onInboxSent,
  inboxDates,
}: AdminFeedbackInboxProps) {
  const { t } = useLanguage();

  return (
    <section className="flex min-w-0 flex-col gap-3.5 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="font-brand tracking-wide text-[15px] font-bold text-ink">
            {t("ความคิดเห็นจากผู้ใช้")} ({filteredFeedbacks.length.toLocaleString()} / {feedbackReport.total.toLocaleString()})
          </h2>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-dim" />
            <input
              type="search"
              value={feedbackQuery}
              onChange={(e) => onFeedbackQueryChange(e.target.value)}
              placeholder={t("ค้นหาข้อความหรือชื่อผู้ใช้")}
              aria-label={t("ค้นหาข้อความหรือชื่อผู้ใช้")}
              className="clip-chamfer-sm h-9 w-full border border-transparent bg-line pr-3 pl-9 font-display text-xs text-ink placeholder:text-dim focus:border-gold focus:outline-none sm:text-sm"
            />
          </div>
          {(
            [
              ["all", "ทั้งหมด"],
              ["member", "เฉพาะสมาชิก"],
              ["guest", "ผู้เล่นแบบ Guest"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => onFeedbackFilterChange(key)}
              className={`clip-chamfer-sm h-9 border px-3 font-display text-xs font-semibold transition-colors ${
                feedbackFilter === key
                  ? "border-transparent bg-gold/15 font-bold text-gold"
                  : "border-transparent bg-line text-muted hover:text-ink"
              }`}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </div>

      {filteredFeedbacks.length === 0 ? (
        <div className="px-4 py-8 text-center font-mono tabular-nums text-xs text-dim sm:text-sm">
          {t(loading ? "กำลังโหลดข้อความ…" : "ไม่มีข้อความตามตัวกรองนี้")}
        </div>
      ) : (
        <div className="max-h-96 divide-y divide-line/50 overflow-y-auto">
          {filteredFeedbacks.map((item) => (
            <div key={item.id} className="flex flex-col gap-1.5 px-4 py-3 hover:bg-panel-2/40">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums text-xs">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-dim">#{item.id}</span>
                  {item.username ? (
                    <>
                      <span className="font-bold text-gold wrap-anywhere">@{item.username}</span>
                      {item.display_name && item.display_name !== item.username && (
                        <span className="text-ink wrap-anywhere">({item.display_name})</span>
                      )}
                      {item.email && <span className="text-dim wrap-anywhere">{item.email}</span>}
                    </>
                  ) : item.is_guest ? (
                    <span className="inline-block clip-chamfer-sm border border-transparent bg-line px-1.5 py-0.5 font-display text-[11px] text-muted">
                      {t("ผู้เล่นแบบ Guest")}
                    </span>
                  ) : (
                    <span className="inline-block clip-chamfer-sm border border-transparent bg-line px-1.5 py-0.5 font-display text-[11px] text-muted">
                      {t("สมาชิกที่ลบบัญชี")}
                    </span>
                  )}
                  {item.page_context && (
                    <span className="inline-block clip-chamfer-sm border border-transparent bg-line px-1.5 py-0.5 font-display text-[11px] text-muted">
                      {item.page_context}
                    </span>
                  )}
                </div>
                <span className="shrink-0 text-dim">{item.created_at_th} (UTC+7)</span>
              </div>
              <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-ink">
                {item.message}
              </p>
              {item.user_id !== null && item.username && (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" aria-expanded={replyId === item.id}
                      onClick={() => setReplyId((id) => id === item.id ? null : item.id)}
                      className="clip-chamfer-sm min-h-8 border border-transparent bg-line px-2 font-display text-xs font-bold text-ink hover:bg-line-strong hover:text-gold">
                      {t("ตอบกลับทางข้อความ")}
                    </button>
                    {item.reply_count > 0 && item.last_replied_at && (
                      <span className="flex flex-wrap items-center gap-1 text-xs text-good">
                        {t("ตอบกลับแล้ว")}
                        <time dateTime={item.last_replied_at}>{inboxDates.format(new Date(item.last_replied_at))}</time>
                      </span>
                    )}
                  </div>
                  {replyId === item.id && (
                    <div className="min-w-0 clip-chamfer surface-card border border-line/60 bg-panel p-3">
                      <AdminInboxComposer
                        key={item.id}
                        reply={{ id: item.id, userId: item.user_id, username: item.username }}
                        onCancel={() => setReplyId(null)}
                        onSent={onInboxSent}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
