import { Tabs } from "./ui/Tabs";
import { Grid2x2, Sparkles, Users } from "@keyline-icons/react/sharp";
import { useLanguage } from "../i18n/language";
import { displayName } from "../utils/heroNames";
import type { MobileDraftView } from "./DraftBoardWorkspace";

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
    <div className="shrink-0 border-t border-line bg-bg/95 px-2 pt-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))] md:hidden">
      <Tabs<MobileDraftView>
        items={[
          {
            key: "draft",
            label: <>
              <Grid2x2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate text-center">{t("ฮีโร่")} ({heroesCount})</span>
            </>,
          },
          {
            key: "ai",
            label: <>
              <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate text-center">
                {!assistantEnabled
                  ? t("ปิดตัวช่วยอยู่")
                  : topRecommendation
                    ? `AI #1: ${displayName(topRecommendation)}`
                    : t("วิเคราะห์ AI")}
              </span>
            </>,
          },
          {
            key: "teams",
            ariaLabel: t("กระดาน & แบน ({0})", usedBoardCount),
            label: <>
              <Users className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate text-center sm:hidden">{t("กระดาน")} ({usedBoardCount})</span>
              <span className="hidden min-w-0 truncate text-center sm:block">{t("กระดาน & แบน ({0})", usedBoardCount)}</span>
            </>,
          },
        ]}
        value={mobileView}
        onChange={(view) => {
          setMobileView(view);
          if (view === "draft") setIsGamePlanOpen(false);
        }}
        label={t("มุมมองมือถือ")}
        size="sm"
        className="border-b-0"
        tabClassName="min-w-0 flex-1 shrink! px-1.5! text-[11px]!"
      />
    </div>
  );
}
