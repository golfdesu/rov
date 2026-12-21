import { Lock } from "lucide-react";
import { useLanguage } from "../i18n/language";
import { proStarterBaht, proStarterPackage, usePlanCatalog } from "../utils/planCatalog";
import { StableButtonLabel } from "./StableButtonLabel";
import { Button } from "./ui/Button";

interface PracticeQuotaBannerProps {
  isAuthenticated: boolean;
  resetCountdown: string;
  onOpenAuthModal?: () => void;
  onOpenPlans?: () => void;
}

export function PracticeQuotaBanner({
  isAuthenticated,
  resetCountdown,
  onOpenAuthModal,
  onOpenPlans,
}: PracticeQuotaBannerProps) {
  const { t } = useLanguage();
  const catalog = usePlanCatalog();
  const weeklyLimit = catalog.limits.free_weekly_practice;
  const guestWeeklyLimit = catalog.limits.guest_weekly_practice;
  const starterBaht = proStarterBaht(catalog);
  const starterDays = proStarterPackage(catalog).days;

  return (
    <section
      role="alert"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border border-transparent bg-gold/10 px-3 py-2.5 sm:px-4"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <Lock className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-display text-xs font-bold text-ink sm:text-sm">
            {isAuthenticated
              ? t("ใช้โควต้าซ้อมครบ {0} เกมสัปดาห์นี้แล้ว", weeklyLimit)
              : t("ครบโควต้าทดลองซ้อม {0} เกมสัปดาห์นี้แล้ว", guestWeeklyLimit)}
          </p>
          <p className="text-[11px] text-muted sm:text-xs">
            {isAuthenticated
              ? t("รีเซ็ตในอีก {0} (วันจันทร์ 00:00 น.) · ซื้อแพ็ก Pro เริ่มต้น {1}฿ / {2} วัน เพื่อซ้อมกับ AI ได้ไม่จำกัด", resetCountdown, starterBaht, starterDays)
              : t("รีเซ็ตในอีก {0} (วันจันทร์ 00:00 น.) · เข้าสู่ระบบฟรีเพื่อรับโควต้า {1} เกม/สัปดาห์ หรือซื้อแพ็ก Pro เพื่อเล่นไม่จำกัด", resetCountdown, weeklyLimit)}
          </p>
        </div>
      </div>

      {isAuthenticated ? (
        onOpenPlans && (
          <Button
            type="button"
            onClick={onOpenPlans}
            variant="primary" size="sm" className="shrink-0"
          >
            <StableButtonLabel message="ซื้อแพ็ก Pro" />
          </Button>
        )
      ) : (
        onOpenAuthModal && (
          <Button
            type="button"
            onClick={onOpenAuthModal}
            variant="primary" size="sm" className="shrink-0"
          >
            <StableButtonLabel message="เข้าสู่ระบบฟรี" />
          </Button>
        )
      )}
    </section>
  );
}
