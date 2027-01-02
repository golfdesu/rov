import { Info, X } from "@keyline-icons/react/sharp";
import { useLanguage } from "../i18n/language";

/** Shown after sign-in when a full account history left some guest games in guest storage. */
export default function GuestMigrationNotice({ onClose }: { onClose: () => void }) {
  const { t } = useLanguage();
  return (
    <div className="pointer-events-none fixed inset-x-3 top-[max(4rem,calc(env(safe-area-inset-top)+3.75rem))] z-50 flex justify-center">
      <div role="status" className="pointer-events-auto flex max-w-md items-center gap-2.5 bg-panel px-3 py-2 text-xs text-ink surface-overlay">
        <Info className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
        <span className="min-w-0 flex-1">{t("ประวัติในบัญชีเต็ม เกมที่ยังย้ายไม่ได้ยังอยู่ในโหมด Guest")}</span>
        <button type="button" onClick={onClose} aria-label={t("ปิด")}
          className="grid size-8 shrink-0 place-items-center text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-gold">
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
