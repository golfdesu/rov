import { useEffect } from "react";
import { useLanguage } from "../../i18n/language";
import type { LiveRoomConfig, LiveRoomState } from "../../types/rooms";
import { registerDialog } from "../../utils/dialogRegistry";
import { LiveRoomSides } from "./LiveRoomSides";

interface Props {
  config: LiveRoomConfig;
  state: LiveRoomState;
  countdownMs: number;
}

/** Full-screen start countdown shown to every participant before the first turn of each game. */
export function LiveRoomCountdown({ config, state, countdownMs }: Props) {
  const { t } = useLanguage();
  useEffect(() => registerDialog("countdown"), []);
  const seconds = Math.max(1, Math.ceil(countdownMs / 1000));
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={t("ดราฟต์เริ่มใน {0} วินาที", seconds)}
      className="fixed inset-0 z-50 flex items-center justify-center overlay-scrim p-4"
    >
      <div className="w-full max-w-sm min-w-0 space-y-4 clip-chamfer border border-line-strong/80 bg-panel surface-overlay p-5 text-center">
        <p className="font-display text-sm font-semibold text-muted">{t("เกม {0} · เตรียมพร้อม", state.game_number)}</p>
        <p key={seconds} aria-hidden="true" className="animate-lock-in font-mono text-7xl font-bold tabular-nums text-gold">{seconds}</p>
        <LiveRoomSides config={config} blueTeam={state.blue_side_team} />
      </div>
    </div>
  );
}
