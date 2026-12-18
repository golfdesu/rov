import { LockKeyhole } from "lucide-react";
import { useLanguage } from "../i18n/language";
import { CANONICAL_DRAFT_STEPS, type PredictQuota } from "../types/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { FREE_WEEKLY_PREDICT_LIMIT, isNetworkPredictQuota, predictQuotaRemainingText } from "../utils/gamePlanQuota";
import { navigateTo } from "../utils/navigation";

export function PredictQuotaCounter({ quota }: { quota: PredictQuota }) {
  const { t } = useLanguage();
  return <p className="min-w-0 shrink-0 px-2 py-0.5 text-[10px] text-muted">{predictQuotaRemainingText(t, quota)}</p>;
}

export default function PredictQuotaLock({ quota, onSignIn, practice }: { quota: PredictQuota; onSignIn?: () => void; practice?: boolean }) {
  const { t } = useLanguage();
  const guest = quota.scope === "day";
  const heading = isNetworkPredictQuota(quota)
    ? t("ใช้โควตา AI ของเครือข่ายครบ {0} ครั้งสำหรับวันนี้แล้ว", quota.limit)
    : t(guest ? "ใช้คำแนะนำ AI ครบสำหรับวันนี้แล้ว" : practice ? "ใช้คำแนะนำ AI สำหรับฝึกดราฟต์ครบโควตาแล้ว" : "ใช้คำแนะนำ AI ฟรีครบสัปดาห์นี้แล้ว");
  const detail = guest
    ? practice
      ? t("เข้าสู่ระบบฟรี เพื่อใช้คำแนะนำ AI ในโหมดฝึกดราฟต์")
      : t("เข้าสู่ระบบฟรี ใช้ได้ประมาณ {0} ดราฟต์ต่อสัปดาห์", Math.floor(FREE_WEEKLY_PREDICT_LIMIT / CANONICAL_DRAFT_STEPS.length))
    : t(practice
      ? "คำแนะนำ AI ตามโควตาฝึกดราฟต์รายสัปดาห์ · Pro ไม่จำกัด"
      : "รีเซ็ตวันจันทร์ · Pro ไม่จำกัด เริ่ม 19 บ./7 วัน");
  const openOffer = () => {
    captureAnalyticsEvent("plans_cta_clicked", { source: "predict_quota", reason: guest ? "sign_in" : "quota", offer: guest ? "sign_in" : "plans" });
    if (guest && onSignIn) onSignIn();
    else navigateTo("/plans");
  };
  return (
    <section className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border border-line bg-panel p-2" aria-live="polite">
      <LockKeyhole className="size-4 shrink-0 text-gold" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-ink">{heading}</p>
        <p className="text-[11px] text-muted">{detail}</p>
      </div>
      <button type="button" onClick={openOffer} className="min-h-8 shrink-0 border border-gold bg-gold px-2 text-xs font-semibold text-bg">
        {t(guest ? "เข้าสู่ระบบ" : "ดูแพ็ก")}
      </button>
    </section>
  );
}
