import { ArrowLeftRight, Check, X } from "@keyline-icons/react/sharp";
import { useId } from "react";
import { useLanguage } from "../../i18n/language";
import type { LiveRoomConfig, LiveRoomState, RoomSeatsPublic, RoomYou } from "../../types/rooms";
import { isSwapApprover, teamSeat } from "../../utils/liveRoomPermissions";
import { Modal } from "../Modal";
import { Button } from "../ui/Button";
import { LiveRoomSides } from "./LiveRoomSides";

interface Props {
  config: LiveRoomConfig;
  state: LiveRoomState;
  seats: RoomSeatsPublic;
  you: RoomYou;
  onRespond: (accept: boolean) => void;
}

export function LiveRoomSwapDialog({ config, state, seats, you, onRespond }: Props) {
  const { t } = useLanguage();
  const titleId = useId();
  const swap = state.pending_swap;
  if (!swap || (state.status !== "lobby" && state.status !== "game_complete")) return null;
  const approver = isSwapApprover(you, state, seats);
  const requester = you.seat === teamSeat(swap.from_team);
  if (!approver && !requester) return null;
  const name = swap.from_team === "A" ? config.team_a_name : config.team_b_name;
  const currentBlue = state.next_blue_side_team ?? state.blue_side_team;
  const swappedBlue = currentBlue === "A" ? "B" : "A";

  return (
    <Modal labelledBy={titleId} className="max-w-md" dismissDisabled onClose={() => onRespond(false)}>
      <div className="min-w-0 space-y-4 p-4 sm:p-5">
        <h2 id={titleId} className="flex min-w-0 items-center gap-2 font-brand text-base font-bold text-ink">
          <ArrowLeftRight className="size-5 shrink-0 text-gold" aria-hidden="true" />
          {approver ? t("{0} ขอสลับฝั่ง", name) : t("รออีกทีมตอบรับ…")}
        </h2>
        <LiveRoomSides config={config} blueTeam={currentBlue} label={t("ตอนนี้")} />
        <LiveRoomSides config={config} blueTeam={swappedBlue} label={t("ถ้ายอมรับ")} />
        <div className="flex flex-wrap justify-end gap-2">
          {approver ? (
            <>
              <Button icon={X} onClick={() => onRespond(false)}>{t("ปฏิเสธ")}</Button>
              <Button variant="primary" icon={Check} onClick={() => onRespond(true)}>{t("ยอมรับ")}</Button>
            </>
          ) : <Button icon={X} onClick={() => onRespond(false)}>{t("ยกเลิกคำขอ")}</Button>}
        </div>
      </div>
    </Modal>
  );
}
