import { useCallback, useMemo } from "react";
import { useLanguage } from "../../i18n/language";
import { captureAnalyticsEvent } from "../../utils/analytics";
import { renderScrimShareCard, type ScrimShareCardData } from "../../utils/scrimShareCard";
import { trackTelemetryEvent } from "../../utils/telemetry";
import { ShareCardModal } from "../ShareCardModal";

interface ScrimShareModalProps {
  data: ScrimShareCardData;
  onClose: () => void;
}

export function ScrimShareModal({ data, onClose }: ScrimShareModalProps) {
  const { t } = useLanguage();

  const filename = useMemo(() => {
    const clean = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^a-z0-9ก-๙_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "scrim";
    return `minidraft-analytics-${clean(data.title)}.png`;
  }, [data.title]);

  const handleAction = useCallback(
    (action: "native_share" | "copy" | "download") => {
      captureAnalyticsEvent("feat_share_scrim_card", { mode: data.mode, action });
      trackTelemetryEvent("feat_share_scrim_card", 1, false);
    },
    [data.mode],
  );

  return (
    <ShareCardModal
      data={data}
      renderCard={renderScrimShareCard}
      filename={filename}
      title={t("แชร์การ์ดสถิติ")}
      previewAlt={t("ตัวอย่างการ์ดสถิติ")}
      onClose={onClose}
      onAction={handleAction}
    />
  );
}
