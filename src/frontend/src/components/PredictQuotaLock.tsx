import { LockKeyhole } from "lucide-react";
import { useLanguage } from "../i18n/language";
import type { PredictQuota } from "../types/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { navigateTo } from "../utils/navigation";

export default function PredictQuotaLock({ quota, onSignIn }: { quota: PredictQuota; onSignIn?: () => void }) {
  const { t } = useLanguage();
  const guest = quota.scope === "day";
  const openOffer = () => {
    captureAnalyticsEvent("plans_cta_clicked", { source: "predict_quota", reason: guest ? "sign_in" : "quota", offer: guest ? "sign_in" : "plans" });
    if (guest && onSignIn) onSignIn();
    else navigateTo("/plans");
  };
  return (
    <section className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border border-line bg-panel p-2" aria-live="polite">
      <LockKeyhole className="size-4 shrink-0 text-gold" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-ink">{t(guest ? "ใช้คำแนะนำ AI ครบสำหรับวันนี้แล้ว" : "ใช้คำแนะนำ AI ฟรีครบสัปดาห์นี้แล้ว")}</p>
        <p className="text-[11px] text-muted">{t(guest ? "เข้าสู่ระบบฟรี ใช้ได้ประมาณ 20 ดราฟต์ต่อสัปดาห์" : "รีเซ็ตวันจันทร์ · Pro ไม่จำกัด เริ่ม 19 บ./7 วัน")}</p>
      </div>
      <button type="button" onClick={openOffer} className="min-h-8 shrink-0 border border-gold bg-gold px-2 text-xs font-semibold text-bg">
        {t(guest ? "เข้าสู่ระบบ" : "ดูแพ็ก")}
      </button>
    </section>
  );
}
