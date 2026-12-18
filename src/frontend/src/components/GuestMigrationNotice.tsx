import { X } from "lucide-react";
import { useLanguage } from "../i18n/language";

/** Shown after sign-in when a full account history left some guest games in guest storage. */
export default function GuestMigrationNotice({ onClose }: { onClose: () => void }) {
  const { t } = useLanguage();
  return (
    <div role="status" className="fixed inset-x-3 bottom-4 z-50 mx-auto flex max-w-md items-center gap-2 border border-gold/40 bg-panel p-3 text-sm text-ink shadow-lg">
      <span>{t("ประวัติในบัญชีเต็ม เกมที่ยังย้ายไม่ได้ยังอยู่ในโหมด Guest")}</span>
      <button type="button" onClick={onClose} aria-label={t("ปิด")} className="ml-auto h-8 w-8 shrink-0 text-dim hover:text-ink"><X size={18} /></button>
    </div>
  );
}
