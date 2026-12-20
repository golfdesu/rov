import { ArrowLeft, Link2, Share2, Wifi, WifiX, X } from "@keyline-icons/react/sharp";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  getLiveRoom,
  loadRoomTokens,
  parseRoomLocation,
  roomErrorMessage,
  saveRoomTokens,
  toRecordedDraftGames,
} from "../../api/rooms";
import { useLiveRoom } from "../../hooks/useLiveRoom";
import { useLanguage } from "../../i18n/language";
import type { AuthUser } from "../../types/auth";
import type { Hero, RecordedDraftGame } from "../../types/draft";
import type { LiveRoomPublicInfo, RoomRole, StoredRoomTokens } from "../../types/rooms";
import { accountLabel } from "../../utils/auth";
import { handleSpaLinkClick, navigateTo, useLocationKey } from "../../utils/navigation";
import { StableButtonLabel } from "../StableButtonLabel";
import { Button, ButtonLink } from "../ui/Button";
import { LiveRoomBoard } from "./LiveRoomBoard";
import { LiveRoomHostBar } from "./LiveRoomHostBar";
import { LiveRoomLobby } from "./LiveRoomLobby";
import { LiveRoomShareModal } from "./LiveRoomShareModal";

const SeriesShareModal = lazy(() =>
  import("../SeriesShareModal").then((m) => ({ default: m.SeriesShareModal })),
);

export interface LiveRoomViewProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isHeroesLoading: boolean;
  authUser: AuthUser | null;
  isPaid: boolean;
  sandboxBilling: boolean;
  onOpenAuthModal: () => void;
  onOpenPlans: () => void;
  onImportGames: (games: RecordedDraftGame[]) => { imported: number; skipped: number; error?: "history_full" };
}

const ROLE_LABELS: Record<RoomRole, string> = {
  host: "ผู้สร้างห้อง",
  blue: "ฝั่ง Blue",
  red: "ฝั่ง Red",
  spectator: "ผู้ชม",
};

export function LiveRoomView({
  heroes,
  heroMap,
  isHeroesLoading,
  authUser,
  isPaid,
  sandboxBilling,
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
  const [publicInfo, setPublicInfo] = useState<LiveRoomPublicInfo | null>(null);
  const [publicError, setPublicError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [seriesShareOpen, setSeriesShareOpen] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [historyResult, setHistoryResult] = useState<ReturnType<LiveRoomViewProps["onImportGames"]> | null>(null);

  useEffect(() => {
    setCachedTokens((prev) => prev?.roomCode === roomCode ? prev : roomCode ? loadRoomTokens(roomCode) : null);
    setSavedCount(0);
    setHistoryResult(null);
  }, [roomCode]);

  const roomTokens = cachedTokens?.roomCode === roomCode ? cachedTokens : null;
  const effectiveToken = urlToken ?? roomTokens?.hostToken ?? null;

  useEffect(() => {
    if (!roomCode || effectiveToken) {
      setPublicInfo(null);
      setPublicError(null);
      return;
    }
    const controller = new AbortController();
    setPublicError(null);
    getLiveRoom(roomCode, controller.signal)
      .then((info) => {
        if (!controller.signal.aborted) setPublicInfo(info);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setPublicError(roomErrorMessage(err));
      });
    return () => controller.abort();
  }, [roomCode, effectiveToken]);

  const room = useLiveRoom({
    roomCode: effectiveToken ? roomCode : null,
    token: effectiveToken,
    displayName: authUser ? accountLabel(authUser) : "",
  });

  if (!roomCode) {
    return (
      <LiveRoomLobby
        isPaid={isPaid}
        sandboxBilling={sandboxBilling}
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
          setShareOpen(true);
        }}
      />
    );
  }

  if (!effectiveToken) {
    return (
      <main className="min-h-0 flex-1 overflow-y-auto px-3 py-6 sm:px-6 lg:pb-24">
        <div className="mx-auto max-w-md space-y-4 clip-chamfer surface-card border border-line/60 bg-panel p-5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-brand text-base font-bold tracking-wide text-ink">
              {t("ห้องดราฟต์สด")} <span className="font-mono tabular-nums text-gold">{roomCode}</span>
            </h1>
            <Button size="sm" icon={ArrowLeft} onClick={() => navigateTo("/room")}>
              <StableButtonLabel message="กลับ" />
            </Button>
          </div>
          {publicError ? (
            <p role="alert" className="clip-chamfer-sm bg-red/10 px-3 py-2 text-xs text-red">{t(publicError)}</p>
          ) : publicInfo ? (
            <div className="space-y-1 text-xs text-muted">
              <p className="font-brand text-sm font-bold text-ink">
                {publicInfo.team_a_name} vs {publicInfo.team_b_name}
              </p>
              <p className="font-mono text-[11px] tabular-nums text-dim">
                Bo{publicInfo.best_of} · {publicInfo.global_ban ? t("Global Ban") : t("ดราฟต์ปกติ")}
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted">{t("กำลังโหลด…")}</p>
          )}
          <p className="text-xs leading-relaxed text-muted">
            {t("กรุณาเปิดห้องผ่านลิงก์ที่มีสิทธิ์จากผู้สร้างห้อง")}
          </p>
        </div>
      </main>
    );
  }

  const recordedGames = room.config && room.state
    ? toRecordedDraftGames(roomCode, room.config, room.state)
    : [];

  function handleSaveHistory() {
    if (recordedGames.length === 0) return;
    const res = onImportGames(recordedGames);
    setSavedCount(res.imported + res.skipped);
    setHistoryResult(res);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">
      {/* Compact Room Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-panel px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="toolbar" icon={ArrowLeft} onClick={() => navigateTo("/room")} aria-label={t("กลับหน้าห้อง")}>
            <span className="hidden sm:inline">{t("ห้องทั้งหมด")}</span>
          </Button>
          <span className="font-mono text-xs font-bold tabular-nums text-gold">{roomCode}</span>
          {room.role && (
            <span className="clip-chamfer-sm bg-panel-2 px-1.5 py-0.5 font-display text-xs font-semibold text-muted">
              {t(ROLE_LABELS[room.role])}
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
          {recordedGames.length > 0 && (
            <Button size="toolbar" icon={Share2} onClick={() => setSeriesShareOpen(true)}>
              <StableButtonLabel message="แชร์ผล" />
            </Button>
          )}
          <Button size="toolbar" variant="secondary" icon={Link2} onClick={() => setShareOpen(true)}>
            <StableButtonLabel message="ลิงก์ห้อง" />
          </Button>
        </div>
      </header>

      {room.lastError && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-2 clip-chamfer-sm bg-red/10 px-3 py-2 text-xs text-red sm:px-4">
          <span className="min-w-0">{t(room.lastError.message)}</span>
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
                <StableButtonLabel message="ดูแพ็กเกจ" />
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

      {room.role === "host" && room.config && room.state && room.state.status !== "lobby" && (
        <LiveRoomHostBar
          config={room.config}
          state={room.state}
          savedCount={savedCount}
          onPause={room.sendPause}
          onResume={room.sendResume}
          onUndo={room.sendUndo}
          onFinishGame={room.sendFinishGame}
          onNextGame={room.sendNextGame}
          onSaveHistory={handleSaveHistory}
        />
      )}

      {room.config && room.state && room.role ? (
        <LiveRoomBoard
          roomCode={roomCode}
          config={room.config}
          state={room.state}
          role={room.role}
          participants={room.participants}
          hostTokens={room.role === "host" ? roomTokens : null}
          heroes={heroes}
          heroMap={heroMap}
          isHeroesLoading={isHeroesLoading}
          isPaid={isPaid}
          remainingMs={room.remainingMs}
          aiPrediction={room.aiPrediction}
          aiLoading={room.aiLoading}
          onReady={room.sendReady}
          onStart={room.role === "host" ? room.sendStart : undefined}
          onHover={room.sendHover}
          onLock={room.sendLock}
          onOpenAuthModal={onOpenAuthModal}
        />
      ) : (
        <main className="flex flex-1 items-center justify-center p-6 text-xs text-muted">
          {room.status === "error"
            ? t(room.lastError?.message ?? "ลิงก์ห้องไม่ถูกต้องหรือหมดสิทธิ์แล้ว")
            : t("กำลังเชื่อมต่อห้องดราฟต์สด…")}
        </main>
      )}

      {shareOpen && (
        <LiveRoomShareModal
          roomCode={roomCode}
          tokens={room.role === "host" ? roomTokens : null}
          currentRole={room.role}
          currentToken={effectiveToken}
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

