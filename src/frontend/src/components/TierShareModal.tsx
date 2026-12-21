import { useMemo, useState } from "react";
import { useLanguage } from "../i18n/language";
import type { Hero } from "../types/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { trackTelemetryEvent } from "../utils/telemetry";
import type { CustomTierRow } from "../utils/customTierList";
import { renderTierShareCard, type TierShareCardData } from "../utils/tierShareCard";
import { ShareCardModal } from "./ShareCardModal";

interface TierShareModalProps {
  title: string;
  subtitle: string;
  rows: CustomTierRow[];
  heroMap: Map<string, Hero>;
  onClose: () => void;
}

function buildFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug ? `minidraft-tier-${slug}.png` : "minidraft-tier-list.png";
}

export function TierShareModal({ title, subtitle, rows, heroMap, onClose }: TierShareModalProps) {
  const { language, t } = useLanguage();
  const [showHeroNames, setShowHeroNames] = useState(true);

  const cardData = useMemo<TierShareCardData>(
    () => ({
      title,
      subtitle,
      rows,
      heroMap,
      showHeroNames,
      language,
    }),
    [heroMap, language, rows, showHeroNames, subtitle, title],
  );

  const controls = (
    <label className="inline-flex min-h-8 items-center gap-2 text-xs text-ink">
      <input
        type="checkbox"
        checked={showHeroNames}
        onChange={(event) => setShowHeroNames(event.target.checked)}
        className="size-4 accent-gold"
      />
      {t("แสดงชื่อฮีโร่ในการ์ด")}
    </label>
  );

  return (
    <ShareCardModal
      data={cardData}
      renderCard={renderTierShareCard}
      filename={buildFilename(title)}
      title={t("แชร์การ์ด Tier List")}
      previewAlt={t("ตัวอย่างการ์ด Tier List")}
      onClose={onClose}
      onAction={(action) => {
        captureAnalyticsEvent("feat_share_card", { mode: "tier_list", action });
        trackTelemetryEvent("feat_share_card", 1, false);
      }}
      controls={controls}
      tallPreview
    />
  );
}
