import { Check, Copy, Download, Image as ImageIcon, Share2, X } from "@keyline-icons/react/sharp";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLanguage } from "../../i18n/language";
import { captureAnalyticsEvent } from "../../utils/analytics";
import {
  canCopyImageToClipboard,
  canNativeShareImage,
  copyCardToClipboard,
  downloadCardPng,
  shareCardNative,
} from "../../utils/draftShareCard";
import { renderScrimShareCard, type ScrimShareCardData } from "../../utils/scrimShareCard";
import { Modal } from "../Modal";
import { StableButtonLabel } from "../StableButtonLabel";

interface ScrimShareModalProps {
  data: ScrimShareCardData;
  onClose: () => void;
}

export function ScrimShareModal({ data, onClose }: ScrimShareModalProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const [renderAttempt, setRenderAttempt] = useState(0);
  const [renderState, setRenderState] = useState<{
    forData: ScrimShareCardData;
    attempt: number;
    rendered: { blob: Blob; url: string } | null;
    failed: boolean;
  } | null>(null);
  const currentRender = renderState?.forData === data && renderState.attempt === renderAttempt ? renderState : null;
  const rendered = currentRender?.rendered ?? null;
  const renderFailed = currentRender?.failed ?? false;
  const [copyState, setCopyState] = useState<{
    status: "idle" | "copied" | "failed";
    forData: ScrimShareCardData;
    attempt: number;
  } | null>(null);
  const copyStatus =
    copyState?.forData === data && copyState.attempt === renderAttempt ? copyState.status : "idle";
  const [downloadDone, setDownloadDone] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const downloadTimerRef = useRef<number | null>(null);

  const supportsNativeShare = useMemo(() => canNativeShareImage(), []);
  const supportsClipboardCopy = useMemo(() => canCopyImageToClipboard(), []);
  const filename = useMemo(() => {
    const clean = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^a-z0-9ก-๙_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "scrim";
    return `minidraft-analytics-${clean(data.title)}.png`;
  }, [data.title]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (downloadTimerRef.current !== null) window.clearTimeout(downloadTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    let previewUrl: string | null = null;
    renderScrimShareCard(data)
      .then((blob) => {
        if (!active) return;
        previewUrl = URL.createObjectURL(blob);
        setRenderState({ forData: data, attempt: renderAttempt, rendered: { blob, url: previewUrl }, failed: false });
      })
      .catch(() => {
        if (active) setRenderState({ forData: data, attempt: renderAttempt, rendered: null, failed: true });
      });
    return () => {
      active = false;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [data, renderAttempt]);

  const handleNativeShare = async () => {
    if (!rendered) return;
    try {
      await shareCardNative(rendered.blob, filename, data.title);
      captureAnalyticsEvent("feat_share_scrim_card", { mode: data.mode, action: "native_share" });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      downloadCardPng(rendered.blob, filename);
      setDownloadDone(true);
      if (downloadTimerRef.current !== null) window.clearTimeout(downloadTimerRef.current);
      downloadTimerRef.current = window.setTimeout(() => {
        downloadTimerRef.current = null;
        setDownloadDone(false);
      }, 2200);
    }
  };

  const handleCopy = async () => {
    if (!rendered) return;
    try {
      await copyCardToClipboard(rendered.blob);
      setCopyState({ status: "copied", forData: data, attempt: renderAttempt });
      captureAnalyticsEvent("feat_share_scrim_card", { mode: data.mode, action: "copy" });
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopyState(null);
      }, 2200);
    } catch {
      setCopyState({ status: "failed", forData: data, attempt: renderAttempt });
    }
  };

  const handleDownload = () => {
    if (!rendered) return;
    downloadCardPng(rendered.blob, filename);
    setDownloadDone(true);
    captureAnalyticsEvent("feat_share_scrim_card", { mode: data.mode, action: "download" });
    if (downloadTimerRef.current !== null) window.clearTimeout(downloadTimerRef.current);
    downloadTimerRef.current = window.setTimeout(() => {
      downloadTimerRef.current = null;
      setDownloadDone(false);
    }, 2200);
  };

  return (
    <Modal labelledBy={titleId} className="clip-chamfer-sm max-w-lg overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <ImageIcon className="h-5 w-5 shrink-0 text-gold" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id={titleId} className="font-brand text-base font-bold tracking-wide text-ink">
                  {t("แชร์การ์ดสถิติ")}
                </h2>
                <p className="text-xs text-muted">
                  {t("สร้างรูป PNG สำหรับส่งเข้า LINE, Discord หรือโซเชียล")}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดหน้าต่าง")}
              className="clip-chamfer-sm inline-flex h-8 w-8 shrink-0 items-center justify-center text-muted transition-colors hover:bg-panel-2 hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 space-y-3 overflow-y-auto p-3 sm:p-4">
            <div className="clip-chamfer-sm mx-auto aspect-[4/5] w-full max-w-[min(26rem,41dvh)] overflow-hidden bg-bg">
              {rendered ? (
                <img
                  src={rendered.url}
                  alt={t("ตัวอย่างการ์ดสถิติ")}
                  className="h-full w-full object-contain"
                />
              ) : renderFailed ? (
                <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs text-red sm:text-sm">
                  <p>{t("สร้างรูปการ์ดไม่สำเร็จ ลองใหม่อีกครั้ง")}</p>
                  <button
                    type="button"
                    onClick={() => setRenderAttempt((attempt) => attempt + 1)}
                    className="clip-chamfer-sm min-h-8 border border-transparent bg-line px-3 font-display text-ink hover:bg-line-strong"
                  >
                    {t("ลองใหม่")}
                  </button>
                </div>
              ) : (
                <div role="status" className="flex h-full items-center justify-center font-mono tabular-nums text-xs text-muted">
                  {t("กำลังสร้างรูป...")}
                </div>
              )}
            </div>

            {copyStatus === "failed" && (
              <p role="alert" className="clip-chamfer-sm border border-warn/50 bg-warn/10 px-3 py-2 text-xs text-warn">
                {t("คัดลอกรูปเข้าคลิปบอร์ดไม่สำเร็จ กรุณากดดาวน์โหลดแทน")}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              {supportsNativeShare && (
                <button
                  type="button"
                  disabled={!rendered}
                  onClick={() => void handleNativeShare()}
                  className="clip-chamfer-sm inline-flex min-h-10 items-center justify-center gap-1.5 border border-gold bg-gold px-4 py-2 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:opacity-50"
                >
                  <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แชร์เลย" />
                </button>
              )}

              {supportsClipboardCopy && (
                <button
                  type="button"
                  disabled={!rendered}
                  onClick={() => void handleCopy()}
                  className="clip-chamfer-sm inline-flex min-h-10 items-center justify-center gap-1.5 border border-transparent bg-line px-4 py-2 font-display text-xs font-semibold text-ink transition-colors hover:bg-line-strong hover:text-gold disabled:opacity-50"
                >
                  {copyStatus === "copied" ? (
                    <Check className="h-4 w-4 shrink-0 text-good" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
                  )}
                  <StableButtonLabel
                    message={copyStatus === "copied" ? "คัดลอกแล้ว" : "คัดลอกรูป"}
                    alternatives={["คัดลอกแล้ว", "คัดลอกรูป"]}
                  />
                </button>
              )}

              <button
                type="button"
                disabled={!rendered}
                onClick={handleDownload}
                className={`clip-chamfer-sm inline-flex min-h-10 items-center justify-center gap-1.5 border px-4 py-2 font-display text-xs font-bold transition-colors disabled:opacity-50 ${
                  supportsNativeShare
                    ? "border-transparent bg-line text-ink hover:bg-line-strong hover:text-gold"
                    : "border-gold bg-gold text-bg hover:bg-gold/90"
                }`}
              >
                {downloadDone ? (
                  <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <StableButtonLabel
                  message={downloadDone ? "ดาวน์โหลดแล้ว" : "ดาวน์โหลด PNG"}
                  alternatives={["ดาวน์โหลดแล้ว", "ดาวน์โหลด PNG"]}
                />
              </button>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
