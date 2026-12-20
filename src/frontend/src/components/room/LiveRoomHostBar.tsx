import { Pause, Play, RotateCcw, Undo } from "@keyline-icons/react/sharp";
import { useLanguage } from "../../i18n/language";
import type { LiveRoomState, RoomYou } from "../../types/rooms";
import { canOwnerAct, canPause } from "../../utils/liveRoomPermissions";
import { Button } from "../ui/Button";

interface Props {
  state: LiveRoomState;
  you: RoomYou;
  onPause: () => void;
  onResume: () => void;
  onUndo: () => void;
}

export function LiveRoomControlBar({ state, you, onPause, onResume, onUndo }: Props) {
  const { t } = useLanguage();
  if (state.status === "lobby") return null;
  const pause = canPause(you) && state.status === "drafting";
  const resume = canPause(you) && state.status === "paused";
  const undo = canOwnerAct(you) && state.step_index > 0;
  if (!pause && !resume && !undo) return null;
  // Sits inside the room header; labels collapse to icons on phones to keep the board tall.
  return (
    <>
      {pause && (
        <Button size="toolbar" icon={Pause} onClick={onPause} aria-label={t("พักเวลา")}>
          <span className="hidden sm:inline">{t("พักเวลา")}</span>
        </Button>
      )}
      {resume && (
        <Button size="toolbar" variant="secondary" icon={Play} onClick={onResume} aria-label={t("ดำเนินต่อ")}>
          <span className="hidden sm:inline">{t("ดำเนินต่อ")}</span>
        </Button>
      )}
      {undo && (
        <Button size="toolbar" icon={Undo} onClick={onUndo} aria-label={t("ย้อนกลับ")}>
          <span className="hidden sm:inline">{t("ย้อนกลับ")}</span>
        </Button>
      )}
      {state.status === "paused" && (
        <span className="inline-flex items-center gap-1 clip-chamfer-sm bg-gold/10 px-1.5 py-0.5 font-brand text-xs font-semibold text-gold">
          <RotateCcw className="size-3" aria-hidden="true" />{t("หยุดชั่วคราว")}
        </span>
      )}
    </>
  );
}

export const LiveRoomHostBar = LiveRoomControlBar;
