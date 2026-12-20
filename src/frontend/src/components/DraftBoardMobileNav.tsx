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

/** Phone view switch (heroes / AI / board), small enough to share the win-rate row so the hero grid keeps its height. */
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
  const aiLabel = !assistantEnabled
    ? t("ปิดตัวช่วยอยู่")
    : topRecommendation
      ? `AI #1: ${displayName(topRecommendation)}`
      : t("วิเคราะห์ AI");
  const items: { key: MobileDraftView; label: string; icon: typeof Grid2x2; count?: number }[] = [
    { key: "draft", label: `${t("ฮีโร่")} (${heroesCount})`, icon: Grid2x2 },
    { key: "ai", label: aiLabel, icon: Sparkles },
    { key: "teams", label: t("กระดาน & แบน ({0})", usedBoardCount), icon: Users, count: usedBoardCount },
  ];

  return (
    <fieldset aria-label={t("มุมมองมือถือ")} className="m-0 flex min-w-0 shrink-0 items-center gap-0.5 clip-chamfer-sm border-0 bg-bg/60 p-0.5 md:hidden">
      {items.map(({ key, label, icon: Icon, count }) => {
        const active = mobileView === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            aria-label={label}
            title={label}
            onClick={() => {
              setMobileView(key);
              if (key === "draft") setIsGamePlanOpen(false);
            }}
            className={`inline-flex h-7 min-w-7 items-center justify-center gap-0.5 clip-chamfer-sm px-1 font-mono min-[360px]:min-w-8 min-[360px]:px-1.5 text-[10px] font-bold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
              active ? "bg-gold text-bg" : "text-muted hover:bg-white/[0.08] hover:text-ink"
            }`}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            {count ? <span aria-hidden="true">{count}</span> : null}
          </button>
        );
      })}
    </fieldset>
  );
}
