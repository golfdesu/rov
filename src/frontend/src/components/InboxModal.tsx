import { IconButton } from "./ui/IconButton";
import { Mail, MessageSquare, X } from "@keyline-icons/react/sharp";
import { useEffect, useId, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import { INBOX_CATEGORY_LABEL, type InboxCategory, type InboxMessage } from "../types/inbox";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";

const CATEGORY_COLOR: Record<InboxCategory, string> = {
  update: "border-transparent bg-blue/10 text-blue",
  direct: "border-transparent bg-gold/10 text-gold",
  billing: "border-transparent bg-good/10 text-good",
  promo: "border-transparent bg-line text-ink",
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
    const ids = messages
      .filter((message) => !message.is_read && !attempted.current.includes(message.id))
      .map((message) => message.id);
    if (ids.length === 0) return;
    attempted.current = [...attempted.current, ...ids];
    void markRead(ids).catch(() => setReadFailed(true));
  }, [markRead, messages]);

  return (
    <Modal labelledBy={titleId} className="max-w-lg" onClose={onClose}>
      {(close) => (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 id={titleId} className="flex items-center gap-2 font-display text-base font-bold text-ink">
              <Mail className="size-4 text-gold" aria-hidden="true" />
              {t("กล่องข้อความ")}
            </h2>
            <IconButton type="button" aria-label={t("ปิด")} onClick={() => close()}>
              <X className="size-4" aria-hidden="true" />
            </IconButton>
          </header>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3">
            {loading ? (
              <p role="status" className="py-8 text-center text-sm text-muted">{t("กำลังโหลดข้อความ…")}</p>
            ) : failed ? (
              <div role="status" className="grid justify-items-center gap-2 py-6 text-sm text-muted">
                <p>{t("โหลดกล่องข้อความไม่สำเร็จ")}</p>
                <Button type="button" onClick={retry} size="sm">
                  {t("ลองอีกครั้ง")}
                </Button>
              </div>
            ) : messages.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">{t("ยังไม่มีข้อความส่วนตัว")}</p>
            ) : (
              <ol className="space-y-2">
                {messages.map((message) => (
                  <li key={message.id} className="min-w-0 bg-bg px-3 py-2.5">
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
              <button
                type="button"
                onClick={() => {
                  setReadFailed(false);
                  void markRead(unreadIds).catch(() => setReadFailed(true));
                }}
                className="mt-2 min-h-8 px-2 text-sm text-gold"
              >
                {t("บันทึกว่าอ่านแล้วอีกครั้ง")}
              </button>
            )}
          </div>
          <footer className="flex justify-end border-t border-line px-4 py-3">
            <Button type="button" onClick={() => close(onOpenFeedback)} size="sm" bold>
              <MessageSquare className="size-4" aria-hidden="true" />
              {t("ส่งความคิดเห็น")}
            </Button>
          </footer>
        </>
      )}
    </Modal>
  );
}
