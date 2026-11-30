import { Check, Copy, Download, Image as ImageIcon, Share2, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import { captureAnalyticsEvent } from "../utils/analytics";
import {
  canCopyImageToClipboard,
  canNativeShareImage,
  copyCardToClipboard,
  downloadCardPng,
  type DraftShareCardData,
  renderDraftShareCard,
  shareCardNative,
} from "../utils/draftShareCard";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";

interface DraftShareModalProps {
  data: DraftShareCardData;
  onClose: () => void;
}

export function DraftShareModal({ data, onClose }: DraftShareModalProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const [showTeamNames, setShowTeamNames] = useState(false);
  const [showEstimate, setShowEstimate] = useState(true);
  const [renderAttempt, setRenderAttempt] = useState(0);
  const hideTeamNames = Boolean(data.isTeamHistory && !showTeamNames);
  const cardData = useMemo(() => ({
    ...data,
    blueTeamName: hideTeamNames ? "" : data.blueTeamName,
    redTeamName: hideTeamNames ? "" : data.redTeamName,
    contextLabel: hideTeamNames ? undefined : data.contextLabel,
    blueWinRate: showEstimate ? data.blueWinRate : null,
  }), [data, hideTeamNames, showEstimate]);
  const [renderState, setRenderState] = useState<{
    forData: DraftShareCardData;
    attempt: number;
    rendered: { blob: Blob; url: string } | null;
    failed: boolean;
  } | null>(null);
  const currentRender = renderState?.forData === cardData && renderState.attempt === renderAttempt
    ? renderState
    : null;
  const rendered = currentRender?.rendered;
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [downloadDone, setDownloadDone] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const downloadTimerRef = useRef<number | null>(null);

  const supportsNativeShare = useMemo(() => canNativeShareImage(), []);
  const supportsClipboardCopy = useMemo(() => canCopyImageToClipboard(), []);
  const gameSuffix = data.gameLabel.match(/[0-9]+/g)?.join("-") ?? "card";
  const filename = `minidraft-${data.mode}-${gameSuffix}.png`;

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
    renderDraftShareCard(cardData)
      .then((blob) => {
        if (!active) return;
        previewUrl = URL.createObjectURL(blob);
        setRenderState({
          forData: cardData,
          attempt: renderAttempt,
          rendered: { blob, url: previewUrl },
          failed: false,
        });
      })
      .catch(() => {
        if (active) setRenderState({ forData: cardData, attempt: renderAttempt, rendered: null, failed: true });
      });
    return () => {
      active = false;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [cardData, renderAttempt]);

  const handleNativeShare = async () => {
    if (!rendered) return;
    try {
      await shareCardNative(rendered.blob, filename, t("แชร์การ์ดดราฟต์"));
      captureAnalyticsEvent("feat_share_card", { mode: data.mode, action: "native_share" });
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
      setCopyStatus("copied");
      captureAnalyticsEvent("feat_share_card", { mode: data.mode, action: "copy" });
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopyStatus("idle");
      }, 2200);
    } catch {
      setCopyStatus("failed");
    }
  };

  const handleDownload = () => {
    if (!rendered) return;
    downloadCardPng(rendered.blob, filename);
    setDownloadDone(true);
    captureAnalyticsEvent("feat_share_card", { mode: data.mode, action: "download" });
    if (downloadTimerRef.current !== null) window.clearTimeout(downloadTimerRef.current);
    downloadTimerRef.current = window.setTimeout(() => {
      downloadTimerRef.current = null;
      setDownloadDone(false);
    }, 2200);
  };

  return (
    <Modal labelledBy={titleId} className="max-w-lg overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <ImageIcon className="h-5 w-5 shrink-0 text-gold" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id={titleId} className="font-display text-base font-bold text-ink">
                  {t("แชร์การ์ดดราฟต์")}
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดหน้าต่าง")}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-muted transition-colors hover:bg-panel-2 hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 space-y-3 overflow-y-auto p-3 sm:p-4">
            <div className="mx-auto aspect-[4/5] w-full max-w-[min(26rem,41dvh)] overflow-hidden border border-line bg-bg">
              {rendered ? (
                <img
                  src={rendered.url}
                  alt={t("ตัวอย่างการ์ดดราฟต์")}
                  className="h-full w-full object-contain"
                />
              ) : currentRender?.failed ? (
                <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs text-red sm:text-sm">
                  <p>{t("สร้างรูปการ์ดไม่สำเร็จ ลองใหม่อีกครั้ง")}</p>
                  <button type="button" onClick={() => setRenderAttempt((attempt) => attempt + 1)} className="min-h-8 border border-line-strong px-3 text-ink hover:border-gold">
                    {t("ลองใหม่")}
                  </button>
                </div>
              ) : (
                <div role="status" className="flex h-full items-center justify-center font-mono text-xs text-muted">
                  {t("กำลังสร้างรูป...")}
                </div>
              )}
            </div>

            {(data.isTeamHistory || (data.mode === "draft" && data.blueWinRate !== null)) && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
                {data.isTeamHistory && (
                  <label className="inline-flex min-h-8 items-center gap-2">
                    <input type="checkbox" checked={showTeamNames} onChange={(event) => setShowTeamNames(event.target.checked)} className="size-4 accent-gold" />
                    {t("แสดงชื่อทีมและซีรีส์")}
                  </label>
                )}
                {data.mode === "draft" && data.blueWinRate !== null && (
                  <label className="inline-flex min-h-8 items-center gap-2">
                    <input type="checkbox" checked={showEstimate} onChange={(event) => setShowEstimate(event.target.checked)} className="size-4 accent-gold" />
                    {t("แสดงค่าประเมินจาก AI")}
                  </label>
                )}
              </div>
            )}

            {copyStatus === "failed" && (
              <p role="alert" className="border border-warn/50 bg-warn/10 px-3 py-2 text-xs text-warn">
                {t("คัดลอกรูปเข้าคลิปบอร์ดไม่สำเร็จ กรุณากดดาวน์โหลดแทน")}
              </p>
            )}

          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2.5 sm:px-4">
              {supportsNativeShare && (
                <button
                  type="button"
                  disabled={!rendered}
                  onClick={() => void handleNativeShare()}
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 border border-gold bg-gold px-4 py-2 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:opacity-50"
                >
                  <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แชร์รูป" />
                </button>
              )}

              {supportsClipboardCopy && (
                <button
                  type="button"
                  disabled={!rendered}
                  onClick={() => void handleCopy()}
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 border border-line-strong bg-panel-2 px-4 py-2 font-display text-xs font-semibold text-ink transition-colors hover:border-gold/60 hover:text-gold disabled:opacity-50"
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
                className={`inline-flex min-h-10 items-center justify-center gap-1.5 border px-4 py-2 font-display text-xs font-bold transition-colors disabled:opacity-50 ${
                  supportsNativeShare
                    ? "border-line-strong bg-panel-2 text-ink hover:border-gold/60 hover:text-gold"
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
        </>
      )}
    </Modal>
  );
}
