import { Grid2x2, Sparkles, Users } from "@keyline-icons/react/sharp";
import { useLanguage } from "../i18n/language";
import { displayName } from "../utils/heroNames";
import type { MobileDraftView } from "./DraftBoardWorkspace";
import { StableButtonLabel } from "./StableButtonLabel";

const MOBILE_TAB_CLASS =
  "flex min-h-8 min-w-0 items-center justify-center gap-1 clip-chamfer-sm px-2 py-1 font-display text-[11px] font-semibold transition-colors";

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
    <div
      role="tablist"
      aria-label={t("มุมมองมือถือ")}
      className="shrink-0 border-b border-line bg-bg/90 px-2 py-1.5 backdrop-blur-sm md:hidden"
    >
      <div className="grid grid-cols-3 gap-1 clip-chamfer-sm bg-panel-2 p-1">
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === "draft"}
          onClick={() => {
            setMobileView("draft");
            setIsGamePlanOpen(false);
          }}
          className={`${MOBILE_TAB_CLASS} ${
            mobileView === "draft"
              ? "bg-ink text-bg"
              : "text-muted hover:text-ink"
          }`}
        >
          <Grid2x2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate text-center">
            <StableButtonLabel message="ฮีโร่" /> ({heroesCount})
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mobileView === "ai"}
          onClick={() => setMobileView("ai")}
          className={`${MOBILE_TAB_CLASS} ${
            mobileView === "ai"
              ? "bg-ink text-bg"
              : "text-muted hover:text-ink"
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate text-center">
            {!assistantEnabled
              ? t("ปิดตัวช่วยอยู่")
              : topRecommendation
                ? `AI #1: ${displayName(topRecommendation)}`
                : t("วิเคราะห์ AI")}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mobileView === "teams"}
          onClick={() => setMobileView("teams")}
          aria-label={t("กระดาน & แบน ({0})", usedBoardCount)}
          className={`${MOBILE_TAB_CLASS} ${
            mobileView === "teams"
              ? "bg-ink text-bg"
              : "text-muted hover:text-ink"
          }`}
        >
          <Users className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate text-center sm:hidden">
            <StableButtonLabel message="กระดาน" /> ({usedBoardCount})
          </span>
          <span className="hidden w-full truncate text-center sm:block">
            {t("กระดาน & แบน ({0})", usedBoardCount)}
          </span>
        </button>
      </div>
    </div>
  );
}
