import { LayoutGrid, Sparkles, Users } from "lucide-react";
import { useLanguage } from "../i18n/language";
import { displayName } from "../utils/heroNames";
import type { MobileDraftView } from "./DraftBoardWorkspace";
import { StableButtonLabel } from "./StableButtonLabel";

const MOBILE_TAB_CLASS =
  "flex min-h-10 min-w-0 items-center justify-center gap-1 px-1.5 py-2 font-display text-[11px] font-bold tracking-wide transition-colors sm:flex-col sm:gap-0.5 sm:text-xs";

export interface DraftBoardMobileNavProps {
  mobileView: MobileDraftView;
  setMobileView: (view: MobileDraftView) => void;
  setIsGamePlanOpen: (open: boolean) => void;
  assistantEnabled: boolean;
  topRecommendation?: string;
  heroesCount: number;
  usedBoardCount: number;
}

export function DraftBoardMobileNav({
  mobileView,
  setMobileView,
  setIsGamePlanOpen,
  assistantEnabled,
  topRecommendation,
  heroesCount,
  usedBoardCount,
}: DraftBoardMobileNavProps) {
  const { t } = useLanguage();
  return (
    <footer
      aria-label={t("มุมมองมือถือ")}
      className="grid shrink-0 grid-cols-3 border-t border-line bg-panel md:hidden"
    >
      <button
        type="button"
        onClick={() => {
          setMobileView("draft");
          setIsGamePlanOpen(false);
        }}
        className={`${MOBILE_TAB_CLASS} ${
          mobileView === "draft"
            ? "border-t-2 border-gold bg-gold/10 text-gold"
            : "border-t-2 border-transparent text-muted hover:text-ink"
        }`}
      >
        <LayoutGrid className="h-4 w-4 shrink-0 sm:h-4.5 sm:w-4.5" aria-hidden="true" />
        <span className="min-w-0 truncate text-center sm:w-full">
          <StableButtonLabel message="ฮีโร่" /> ({heroesCount})
        </span>
      </button>

      <button
        type="button"
        onClick={() => setMobileView("ai")}
        className={`${MOBILE_TAB_CLASS} ${
          mobileView === "ai"
            ? "border-t-2 border-gold bg-gold/10 text-gold"
            : "border-t-2 border-transparent text-muted hover:text-ink"
        }`}
      >
        <Sparkles className="h-4 w-4 shrink-0 sm:h-4.5 sm:w-4.5" />
        <span className="min-w-0 truncate text-center sm:w-full">
          {!assistantEnabled
            ? t("ปิดตัวช่วยอยู่")
            : topRecommendation
              ? `AI #1: ${displayName(topRecommendation)}`
              : t("วิเคราะห์ AI")}
        </span>
      </button>

      <button
        type="button"
        onClick={() => setMobileView("teams")}
        aria-label={t("กระดาน & แบน ({0})", usedBoardCount)}
        className={`${MOBILE_TAB_CLASS} ${
          mobileView === "teams"
            ? "border-t-2 border-gold bg-gold/10 text-gold"
            : "border-t-2 border-transparent text-muted hover:text-ink"
        }`}
      >
        <Users className="h-4 w-4 shrink-0 sm:h-4.5 sm:w-4.5" />
        <span className="min-w-0 truncate text-center sm:hidden">
          <StableButtonLabel message="กระดาน" /> ({usedBoardCount})
        </span>
        <span className="hidden w-full truncate text-center sm:block">
          {t("กระดาน & แบน ({0})", usedBoardCount)}
        </span>
      </button>
    </footer>
  );
}
