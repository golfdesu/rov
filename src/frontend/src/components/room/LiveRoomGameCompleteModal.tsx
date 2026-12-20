import { ArrowLeftRight, Check, ChevronUp, Minus, Play, RotateCcw, Save, Trophy } from "@keyline-icons/react/sharp";
import { useId, useState } from "react";
import { useLanguage } from "../../i18n/language";
import { canAdvance, canReady, canRequestSwap, canSaveHistory, seatReady, seriesWins } from "../../utils/liveRoomPermissions";
import { Modal } from "../Modal";
import { Button } from "../ui/Button";
import { SegmentedControl } from "../ui/SegmentedControl";
import { LiveRoomSides } from "./LiveRoomSides";
import { LiveRoomSeats, type RoomSeatProps } from "./LiveRoomWaitingRoom";

interface Props extends RoomSeatProps {
  savedCount: number;
  onSetWinner: (side: "blue" | "red" | null) => void;
  onReady: (ready: boolean) => void;
  onForceNextGame: () => void;
  onRequestSwap: () => void;
  onSaveHistory: () => void;
  onRestartSeries: () => void;
}

export function LiveRoomGameCompleteModal({ savedCount, onSetWinner, onReady, onForceNextGame, onRequestSwap, onSaveHistory, onRestartSeries, ...room }: Props) {
  const { t } = useLanguage();
  const titleId = useId();
  const [minimized, setMinimized] = useState(false);
  const { config, state, you } = room;
  const complete = state.status === "series_complete";
  const title = complete ? t("จบซีรีส์") : t("จบดราฟต์เกม {0}", state.game_number);
  const game = state.games.find((record) => record.game_number === state.game_number);
  const winner = game?.winner_side ?? "unset";
  const blueName = state.blue_side_team === "A" ? config.team_a_name : config.team_b_name;
  const redName = state.blue_side_team === "A" ? config.team_b_name : config.team_a_name;
  const { winsA, winsB } = seriesWins(state);
  const ready = seatReady(you.seat, state);
  const nextBlue = state.next_blue_side_team ?? state.blue_side_team;

  if (minimized) {
    return (
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center p-2">
        <Button className="pointer-events-auto" variant="secondary" icon={ChevronUp} onClick={() => setMinimized(false)} aria-label={t("เปิดสรุปเกม")}>
          {title} · {winsA}–{winsB}
        </Button>
      </div>
    );
  }

  return (
    <Modal labelledBy={titleId} className="max-w-xl" onClose={() => setMinimized(true)}>
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 id={titleId} className="flex min-w-0 items-center gap-2 font-brand text-base font-bold text-ink">
          <Trophy className="size-5 shrink-0 text-gold" aria-hidden="true" />{title}
        </h2>
        <Button size="sm" icon={Minus} onClick={() => setMinimized(true)}>{t("ย่อ")}</Button>
      </div>
      <div className="min-w-0 space-y-4 p-4">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 bg-panel-2 p-3 text-center">
          <span className="min-w-0 break-words font-bold text-ink">{config.team_a_name}</span>
          <span className="font-mono text-2xl font-bold tabular-nums text-gold">{winsA}–{winsB}</span>
          <span className="min-w-0 break-words font-bold text-ink">{config.team_b_name}</span>
        </div>
        <section className="min-w-0 space-y-2">
          <h3 className="text-xs font-semibold text-muted">{t("ผู้ชนะ (ไม่บังคับ)")}</h3>
          {you.is_owner && game ? (
            <SegmentedControl
              ariaLabel={t("ผู้ชนะ (ไม่บังคับ)")}
              fullWidth
              value={winner}
              options={[
                { value: "blue", label: <span className="min-w-0 break-words text-blue">Blue · {blueName}</span> },
                { value: "red", label: <span className="min-w-0 break-words text-red">Red · {redName}</span> },
                { value: "unset", label: t("ยังไม่ระบุ") },
              ]}
              onChange={(side) => onSetWinner(side === "unset" ? null : side)}
            />
          ) : <p className="text-sm text-ink">{winner === "blue" ? blueName : winner === "red" ? redName : t("ยังไม่ระบุ")}</p>}
        </section>
        {canAdvance(config, state) && (
          <>
            <LiveRoomSides config={config} blueTeam={nextBlue} label={t("เกมถัดไป")} swapped={nextBlue !== state.blue_side_team} />
            <LiveRoomSeats {...room} />
            <div className="flex min-w-0 flex-wrap gap-2">
              {canReady(you, config, state) && <Button variant={ready ? "secondary" : "primary"} icon={Check} onClick={() => onReady(!ready)}>{ready ? t("ยกเลิกพร้อม") : t("พร้อมเกมถัดไป")}</Button>}
              {canRequestSwap(you, config, state) && <Button icon={ArrowLeftRight} onClick={onRequestSwap}>{t("ขอสลับฝั่ง")}</Button>}
              {you.is_owner && <Button icon={Play} onClick={onForceNextGame}>{t("เริ่มเกมถัดไปทันที")}</Button>}
            </div>
          </>
        )}
        {canSaveHistory(you) && state.games.length > 0 && (
          <Button fullWidth variant={complete ? "primary" : "secondary"} icon={Save} onClick={onSaveHistory}>
            {savedCount === state.games.length ? t("บันทึกแล้ว ({0})", savedCount) : t("บันทึกลงประวัติ")}
          </Button>
        )}
        {complete && you.is_owner && (
          <Button fullWidth variant="secondary" icon={RotateCcw} onClick={onRestartSeries}>{t("เริ่มซีรีส์ใหม่")}</Button>
        )}
        {complete && !you.is_owner && <p className="text-center text-xs text-muted">{t("รอเจ้าของห้องเริ่มซีรีส์ใหม่หรือปิดห้อง")}</p>}
      </div>
    </Modal>
  );
}
