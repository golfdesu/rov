import { useEffect } from "react";
import { createPortal } from "react-dom";
import { CircleCheck as CheckCircle2, X } from "@keyline-icons/react/sharp";
import { useLanguage } from "../i18n/language";
import { proStarterPackage, usePlanCatalog } from "../utils/planCatalog";
import { Button } from "./ui/Button";

export type DraftSavedOffer = "sign_in" | "plans" | null;

interface DraftSavedToastProps {
  gameNumber: number;
  /** Personal history usage, shown only with an offer. */
  used: number;
  limit: number;
  offer: DraftSavedOffer;
  onAction: () => void;
  onClose: () => void;
}

const VISIBLE_MS = 6000;

/** Confirms a saved game. Once a day a Guest or Free account also sees its history usage and one upgrade step. */
export function DraftSavedToast({ gameNumber, used, limit, offer, onAction, onClose }: DraftSavedToastProps) {
  const { t } = useLanguage();
  const catalog = usePlanCatalog();
  const starter = proStarterPackage(catalog);

  useEffect(() => {
    const timer = window.setTimeout(onClose, offer ? VISIBLE_MS : VISIBLE_MS / 2);
    return () => window.clearTimeout(timer);
  }, [offer, onClose]);

  return createPortal(
    <div className="pointer-events-none fixed inset-x-3 top-[max(4rem,calc(env(safe-area-inset-top)+3.75rem))] z-50 flex justify-center">
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex max-w-md items-center gap-2.5 bg-panel px-3 py-2 text-xs text-ink surface-overlay"
      >
        <CheckCircle2 className="size-3.5 shrink-0 text-good" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{t("บันทึกเกม {0} แล้ว", gameNumber)}</span>
          {offer && (
            <span className="block text-muted">
              {t("ใช้ไป {0}/{1} เกม", used, limit)} ·{" "}
              {offer === "sign_in"
                ? t("เข้าสู่ระบบฟรี เก็บได้ {0} เกมและซิงก์ข้ามเครื่อง", catalog.limits.free_history)
                : t("Pro เก็บได้ {0} เกม เริ่ม {1} บ./{2} วัน", catalog.limits.paid_history, Math.round(starter.amount / 100), starter.days)}
            </span>
          )}
        </span>
        {offer && (
          <Button variant="primary" size="sm" onClick={onAction} className="shrink-0">
            {offer === "sign_in" ? t("เข้าสู่ระบบ") : t("ดูแพ็ก")}
          </Button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={t("ปิดการแจ้งเตือน")}
          className="grid size-8 shrink-0 place-items-center text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
