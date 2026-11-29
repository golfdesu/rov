import { Bell, MessageSquare, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import { INBOX_CATEGORY_LABEL, type InboxCategory, type InboxMessage } from "../types/inbox";
import { Modal } from "./Modal";

const CATEGORY_COLOR: Record<InboxCategory, string> = {
  update: "border-blue/45 text-blue",
  direct: "border-gold/45 text-gold",
  billing: "border-good/45 text-good",
  promo: "border-line-strong text-ink",
};

interface InboxModalProps {
  messages: InboxMessage[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
  markRead: (ids: number[]) => Promise<void>;
  onOpenFeedback: () => void;
  onClose: () => void;
}

export function InboxModal({ messages, loading, failed, retry, markRead, onOpenFeedback, onClose }: InboxModalProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [readFailed, setReadFailed] = useState(false);
  const attempted = useRef<number[]>([]);
  const unreadIds = messages.filter((message) => !message.is_read).map((message) => message.id);
  const dateFormat = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  useEffect(() => {
    const ids = messages.filter((message) => !message.is_read && !attempted.current.includes(message.id))
      .map((message) => message.id);
    if (ids.length === 0) return;
    attempted.current = [...attempted.current, ...ids];
    void markRead(ids).catch(() => setReadFailed(true));
  }, [markRead, messages]);

  return (
    <Modal labelledBy={titleId} mobileSheet className="max-w-lg" onClose={onClose}>
      {(close) => (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 id={titleId} className="flex items-center gap-2 font-display text-base font-bold text-ink">
              <Bell className="size-4 text-gold" aria-hidden="true" />
              {t("กล่องข้อความ")}
            </h2>
            <button type="button" aria-label={t("ปิด")} onClick={() => close()}
              className="grid size-8 place-items-center text-muted hover:bg-panel-2 hover:text-ink">
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3">
            {loading ? (
              <p role="status" className="py-8 text-center text-sm text-muted">{t("กำลังโหลดข้อความ…")}</p>
            ) : failed ? (
              <div role="status" className="grid justify-items-center gap-2 py-6 text-sm text-muted">
                <p>{t("โหลดกล่องข้อความไม่สำเร็จ")}</p>
                <button type="button" onClick={retry} className="min-h-8 border border-line-strong px-3 text-ink">
                  {t("ลองอีกครั้ง")}
                </button>
              </div>
            ) : messages.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">{t("ยังไม่มีข้อความ")}</p>
            ) : (
              <ol className="space-y-2">
                {messages.map((message) => (
                  <li key={message.id} className="min-w-0 border border-line bg-bg px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                      <span className={`border px-1.5 py-0.5 font-semibold ${CATEGORY_COLOR[message.category]}`}>
                        {t(INBOX_CATEGORY_LABEL[message.category])}
                      </span>
                      <time dateTime={message.created_at}>{dateFormat.format(new Date(message.created_at))}</time>
                    </div>
                    <h3 className="mt-2 font-display text-sm font-bold text-ink wrap-anywhere">
                      {language === "th" ? message.title_th ?? message.title : message.title}
                    </h3>
                    {message.quoted_feedback && (
                      <blockquote className="mt-2 border-l-2 border-line-strong pl-2 text-xs text-muted">
                        <p className="mb-1 font-semibold">{t("ข้อความที่คุณส่ง")}</p>
                        <p className="whitespace-pre-wrap wrap-anywhere">{message.quoted_feedback}</p>
                      </blockquote>
                    )}
                    <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-ink">
                      {language === "th" ? message.body_th ?? message.body : message.body}
                    </p>
                  </li>
                ))}
              </ol>
            )}
            {readFailed && unreadIds.length > 0 && (
              <button type="button" onClick={() => {
                setReadFailed(false);
                void markRead(unreadIds).catch(() => setReadFailed(true));
              }} className="mt-2 min-h-8 px-2 text-sm text-gold">
                {t("บันทึกว่าอ่านแล้วอีกครั้ง")}
              </button>
            )}
          </div>
          <footer className="flex justify-end border-t border-line px-4 py-3">
            <button type="button" onClick={() => close(onOpenFeedback)}
              className="inline-flex min-h-9 items-center gap-2 border border-line-strong px-3 text-sm font-bold text-ink hover:border-gold hover:text-gold">
              <MessageSquare className="size-4" aria-hidden="true" />
              {t("ส่งความคิดเห็น")}
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}
