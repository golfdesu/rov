import { ArrowLeft, Lock, Radio } from "@keyline-icons/react/sharp";
import { type FormEvent, useState } from "react";
import { buildRoomPath, createLiveRoom, normalizeRoomCode, parseRoomLocation, roomErrorMessage } from "../../api/rooms";
import { useLanguage } from "../../i18n/language";
import type { LeagueCode, TeamId } from "../../types/draft";
import type { AiMode, BestOfOption, CreateLiveRoomResponse, TimeoutMode } from "../../types/rooms";
import { navigateTo } from "../../utils/navigation";
import { StableButtonLabel } from "../StableButtonLabel";
import { Button } from "../ui/Button";

interface LiveRoomLobbyProps {
  isPaid: boolean;
  sandboxBilling: boolean;
  onOpenPlans: () => void;
  onBack: () => void;
  onRoomCreated: (resp: CreateLiveRoomResponse) => void;
}

const BEST_OF_OPTIONS: BestOfOption[] = [1, 3, 5, 7];
const LEAGUES: LeagueCode[] = ["GLOBAL", "RPL", "GCS", "AOG", "INTL"];
const TIMER_OPTIONS: (number | null)[] = [null, 30, 45, 60, 90];

export function LiveRoomLobby({
  isPaid,
  sandboxBilling,
  onOpenPlans,
  onBack,
  onRoomCreated,
}: LiveRoomLobbyProps) {
  const { t } = useLanguage();
  const [teamAName, setTeamAName] = useState("Team A");
  const [teamBName, setTeamBName] = useState("Team B");
  const [blueSideTeam, setBlueSideTeam] = useState<TeamId>("A");
  const [bestOf, setBestOf] = useState<BestOfOption>(3);
  const [globalBan, setGlobalBan] = useState(true);
  const [timerSeconds, setTimerSeconds] = useState<number | null>(45);
  const [timeoutMode, setTimeoutMode] = useState<TimeoutMode>("hover_or_pause");
  const [aiMode, setAiMode] = useState<AiMode>("off");
  const [league, setLeague] = useState<LeagueCode>("GLOBAL");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);

  const gatingActive = sandboxBilling && !isPaid;

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const resp = await createLiveRoom({
        best_of: bestOf,
        global_ban: globalBan,
        timer_seconds: timerSeconds,
        ai_mode: aiMode,
        timeout_mode: timeoutMode,
        team_a_name: teamAName.trim() || "Team A",
        team_b_name: teamBName.trim() || "Team B",
        blue_side_team: blueSideTeam,
        league,
      });
      onRoomCreated(resp);
      navigateTo(buildRoomPath(resp.room_code, resp.host_token));
    } catch (err) {
      setError(roomErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function handleJoin(event: FormEvent) {
    event.preventDefault();
    setJoinError(null);
    const trimmed = joinInput.trim();
    if (!trimmed) {
      setJoinError("กรุณาใส่รหัสห้องหรือวางลิงก์ห้อง");
      return;
    }
    try {
      if (trimmed.includes("/room/")) {
        const parsed = new URL(trimmed, window.location.origin);
        const { code, token } = parseRoomLocation(parsed.pathname, parsed.hash);
        if (code) {
          navigateTo(buildRoomPath(code, token));
          return;
        }
      }
    } catch {
      // Fall through to plain code check.
    }
    const code = normalizeRoomCode(trimmed);
    if (!code) {
      setJoinError("รหัสห้องต้องมี 8 ตัวอักษรหรือตัวเลข");
      return;
    }
    navigateTo(buildRoomPath(code));
  }

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6 sm:py-6 lg:pb-24">
      <div className="mx-auto max-w-4xl space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <Button size="sm" icon={ArrowLeft} onClick={onBack} aria-label={t("กลับหน้ากระดานดราฟต์")}>
              <span className="hidden sm:inline">{t("กระดานดราฟต์")}</span>
            </Button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-brand text-xl font-bold tracking-wide text-ink sm:text-2xl">
                  {t("ห้องดราฟต์สด")}
                </h1>
                <span className="font-display text-[11px] font-medium text-dim">Beta</span>
              </div>
              <p className="mt-0.5 text-xs text-muted sm:text-sm">
                {t("ดราฟต์พร้อมกันแบบเรียลไทม์ผ่านลิงก์แยกฝั่ง ไม่ต้องล็อกอินเพื่อเข้าร่วม")}
              </p>
            </div>
          </div>
          {gatingActive && (
            <Button size="sm" variant="secondary" onClick={onOpenPlans}>
              <StableButtonLabel message="ดูแพ็กเกจ" />
            </Button>
          )}
        </header>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
          <form onSubmit={(e) => void handleCreate(e)} className="min-w-0 space-y-5 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-brand text-[15px] font-bold tracking-wide text-ink">{t("สร้างห้องใหม่")}</h2>
              {gatingActive && (
                <span className="font-mono text-[11px] text-dim">{t("ฟรี: Bo1/Bo3 · 4 ชม.")}</span>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("ชื่อทีม A")}
                </span>
                <input
                  type="text"
                  maxLength={32}
                  value={teamAName}
                  onChange={(e) => setTeamAName(e.target.value)}
                  className="min-h-10 w-full clip-chamfer-sm bg-panel-2 px-3 font-brand text-sm text-ink placeholder:text-dim focus-visible:outline-2 focus-visible:outline-gold"
                />
              </label>
              <label className="block min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("ชื่อทีม B")}
                </span>
                <input
                  type="text"
                  maxLength={32}
                  value={teamBName}
                  onChange={(e) => setTeamBName(e.target.value)}
                  className="min-h-10 w-full clip-chamfer-sm bg-panel-2 px-3 font-brand text-sm text-ink placeholder:text-dim focus-visible:outline-2 focus-visible:outline-gold"
                />
              </label>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("รูปแบบซีรีส์")}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {BEST_OF_OPTIONS.map((opt) => {
                    const locked = gatingActive && opt > 3;
                    const active = bestOf === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        disabled={locked}
                        aria-pressed={active}
                        onClick={() => setBestOf(opt)}
                        className={`inline-flex min-h-9 items-center gap-1 clip-chamfer-sm border border-transparent px-3 font-mono text-xs tabular-nums font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-45 ${
                          active ? "bg-gold/15 text-gold" : "bg-panel-2 text-muted hover:text-ink"
                        }`}
                      >
                        Bo{opt}
                        {locked && <Lock className="size-3" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("ฝั่ง Blue เกม 1")}
                </span>
                <div className="flex gap-1.5">
                  {(["A", "B"] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      aria-pressed={blueSideTeam === side}
                      onClick={() => setBlueSideTeam(side)}
                      className={`min-h-9 min-w-0 flex-1 break-words clip-chamfer-sm border border-transparent px-3 font-display text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                        blueSideTeam === side ? "bg-blue/20 text-blue" : "bg-panel-2 text-muted hover:text-ink"
                      }`}
                    >
                      {side === "A" ? teamAName.trim() || "Team A" : teamBName.trim() || "Team B"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <label className="block min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("เวลาต่อตา")}
                </span>
                <select
                  value={timerSeconds === null ? "off" : String(timerSeconds)}
                  onChange={(e) => setTimerSeconds(e.target.value === "off" ? null : Number(e.target.value))}
                  className="min-h-10 w-full clip-chamfer-sm bg-panel-2 px-3 font-mono text-xs tabular-nums text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  {TIMER_OPTIONS.map((sec) => (
                    <option key={sec === null ? "off" : sec} value={sec === null ? "off" : sec}>
                      {sec === null ? t("ปิดจับเวลา") : t("{0} วิ", sec)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("เมื่อหมดเวลา")}
                </span>
                <select
                  value={timeoutMode}
                  onChange={(e) => setTimeoutMode(e.target.value as TimeoutMode)}
                  className="min-h-10 w-full clip-chamfer-sm bg-panel-2 px-3 font-display text-xs text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <option value="hover_or_pause">{t("ล็อกตัวเล็ง / พักเวลา")}</option>
                  <option value="tournament">{t("ข้ามแบน / สุ่มตัว")}</option>
                </select>
              </label>

              <label className="block min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("ลีก")}
                </span>
                <select
                  value={league}
                  onChange={(e) => setLeague(e.target.value as LeagueCode)}
                  className="min-h-10 w-full clip-chamfer-sm bg-panel-2 px-3 font-mono text-xs tabular-nums text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  {LEAGUES.map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line/60 pt-4">
              <button
                type="button"
                role="switch"
                aria-checked={globalBan}
                onClick={() => setGlobalBan((prev) => !prev)}
                className="inline-flex min-h-9 items-center gap-2 font-display text-xs font-medium text-ink focus-visible:outline-2 focus-visible:outline-gold"
              >
                <span className={`relative inline-flex h-5 w-9 shrink-0 items-center clip-chamfer-sm border border-transparent transition-colors ${globalBan ? "bg-gold" : "bg-line-strong"}`}>
                  <span className={`size-3.5 clip-chamfer-sm bg-bg transition-transform ${globalBan ? "translate-x-4.5" : "translate-x-0.5"}`} />
                </span>
                <span>{t("Global Ban")}</span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={aiMode === "private"}
                disabled={gatingActive}
                onClick={() => setAiMode((prev) => (prev === "private" ? "off" : "private"))}
                className="inline-flex min-h-9 items-center gap-2 font-display text-xs font-medium text-ink focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className={`relative inline-flex h-5 w-9 shrink-0 items-center clip-chamfer-sm border border-transparent transition-colors ${aiMode === "private" ? "bg-gold" : "bg-line-strong"}`}>
                  <span className={`size-3.5 clip-chamfer-sm bg-bg transition-transform ${aiMode === "private" ? "translate-x-4.5" : "translate-x-0.5"}`} />
                </span>
                <span className="inline-flex items-center gap-1">
                  {t("AI ส่วนตัว")}
                  {gatingActive && <Lock className="size-3 text-muted" aria-hidden="true" />}
                </span>
              </button>
            </div>

            {error && (
              <p role="alert" className="clip-chamfer-sm bg-red/10 px-3 py-2 text-xs text-red">
                {t(error)}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="submit" variant="primary" icon={Radio} disabled={busy}>
                <StableButtonLabel
                  message={busy ? "กำลังสร้างห้อง…" : "สร้างห้องดราฟต์สด"}
                  alternatives={["กำลังสร้างห้อง…", "สร้างห้องดราฟต์สด"]}
                />
              </Button>
            </div>
          </form>

          <form onSubmit={handleJoin} className="min-w-0 space-y-4 self-start clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
            <h2 className="font-brand text-[15px] font-bold tracking-wide text-ink">{t("เข้าร่วมห้อง")}</h2>
            <p className="text-xs leading-relaxed text-muted">
              {t("วางลิงก์ที่ได้รับจากผู้สร้างห้อง หรือกรอกรหัสห้อง 8 หลัก")}
            </p>
            <label className="block space-y-1.5">
              <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                {t("รหัสหรือลิงก์ห้อง")}
              </span>
              <input
                type="text"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                placeholder="ABCD2345"
                className="min-h-10 w-full clip-chamfer-sm bg-panel-2 px-3 font-mono text-xs tabular-nums text-ink placeholder:text-dim focus-visible:outline-2 focus-visible:outline-gold"
              />
            </label>
            {joinError && (
              <p role="alert" className="text-xs text-red">{t(joinError)}</p>
            )}
            <Button type="submit" fullWidth>
              <StableButtonLabel message="เข้าสู่ห้อง" />
            </Button>
          </form>
        </div>
      </div>
    </main>
  );
}
