import { useMemo, useState } from "react";
import { useLanguage } from "../i18n/language";
import { captureAnalyticsEvent } from "../utils/analytics";
import { MAX_SERIES_SHARE_GAMES, renderSeriesShareCard, type SeriesShareCardData } from "../utils/seriesShareCard";
import { ShareCardModal } from "./ShareCardModal";

export function SeriesShareModal({ data, onClose }: {
  data: SeriesShareCardData;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const [showTeamNames, setShowTeamNames] = useState(false);
  const [showBans, setShowBans] = useState(data.showBans);
  const cardData = useMemo(() => ({ ...data, showTeamNames, showBans }), [data, showTeamNames, showBans]);
  const count = Math.min(data.games.length, MAX_SERIES_SHARE_GAMES);
  return (
    <ShareCardModal
      data={cardData}
      renderCard={renderSeriesShareCard}
      filename={`minidraft-series-${count}g.png`}
      title={t("แชร์ซีรีส์")}
      previewAlt={t("ตัวอย่างการ์ดซีรีส์")}
      onClose={onClose}
      onAction={(action) => captureAnalyticsEvent("feat_share_card", { mode: "series", games: data.games.length, action })}
      tallPreview
      controls={(
        <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
          {data.isTeamHistory && (
            <label className="inline-flex min-h-8 min-w-0 items-center gap-2">
              <input type="checkbox" checked={showTeamNames} onChange={(event) => setShowTeamNames(event.target.checked)} className="size-4 shrink-0 accent-gold" />
              {t("แสดงชื่อทีมและซีรีส์")}
            </label>
          )}
          <label className="inline-flex min-h-8 min-w-0 items-center gap-2">
            <input type="checkbox" checked={showBans} onChange={(event) => setShowBans(event.target.checked)} className="size-4 shrink-0 accent-gold" />
            {t("แสดงตัวแบนแต่ละเกม")}
          </label>
        </div>
      )}
    />
  );
}
