import {
  Ban,
  Check,
  CircleCheck,
  ClockAlert,
  Copy,
  Lock,
  Play,
  Sparkles,
  Users,
} from "@keyline-icons/react/sharp";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { buildRoomShareUrl } from "../../api/rooms";
import { useLanguage } from "../../i18n/language";
import { CANONICAL_DRAFT_STEPS, type DraftPredictionResponse, type Hero } from "../../types/draft";
import type { LiveRoomConfig, LiveRoomState, ParticipantInfo, RoomRole, StoredRoomTokens } from "../../types/rooms";
import { displayName } from "../../utils/heroNames";
import { HeroGrid } from "../HeroGrid";
import { HeroPortrait } from "../HeroPortrait";
import { StableButtonLabel } from "../StableButtonLabel";
import { TeamColumn } from "../TeamColumn";
import { Button } from "../ui/Button";
import { Tabs } from "../ui/Tabs";

const DraftGamePlanPanel = lazy(() =>
  import("../DraftGamePlanPanel").then((m) => ({ default: m.DraftGamePlanPanel })),
);

interface LiveRoomBoardProps {
  roomCode: string;
  config: LiveRoomConfig;
  state: LiveRoomState;
  role: RoomRole;
  participants: ParticipantInfo[];
  hostTokens: StoredRoomTokens | null;
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isHeroesLoading: boolean;
  isPaid: boolean;
  remainingMs: number | null;
  aiPrediction: DraftPredictionResponse | null;
  aiLoading: boolean;
  onReady: (ready: boolean) => void;
  onStart?: () => void;
  onHover: (hero: string | null) => void;
  onLock: (hero: string) => void;
  onOpenAuthModal: () => void;
}

function formatTimer(ms: number | null): string {
  if (ms === null) return "--";
  return String(Math.ceil(ms / 1000)).padStart(2, "0");
}

function seriesWins(state: LiveRoomState): { winsA: number; winsB: number } {
  let winsA = 0;
  let winsB = 0;
  for (const g of state.games) {
    const winnerTeam =
      g.winner_side === "blue"
        ? g.blue_side_team
        : g.winner_side === "red"
          ? g.blue_side_team === "A"
            ? "B"
            : "A"
          : null;
    if (winnerTeam === "A") winsA += 1;
    else if (winnerTeam === "B") winsB += 1;
  }
  return { winsA, winsB };
}

export function LiveRoomBoard({
  roomCode,
  config,
  state,
  role,
  participants,
  hostTokens,
  heroes,
  heroMap,
  isHeroesLoading,
  isPaid,
  remainingMs,
  aiPrediction,
  aiLoading,
  onReady,
  onStart,
  onHover,
  onLock,
  onOpenAuthModal,
}: LiveRoomBoardProps) {
  const { t } = useLanguage();
  const [selection, setSelection] = useState<{ hero: string; rev: number } | null>(null);
  const [centerTab, setCenterTab] = useState<"heroes" | "plan">("heroes");
  const [copiedRole, setCopiedRole] = useState<"blue" | "red" | "spectator" | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const currentStep = state.step_index < 18 ? CANONICAL_DRAFT_STEPS[state.step_index] : null;
  const activeRole: RoomRole | null = currentStep ? currentStep.side : null;
  const canAct =
    state.status === "drafting" &&
    currentStep !== null &&
    (role === "host" || role === activeRole);

  const blueTeamName = state.blue_side_team === "A" ? config.team_a_name : config.team_b_name;
  const redTeamName = state.blue_side_team === "A" ? config.team_b_name : config.team_a_name;
  const blueUsed = state.blue_side_team === "A" ? state.global_bans.team_a_used : state.global_bans.team_b_used;
  const redUsed = state.blue_side_team === "A" ? state.global_bans.team_b_used : state.global_bans.team_a_used;
  const blueConnected = participants.some((p) => p.role === "blue");
  const redConnected = participants.some((p) => p.role === "red");

  const unavailableHeroes = useMemo(() => {
    const set = new Set<string>([
      ...state.blue_picks,
      ...state.red_picks,
      ...state.blue_bans,
      ...state.red_bans,
    ]);
    if (config.global_ban && currentStep?.action === "pick") {
      for (const h of state.global_bans.universal_bans) set.add(h);
      const teamUsed = currentStep.side === "blue" ? blueUsed : redUsed;
      for (const h of teamUsed) set.add(h);
    }
    return set;
  }, [
    state.blue_picks,
    state.red_picks,
    state.blue_bans,
    state.red_bans,
    state.global_bans,
    config.global_ban,
    currentStep,
    blueUsed,
    redUsed,
  ]);

  const recommendedRanks = useMemo(() => {
    const map = new Map<string, number>();
    if (!aiPrediction || role === "spectator") return map;
    aiPrediction.recommendations.forEach((rec, idx) => map.set(rec.hero_name, idx + 1));
    return map;
  }, [aiPrediction, role]);

  const activeHover = currentStep ? (currentStep.side === "blue" ? state.blue_hover : state.red_hover) : null;
  const pendingCandidate = selection?.rev === state.rev && !unavailableHeroes.has(selection.hero) ? selection.hero : null;
  const { winsA, winsB } = seriesWins(state);
  const blueWins = state.blue_side_team === "A" ? winsA : winsB;
  const redWins = state.blue_side_team === "A" ? winsB : winsA;
  const myReady = role === "blue" ? state.blue_ready : role === "red" ? state.red_ready : false;
  const showPlanTab = state.status === "game_complete" || state.status === "series_complete";
  const progressPct = Math.min(100, Math.round((state.step_index / 18) * 100));

  function handleSelectHero(hero: string) {
    if (!canAct || unavailableHeroes.has(hero)) return;
    setSelection({ hero, rev: state.rev });
    onHover(hero);
  }

  function handleConfirmLock() {
    if (!canAct || !pendingCandidate) return;
    onLock(pendingCandidate);
    setSelection(null);
  }

  async function handleQuickCopy(target: "blue" | "red" | "spectator", token: string) {
    try {
      await navigator.clipboard.writeText(buildRoomShareUrl(roomCode, token));
      setCopiedRole(target);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedRole((prev) => (prev === target ? null : prev)), 2000);
    } catch {
      // Clipboard blocked; full link modal remains available in header.
    }
  }

  const isLobby = state.status === "lobby";

  return (
    <div className={`min-h-0 flex-1 overflow-y-auto px-2 pt-2.5 pb-6 sm:px-4 lg:pb-20 ${isLobby ? "flex flex-col" : "flex flex-col xl:overflow-hidden"}`}>
      <div className={`mx-auto flex w-full max-w-[1920px] flex-col gap-3 ${isLobby ? "flex-1" : "xl:min-h-0 xl:flex-1"}`}>
        {/* Broadcast Turn & Score Banner */}
        <section
          aria-label={t("สกอร์บอร์ด")}
          className="shrink-0 overflow-hidden clip-chamfer border border-line-strong bg-panel"
        >
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-3 py-2 sm:gap-4 sm:px-5 sm:py-2.5">
            {/* Blue Side */}
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <span aria-hidden="true" className={`h-8 w-1 shrink-0 ${activeRole === "blue" && !isLobby ? "bg-blue" : "bg-blue/45"}`} />
              <div className="min-w-0">
                <span className="hidden font-display text-[10px] font-bold tracking-wider text-blue uppercase sm:block">
                  Blue
                </span>
                <span className="block truncate font-brand text-sm font-bold text-blue sm:text-base lg:text-lg" title={blueTeamName}>
                  {blueTeamName}
                </span>
              </div>
            </div>

            {/* Center Score / Turn / Timer */}
            <div className="flex shrink-0 flex-col items-center gap-0.5 text-center">
              <div className="flex items-center gap-2.5 sm:gap-4">
                <span className="font-mono text-xl font-bold text-blue tabular-nums sm:text-2xl">
                  {blueWins}
                </span>
                <div className="flex flex-col items-center">
                  {config.timer_seconds !== null && !isLobby ? (
                    <span
                      className={`min-w-[3rem] clip-chamfer-sm bg-bg px-2 py-0.5 font-mono text-2xl leading-none font-bold tabular-nums sm:text-3xl ${
                        remainingMs !== null && remainingMs <= 10_000 ? "text-red" : "text-gold"
                      }`}
                    >
                      {formatTimer(remainingMs)}
                    </span>
                  ) : (
                    <span className="font-mono text-[11px] font-semibold tracking-wider text-dim tabular-nums uppercase">
                      {t("เกม {0}", state.game_number)} / Bo{config.best_of}
                    </span>
                  )}
                  {config.timer_seconds !== null && !isLobby && (
                    <span className="mt-0.5 font-mono text-[10px] text-dim tabular-nums">
                      {t("เกม {0}", state.game_number)} / Bo{config.best_of}
                    </span>
                  )}
                </div>
                <span className="font-mono text-xl font-bold text-red tabular-nums sm:text-2xl">
                  {redWins}
                </span>
              </div>

              {currentStep && !isLobby ? (
                <span
                  className={`font-brand text-[11px] font-bold tracking-wide sm:text-xs ${
                    currentStep.side === "blue" ? "text-blue" : "text-red"
                  }`}
                >
                  {currentStep.label ?? `${currentStep.side === "blue" ? "Blue" : "Red"} ${currentStep.action}`}
                </span>
              ) : isLobby ? (
                <span className="font-display text-[11px] font-semibold text-gold">{t("กำลังรอเริ่มเกม")}</span>
              ) : null}
            </div>

            {/* Red Side */}
            <div className="flex min-w-0 items-center justify-end gap-2 text-right sm:gap-3">
              <div className="min-w-0">
                <span className="hidden font-display text-[10px] font-bold tracking-wider text-red uppercase sm:block">
                  Red
                </span>
                <span className="block truncate font-brand text-sm font-bold text-red sm:text-base lg:text-lg" title={redTeamName}>
                  {redTeamName}
                </span>
              </div>
              <span className="hidden shrink-0 items-center gap-1 clip-chamfer-sm bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted sm:inline-flex">
                <Users className="size-3" aria-hidden="true" />
                {participants.length}
              </span>
              <span aria-hidden="true" className={`h-8 w-1 shrink-0 ${activeRole === "red" && !isLobby ? "bg-red" : "bg-red/45"}`} />
            </div>
          </div>

          {!isLobby && (
            <div aria-hidden="true" className="h-0.5 w-full bg-line">
              <div
                className={`h-full w-full origin-left motion-safe:transition-transform motion-safe:duration-200 ${activeRole === "blue" ? "bg-blue" : activeRole === "red" ? "bg-red" : "bg-gold"}`}
                style={{ transform: `scaleX(${progressPct / 100})` }}
              />
            </div>
          )}
        </section>

        {/* Dedicated Pre-Match Waiting Room */}
        {isLobby ? (
          <section className="mx-auto my-auto grid w-full max-w-5xl gap-4 py-4 md:grid-cols-[minmax(0,1fr)_minmax(280px,360px)_minmax(0,1fr)] md:items-stretch">
            {/* Blue Team Panel */}
            <div className="flex min-w-0 flex-col justify-between gap-4 clip-chamfer border border-line-strong border-t-2 border-t-blue bg-panel p-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="clip-chamfer-sm bg-blue/15 px-2 py-0.5 font-display text-[11px] font-bold tracking-wider text-blue uppercase">
                    Blue
                  </span>
                  <span className={`font-display text-[11px] font-semibold ${blueConnected ? "text-good" : "text-dim"}`}>
                    {blueConnected ? t("เข้าห้องแล้ว") : t("ยังไม่เข้า")}
                  </span>
                </div>
                <h2 className="truncate font-brand text-xl font-bold text-ink" title={blueTeamName}>
                  {blueTeamName}
                </h2>
                <div className={`inline-flex items-center gap-1.5 clip-chamfer-sm px-2.5 py-1 text-xs font-semibold ${state.blue_ready ? "bg-good/12 text-good" : "bg-panel-2 text-muted"}`}>
                  <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{state.blue_ready ? t("พร้อมแล้ว") : t("ยังไม่พร้อม")}</span>
                </div>
              </div>
              {role === "blue" && (
                <Button
                  variant={myReady ? "secondary" : "primary"}
                  bold
                  fullWidth
                  icon={Check}
                  onClick={() => onReady(!myReady)}
                >
                  <StableButtonLabel
                    message={myReady ? "ยกเลิกพร้อม" : "พร้อมเริ่ม"}
                    alternatives={["ยกเลิกพร้อม", "พร้อมเริ่ม"]}
                  />
                </Button>
              )}
            </div>

            {/* Center Match Info & Quick Invites */}
            <div className="flex min-w-0 flex-col justify-between gap-4 clip-chamfer border border-line-strong bg-panel p-5 text-center">
              <div className="space-y-2.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-dim uppercase">
                  {t("รหัสห้อง")}
                </span>
                <p className="font-mono text-2xl font-bold tracking-[0.18em] text-gold tabular-nums">
                  {roomCode}
                </p>
                <h2 className="font-brand text-sm font-bold tracking-wide text-ink sm:text-base">
                  {t("รอสองฝั่งกดพร้อมเริ่ม")}
                </h2>
                <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1 font-mono text-[11px] text-muted">
                  <span className="clip-chamfer-sm bg-panel-2 px-2 py-0.5 tabular-nums">Bo{config.best_of}</span>
                  <span className="inline-flex items-center gap-1 clip-chamfer-sm bg-panel-2 px-2 py-0.5 tabular-nums">
                    <ClockAlert className="size-3 text-gold" aria-hidden="true" />
                    {config.timer_seconds === null ? t("ปิดจับเวลา") : t("{0} วิ", config.timer_seconds)}
                  </span>
                  <span className={`inline-flex items-center gap-1 clip-chamfer-sm px-2 py-0.5 ${config.global_ban ? "bg-gold/12 text-gold" : "bg-panel-2 text-dim"}`}>
                    <Ban className="size-3" aria-hidden="true" />
                    {config.global_ban ? t("Global Ban") : t("ดราฟต์ปกติ")}
                  </span>
                  <span className="clip-chamfer-sm bg-panel-2 px-2 py-0.5">{config.league}</span>
                </div>
              </div>

              {hostTokens && (
                <div className="space-y-1.5 border-t border-line pt-3">
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button
                      size="sm"
                      icon={copiedRole === "blue" ? Check : Copy}
                      onClick={() => void handleQuickCopy("blue", hostTokens.blueToken)}
                      className="text-blue!"
                    >
                      {copiedRole === "blue" ? t("คัดลอกแล้ว") : t("คัดลอกลิงก์ Blue")}
                    </Button>
                    <Button
                      size="sm"
                      icon={copiedRole === "red" ? Check : Copy}
                      onClick={() => void handleQuickCopy("red", hostTokens.redToken)}
                      className="text-red!"
                    >
                      {copiedRole === "red" ? t("คัดลอกแล้ว") : t("คัดลอกลิงก์ Red")}
                    </Button>
                  </div>
                  <Button
                    size="sm"
                    fullWidth
                    variant="ghost"
                    icon={copiedRole === "spectator" ? Check : Copy}
                    onClick={() => void handleQuickCopy("spectator", hostTokens.spectatorToken)}
                  >
                    {copiedRole === "spectator" ? t("คัดลอกแล้ว") : t("คัดลอกลิงก์ผู้ชม")}
                  </Button>
                </div>
              )}

              {role === "host" && onStart && (
                <Button variant="primary" fullWidth icon={Play} onClick={onStart}>
                  <StableButtonLabel message="เริ่มดราฟต์ทันที" />
                </Button>
              )}

              <p className="text-[11px] leading-snug text-dim">
                {t("ดราฟต์จะเริ่มอัตโนมัติทันทีเมื่อทั้งสองฝั่งกดพร้อม")}
              </p>
            </div>

            {/* Red Team Panel */}
            <div className="flex min-w-0 flex-col justify-between gap-4 clip-chamfer border border-line-strong border-t-2 border-t-red bg-panel p-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="clip-chamfer-sm bg-red/15 px-2 py-0.5 font-display text-[11px] font-bold tracking-wider text-red uppercase">
                    Red
                  </span>
                  <span className={`font-display text-[11px] font-semibold ${redConnected ? "text-good" : "text-dim"}`}>
                    {redConnected ? t("เข้าห้องแล้ว") : t("ยังไม่เข้า")}
                  </span>
                </div>
                <h2 className="truncate font-brand text-xl font-bold text-ink" title={redTeamName}>
                  {redTeamName}
                </h2>
                <div className={`inline-flex items-center gap-1.5 clip-chamfer-sm px-2.5 py-1 text-xs font-semibold ${state.red_ready ? "bg-good/12 text-good" : "bg-panel-2 text-muted"}`}>
                  <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{state.red_ready ? t("พร้อมแล้ว") : t("ยังไม่พร้อม")}</span>
                </div>
              </div>
              {role === "red" && (
                <Button
                  variant={myReady ? "secondary" : "primary"}
                  bold
                  fullWidth
                  icon={Check}
                  onClick={() => onReady(!myReady)}
                >
                  <StableButtonLabel
                    message={myReady ? "ยกเลิกพร้อม" : "พร้อมเริ่ม"}
                    alternatives={["ยกเลิกพร้อม", "พร้อมเริ่ม"]}
                  />
                </Button>
              )}
            </div>
          </section>
        ) : (
          /* Active 3-Column Broadcast Layout */
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 xl:min-h-0 xl:flex-1 xl:grid-cols-[minmax(250px,300px)_minmax(0,1fr)_minmax(250px,300px)] xl:grid-rows-[minmax(0,1fr)]">
            {/* Compact mobile/tablet teams */}
            <div className="grid min-w-0 grid-cols-2 gap-2 xl:hidden">
              <div className="min-w-0">
                <TeamColumn
                  side="blue"
                  teamName={blueTeamName}
                  picks={state.blue_picks}
                  bans={state.blue_bans}
                  pickLanes={state.pick_lanes}
                  usedHeroes={blueUsed}
                  gameNumber={state.game_number}
                  heroMap={heroMap}
                  currentStep={currentStep}
                  variant="compact"
                />
              </div>
              <div className="min-w-0">
                <TeamColumn
                  side="red"
                  teamName={redTeamName}
                  picks={state.red_picks}
                  bans={state.red_bans}
                  pickLanes={state.pick_lanes}
                  usedHeroes={redUsed}
                  gameNumber={state.game_number}
                  heroMap={heroMap}
                  currentStep={currentStep}
                  variant="compact"
                />
              </div>
            </div>

            <div className="hidden min-h-0 min-w-0 xl:block">
              <TeamColumn
                side="blue"
                teamName={blueTeamName}
                picks={state.blue_picks}
                bans={state.blue_bans}
                pickLanes={state.pick_lanes}
                usedHeroes={blueUsed}
                gameNumber={state.game_number}
                heroMap={heroMap}
                currentStep={currentStep}
                variant="full"
              />
            </div>

            {/* Center Column (independently scrollable hero grid on desktop) */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
              {/* Hover Preview & Primary Lock Bar */}
              {currentStep && (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 clip-chamfer border border-line-strong bg-panel px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {activeHover && heroMap.get(activeHover) ? (
                      <>
                        <div className="size-9 shrink-0 overflow-hidden clip-chamfer-sm">
                          <HeroPortrait name={activeHover} hero={heroMap.get(activeHover)} />
                        </div>
                        <div className="min-w-0">
                          <span className="block font-display text-[11px] font-semibold text-muted">{t("กำลังเล็ง")}</span>
                          <span className="block truncate font-brand text-sm font-bold text-ink">
                            {displayName(activeHover)}
                          </span>
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-muted">
                        {canAct ? t("แตะฮีโร่ด้านล่างเพื่อเล็งก่อนกดยืนยัน") : t("รอฝั่งที่ถึงตาเลือกฮีโร่")}
                      </span>
                    )}
                  </div>

                  {canAct && (
                    <Button
                      variant="primary"
                      icon={Lock}
                      disabled={!pendingCandidate}
                      onClick={handleConfirmLock}
                    >
                      <StableButtonLabel message="ยืนยันตัวละคร" />
                    </Button>
                  )}
                </div>
              )}

              {/* Optional Private AI Strip (never shown to Spectators or when ai_mode=off) */}
              {config.ai_mode === "private" && role !== "spectator" && state.status === "drafting" && (
                <div className="shrink-0 clip-chamfer border border-line-strong bg-panel px-3 py-2">
                  <div className="flex items-center gap-2 pb-1.5">
                    <Sparkles className="size-3.5 text-gold" aria-hidden="true" />
                    <span className="font-display text-[11px] font-bold text-gold">{t("AI ส่วนตัว")}</span>
                    {aiLoading && <span className="text-[11px] text-dim">{t("กำลังคำนวณ…")}</span>}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(aiPrediction?.recommendations ?? []).slice(0, 5).map((rec) => (
                      <button
                        key={rec.hero_name}
                        type="button"
                        disabled={!canAct || unavailableHeroes.has(rec.hero_name)}
                        onClick={() => handleSelectHero(rec.hero_name)}
                        className="inline-flex min-h-8 items-center gap-1.5 clip-chamfer-sm bg-panel-2 px-2 py-1 text-xs text-ink hover:bg-line-strong disabled:opacity-45"
                      >
                        <span className="truncate font-brand font-semibold">{displayName(rec.hero_name)}</span>
                        <span className="font-mono text-[11px] text-gold tabular-nums">
                          {rec.probability_pct.toFixed(0)}%
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {showPlanTab && (
                <div className="shrink-0">
                  <Tabs
                    label={t("มุมมองหลังดราฟต์")}
                    value={centerTab}
                    onChange={setCenterTab}
                    items={[
                      { key: "heroes", label: t("รายชื่อฮีโร่") },
                      { key: "plan", label: t("แผนการเล่น") },
                    ]}
                  />
                </div>
              )}

              {showPlanTab && centerTab === "plan" ? (
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <Suspense fallback={null}>
                    <DraftGamePlanPanel
                      bluePicks={state.blue_picks}
                      redPicks={state.red_picks}
                      blueBans={state.blue_bans}
                      redBans={state.red_bans}
                      pickLanes={state.pick_lanes}
                      heroMap={heroMap}
                      blueName={blueTeamName}
                      redName={redTeamName}
                      isPaidUser={isPaid}
                      onSignIn={onOpenAuthModal}
                    />
                  </Suspense>
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col">
                  <HeroGrid
                    heroes={heroes}
                    unavailableHeroes={unavailableHeroes}
                    blueUsedHeroes={config.global_ban ? blueUsed : undefined}
                    redUsedHeroes={config.global_ban ? redUsed : undefined}
                    universalBans={config.global_ban ? state.global_bans.universal_bans : undefined}
                    blueTeamName={blueTeamName}
                    redTeamName={redTeamName}
                    recommendedRanks={recommendedRanks}
                    missingAllyLanes={[]}
                    currentStep={currentStep}
                    allowLock={canAct}
                    isHeroesLoading={isHeroesLoading}
                    onLockHero={handleSelectHero}
                  />
                </div>
              )}
            </div>

            <div className="hidden min-h-0 min-w-0 xl:block">
              <TeamColumn
                side="red"
                teamName={redTeamName}
                picks={state.red_picks}
                bans={state.red_bans}
                pickLanes={state.pick_lanes}
                usedHeroes={redUsed}
                gameNumber={state.game_number}
                heroMap={heroMap}
                currentStep={currentStep}
                variant="full"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
