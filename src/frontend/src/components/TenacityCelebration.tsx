import { Trophy, X } from "@keyline-icons/react/sharp";
import { useState } from "react";
import { useLanguage } from "../i18n/language";
import { browserStorage } from "../utils/storage";
import { Button } from "./ui/Button";

/** Authoritative end of the Tenacity AIC 2026 championship celebration & 5-day gift claim window. */
export const TENACITY_CELEBRATION_ENDS_AT_MS = Date.parse("2027-01-02T23:59:59+07:00");

const BANNER_DISMISSED_KEY = "minidraft_celebration_tenacity_aic_2026_banner_v1";

export function isTenacityCelebrationActive(nowMs: number = Date.now()): boolean {
  return nowMs < TENACITY_CELEBRATION_ENDS_AT_MS;
}

function readBannerDismissed(): boolean {
  try {
    return browserStorage.getItem(BANNER_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

interface TenacityCelebrationBannerProps {
  isAuthenticated: boolean;
  /** True on full-height mobile draft/practice/room boards so the hero grid never loses vertical pixels. */
  compactBoard: boolean;
  onClaim: () => void;
}

export function TenacityCelebrationBanner({
  isAuthenticated,
  compactBoard,
  onClaim,
}: TenacityCelebrationBannerProps) {
  const { t } = useLanguage();
  const [dismissed, setDismissed] = useState(readBannerDismissed);

  if (dismissed || !isTenacityCelebrationActive()) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      browserStorage.setItem(BANNER_DISMISSED_KEY, "1");
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  };

  return (
    <div
      role="region"
      aria-label={t("ฉลองแชมป์ AIC 2026")}
      className={`${compactBoard ? "hidden lg:flex" : "flex"} shrink-0 items-center justify-between gap-2 border-b border-gold/35 bg-gradient-to-r from-gold/15 via-gold/10 to-amber-500/15 px-3 py-1 text-xs text-ink sm:px-4`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Trophy className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
        <p className="min-w-0 truncate font-display font-semibold text-ink">
          {t("ฉลอง Tenacity แชมป์ AIC 2026 · แจกฟรี 7 วัน (กดรับภายใน 2 ม.ค.)")}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" onClick={onClaim} variant="primary" size="sm">
          {isAuthenticated ? t("รับของขวัญ") : t("เข้าสู่ระบบเพื่อรับ")}
        </Button>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("ปิด")}
          className="inline-flex h-7 w-7 items-center justify-center clip-chamfer-sm border border-transparent bg-panel-2/80 text-muted transition-colors hover:text-ink"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
