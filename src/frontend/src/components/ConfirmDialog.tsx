import { type Message, useLanguage } from "../i18n/language";
import { AlertTriangle, X } from "lucide-react";
import { useId } from "react";
import { createPortal } from "react-dom";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: Message;
  cancelLabel?: Message;
  discardAction?: { label: Message; onClick: () => void };
  tone?: "gold" | "danger";
  dangerTextOnly?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** In-theme dark broadcast confirmation dialog replacing native browser confirm(). */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = "ยืนยัน",
  cancelLabel = "ยกเลิก",
  discardAction,
  tone = "gold",
  dangerTextOnly = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const isDanger = tone === "danger";
  const confirmTone = !isDanger
    ? "border border-gold bg-gold text-bg hover:bg-gold/90 glow-gold"
    : dangerTextOnly
      ? "text-red hover:brightness-125"
      : "border border-red bg-red text-ink hover:bg-red/90";

  return createPortal(
    <Modal
      labelledBy={titleId}
      onClose={onCancel}
      className="max-w-md overflow-hidden [clip-path:none]"
    >
      {(requestClose) => (
        <>
      <div className={`h-0.5 w-full ${isDanger ? "bg-red" : "bg-gold"}`} />
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded border ${
              isDanger ? "border-red/50 bg-red/15 text-red" : "border-gold/50 bg-gold/15 text-gold"
            }`}
          >
            <AlertTriangle className="h-4 w-4" />
          </div>
          <h2 id={titleId} className="font-display text-sm font-bold break-words text-ink">
            {title}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => requestClose()}
          aria-label={t("ปิด")}
          className="min-h-7 min-w-7 shrink-0 rounded p-1 text-dim transition-colors hover:bg-panel-2 hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="px-5 py-4">
        <p className="whitespace-pre-line text-xs leading-relaxed text-muted sm:text-[13px]">{message}</p>
      </div>

      <div
        className={`flex flex-wrap items-center justify-end gap-2.5 border-t border-line bg-bg/70 px-5 py-3 ${
          discardAction ? "max-sm:grid max-sm:grid-cols-2" : ""
        }`}
      >
        {discardAction && (
          <button
            type="button"
            onClick={discardAction.onClick}
            className={`min-h-9 px-3 py-1.5 font-display text-xs font-semibold text-red transition-[background-color,filter] focus-visible:outline-2 focus-visible:outline-gold sm:mr-auto max-sm:order-last max-sm:col-span-2 max-sm:w-full ${dangerTextOnly ? "hover:brightness-125" : "border border-red/40 bg-red/10 hover:bg-red/20"}`}
          >
            <StableButtonLabel message={discardAction.label} />
          </button>
        )}
        <button
          type="button"
          onClick={() => requestClose()}
          className={`min-h-9 border border-line-strong bg-panel px-4 py-1.5 font-display text-xs font-semibold text-muted transition-colors hover:border-ink/40 hover:text-ink ${
            discardAction ? "max-sm:w-full" : ""
          }`}
        >
          <StableButtonLabel message={cancelLabel} />
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className={`min-h-9 px-4 py-1.5 font-display text-xs font-bold transition-[background-color,filter] focus-visible:outline-2 focus-visible:outline-gold ${discardAction ? "max-sm:w-full" : ""} ${confirmTone}`}
        >
          <StableButtonLabel message={confirmLabel} />
        </button>
      </div>
        </>
      )}
    </Modal>,
    document.body,
  );
}
