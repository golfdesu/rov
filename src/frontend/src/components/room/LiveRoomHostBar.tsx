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
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel-2 px-3 py-1.5 text-xs sm:px-4">
      {pause && <Button size="toolbar" icon={Pause} onClick={onPause}>{t("พักเวลา")}</Button>}
      {resume && <Button size="toolbar" variant="secondary" icon={Play} onClick={onResume}>{t("ดำเนินต่อ")}</Button>}
      {undo && <Button size="toolbar" icon={Undo} onClick={onUndo}>{t("ย้อนกลับ")}</Button>}
      {state.status === "paused" && (
        <span className="ml-auto inline-flex items-center gap-1 clip-chamfer-sm bg-gold/10 px-1.5 py-0.5 font-brand text-xs font-semibold text-gold">
          <RotateCcw className="size-3" aria-hidden="true" />{t("หยุดชั่วคราว")}
        </span>
      )}
    </div>
  );
}

export const LiveRoomHostBar = LiveRoomControlBar;
