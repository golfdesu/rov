import { ArrowLeftRight, Crown, DoorOpen, Link2, Power, Share2, Users, Wifi, WifiX, X } from "@keyline-icons/react/sharp";
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  buildRoomPath,
  buildRoomShareUrl,
  deleteLiveRoom,
  formatRoomCode,
  loadRoomTokens,
  parseRoomLocation,
  removeStoredRoom,
  saveRoomTokens,
  toRecordedDraftGames,
} from "../../api/rooms";
import { useLiveRoom } from "../../hooks/useLiveRoom";
import { translateMessage, useLanguage } from "../../i18n/language";
import type { AuthUser } from "../../types/auth";
import type { Hero, RecordedDraftGame } from "../../types/draft";
import type { SeatId, StoredRoomTokens } from "../../types/rooms";
import { accountLabel } from "../../utils/auth";
import { forgetLastRoom, rememberLastRoom } from "../../utils/lastLiveRoom";
import { handleSpaLinkClick, navigateTo, useLocationKey } from "../../utils/navigation";
import { Modal } from "../Modal";
import { Button, ButtonLink } from "../ui/Button";
import { LiveRoomBoard } from "./LiveRoomBoard";
import { LiveRoomCountdown } from "./LiveRoomCountdown";
import { LiveRoomControlBar } from "./LiveRoomHostBar";
import { LiveRoomGameCompleteModal } from "./LiveRoomGameCompleteModal";
import { LiveRoomLobby } from "./LiveRoomLobby";
import { LiveRoomShareModal } from "./LiveRoomShareModal";
import { LiveRoomSwapDialog } from "./LiveRoomSwapDialog";
import { LiveRoomSeats, LiveRoomWaitingRoom } from "./LiveRoomWaitingRoom";

const SeriesShareModal = lazy(() =>
  import("../SeriesShareModal").then((m) => ({ default: m.SeriesShareModal })),
);

export interface LiveRoomViewProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isHeroesLoading: boolean;
  authUser: AuthUser | null;
  isPaid: boolean;
  billingEnabled: boolean;
  onOpenAuthModal: () => void;
  onOpenPlans: () => void;
  onImportGames: (games: RecordedDraftGame[]) => { imported: number; skipped: number; error?: "history_full" };
}

const SEAT_LABELS: Record<SeatId, string> = {
  team_a: "ทีม A",
  team_b: "ทีม B",
  spectator: "ผู้ชม",
};

export function LiveRoomView({
  heroes,
  heroMap,
  isHeroesLoading,
  authUser,
  isPaid,
  billingEnabled,
  onOpenAuthModal,
  onOpenPlans,
  onImportGames,
}: LiveRoomViewProps) {
  const { language, t } = useLanguage();
  const locationKey = useLocationKey();
  const { code: roomCode, token: urlToken } = useMemo(
    () => parseRoomLocation(window.location.pathname, window.location.hash),
    [locationKey], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const [cachedTokens, setCachedTokens] = useState<StoredRoomTokens | null>(() =>
    roomCode ? loadRoomTokens(roomCode) : null,
  );
  const [closing, setClosing] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [seatsOpen, setSeatsOpen] = useState(false);
  const seatsTitleId = useId();
  const [seriesShareOpen, setSeriesShareOpen] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [historyResult, setHistoryResult] = useState<ReturnType<LiveRoomViewProps["onImportGames"]> | null>(null);
  const [closedNotice, setClosedNotice] = useState(false);
  const [swapNoticeKey, setSwapNoticeKey] = useState(0);
  const closedByMeRef = useRef(false);

  useEffect(() => {
    setCachedTokens((prev) => prev?.roomCode === roomCode ? prev : roomCode ? loadRoomTokens(roomCode) : null);
    setSavedCount(0);
    setHistoryResult(null);
    setSeatsOpen(false);
  }, [roomCode]);

  const roomTokens = cachedTokens?.roomCode === roomCode ? cachedTokens : null;
  const effectiveToken = urlToken ?? roomTokens?.hostToken ?? "";

  const room = useLiveRoom({
    roomCode,
    token: effectiveToken || null,
    displayName: authUser ? accountLabel(authUser) : "",
  });

  // Remember the joined room so the Live tab returns to this draft after a visit to another page.
  useEffect(() => {
    if (!roomCode) return;
    if (room.status === "connected") rememberLastRoom(buildRoomPath(roomCode, effectiveToken || null));
    else if (room.status === "error") forgetLastRoom(roomCode);
  }, [room.status, roomCode, effectiveToken]);

  function leaveRoom() {
    if (roomCode) forgetLastRoom(roomCode);
    navigateTo("/room");
  }

  // The owner closed the room: everyone else leaves too and sees why.
  useEffect(() => {
    if (room.status !== "closed" || !roomCode) return;
    forgetLastRoom(roomCode);
    removeStoredRoom(roomCode);
    if (!closedByMeRef.current) setClosedNotice(true);
    navigateTo("/room");
  }, [room.status, roomCode]);

  useEffect(() => {
    if (!roomCode) return;
    closedByMeRef.current = false;
    setClosedNotice(false);
  }, [roomCode]);

  useEffect(() => {
    if (room.sideSwapKey === 0) return;
    setSwapNoticeKey(room.sideSwapKey);
    const timer = window.setTimeout(() => setSwapNoticeKey(0), 3000);
    return () => window.clearTimeout(timer);
  }, [room.sideSwapKey]);

  // A restarted series clears the recorded games, so the saved count starts over.
  const shownSavedCount = Math.min(savedCount, room.state?.games.length ?? 0);

  if (!roomCode) {
    return (
      <>
        {closedNotice && (
          <output className="flex shrink-0 items-center justify-between gap-2 bg-gold/10 px-3 py-2 text-xs text-gold sm:px-4">
            <span className="min-w-0">{t("เจ้าของห้องปิดห้องแล้ว")}</span>
            <button type="button" onClick={() => setClosedNotice(false)} aria-label={t("ปิด")} className="inline-flex size-6 shrink-0 items-center justify-center clip-chamfer-sm hover:bg-gold/15">
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </output>
        )}
        <LiveRoomLobby
          isPaid={isPaid}
          billingEnabled={billingEnabled}
          onOpenPlans={onOpenPlans}
          onRoomCreated={(resp) => {
            saveRoomTokens(resp);
            setCachedTokens({
              roomCode: resp.room_code,
              expiresAt: resp.expires_at,
              hostToken: resp.host_token,
              blueToken: resp.blue_token,
              redToken: resp.red_token,
              spectatorToken: resp.spectator_token,
            });
          }}
        />
      </>
    );
  }

  const recordedGames = room.config && room.state
    ? toRecordedDraftGames(roomCode, room.config, room.state)
    : [];
  const roomSeatProps = room.config && room.state && room.you ? {
    config: room.config,
    state: room.state,
    seats: room.seats,
    you: room.you,
    participants: room.participants,
    onClaimSeat: room.sendClaimSeat,
    onClearSeat: room.sendClearSeat,
  } : null;
  const isOwner = room.you?.is_owner ?? Boolean(roomTokens && effectiveToken === roomTokens.hostToken);
  const roomIsPaid = room.hostPaid;

  function handleSaveHistory() {
    if (recordedGames.length === 0) return;
    const res = onImportGames(recordedGames);
    setSavedCount(res.imported + res.skipped);
    setHistoryResult(res);
  }

  async function handleCloseRoom() {
    if (!roomCode || closing) return;
    closedByMeRef.current = true;
    setClosing(true);
    try {
      await deleteLiveRoom(roomCode, roomTokens?.hostToken);
    } catch {
      // Fall through so the local entry is cleared if the room already expired.
    } finally {
      removeStoredRoom(roomCode);
      setClosing(false);
      leaveRoom();
    }
  }

  // General join link uses only the spectator token (or a tokenless URL) so Blue/Red/Host tokens never leak.
  const joinUrl = buildRoomShareUrl(roomCode, roomTokens?.spectatorToken ?? null);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
      {/* Compact Room Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-panel px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="toolbar" variant="danger" icon={DoorOpen} onClick={leaveRoom} aria-label={t("ออกจากห้อง")}>
            <span className="hidden sm:inline">{t("ออกจากห้อง")}</span>
          </Button>
          <span className="font-mono text-xs font-bold tabular-nums text-gold">{formatRoomCode(roomCode)}</span>
          {room.you && (
            <span className="inline-flex min-w-0 items-center gap-1 clip-chamfer-sm bg-panel-2 px-1.5 py-0.5 font-display text-xs font-semibold text-muted">
              {room.you.is_owner && <Crown className="size-4 shrink-0 text-gold" role="img" aria-hidden={false} aria-label={t("เจ้าของห้อง")} />}
              {t(SEAT_LABELS[room.you.seat])}
            </span>
          )}
          <span className="inline-flex items-center gap-1 font-display text-[11px] text-dim">
            {room.status === "connected" ? (
              <Wifi className="size-3.5 text-good" aria-hidden="true" />
            ) : (
              <WifiX className="size-3.5 text-gold" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">
              {room.status === "connected" ? t("เชื่อมต่อแล้ว") : room.status === "error" ? t("ผิดพลาด") : t("กำลังเชื่อมต่อ…")}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {room.you && room.state && room.state.status !== "lobby" && (
            <LiveRoomControlBar
              state={room.state}
              you={room.you}
              onPause={room.sendPause}
              onResume={room.sendResume}
              onUndo={room.sendUndo}
            />
          )}
          {roomSeatProps && roomSeatProps.state.status !== "lobby" && (
            <Button size="toolbar" icon={Users} onClick={() => setSeatsOpen(true)} aria-label={t("ที่นั่ง")}>
              <span className="hidden sm:inline">{t("ที่นั่ง")}</span>
            </Button>
          )}
          {recordedGames.length > 0 && (
            <Button size="toolbar" icon={Share2} onClick={() => setSeriesShareOpen(true)} aria-label={t("แชร์ผล")}>
              <span className="hidden sm:inline">{t("แชร์ผล")}</span>
            </Button>
          )}
          <Button
            size="toolbar"
            variant="secondary"
            icon={Link2}
            disabled={!room.you && !roomTokens}
            onClick={() => setShareOpen(true)}
            aria-label={t("ลิงก์ห้อง")}
          >
            <span className="hidden sm:inline">{t("ลิงก์ห้อง")}</span>
          </Button>
          {isOwner && (
            <Button
              size="toolbar"
              variant="danger"
              icon={Power}
              disabled={closing}
              onClick={() => void handleCloseRoom()}
              aria-label={t("ปิดห้อง")}
            >
              <span className="hidden sm:inline">{t("ปิดห้อง")}</span>
            </Button>
          )}
        </div>
      </header>

      {room.status === "reconnecting" && (
        <output className="flex shrink-0 items-center gap-2 bg-gold/15 px-3 py-2 text-xs font-medium text-gold sm:px-4">
          <WifiX className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0">{t("การเชื่อมต่อขาดหาย กำลังเชื่อมต่อใหม่…")}</span>
        </output>
      )}

      {room.lastError && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-2 clip-chamfer-sm bg-red/10 px-3 py-2 text-xs text-red sm:px-4">
          <span className="min-w-0">{translateMessage(t, room.lastError.message)}</span>
          <button
            type="button"
            onClick={room.clearError}
            aria-label={t("ปิด")}
            className="inline-flex size-6 shrink-0 items-center justify-center clip-chamfer-sm hover:bg-red/15"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {historyResult && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-panel-2 px-3 py-2 text-xs sm:px-4">
          {historyResult.error === "history_full" ? (
            <>
              <p role="alert" className="min-w-0 text-gold">{t("ประวัติเต็ม กรุณาเพิ่มพื้นที่บันทึกเกม")}</p>
              <ButtonLink size="sm" variant="secondary" href="/plans" onClick={(event) => handleSpaLinkClick(event, "/plans")}>
                {t("ดูแพ็กเกจ")}
              </ButtonLink>
            </>
          ) : (
            <output className="min-w-0 text-good">
              {historyResult.imported > 0
                ? t("บันทึกลงประวัติแล้ว {0} เกม", historyResult.imported)
                : t("เกมทั้งหมดอยู่ในประวัติแล้ว")}
            </output>
          )}
          <button type="button" onClick={() => setHistoryResult(null)} aria-label={t("ปิด")} className="inline-flex size-6 shrink-0 items-center justify-center clip-chamfer-sm text-muted hover:bg-line">
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {roomSeatProps && roomSeatProps.state.status === "lobby" ? (
        <LiveRoomWaitingRoom
          {...roomSeatProps}
          roomCode={roomCode}
          joinUrl={joinUrl}
          isPaid={roomIsPaid}
          rulesChanged={room.rulesChanged}
          onReady={room.sendReady}
          onForceStart={room.sendForceStart}
          onRequestSwap={room.sendRequestSwap}
          onUpdateConfig={room.sendUpdateConfig}
        />
      ) : roomSeatProps ? (
        <LiveRoomBoard
          key={`${roomSeatProps.state.game_number}:${roomSeatProps.you.seat}`}
          config={roomSeatProps.config}
          state={roomSeatProps.state}
          you={roomSeatProps.you}
          seats={room.seats}
          participants={room.participants}
          globalBanActive={room.globalBanActive}
          decider={room.decider}
          heroes={heroes}
          heroMap={heroMap}
          isHeroesLoading={isHeroesLoading}
          isPaid={isPaid}
          remainingMs={room.remainingMs}
          countdownActive={room.countdownMs !== null}
          connected={room.status === "connected"}
          aiPrediction={room.aiPrediction}
          aiLoading={room.aiLoading}
          bothCoachesOnline={room.bothCoachesOnline}
          onRequestGamePlan={room.requestGamePlan}
          onHover={room.sendHover}
          onLock={room.sendLock}
          onOpenAuthModal={onOpenAuthModal}
        />
      ) : (
        <main className="flex flex-1 items-center justify-center p-6 text-xs text-muted">
          {room.status === "error"
            ? translateMessage(t, room.lastError?.message ?? "ลิงก์ห้องใช้ไม่ได้")
            : t("กำลังเชื่อมต่อห้องดราฟต์สด…")}
        </main>
      )}

      {roomSeatProps && (roomSeatProps.state.status === "game_complete" || roomSeatProps.state.status === "series_complete") && (
        <LiveRoomGameCompleteModal
          key={roomSeatProps.state.game_number}
          {...roomSeatProps}
          savedCount={shownSavedCount}
          onReady={room.sendReady}
          onSetWinner={room.sendSetWinner}
          onForceNextGame={room.sendForceNextGame}
          onRequestSwap={room.sendRequestSwap}
          onSaveHistory={handleSaveHistory}
          onRestartSeries={room.sendRestartSeries}
        />
      )}

      {room.config && room.state && room.countdownMs !== null && (
        <LiveRoomCountdown config={room.config} state={room.state} countdownMs={room.countdownMs} />
      )}

      {swapNoticeKey > 0 && (
        <div className="pointer-events-none fixed inset-x-0 top-16 z-50 flex justify-center p-2">
          <output key={swapNoticeKey} className="inline-flex animate-side-swap-flash items-center gap-2 clip-chamfer-sm border border-gold/50 bg-panel surface-overlay px-4 py-2 font-display text-sm font-bold text-gold">
            <ArrowLeftRight className="size-4 shrink-0" aria-hidden="true" />
            {t("สลับฝั่งแล้ว")}
          </output>
        </div>
      )}

      {seatsOpen && roomSeatProps && (
        <Modal labelledBy={seatsTitleId} className="max-w-xl" onClose={() => setSeatsOpen(false)}>
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 id={seatsTitleId} className="font-brand text-base font-bold text-ink">{t("ที่นั่ง")}</h2>
            <Button size="sm" icon={X} onClick={() => setSeatsOpen(false)}>{t("ปิด")}</Button>
          </div>
          <div className="min-w-0 p-4"><LiveRoomSeats {...roomSeatProps} /></div>
        </Modal>
      )}

      {roomSeatProps && <LiveRoomSwapDialog {...roomSeatProps} onRespond={room.sendRespondSwap} />}

      {shareOpen && (
        <LiveRoomShareModal
          roomCode={roomCode}
          tokens={isOwner ? roomTokens : null}
          onClose={() => setShareOpen(false)}
        />
      )}

      {seriesShareOpen && room.config && recordedGames.length > 0 && (
        <Suspense fallback={null}>
          <SeriesShareModal
            data={{
              seriesTitle: `${room.config.team_a_name} vs ${room.config.team_b_name}`,
              teamAName: room.config.team_a_name,
              teamBName: room.config.team_b_name,
              games: recordedGames,
              heroMap,
              showBans: true,
              isTeamHistory: false,
              language,
            }}
            onClose={() => setSeriesShareOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

