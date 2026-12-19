import { Pause, Play, RotateCcw, Save, SkipForward, Undo } from "@keyline-icons/react/sharp";
import { useState } from "react";
import { useLanguage } from "../../i18n/language";
import type { LiveRoomConfig, LiveRoomState } from "../../types/rooms";
import { StableButtonLabel } from "../StableButtonLabel";
import { Button } from "../ui/Button";

interface LiveRoomHostBarProps {
  config: LiveRoomConfig;
  state: LiveRoomState;
  savedCount: number;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onUndo: () => void;
  onFinishGame: (winnerSide: "blue" | "red") => void;
  onNextGame: (swapSides: boolean) => void;
  onSaveHistory: () => void;
}

export function LiveRoomHostBar({
  config,
  state,
  savedCount,
  onStart,
  onPause,
  onResume,
  onUndo,
  onFinishGame,
  onNextGame,
  onSaveHistory,
}: LiveRoomHostBarProps) {
  const { t } = useLanguage();
  const [swapSides, setSwapSides] = useState(false);

  const currentRecorded = state.games.length >= state.game_number;
  const canNextGame = state.status === "game_complete" && currentRecorded && state.game_number < config.best_of;
  const canUndo =
    (state.status === "drafting" || state.status === "paused" || (state.status === "game_complete" && !currentRecorded)) &&
    state.step_index > 0;
  const blueTeamName = state.blue_side_team === "A" ? config.team_a_name : config.team_b_name;
  const redTeamName = state.blue_side_team === "A" ? config.team_b_name : config.team_a_name;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 clip-chamfer surface-card border border-line/60 bg-panel px-3 py-2 text-xs">
      {state.status === "lobby" && (
        <Button size="toolbar" variant="primary" icon={Play} onClick={onStart}>
          <StableButtonLabel message="เริ่มดราฟต์ทันที" />
        </Button>
      )}

      {state.status === "drafting" && (
        <Button size="toolbar" icon={Pause} onClick={onPause}>
          <StableButtonLabel message="พักเวลา" />
        </Button>
      )}

      {state.status === "paused" && (
        <Button size="toolbar" variant="secondary" icon={Play} onClick={onResume}>
          <StableButtonLabel message="ดำเนินต่อ" />
        </Button>
      )}

      {canUndo && (
        <Button size="toolbar" icon={Undo} onClick={onUndo}>
          <StableButtonLabel message="ย้อนกลับ" />
        </Button>
      )}

      {state.status === "game_complete" && !currentRecorded && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-display text-muted">{t("บันทึกผู้ชนะ")}</span>
          <Button size="sm" className="max-w-full" onClick={() => onFinishGame("blue")}>
            <span className="min-w-0 break-words font-brand text-blue">{blueTeamName}</span>
          </Button>
          <Button size="sm" className="max-w-full" onClick={() => onFinishGame("red")}>
            <span className="min-w-0 break-words font-brand text-red">{redTeamName}</span>
          </Button>
        </div>
      )}

      {canNextGame && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-7 items-center gap-1.5 font-display text-muted">
            <input
              type="checkbox"
              checked={swapSides}
              onChange={(e) => setSwapSides(e.target.checked)}
              className="size-3.5 clip-chamfer-sm accent-gold"
            />
            <span>{t("สลับฝั่ง")}</span>
          </label>
          <Button size="toolbar" variant="primary" icon={SkipForward} onClick={() => { onNextGame(swapSides); setSwapSides(false); }}>
            <StableButtonLabel message="เริ่มเกมถัดไป" />
          </Button>
        </div>
      )}

      {state.games.length > 0 && (
        <Button size="toolbar" variant={state.status === "series_complete" ? "primary" : "ghost"} bold icon={Save} onClick={onSaveHistory}>
          <StableButtonLabel
            message={savedCount === state.games.length ? ["บันทึกแล้ว ({0})", savedCount] : "บันทึกลงประวัติ"}
            alternatives={["บันทึกลงประวัติ", ["บันทึกแล้ว ({0})", state.games.length]]}
          />
        </Button>
      )}

      {state.status === "paused" && (
        <span className="ml-auto inline-flex items-center gap-1 clip-chamfer-sm bg-gold/10 px-1.5 py-0.5 font-brand text-[11px] font-semibold text-gold">
          <RotateCcw className="size-3" aria-hidden="true" />
          {t("หยุดชั่วคราว")}
        </span>
      )}
    </div>
  );
}
