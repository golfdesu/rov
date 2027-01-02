import { ArrowUpRight, Megaphone, MessageSquare, X } from "@keyline-icons/react/sharp";
import { useEffect, useId, useRef } from "react";
import { useLanguage } from "../i18n/language";
import {
  ANNOUNCEMENT_TONE_LABEL,
  classifyAnnouncementCtaUrl,
  type AnnouncementTone,
  type SiteAnnouncement,
} from "../types/announcements";
import { BANGKOK_TIME_ZONE } from "../utils/bangkokTime";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";

const TONE_BADGE_CLASS: Record<AnnouncementTone, string> = {
  update: "border-transparent bg-blue/15 text-blue",
  promo: "border-transparent bg-gold/15 text-gold",
  warn: "border-transparent bg-warn/15 text-warn",
  critical: "border-transparent bg-red/15 text-red",
};

const TONE_BORDER_CLASS: Record<AnnouncementTone, string> = {
  update: "border-l-blue/70",
  promo: "border-l-gold/80",
  warn: "border-l-warn/80",
  critical: "border-l-red/80",
};

interface AnnouncementModalProps {
  announcements: SiteAnnouncement[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
  onNavigate?: (path: string) => void;
  onOpenFeedback: () => void;
  onClose: (dismissedIds: number[]) => void;
}

export function AnnouncementModal({
  announcements,
  loading,
  failed,
  retry,
  onNavigate,
  onOpenFeedback,
  onClose,
}: AnnouncementModalProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const closingRef = useRef(false);
  const shownIdsRef = useRef<number[]>(announcements.map((item) => item.id));
  useEffect(() => {
    if (!closingRef.current) {
      shownIdsRef.current = announcements.map((item) => item.id);
    }
  }, [announcements]);

  const dateFormat = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
    timeZone: BANGKOK_TIME_ZONE,
    dateStyle: "medium",
    timeStyle: "short",
  });

  const handleClose = (close: (afterClose?: () => void) => void, afterClose?: () => void) => {
    if (!closingRef.current) {
      closingRef.current = true;
      shownIdsRef.current = announcements.map((item) => item.id);
    }
    close(afterClose);
  };

  return (
    <Modal
      labelledBy={titleId}
      dialogKind="announcement"
      className="max-w-lg"
      onClose={() => onClose(shownIdsRef.current)}
    >
      {(close) => (
        <>
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 id={titleId} className="flex items-center gap-2 font-display text-base font-bold text-ink">
              <Megaphone className="size-4 text-gold" aria-hidden="true" />
              {t("ประกาศ")}
            </h2>
            <IconButton type="button" aria-label={t("ปิด")} onClick={() => handleClose(close)}>
              <X className="size-4" aria-hidden="true" />
            </IconButton>
          </header>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3">
            {loading ? (
              <p role="status" className="py-8 text-center text-sm text-muted">
                {t("กำลังโหลดประกาศ…")}
              </p>
            ) : failed ? (
              <div role="status" className="grid justify-items-center gap-2 py-6 text-sm text-muted">
                <p>{t("โหลดประกาศไม่สำเร็จ")}</p>
                <Button type="button" onClick={retry} size="sm">
                  {t("ลองอีกครั้ง")}
                </Button>
              </div>
            ) : announcements.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">{t("ยังไม่มีประกาศ")}</p>
            ) : (
              <ol className="space-y-3">
                {announcements.map((item) => {
                  const cta = classifyAnnouncementCtaUrl(item.cta_url);
                  const ctaLabel = item.cta_label?.trim() || null;
                  return (
                    <li
                      key={item.id}
                      className={`clip-chamfer-sm border border-line/70 border-l-2 bg-panel-2/50 p-3.5 ${TONE_BORDER_CLASS[item.tone]}`}
                    >
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                        <span
                          className={`clip-chamfer-sm border px-1.5 py-0.5 font-display font-bold ${TONE_BADGE_CLASS[item.tone]}`}
                        >
                          {t(ANNOUNCEMENT_TONE_LABEL[item.tone])}
                        </span>
                        <time dateTime={item.created_at}>{dateFormat.format(new Date(item.created_at))}</time>
                      </div>
                      <h3 className="mt-1.5 font-display text-sm font-bold text-ink wrap-anywhere sm:text-base">
                        {item.title}
                      </h3>
                      <p className="mt-1.5 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-ink/90">
                        {item.body}
                      </p>
                      {ctaLabel && cta && (
                        <div className="mt-3">
                          {cta.kind === "external" ? (
                            <a
                              href={cta.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="clip-chamfer-sm inline-flex min-h-8 items-center gap-1.5 border border-gold/40 bg-gold/15 px-3 py-1 font-display text-xs font-bold text-gold transition-colors hover:bg-gold/25"
                            >
                              <span>{ctaLabel}</span>
                              <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                            </a>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="primary"
                              onClick={() =>
                                handleClose(close, () => {
                                  if (cta.spa && onNavigate) onNavigate(cta.url);
                                  else window.location.assign(cta.url);
                                })
                              }
                            >
                              {ctaLabel}
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3">
            <Button type="button" onClick={() => handleClose(close, onOpenFeedback)} size="sm" bold>
              <MessageSquare className="size-4" aria-hidden="true" />
              {t("ส่งความคิดเห็น")}
            </Button>
            <Button type="button" onClick={() => handleClose(close)} variant="primary" size="sm">
              {t("รับทราบ")}
            </Button>
          </footer>
        </>
      )}
    </Modal>
  );
}
