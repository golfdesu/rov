import { Bell, DoubleCheck as CheckCheck, RefreshCw, X } from "@keyline-icons/react/sharp";
import { useId, useMemo, useState } from "react";
import { useLanguage } from "../../i18n/language";
import {
  ADMIN_NOTIFICATION_KIND_LABEL,
  type AdminNotification,
  type AdminNotificationFilter,
  type AdminNotificationKind,
  type AdminNotificationSection,
} from "../../types/adminNotifications";
import { BANGKOK_TIME_ZONE } from "../../utils/bangkokTime";
import { Modal } from "../Modal";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";

const KIND_BADGE_CLASS: Record<AdminNotificationKind, string> = {
  feedback: "border-transparent bg-blue/15 text-blue",
  subscription: "border-transparent bg-gold/20 text-gold",
  signup: "border-transparent bg-good/15 text-good",
  promo: "border-transparent bg-line text-ink",
  gift: "border-transparent bg-gold/10 text-gold",
  survey: "border-transparent bg-line text-muted",
};

const FILTER_OPTIONS: { key: AdminNotificationFilter; label: string }[] = [
  { key: "all", label: "ทั้งหมด" },
  { key: "feedback", label: "ฟีดแบ็ก" },
  { key: "subscription", label: "แพ็กเกจ" },
  { key: "signup", label: "สมาชิกใหม่" },
  { key: "other", label: "โปรโมและสำรวจ" },
];

function matchesFilter(item: AdminNotification, filter: AdminNotificationFilter): boolean {
  if (filter === "all") return true;
  if (filter === "other") return item.kind === "promo" || item.kind === "gift" || item.kind === "survey";
  return item.kind === filter;
}

export interface AdminNotificationsModalProps {
  notifications: AdminNotification[];
  unread: number;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  markRead: (ids: number[]) => Promise<void>;
  markAllRead: () => Promise<void>;
  onNavigateSection: (section: AdminNotificationSection) => void;
  onClose: () => void;
}

export function AdminNotificationsModal({
  notifications,
  unread,
  loading,
  failed,
  retry,
  markRead,
  markAllRead,
  onNavigateSection,
  onClose,
}: AdminNotificationsModalProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [filter, setFilter] = useState<AdminNotificationFilter>("all");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: BANGKOK_TIME_ZONE,
      }),
    [language],
  );

  const visibleItems = useMemo(
    () => notifications.filter((item) => matchesFilter(item, filter)),
    [notifications, filter],
  );

  const handleMarkAll = async () => {
    if (actionBusy || unread === 0) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await markAllRead();
    } catch {
      setActionError("บันทึกว่าอ่านทั้งหมดไม่สำเร็จ ลองอีกครั้ง");
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <Modal labelledBy={titleId} className="max-w-xl" onClose={onClose}>
      {(close) => (
        <>
          <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Bell className="size-4 shrink-0 text-gold" aria-hidden="true" />
              <h2 id={titleId} className="truncate font-display text-base font-bold text-ink">
                {t("แจ้งเตือนแอดมิน")}
              </h2>
              {unread > 0 && (
                <span className="shrink-0 rounded-full bg-red px-2 py-0.5 font-mono text-[11px] font-bold text-bg">
                  {t("ใหม่ {0}", unread)}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <IconButton type="button" aria-label={t("รีเฟรช")} onClick={retry}>
                <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              </IconButton>
              <IconButton type="button" aria-label={t("ปิด")} onClick={() => close()}>
                <X className="size-4" aria-hidden="true" />
              </IconButton>
            </div>
          </header>

          <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-4 py-2.5">
            {FILTER_OPTIONS.map((opt) => {
              const active = filter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(opt.key)}
                  className={`clip-chamfer-sm min-h-8 px-2.5 py-1 font-display text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                    active ? "bg-gold text-bg" : "bg-bg text-muted hover:bg-line hover:text-ink"
                  }`}
                >
                  {t(opt.label)}
                </button>
              );
            })}
          </div>

          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3">
            {actionError && (
              <p role="alert" className="mb-2 bg-red/10 px-3 py-2 text-xs text-red">
                {t(actionError)}
              </p>
            )}
            {loading ? (
              <output className="block py-8 text-center text-sm text-muted">
                {t("กำลังโหลดแจ้งเตือน…")}
              </output>
            ) : failed ? (
              <output className="grid justify-items-center gap-2 py-6 text-sm text-muted">
                <p>{t("โหลดแจ้งเตือนไม่สำเร็จ")}</p>
                <Button type="button" onClick={retry} size="sm">
                  {t("ลองอีกครั้ง")}
                </Button>
              </output>
            ) : visibleItems.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">
                {filter === "all" ? t("ยังไม่มีแจ้งเตือนใหม่") : t("ไม่มีแจ้งเตือนในหมวดนี้")}
              </p>
            ) : (
              <ol className="space-y-2">
                {visibleItems.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (!item.is_read) void markRead([item.id]).catch(() => undefined);
                        close(() => onNavigateSection(item.target_section));
                      }}
                      className={`group flex w-full min-w-0 flex-col gap-1.5 border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                        item.is_read
                          ? "border-transparent bg-bg/70 hover:border-line-strong hover:bg-bg"
                          : "border-gold/30 bg-bg hover:border-gold/60"
                      }`}
                    >
                      <span className="flex w-full flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                        <span className="flex items-center gap-1.5">
                          {!item.is_read && (
                            <span
                              aria-label={t("ยังไม่อ่าน")}
                              className="size-2 shrink-0 rounded-full bg-red"
                            />
                          )}
                          <span className={`border px-1.5 py-0.5 font-semibold ${KIND_BADGE_CLASS[item.kind]}`}>
                            {t(ADMIN_NOTIFICATION_KIND_LABEL[item.kind])}
                          </span>
                        </span>
                        <time dateTime={item.created_at}>{dateFormat.format(new Date(item.created_at))}</time>
                      </span>
                      <span className="block font-display text-sm font-bold text-ink wrap-anywhere group-hover:text-gold">
                        {language === "th" ? item.title_th : item.title}
                      </span>
                      <span className="block text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted">
                        {language === "th" ? item.body_th : item.body}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => close(() => onNavigateSection("overview"))}
            >
              {t("เปิดแดชบอร์ด")}
            </Button>
            <Button
              type="button"
              size="sm"
              bold
              disabled={actionBusy || unread === 0}
              onClick={() => void handleMarkAll()}
            >
              <CheckCheck className="size-4" aria-hidden="true" />
              {t("อ่านทั้งหมดแล้ว")}
            </Button>
          </footer>
        </>
      )}
    </Modal>
  );
}
