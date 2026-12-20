import { ArrowRight, Ban, ClockAlert, Lock, Radio, Swords, Trophy, X } from "@keyline-icons/react/sharp";
import { type FormEvent, useState } from "react";
import {
  buildRoomPath,
  createLiveRoom,
  listStoredRooms,
  normalizeRoomCode,
  parseRoomLocation,
  removeStoredRoom,
  roomErrorMessage,
} from "../../api/rooms";
import { useLanguage } from "../../i18n/language";
import type { LeagueCode, TeamId } from "../../types/draft";
import type { AiMode, BestOfOption, CreateLiveRoomResponse, StoredRoomTokens, TimeoutMode } from "../../types/rooms";
import { navigateTo } from "../../utils/navigation";
import { StableButtonLabel } from "../StableButtonLabel";
import { Button } from "../ui/Button";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";

interface LiveRoomLobbyProps {
  isPaid: boolean;
  sandboxBilling: boolean;
  onOpenPlans: () => void;
  onRoomCreated: (resp: CreateLiveRoomResponse) => void;
}

const BEST_OF_OPTIONS: BestOfOption[] = [1, 3, 5, 7];
const LEAGUES: LeagueCode[] = ["GLOBAL", "RPL", "GCS", "AOG", "INTL"];
const TIMER_OPTIONS: (number | null)[] = [null, 30, 45, 60, 90];

type PresetKey = "scrim" | "tournament" | "casual";
interface MatchPreset {
  key: PresetKey;
  label: string;
  bestOf: BestOfOption;
  timerSeconds: number | null;
  globalBan: boolean;
  timeoutMode: TimeoutMode;
  paidOnly?: boolean;
}

const MATCH_PRESETS: MatchPreset[] = [
  { key: "scrim", label: "ซ้อมทีม", bestOf: 3, timerSeconds: 45, globalBan: true, timeoutMode: "hover_or_pause" },
  { key: "tournament", label: "ทัวร์นาเมนต์", bestOf: 5, timerSeconds: 30, globalBan: true, timeoutMode: "tournament", paidOnly: true },
  { key: "casual", label: "ดราฟต์อิสระ", bestOf: 1, timerSeconds: null, globalBan: false, timeoutMode: "hover_or_pause" },
];

function formatRemaining(expiresAt: number, t: (key: string, ...args: (string | number)[]) => string): string {
  const diffMin = Math.max(1, Math.round((expiresAt - Date.now() / 1000) / 60));
  if (diffMin >= 60) {
    const hours = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    return mins > 0 ? t("เหลือ {0} ชม. {1} นาที", hours, mins) : t("เหลือ {0} ชม.", hours);
  }
  return t("เหลือ {0} นาที", diffMin);
}

export function LiveRoomLobby({
  isPaid,
  sandboxBilling,
  onOpenPlans,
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
  const [mobileTab, setMobileTab] = useState<"create" | "join">("create");
  const [storedRooms, setStoredRooms] = useState<StoredRoomTokens[]>(() => listStoredRooms());

  const gatingActive = sandboxBilling && !isPaid;
  const resolvedA = teamAName.trim() || "Team A";
  const resolvedB = teamBName.trim() || "Team B";
  const bluePreviewName = blueSideTeam === "A" ? resolvedA : resolvedB;
  const redPreviewName = blueSideTeam === "A" ? resolvedB : resolvedA;

  function applyPreset(preset: MatchPreset) {
    if (preset.paidOnly && gatingActive) return;
    setBestOf(preset.bestOf);
    setTimerSeconds(preset.timerSeconds);
    setGlobalBan(preset.globalBan);
    setTimeoutMode(preset.timeoutMode);
  }

  function isPresetActive(preset: MatchPreset): boolean {
    return (
      bestOf === preset.bestOf &&
      timerSeconds === preset.timerSeconds &&
      globalBan === preset.globalBan &&
      timeoutMode === preset.timeoutMode
    );
  }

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
        team_a_name: resolvedA,
        team_b_name: resolvedB,
        blue_side_team: blueSideTeam,
        league,
      });
      onRoomCreated(resp);
      setStoredRooms(listStoredRooms());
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

  function handleForgetRoom(code: string) {
    removeStoredRoom(code);
    setStoredRooms(listStoredRooms());
  }

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6 sm:py-6 lg:pb-24">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Radio className="size-5 shrink-0 text-gold" aria-hidden="true" />
              <h1 className="font-brand text-xl font-bold tracking-wide text-ink sm:text-2xl">
                {t("ห้องดราฟต์สด")}
              </h1>
              <span className="clip-chamfer-sm bg-gold/15 px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider text-gold uppercase">
                Beta
              </span>
            </div>
            <p className="mt-1 text-xs text-muted sm:text-sm">
              {t("ดราฟต์พร้อมกันแบบเรียลไทม์ผ่านลิงก์แยกฝั่ง ไม่ต้องล็อกอินเพื่อเข้าร่วม")}
            </p>
          </div>
          {gatingActive && (
            <Button size="sm" variant="secondary" onClick={onOpenPlans}>
              <StableButtonLabel message="ดูแพ็กเกจ" />
            </Button>
          )}
        </header>

        <div className="lg:hidden">
          <SegmentedControl
            fullWidth
            ariaLabel={t("โหมดห้องดราฟต์")}
            value={mobileTab}
            onChange={setMobileTab}
            options={[
              { value: "create", label: t("สร้างห้อง") },
              { value: "join", label: t("เข้าร่วม") },
            ]}
            optionClassName="min-h-10"
          />
        </div>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(340px,0.85fr)] lg:items-start">
          {/* Left Column: Create Match Form */}
          <form
            onSubmit={(e) => void handleCreate(e)}
            className={`min-w-0 space-y-5 clip-chamfer border border-line-strong bg-panel p-4 sm:p-6 ${mobileTab === "join" ? "hidden lg:block" : ""}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-brand text-base font-bold tracking-wide text-ink">{t("สร้างห้องใหม่")}</h2>
              {gatingActive && (
                <span className="clip-chamfer-sm bg-panel-2 px-2 py-0.5 font-mono text-[11px] text-dim">
                  {t("ฟรี: Bo1/Bo3 · 4 ชม.")}
                </span>
              )}
            </div>

            {/* Quick Presets */}
            <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label={t("พรีเซ็ตการแข่งขัน")}>
              {MATCH_PRESETS.map((preset) => {
                const locked = Boolean(preset.paidOnly && gatingActive);
                const active = isPresetActive(preset);
                return (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={locked}
                    aria-pressed={active}
                    onClick={() => applyPreset(preset)}
                    className={`flex min-w-0 flex-col items-start gap-0.5 clip-chamfer-sm border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-45 ${
                      active
                        ? "border-gold/70 bg-gold/12 text-ink"
                        : "border-line bg-panel-2 text-muted hover:border-line-strong hover:text-ink"
                    }`}
                  >
                    <span className="flex w-full items-center justify-between gap-1 font-display text-xs font-bold">
                      <span className="truncate">{t(preset.label)}</span>
                      {locked && <Lock className="size-3 shrink-0 text-dim" aria-hidden="true" />}
                    </span>
                    <span className="font-mono text-[11px] text-dim">
                      Bo{preset.bestOf} · {preset.timerSeconds === null ? t("ปิดจับเวลา") : t("{0} วิ", preset.timerSeconds)}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Section 1: Teams & Side */}
            <section className="space-y-3 border-t border-line pt-4">
              <h3 className="flex items-center gap-1.5 font-display text-[11px] font-bold tracking-wider text-muted uppercase">
                <Swords className="size-3.5 text-gold" aria-hidden="true" />
                {t("คู่แข่งขันและฝั่งเริ่มต้น")}
              </h3>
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
                    className="min-h-10 w-full clip-chamfer-sm border border-line bg-panel-2 px-3 font-brand text-sm text-ink placeholder:text-dim focus:border-gold focus-visible:outline-2 focus-visible:outline-gold"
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
                    className="min-h-10 w-full clip-chamfer-sm border border-line bg-panel-2 px-3 font-brand text-sm text-ink placeholder:text-dim focus:border-gold focus-visible:outline-2 focus-visible:outline-gold"
                  />
                </label>
              </div>
              <div className="min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("ฝั่ง Blue เกม 1")}
                </span>
                <SegmentedControl
                  options={[
                    { value: "A", label: resolvedA },
                    { value: "B", label: resolvedB },
                  ]}
                  value={blueSideTeam}
                  onChange={setBlueSideTeam}
                  tone="blue"
                  ariaLabel={t("ฝั่ง Blue เกม 1")}
                  fullWidth
                  optionClassName="min-h-9! wrap-anywhere"
                />
              </div>
            </section>

            {/* Section 2: Series Rules */}
            <section className="space-y-3 border-t border-line pt-4">
              <h3 className="flex items-center gap-1.5 font-display text-[11px] font-bold tracking-wider text-muted uppercase">
                <Trophy className="size-3.5 text-gold" aria-hidden="true" />
                {t("กติกาซีรีส์")}
              </h3>
              <div className="min-w-0 space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("รูปแบบซีรีส์")}
                </span>
                <SegmentedControl
                  options={BEST_OF_OPTIONS.map((opt) => ({
                    value: opt,
                    label: <span className="font-mono tabular-nums">Bo{opt}</span>,
                    disabled: gatingActive && opt > 3,
                    icon: gatingActive && opt > 3 ? <Lock className="size-3" aria-hidden="true" /> : undefined,
                  }))}
                  value={bestOf}
                  onChange={setBestOf}
                  ariaLabel={t("รูปแบบซีรีส์")}
                  fullWidth
                  optionClassName="min-h-9"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block min-w-0 space-y-1.5">
                  <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                    {t("เวลาต่อตา")}
                  </span>
                  <Select
                    size="lg"
                    value={timerSeconds === null ? "off" : String(timerSeconds)}
                    onChange={(e) => setTimerSeconds(e.target.value === "off" ? null : Number(e.target.value))}
                    className="w-full border-line px-3 font-mono tabular-nums"
                  >
                    {TIMER_OPTIONS.map((sec) => (
                      <option key={sec === null ? "off" : sec} value={sec === null ? "off" : sec}>
                        {sec === null ? t("ปิดจับเวลา") : t("{0} วิ", sec)}
                      </option>
                    ))}
                  </Select>
                </label>

                <label className="block min-w-0 space-y-1.5">
                  <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                    {t("เมื่อหมดเวลา")}
                  </span>
                  <Select
                    size="lg"
                    value={timeoutMode}
                    onChange={(e) => setTimeoutMode(e.target.value as TimeoutMode)}
                    className="w-full border-line px-3"
                  >
                    <option value="hover_or_pause">{t("ล็อกตัวเล็ง / พักเวลา")}</option>
                    <option value="tournament">{t("ข้ามแบน / สุ่มตัว")}</option>
                  </Select>
                </label>

                <label className="block min-w-0 space-y-1.5">
                  <span className="block font-display text-[11px] font-semibold tracking-wider text-muted uppercase">
                    {t("ลีก")}
                  </span>
                  <Select
                    size="lg"
                    value={league}
                    onChange={(e) => setLeague(e.target.value as LeagueCode)}
                    className="w-full border-line px-3 font-mono tabular-nums"
                  >
                    {LEAGUES.map((item) => (
                      <option key={item} value={item}>{item}</option>
                    ))}
                  </Select>
                </label>
              </div>
            </section>

            {/* Section 3: Draft Controls */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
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

              <Button type="submit" variant="primary" icon={Radio} disabled={busy} className="w-full sm:w-auto">
                <StableButtonLabel
                  message={busy ? "กำลังสร้างห้อง…" : "สร้างห้องดราฟต์สด"}
                  alternatives={["กำลังสร้างห้อง…", "สร้างห้องดราฟต์สด"]}
                />
              </Button>
            </div>

            {error && (
              <p role="alert" className="clip-chamfer-sm bg-red/10 px-3 py-2 text-xs text-red">
                {t(error)}
              </p>
            )}
          </form>

          {/* Right Column: Live Matchup Preview + Join Room + Active Rooms / Guide */}
          <div className="min-w-0 space-y-4">
            {/* Live Matchup Preview */}
            <section
              aria-label={t("ตัวอย่างแมตช์")}
              className={`min-w-0 clip-chamfer border border-line-strong bg-panel overflow-hidden ${mobileTab === "join" ? "hidden lg:block" : ""}`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-line bg-panel-2 px-4 py-2">
                <span className="font-display text-[11px] font-bold tracking-wider text-muted uppercase">
                  {t("ตัวอย่างแมตช์")}
                </span>
                <span className="font-mono text-[11px] font-bold text-gold tabular-nums">
                  Bo{bestOf} · {league}
                </span>
              </div>
              <div className="p-4">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
                  <div className="min-w-0 border-l-2 border-blue pl-2.5">
                    <span className="block font-display text-[10px] font-bold tracking-wider text-blue uppercase">
                      Blue
                    </span>
                    <p className="truncate font-brand text-base font-bold text-ink sm:text-lg" title={bluePreviewName}>
                      {bluePreviewName}
                    </p>
                  </div>
                  <span className="clip-chamfer-sm bg-bg px-2.5 py-1 font-mono text-xs font-bold text-gold">
                    VS
                  </span>
                  <div className="min-w-0 border-r-2 border-red pr-2.5 text-right">
                    <span className="block font-display text-[10px] font-bold tracking-wider text-red uppercase">
                      Red
                    </span>
                    <p className="truncate font-brand text-base font-bold text-ink sm:text-lg" title={redPreviewName}>
                      {redPreviewName}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-line pt-3 font-mono text-[11px] text-muted">
                  <span className="inline-flex items-center gap-1 clip-chamfer-sm bg-panel-2 px-2 py-0.5 tabular-nums">
                    <ClockAlert className="size-3 text-gold" aria-hidden="true" />
                    {timerSeconds === null ? t("ปิดจับเวลา") : t("{0} วิ", timerSeconds)}
                  </span>
                  <span className={`inline-flex items-center gap-1 clip-chamfer-sm px-2 py-0.5 ${globalBan ? "bg-gold/12 text-gold" : "bg-panel-2 text-dim"}`}>
                    <Ban className="size-3" aria-hidden="true" />
                    {globalBan ? t("Global Ban") : t("ดราฟต์ปกติ")}
                  </span>
                  {aiMode === "private" && (
                    <span className="inline-flex items-center gap-1 clip-chamfer-sm bg-blue/12 px-2 py-0.5 text-blue">
                      {t("AI ส่วนตัว")}
                    </span>
                  )}
                </div>
              </div>
            </section>

            {/* Join Room Card */}
            <form
              onSubmit={handleJoin}
              className={`min-w-0 space-y-3 clip-chamfer border border-line-strong bg-panel p-4 sm:p-5 ${mobileTab === "create" ? "hidden lg:block" : ""}`}
            >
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
                  className="min-h-10 w-full clip-chamfer-sm border border-line bg-panel-2 px-3 font-mono text-xs tabular-nums text-ink placeholder:text-dim focus:border-gold focus-visible:outline-2 focus-visible:outline-gold"
                />
              </label>
              {joinError && (
                <p role="alert" className="text-xs text-red">{t(joinError)}</p>
              )}
              <Button type="submit" fullWidth icon={ArrowRight}>
                <StableButtonLabel message="เข้าสู่ห้อง" />
              </Button>
            </form>

            {/* Active Stored Rooms or Quick 3-Step Guide */}
            {storedRooms.length > 0 ? (
              <section
                aria-label={t("ห้องที่เปิดอยู่")}
                className="min-w-0 space-y-2.5 clip-chamfer border border-line-strong bg-panel p-4 sm:p-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-brand text-sm font-bold tracking-wide text-ink">{t("ห้องที่เปิดอยู่")}</h2>
                  <span className="font-mono text-[11px] tabular-nums text-dim">{storedRooms.length}</span>
                </div>
                <ul className="divide-y divide-line">
                  {storedRooms.slice(0, 4).map((item) => (
                    <li key={item.roomCode} className="flex min-w-0 items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                      <div className="min-w-0">
                        <span className="block font-mono text-sm font-bold tracking-wider text-gold tabular-nums">
                          {item.roomCode}
                        </span>
                        <span className="block text-[11px] text-dim">{formatRemaining(item.expiresAt, t)}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => navigateTo(buildRoomPath(item.roomCode, item.hostToken))}
                        >
                          {t("เข้าห้อง")}
                        </Button>
                        <button
                          type="button"
                          onClick={() => handleForgetRoom(item.roomCode)}
                          aria-label={t("ลบห้อง {0} จากรายการ", item.roomCode)}
                          className="grid size-8 shrink-0 place-items-center clip-chamfer-sm text-dim hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : (
              <section
                aria-label={t("ขั้นตอนใช้งาน")}
                className="min-w-0 space-y-2.5 clip-chamfer border border-line bg-panel p-4 sm:p-5"
              >
                <h2 className="font-brand text-sm font-bold tracking-wide text-ink">{t("ขั้นตอนใช้งาน")}</h2>
                <ol className="space-y-2 text-xs text-muted">
                  <li className="flex items-start gap-2.5">
                    <span className="grid size-5 shrink-0 place-items-center clip-chamfer-sm bg-gold/15 font-mono text-[10px] font-bold text-gold">1</span>
                    <span>{t("ตั้งชื่อทีม กติกา แล้วกดสร้างห้อง")}</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="grid size-5 shrink-0 place-items-center clip-chamfer-sm bg-blue/15 font-mono text-[10px] font-bold text-blue">2</span>
                    <span>{t("ส่งลิงก์แยกฝั่งให้ Blue / Red และผู้ชม")}</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="grid size-5 shrink-0 place-items-center clip-chamfer-sm bg-red/15 font-mono text-[10px] font-bold text-red">3</span>
                    <span>{t("กดพร้อมทั้งสองฝั่ง ดราฟต์จะเริ่มอัตโนมัติ")}</span>
                  </li>
                </ol>
              </section>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
