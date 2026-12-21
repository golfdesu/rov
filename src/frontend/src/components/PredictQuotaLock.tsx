import { LockKeyhole } from "lucide-react";
import { useLanguage } from "../i18n/language";
import { CANONICAL_DRAFT_STEPS, type PredictQuota } from "../types/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { trackTelemetryEvent } from "../utils/telemetry";
import { isNetworkPredictQuota, predictQuotaRemainingText } from "../utils/gamePlanQuota";
import { navigateTo } from "../utils/navigation";
import { proStarterBaht, proStarterPackage, usePlanCatalog } from "../utils/planCatalog";
import { Button } from "./ui/Button";

export function PredictQuotaCounter({ quota }: { quota: PredictQuota }) {
  const { t } = useLanguage();
  return <p className="min-w-0 shrink-0 px-2 py-0.5 text-[10px] text-muted">{predictQuotaRemainingText(t, quota)}</p>;
}

export default function PredictQuotaLock({ quota, onSignIn, practice }: { quota: PredictQuota; onSignIn?: () => void; practice?: boolean }) {
  const { t } = useLanguage();
  const catalog = usePlanCatalog();
  const guest = quota.scope === "day";
  const heading = isNetworkPredictQuota(quota)
    ? t("โควตา AI วันนี้ครบ {0} ครั้งแล้ว", quota.limit)
    : t(guest ? "ใช้คำแนะนำ AI ครบสำหรับวันนี้แล้ว" : practice ? "โควตา AI ฝึกดราฟต์ครบแล้ว" : "โควตา AI ฟรีครบสัปดาห์นี้แล้ว");
  const detail = guest
    ? practice
      ? t("ล็อกอินฟรีเพื่อใช้ AI ในฝึกดราฟต์")
      : t("ล็อกอินฟรี ใช้ได้ ~{0} ดราฟต์/สัปดาห์", Math.floor(catalog.limits.free_weekly_predict / CANONICAL_DRAFT_STEPS.length))
    : practice
      ? t("ตามโควตาฝึกสัปดาห์นี้ · Pro ไม่จำกัด")
      : t("รีเซ็ตจันทร์ · Pro ไม่จำกัด {0} บ./{1} วัน", proStarterBaht(catalog), proStarterPackage(catalog).days);
  const openOffer = () => {
    captureAnalyticsEvent("plans_cta_clicked", { source: "predict_quota", reason: guest ? "sign_in" : "quota", offer: guest ? "sign_in" : "plans" });
    trackTelemetryEvent("plans_cta_clicked", 1, false);
    if (guest && onSignIn) onSignIn();
    else navigateTo("/plans");
  };
  return (
    <section className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 bg-panel px-3 py-2.5" aria-live="polite">
      <LockKeyhole className="size-4 shrink-0 text-gold" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-display text-[13px] font-bold text-ink">{heading}</p>
        <p className="text-xs text-muted">{detail}</p>
      </div>
      <Button variant="primary" size="sm" onClick={openOffer} className="shrink-0">
        {t(guest ? "เข้าสู่ระบบ" : "ดูแพ็ก")}
      </Button>
    </section>
  );
}
