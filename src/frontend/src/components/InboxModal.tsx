import { Mail, MessageSquare, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import { INBOX_CATEGORY_LABEL, type InboxCategory, type InboxMessage } from "../types/inbox";
import { Modal } from "./Modal";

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

type InboxTab = "announcements" | "direct";

const isAnnouncementMessage = (message: InboxMessage) =>
  message.is_broadcast ?? (message.category === "update" || message.category === "promo");

export function InboxModal({ messages, loading, failed, retry, markRead, onOpenFeedback, onClose }: InboxModalProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [tabState, setTabState] = useState<{ locked: boolean; value: InboxTab }>(() => ({
    locked: !loading,
    value: messages.some((m) => !isAnnouncementMessage(m) && !m.is_read) ? "direct" : "announcements",
  }));
  const [readFailed, setReadFailed] = useState(false);
  const attempted = useRef<number[]>([]);
  const announcements = messages.filter(isAnnouncementMessage);
  const direct = messages.filter((message) => !isAnnouncementMessage(message));
  const announcementUnread = announcements.filter((message) => !message.is_read).length;
  const directUnread = direct.filter((message) => !message.is_read).length;
  if (!tabState.locked && !loading) {
    setTabState({ locked: true, value: directUnread > 0 ? "direct" : "announcements" });
  }
  const activeTab: InboxTab = tabState.value;
  const visibleMessages = activeTab === "announcements" ? announcements : direct;
  const unreadIds = visibleMessages.filter((message) => !message.is_read).map((message) => message.id);
  const dateFormat = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  useEffect(() => {
    const ids = visibleMessages.filter((message) => !message.is_read && !attempted.current.includes(message.id))
      .map((message) => message.id);
    if (ids.length === 0) return;
    attempted.current = [...attempted.current, ...ids];
    void markRead(ids).catch(() => setReadFailed(true));
  }, [markRead, visibleMessages]);

  return (
    <Modal labelledBy={titleId} mobileSheet className="max-w-lg" onClose={onClose}>
      {(close) => (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 id={titleId} className="flex items-center gap-2 font-display text-base font-bold text-ink">
              <Mail className="size-4 text-gold" aria-hidden="true" />
              {t("กล่องข้อความ")}
            </h2>
            <button type="button" aria-label={t("ปิด")} onClick={() => close()}
              className="grid size-8 place-items-center text-muted hover:bg-panel-2 hover:text-ink">
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>
          <div role="tablist" aria-label={t("กล่องข้อความ")} className="grid grid-cols-2 border-b border-line bg-bg/50 px-4">
            {(
              [
                { id: "announcements", label: "ประกาศ", unread: announcementUnread },
                { id: "direct", label: "ข้อความส่วนตัว", unread: directUnread },
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setReadFailed(false);
                    setTabState({ locked: true, value: tab.id });
                  }}
                  className={`inline-flex min-h-10 items-center justify-center gap-1.5 border-b-2 px-2 font-display text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-gold sm:text-sm ${
                    selected
                      ? "border-gold text-gold"
                      : "border-transparent text-muted hover:text-ink"
                  }`}
                >
                  <span>{t(tab.label)}</span>
                  {tab.unread > 0 && (
                    <span className="min-w-4 rounded-full bg-red px-1.5 text-center font-mono text-[10px] leading-4 font-bold text-white">
                      {tab.unread}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div role="tabpanel" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3">
            {loading ? (
              <p role="status" className="py-8 text-center text-sm text-muted">{t("กำลังโหลดข้อความ…")}</p>
            ) : failed ? (
              <div role="status" className="grid justify-items-center gap-2 py-6 text-sm text-muted">
                <p>{t("โหลดกล่องข้อความไม่สำเร็จ")}</p>
                <button type="button" onClick={retry} className="min-h-8 border border-transparent bg-line px-3 text-ink">
                  {t("ลองอีกครั้ง")}
                </button>
              </div>
            ) : visibleMessages.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">
                {t(activeTab === "announcements" ? "ยังไม่มีประกาศ" : "ยังไม่มีข้อความส่วนตัว")}
              </p>
            ) : (
              <ol className="space-y-2">
                {visibleMessages.map((message) => (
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
              className="inline-flex min-h-9 items-center gap-2 border border-transparent bg-line px-3 text-sm font-bold text-ink hover:bg-line-strong hover:text-gold">
              <MessageSquare className="size-4" aria-hidden="true" />
              {t("ส่งความคิดเห็น")}
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}

interface AnnouncementPopupModalProps {
  message: InboxMessage;
  onDismiss: () => void;
  onOpenInbox: () => void;
}

export function AnnouncementPopupModal({ message, onDismiss, onOpenInbox }: AnnouncementPopupModalProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const dateFormat = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <Modal labelledBy={titleId} mobileSheet className="max-w-md" onClose={onDismiss}>
      {(close) => (
        <>
          <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Mail className="size-4 shrink-0 text-gold" aria-hidden="true" />
              <h2 id={titleId} className="truncate font-display text-base font-bold text-ink">
                {t("ประกาศ")}
              </h2>
              <span className={`shrink-0 border px-1.5 py-0.5 text-[11px] font-semibold ${CATEGORY_COLOR[message.category]}`}>
                {t(INBOX_CATEGORY_LABEL[message.category])}
              </span>
            </div>
            <button
              type="button"
              aria-label={t("ปิด")}
              onClick={() => close()}
              className="grid size-8 shrink-0 place-items-center text-muted hover:bg-panel-2 hover:text-ink"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3">
            <time dateTime={message.created_at} className="text-[11px] text-muted">
              {dateFormat.format(new Date(message.created_at))}
            </time>
            <h3 className="mt-1 font-display text-base font-bold text-ink wrap-anywhere">
              {language === "th" ? message.title_th ?? message.title : message.title}
            </h3>
            <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-ink">
              {language === "th" ? message.body_th ?? message.body : message.body}
            </p>
          </div>
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">
            <button
              type="button"
              onClick={() => close(onOpenInbox)}
              className="min-h-9 border border-transparent bg-line px-3 text-xs font-semibold text-muted transition-colors hover:bg-line-strong hover:text-ink sm:text-sm"
            >
              {t("ดูทั้งหมดในกล่องข้อความ")}
            </button>
            <button
              type="button"
              onClick={() => close()}
              className="min-h-9 border border-gold bg-gold px-4 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/85 sm:text-sm glow-gold"
            >
              {t("รับทราบ")}
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}
