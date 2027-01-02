import { ArrowLeftRight, Check, Copy, Crown, Link2, Play, Plus, Users, X } from "@keyline-icons/react/sharp";
import { useState } from "react";
import { formatRoomCode } from "../../api/rooms";
import { useLanguage } from "../../i18n/language";
import type { LiveRoomConfig, LiveRoomState, ParticipantInfo, RoomConfigUpdate, RoomSeatsPublic, RoomYou, SeatId, TeamSeat } from "../../types/rooms";
import { canReady, canRequestSwap, seatReady, upcomingSideOfSeat } from "../../utils/liveRoomPermissions";
import { Button } from "../ui/Button";
import { LiveRoomRulesPanel } from "./LiveRoomRulesPanel";

export interface RoomSeatProps {
  config: LiveRoomConfig;
  state: LiveRoomState;
  seats: RoomSeatsPublic;
  you: RoomYou;
  participants: ParticipantInfo[];
  onClaimSeat: (seat: SeatId) => void;
  onClearSeat: (seat: TeamSeat) => void;
}

// These cards are also available between games, so a returning coach can reclaim a team.
export function LiveRoomSeats({ config, state, seats, you, participants, onClaimSeat, onClearSeat }: RoomSeatProps) {
  const { t } = useLanguage();
  const switchingLocked = state.status === "drafting" || state.status === "paused";
  const spectators = participants.filter((participant) => participant.seat === "spectator");
  return (
    <div className="min-w-0 space-y-2">
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:gap-3">
        {(["team_a", "team_b"] as const).map((seat) => {
          const side = upcomingSideOfSeat(seat, state);
          const holder = seats[seat];
          const name = seat === "team_a" ? config.team_a_name : config.team_b_name;
          const ownSeat = you.seat === seat;
          const ready = seatReady(seat, state);
          const canClaim = !holder && (!switchingLocked || you.seat === "spectator");
          return (
            <section key={seat} aria-label={name} className={`flex min-w-0 flex-col gap-3 clip-chamfer border border-line border-t-2 bg-panel p-3 sm:p-4 ${side === "blue" ? "border-t-blue" : "border-t-red"}`}>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                <span className="text-xs text-muted">{seat === "team_a" ? t("ทีม A") : t("ทีม B")}</span>
                <span key={side} className={`animate-side-swap-flash rounded-sm px-2.5 py-0.5 font-display text-sm font-bold ${side === "blue" ? "bg-blue/20 text-blue" : "bg-red/20 text-red"}`}>
                  {side === "blue" ? "Blue" : "Red"}
                </span>
              </div>
              <h3 className="min-w-0 break-words font-brand text-lg font-bold text-ink">{name}</h3>
              {holder ? (
                <div className={`min-w-0 space-y-1.5 clip-chamfer-sm border bg-panel-2 px-3 py-2.5 ${ownSeat ? "border-gold/45" : "border-line-strong"}`}>
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <div className="flex min-w-0 items-center gap-1.5 text-sm text-ink">
                      {holder.is_owner && <Crown className="size-4 shrink-0 text-gold" role="img" aria-hidden={false} aria-label={t("เจ้าของห้อง")} />}
                      <span className="min-w-0 break-all font-display font-semibold">{holder.display_name}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!switchingLocked && (
                        <span className={`clip-chamfer-sm px-1.5 py-0.5 font-display text-[11px] font-semibold ${ready ? "bg-good/15 text-good" : "bg-panel text-muted"}`}>
                          {ready ? t("พร้อมแล้ว") : t("ยังไม่พร้อม")}
                        </span>
                      )}
                      {you.is_owner && !holder.connected && !ownSeat && (
                        <button
                          type="button"
                          onClick={() => onClearSeat(seat)}
                          aria-label={t("ปล่อยที่นั่ง")}
                          title={t("ปล่อยที่นั่ง")}
                          className="inline-flex size-6 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-colors hover:bg-panel hover:text-red focus-visible:outline-2 focus-visible:outline-gold"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span className={`size-2 rounded-full ${holder.connected ? "bg-good" : "bg-dim"}`} aria-hidden="true" />
                    {holder.connected ? t("เข้าห้องแล้ว") : t("ออฟไลน์")}
                  </div>
                </div>
              ) : canClaim ? (
                <button
                  type="button"
                  onClick={() => onClaimSeat(seat)}
                  className="flex min-h-[60px] w-full min-w-0 items-center justify-center gap-1.5 clip-chamfer-sm border border-dashed border-line-strong bg-bg/40 px-3 py-2.5 font-display text-xs font-semibold text-muted transition-colors hover:border-gold/60 hover:bg-gold/5 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <Plus className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
                  <span>{t("นั่งที่นี่")}</span>
                </button>
              ) : (
                <div className="flex min-h-[60px] items-center justify-center clip-chamfer-sm border border-dashed border-line bg-bg/40 px-3 py-2.5 text-xs text-muted">
                  {t("ว่าง")}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <section aria-label={t("ผู้ชม")} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border border-line bg-panel-2 px-3 py-2 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5 font-semibold"><Users className="size-4" aria-hidden="true" />{t("ผู้ชม")} ({spectators.length})</span>
        {spectators.map((participant) => (
          <span key={participant.id} className="inline-flex min-w-0 items-center gap-1.5 clip-chamfer-sm border border-line bg-panel px-2.5 py-1 text-xs font-medium break-all text-ink">
            {participant.is_owner && <Crown className="size-3.5 shrink-0 text-gold" role="img" aria-hidden={false} aria-label={t("เจ้าของห้อง")} />}
            {participant.display_name}
          </span>
        ))}
        {you.seat !== "spectator" && (
          <button
            type="button"
            onClick={() => onClaimSeat("spectator")}
            className="inline-flex min-h-7 items-center gap-1 clip-chamfer-sm border border-dashed border-line-strong bg-bg/40 px-2.5 py-1 font-display text-xs font-semibold text-muted transition-colors hover:border-gold/60 hover:bg-gold/5 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
          >
            <Plus className="size-3 shrink-0 text-gold" aria-hidden="true" />
            <span>{t("ไปนั่งผู้ชม")}</span>
          </button>
        )}
      </section>
    </div>
  );
}

interface Props extends RoomSeatProps {
  roomCode: string;
  joinUrl: string;
  isPaid: boolean;
  rulesChanged?: boolean;
  onReady: (ready: boolean) => void;
  onForceStart: () => void;
  onRequestSwap: () => void;
  onUpdateConfig: (patch: RoomConfigUpdate) => void;
}

export function LiveRoomWaitingRoom({ roomCode, joinUrl, isPaid, rulesChanged, onReady, onForceStart, onRequestSwap, onUpdateConfig, ...room }: Props) {
  const { t } = useLanguage();
  const { config, state, you } = room;
  const ready = seatReady(you.seat, state);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);

  async function copyText(kind: "code" | "link", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied((prev) => (prev === kind ? null : prev)), 2000);
    } catch {
      // Clipboard blocked; share modal remains available.
    }
  }

  return (
    <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6 lg:pb-24">
      <div className="mx-auto grid w-full max-w-5xl min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 clip-chamfer border border-line-strong bg-panel px-3 py-2.5 sm:px-4">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="font-display text-xs font-semibold text-muted">{t("รหัสห้อง")}</span>
              <span className="font-mono text-lg font-bold tracking-widest text-gold tabular-nums sm:text-xl">{formatRoomCode(roomCode)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant={copied === "code" ? "secondary" : "ghost"} icon={copied === "code" ? Check : Copy} onClick={() => void copyText("code", formatRoomCode(roomCode))}>
                {t(copied === "code" ? "คัดลอกรหัสแล้ว" : "คัดลอกรหัส")}
              </Button>
              <Button size="sm" variant={copied === "link" ? "secondary" : "ghost"} icon={copied === "link" ? Check : Link2} onClick={() => void copyText("link", joinUrl)}>
                {t(copied === "link" ? "คัดลอกลิงก์แล้ว" : "คัดลอกลิงก์")}
              </Button>
            </div>
          </div>
          <h1 className="font-brand text-base font-bold text-ink">{t("รอสองฝั่งกดพร้อมเริ่ม")}</h1>
          <LiveRoomSeats {...room} />
          {rulesChanged && canReady(you, config, state) && !ready && <p className="text-xs text-gold">{t("กติกาเปลี่ยนแล้ว กดพร้อมอีกครั้ง")}</p>}
          <div className="flex min-w-0 flex-wrap gap-2">
            {canReady(you, config, state) && (
              <Button variant={ready ? "secondary" : "primary"} icon={Check} onClick={() => onReady(!ready)}>{ready ? t("ยกเลิกพร้อม") : t("พร้อมเริ่ม")}</Button>
            )}
            {canRequestSwap(you, config, state) && (
              <Button icon={ArrowLeftRight} onClick={onRequestSwap}>{t("ขอสลับฝั่ง")}</Button>
            )}
            {you.is_owner && <Button icon={Play} onClick={onForceStart}>{t("เริ่มดราฟต์ทันที")}</Button>}
          </div>
        </div>
        <LiveRoomRulesPanel config={config} editable={you.is_owner && state.game_number === 1 && state.step_index === 0} isPaid={isPaid} onUpdate={onUpdateConfig} />
      </div>
    </main>
  );
}
