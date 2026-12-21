import { useMemo, useState } from "react";
import { useLanguage } from "../i18n/language";
import { captureAnalyticsEvent } from "../utils/analytics";
import { trackTelemetryEvent } from "../utils/telemetry";
import { type DraftShareCardData, renderDraftShareCard } from "../utils/draftShareCard";
import { ShareCardModal } from "./ShareCardModal";

interface DraftShareModalProps {
  data: DraftShareCardData;
  onClose: () => void;
}

export function DraftShareModal({ data, onClose }: DraftShareModalProps) {
  const { t } = useLanguage();
  const [showTeamNames, setShowTeamNames] = useState(false);
  const [showEstimate, setShowEstimate] = useState(true);
  const hideTeamNames = Boolean(data.isTeamHistory && !showTeamNames);
  const cardData = useMemo(() => ({
    ...data,
    blueTeamName: hideTeamNames ? "" : data.blueTeamName,
    redTeamName: hideTeamNames ? "" : data.redTeamName,
    contextLabel: hideTeamNames ? undefined : data.contextLabel,
    blueWinRate: showEstimate ? data.blueWinRate : null,
  }), [data, hideTeamNames, showEstimate]);

  const gameSuffix = data.gameLabel.match(/[0-9]+/g)?.join("-") ?? "card";
  const controls = (data.isTeamHistory || (data.mode === "draft" && data.blueWinRate !== null)) && (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
      {data.isTeamHistory && (
        <label className="inline-flex min-h-8 items-center gap-2">
          <input type="checkbox" checked={showTeamNames} onChange={(event) => setShowTeamNames(event.target.checked)} className="size-4 accent-gold" />
          {t("แสดงชื่อทีมและแมตช์")}
        </label>
      )}
      {data.mode === "draft" && data.blueWinRate !== null && (
        <label className="inline-flex min-h-8 items-center gap-2">
          <input type="checkbox" checked={showEstimate} onChange={(event) => setShowEstimate(event.target.checked)} className="size-4 accent-gold" />
          {t("แสดงค่าประเมินจาก AI")}
        </label>
      )}
    </div>
  );

  return (
    <ShareCardModal
      data={cardData}
      renderCard={renderDraftShareCard}
      filename={`minidraft-${data.mode}-${gameSuffix}.png`}
      title={t("แชร์การ์ดดราฟต์")}
      previewAlt={t("ตัวอย่างการ์ดดราฟต์")}
      onClose={onClose}
      onAction={(action) => {
        captureAnalyticsEvent("feat_share_card", { mode: data.mode, action });
        trackTelemetryEvent("feat_share_card", 1, false);
      }}
      controls={controls}
    />
  );
}
