import { Lock } from "lucide-react";
import { useLanguage } from "../i18n/language";
import { StableButtonLabel } from "./StableButtonLabel";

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
              ? t("ใช้โควต้าซ้อมครบ 35 เกมสัปดาห์นี้แล้ว")
              : t("ครบโควต้าทดลองซ้อม 3 เกมสัปดาห์นี้แล้ว")}
          </p>
          <p className="text-[11px] text-muted sm:text-xs">
            {isAuthenticated
              ? t("รีเซ็ตในอีก {0} (วันจันทร์ 00:00 น.) · ซื้อแพ็ก Pro เริ่มต้น 19฿ / 7 วัน เพื่อซ้อมกับ AI ได้ไม่จำกัด", resetCountdown)
              : t("รีเซ็ตในอีก {0} (วันจันทร์ 00:00 น.) · เข้าสู่ระบบฟรีเพื่อรับโควต้า 35 เกม/สัปดาห์ หรือซื้อแพ็ก Pro เพื่อเล่นไม่จำกัด", resetCountdown)}
          </p>
        </div>
      </div>

      {isAuthenticated ? (
        onOpenPlans && (
          <button
            type="button"
            onClick={onOpenPlans}
            className="inline-flex min-h-8 shrink-0 items-center justify-center border border-gold bg-gold px-3.5 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 glow-gold"
          >
            <StableButtonLabel message="ซื้อแพ็ก Pro" />
          </button>
        )
      ) : (
        onOpenAuthModal && (
          <button
            type="button"
            onClick={onOpenAuthModal}
            className="inline-flex min-h-8 shrink-0 items-center justify-center border border-gold bg-gold px-3.5 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 glow-gold"
          >
            <StableButtonLabel message="เข้าสู่ระบบฟรี" />
          </button>
        )
      )}
    </section>
  );
}
