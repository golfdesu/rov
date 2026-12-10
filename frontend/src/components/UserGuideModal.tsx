import { CirclePlay, ExternalLink, X } from "lucide-react";
import { useId } from "react";
import { useLanguage } from "../i18n/language";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";

const GUIDE_VIDEO_ID = "4Pe_FV8t_QY";
// youtube-nocookie must stay allowed in the API's CSP frame-src (src/api.py).
const GUIDE_EMBED_URL = `https://www.youtube-nocookie.com/embed/${GUIDE_VIDEO_ID}?rel=0&playsinline=1`;
const GUIDE_YOUTUBE_URL = `https://youtu.be/${GUIDE_VIDEO_ID}`;
const GUIDE_TIKTOK_URL = "https://vt.tiktok.com/ZSGLdssfh/";

interface UserGuideModalProps {
  onClose: () => void;
}

const linkClass =
  "inline-flex min-h-9 items-center gap-1.5 border border-line-strong bg-panel px-3 py-1.5 font-display text-xs font-semibold text-ink transition-colors hover:border-gold/60 hover:text-gold focus-visible:outline-2 focus-visible:outline-gold";

/** User guide: the tutorial video (YouTube embed) plus links to watch it on YouTube or TikTok. */
export function UserGuideModal({ onClose }: UserGuideModalProps) {
  const { t } = useLanguage();
  const titleId = useId();

  return (
    <Modal labelledBy={titleId} className="max-w-2xl" mobileSheet onClose={onClose}>
      {(requestClose) => (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
            <div className="flex min-w-0 items-center gap-2">
              <CirclePlay className="h-4 w-4 shrink-0 text-gold" />
              <h2 id={titleId} className="font-display text-sm font-bold tracking-wider text-ink sm:text-base">
                {t("คู่มือการใช้งาน")}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-dim transition-colors hover:bg-panel-2 hover:text-ink"
              aria-label={t("ปิด")}
            >
              <X size={18} />
            </button>
          </div>

          <div className="min-w-0 flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">
            <div className="mx-auto aspect-[4/3] w-[min(100%,calc(68dvh*4/3))] border border-line bg-bg">
              <iframe
                src={GUIDE_EMBED_URL}
                title={t("คลิปสอนใช้งาน MiniDraft")}
                className="h-full w-full"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                // The site sends Referrer-Policy: no-referrer; YouTube embeds refuse to play without a referrer.
                referrerPolicy="strict-origin-when-cross-origin"
                allowFullScreen
              />
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-panel-2/40 px-4 py-3 sm:px-5">
            <a href={GUIDE_YOUTUBE_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <StableButtonLabel message="ดูบน YouTube" />
            </a>
            <a href={GUIDE_TIKTOK_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <StableButtonLabel message="ดูบน TikTok" />
            </a>
            <button
              type="button"
              onClick={() => requestClose()}
              className="min-h-9 border border-gold bg-gold px-4 py-1.5 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90"
            >
              <StableButtonLabel message="ปิด" />
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
