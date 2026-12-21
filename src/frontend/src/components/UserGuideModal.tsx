import { IconButton } from "./ui/IconButton";
import { CirclePlay, ExternalLink, X } from "lucide-react";
import { useId } from "react";
import { useLanguage } from "../i18n/language";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";
import { Button, ButtonLink } from "./ui/Button";

const GUIDE_VIDEO_ID = "4Pe_FV8t_QY";
// youtube-nocookie must stay allowed in the API's CSP frame-src (server/rov-server/src/security.rs).
const GUIDE_EMBED_URL = `https://www.youtube-nocookie.com/embed/${GUIDE_VIDEO_ID}?rel=0&playsinline=1`;
const GUIDE_YOUTUBE_URL = `https://youtu.be/${GUIDE_VIDEO_ID}`;
const GUIDE_TIKTOK_URL = "https://vt.tiktok.com/ZSGLdssfh/";

interface UserGuideModalProps {
  onClose: () => void;
}

/** User guide: the tutorial video (YouTube embed) plus links to watch it on YouTube or TikTok. */
export function UserGuideModal({ onClose }: UserGuideModalProps) {
  const { t } = useLanguage();
  const titleId = useId();

  return (
    <Modal labelledBy={titleId} className="max-w-2xl" onClose={onClose}>
      {(requestClose) => (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
            <div className="flex min-w-0 items-center gap-2">
              <CirclePlay className="h-4 w-4 shrink-0 text-gold" />
              <h2 id={titleId} className="font-display text-sm font-bold tracking-wider text-ink sm:text-base">
                {t("คู่มือการใช้งาน")}
              </h2>
            </div>
            <IconButton
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิด")}
            >
              <X size={18} aria-hidden="true" />
            </IconButton>
          </div>

          <div className="min-w-0 flex-1 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">
            <div className="mx-auto aspect-[4/3] w-[min(100%,calc(68dvh*4/3))] bg-bg">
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
            <ButtonLink href={GUIDE_YOUTUBE_URL} target="_blank" rel="noopener noreferrer" size="sm">
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <StableButtonLabel message="ดูบน YouTube" />
            </ButtonLink>
            <ButtonLink href={GUIDE_TIKTOK_URL} target="_blank" rel="noopener noreferrer" size="sm">
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <StableButtonLabel message="ดูบน TikTok" />
            </ButtonLink>
            <Button
              type="button"
              onClick={() => requestClose()}
              variant="primary" size="sm"
            >
              <StableButtonLabel message="ปิด" />
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
