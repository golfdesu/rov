import { Check, Copy, Download, Image as ImageIcon, Share2, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLanguage } from "../i18n/language";
import {
  canCopyImageToClipboard,
  canNativeShareImage,
  copyCardToClipboard,
  downloadCardPng,
  shareCardNative,
} from "../utils/shareCardBase";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";

type ShareAction = "native_share" | "copy" | "download";

interface ShareCardModalProps<T> {
  data: T;
  renderCard: (data: T) => Promise<Blob>;
  filename: string;
  title: string;
  previewAlt: string;
  onClose: () => void;
  onAction: (action: ShareAction) => void;
  controls?: ReactNode;
  tallPreview?: boolean;
}

export function ShareCardModal<T>({
  data, renderCard, filename, title, previewAlt, onClose, onAction, controls, tallPreview = false,
}: ShareCardModalProps<T>) {
  const { t } = useLanguage();
  const titleId = useId();
  const [renderAttempt, setRenderAttempt] = useState(0);
  const [renderState, setRenderState] = useState<{
    forData: T;
    attempt: number;
    rendered: { blob: Blob; url: string } | null;
    failed: boolean;
  } | null>(null);
  const currentRender = renderState?.forData === data && renderState.attempt === renderAttempt
    ? renderState
    : null;
  const rendered = currentRender?.rendered;
  const [copyState, setCopyState] = useState<{
    status: "idle" | "copied" | "failed";
    forData: T;
    attempt: number;
  } | null>(null);
  const copyStatus =
    copyState?.forData === data && copyState.attempt === renderAttempt ? copyState.status : "idle";
  const [downloadDone, setDownloadDone] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const downloadTimerRef = useRef<number | null>(null);

  const supportsNativeShare = useMemo(() => canNativeShareImage(), []);
  const supportsClipboardCopy = useMemo(() => canCopyImageToClipboard(), []);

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
    renderCard(data)
      .then((blob) => {
        if (!active) return;
        previewUrl = URL.createObjectURL(blob);
        setRenderState({
          forData: data,
          attempt: renderAttempt,
          rendered: { blob, url: previewUrl },
          failed: false,
        });
      })
      .catch(() => {
        if (active) setRenderState({ forData: data, attempt: renderAttempt, rendered: null, failed: true });
      });
    return () => {
      active = false;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [data, renderAttempt, renderCard]);

  const handleNativeShare = async () => {
    if (!rendered) return;
    try {
      await shareCardNative(rendered.blob, filename, title);
      onAction("native_share");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      handleDownload();
    }
  };

  const handleCopy = async () => {
    if (!rendered) return;
    try {
      await copyCardToClipboard(rendered.blob);
      setCopyState({ status: "copied", forData: data, attempt: renderAttempt });
      onAction("copy");
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopyState(null);
      }, 2200);
    } catch {
      setCopyState({ status: "failed", forData: data, attempt: renderAttempt });
    }
  };

  function handleDownload() {
    if (!rendered) return;
    downloadCardPng(rendered.blob, filename);
    setDownloadDone(true);
    onAction("download");
    if (downloadTimerRef.current !== null) window.clearTimeout(downloadTimerRef.current);
    downloadTimerRef.current = window.setTimeout(() => {
      downloadTimerRef.current = null;
      setDownloadDone(false);
    }, 2200);
  }

  return (
    <Modal labelledBy={titleId} className="max-w-lg overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <ImageIcon className="h-5 w-5 shrink-0 text-gold" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id={titleId} className="font-display text-base font-bold text-ink">
                  {title}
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

          <div className="min-h-0 min-w-0 space-y-3 overflow-y-auto p-3 sm:p-4">
            {tallPreview && controls}
            <div className={tallPreview
              ? "mx-auto min-h-32 w-full max-w-[28rem] overflow-hidden border border-line bg-bg"
              : "mx-auto aspect-[4/5] w-full max-w-[min(26rem,41dvh)] overflow-hidden border border-line bg-bg"}>
              {rendered ? (
                <img
                  src={rendered.url}
                  alt={previewAlt}
                  className={tallPreview ? "block h-auto w-full" : "h-full w-full object-contain"}
                />
              ) : currentRender?.failed ? (
                <div role="alert" className="flex h-full min-h-32 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-red sm:text-sm">
                  <p>{t("สร้างรูปการ์ดไม่สำเร็จ ลองใหม่อีกครั้ง")}</p>
                  <button type="button" onClick={() => setRenderAttempt((attempt) => attempt + 1)} className="min-h-8 border border-line-strong px-3 text-ink hover:border-gold">
                    {t("ลองใหม่")}
                  </button>
                </div>
              ) : (
                <div role="status" className="flex h-full min-h-32 items-center justify-center font-mono text-xs text-muted">
                  {t("กำลังสร้างรูป...")}
                </div>
              )}
            </div>

            {!tallPreview && controls}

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
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 border border-gold bg-gold px-4 py-2 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:opacity-50 glow-gold"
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
                    : "border-gold bg-gold text-bg hover:bg-gold/90 glow-gold"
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
