import {
  Lock,
  Sparkles,
  Users,
} from "@keyline-icons/react/sharp";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import type { GamePlan } from "../DraftGamePlanPanel";
import { useLanguage } from "../../i18n/language";
import { CANONICAL_DRAFT_STEPS, type DraftPredictionResponse, type Hero } from "../../types/draft";
import type { LiveRoomConfig, LiveRoomState, ParticipantInfo, RoomSeatsPublic, RoomYou } from "../../types/rooms";
import { useTurnCue } from "../../hooks/useTurnCue";
import { canSaveHistory, controlsSide, seriesWins, sideOfSeat } from "../../utils/liveRoomPermissions";
import { displayName } from "../../utils/heroNames";
import { formatMatchupExplanations } from "../../utils/matchupReasons";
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
  config: LiveRoomConfig;
  state: LiveRoomState;
  you: RoomYou;
  seats: RoomSeatsPublic;
  globalBanActive: boolean;
  decider: boolean;
  participants: ParticipantInfo[];
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isHeroesLoading: boolean;
  isPaid: boolean;
  remainingMs: number | null;
  /** True while the five-second start countdown covers the board. */
  countdownActive: boolean;
  aiPrediction: DraftPredictionResponse | null;
  aiLoading: boolean;
  bothCoachesOnline: boolean;
  onRequestGamePlan?: (gameNumber: number, perspective: "blue" | "red", lang: string, signal?: AbortSignal) => Promise<unknown>;
  onHover: (hero: string | null) => void;
  onLock: (hero: string) => void;
  onOpenAuthModal: () => void;
}

const EMPTY_MISSING_LANES: string[] = [];

function formatTimer(ms: number | null): string {
  if (ms === null) return "--";
  return String(Math.ceil(ms / 1000)).padStart(2, "0");
}

export function LiveRoomBoard({
  config,
  state,
  you,
  seats,
  globalBanActive,
  decider,
  participants,
  heroes,
  heroMap,
  isHeroesLoading,
  isPaid,
  remainingMs,
  countdownActive,
  aiPrediction,
  aiLoading,
  bothCoachesOnline,
  onRequestGamePlan,
  onHover,
  onLock,
  onOpenAuthModal,
}: LiveRoomBoardProps) {
  const { t } = useLanguage();
  const [selection, setSelection] = useState<{ hero: string; rev: number } | null>(null);
  const [centerTab, setCenterTab] = useState<"heroes" | "plan">("heroes");
  const currentStep = state.step_index < 18 ? CANONICAL_DRAFT_STEPS[state.step_index] : null;
  const activeRole = currentStep ? currentStep.side : null;
  const canAct =
    state.status === "drafting" &&
    currentStep !== null &&
    controlsSide(you, state, seats, currentStep.side);
  const mySide = sideOfSeat(you.seat, state);
  const turnCueKey = useTurnCue(canAct && !countdownActive, t("ถึงตาคุณ"));

  const blueTeamName = state.blue_side_team === "A" ? config.team_a_name : config.team_b_name;
  const redTeamName = state.blue_side_team === "A" ? config.team_b_name : config.team_a_name;
  const blueUsed = state.blue_side_team === "A" ? state.global_bans.team_a_used : state.global_bans.team_b_used;
  const currentRecordedGame = state.games.find((g) => g.game_number === state.game_number);
  const roomGamePlanUnmetered = Boolean(currentRecordedGame?.unmetered_game_plan && onRequestGamePlan);
  const loadRoomGamePlan = useCallback(
    (perspective: "blue" | "red", lang: string, signal: AbortSignal) =>
      onRequestGamePlan!(state.game_number, perspective, lang, signal) as Promise<GamePlan>,
    [onRequestGamePlan, state.game_number],
  );
  const redUsed = state.blue_side_team === "A" ? state.global_bans.team_b_used : state.global_bans.team_a_used;
  const unavailableHeroes = useMemo(() => {
    const set = new Set<string>([
      ...state.blue_picks,
      ...state.red_picks,
      ...state.blue_bans,
      ...state.red_bans,
    ]);
    if (globalBanActive && currentStep?.action === "pick") {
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
    globalBanActive,
    currentStep,
    blueUsed,
    redUsed,
  ]);

  const recommendedRanks = useMemo(() => {
    const map = new Map<string, number>();
    if (!aiPrediction || !canSaveHistory(you)) return map;
    aiPrediction.recommendations.forEach((rec, idx) => map.set(rec.hero_name, idx + 1));
    return map;
  }, [aiPrediction, you]);

  const pendingCandidate = selection?.rev === state.rev && !unavailableHeroes.has(selection.hero) ? selection.hero : null;
  // The local pick shows at once; other hovers arrive from the server only when this viewer may see them.
  const blueHover = (canAct && currentStep?.side === "blue" && pendingCandidate) || state.blue_hover;
  const redHover = (canAct && currentStep?.side === "red" && pendingCandidate) || state.red_hover;
  const { winsA, winsB } = seriesWins(state);
  const blueWins = state.blue_side_team === "A" ? winsA : winsB;
  const redWins = state.blue_side_team === "A" ? winsB : winsA;
  const showPlanTab = state.status === "game_complete" || state.status === "series_complete";
  const progressPct = Math.min(100, Math.round((state.step_index / 18) * 100));

  const handleSelectHero = useCallback(
    (hero: string) => {
      if (!canAct || unavailableHeroes.has(hero)) return;
      setSelection({ hero, rev: state.rev });
      onHover(hero);
    },
    [canAct, unavailableHeroes, state.rev, onHover],
  );

  function handleConfirmLock() {
    if (!canAct || !pendingCandidate) return;
    onLock(pendingCandidate);
    setSelection(null);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pt-2 pb-2 sm:px-4 sm:pt-2.5">
      <div className="mx-auto flex min-h-0 w-full max-w-[1920px] flex-1 flex-col gap-2 sm:gap-3">
        {/* Broadcast Turn & Score Banner */}
        <section
          aria-label={t("สกอร์บอร์ด")}
          className="relative shrink-0 overflow-hidden clip-chamfer border border-line-strong bg-panel"
        >
          {canAct && !countdownActive && turnCueKey > 0 && (
            <span
              key={turnCueKey}
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-0 left-0 w-1/2 animate-[turn-sweep_1.05s_cubic-bezier(0.22,1,0.36,1)_1_both] ${
                activeRole === "red"
                  ? "bg-gradient-to-r from-transparent via-red/25 to-transparent"
                  : "bg-gradient-to-r from-transparent via-blue/25 to-transparent"
              }`}
            />
          )}
          <div className="relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-2.5 py-1.5 sm:gap-4 sm:px-5 sm:py-2.5">
            {/* Blue Side */}
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <span aria-hidden="true" className={`h-8 w-1 shrink-0 ${activeRole === "blue" ? "bg-blue" : "bg-blue/45"}`} />
              <div className="min-w-0">
                <span className="hidden font-display text-[10px] font-bold tracking-wider text-blue uppercase sm:block">
                  Blue
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-brand text-sm font-bold text-blue sm:text-base lg:text-lg" title={blueTeamName}>
                    {blueTeamName}
                  </span>
                  {mySide === "blue" && <YouBadge side="blue" label={t("คุณ")} />}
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
                  {config.timer_seconds !== null ? (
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
                  {config.timer_seconds !== null && (
                    <span className="mt-0.5 font-mono text-[10px] text-dim tabular-nums">
                      {t("เกม {0}", state.game_number)} / Bo{config.best_of}
                    </span>
                  )}
                </div>
                <span className="font-mono text-xl font-bold text-red tabular-nums sm:text-2xl">
                  {redWins}
                </span>
              </div>

              {currentStep ? (
                <span
                  className={`font-brand text-[11px] font-bold tracking-wide sm:text-xs ${
                    currentStep.side === "blue" ? "text-blue" : "text-red"
                  }`}
                >
                  {currentStep.label ?? `${currentStep.side === "blue" ? "Blue" : "Red"} ${currentStep.action}`}
                </span>
              ) : null}
            </div>

            {/* Red Side */}
            <div className="flex min-w-0 items-center justify-end gap-2 text-right sm:gap-3">
              <div className="min-w-0">
                <span className="hidden font-display text-[10px] font-bold tracking-wider text-red uppercase sm:block">
                  Red
                </span>
                <span className="flex min-w-0 items-center gap-1.5 justify-end">
                  {mySide === "red" && <YouBadge side="red" label={t("คุณ")} />}
                  <span className="truncate font-brand text-sm font-bold text-red sm:text-base lg:text-lg" title={redTeamName}>
                    {redTeamName}
                  </span>
                </span>
              </div>
              <span className="hidden shrink-0 items-center gap-1 clip-chamfer-sm bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted sm:inline-flex">
                <Users className="size-3" aria-hidden="true" />
                {participants.length}
              </span>
              <span aria-hidden="true" className={`h-8 w-1 shrink-0 ${activeRole === "red" ? "bg-red" : "bg-red/45"}`} />
            </div>
          </div>

          <div aria-hidden="true" className="h-0.5 w-full bg-line">
            <div
              className={`h-full w-full origin-left motion-safe:transition-transform motion-safe:duration-200 ${activeRole === "blue" ? "bg-blue" : activeRole === "red" ? "bg-red" : "bg-gold"}`}
              style={{ transform: `scaleX(${progressPct / 100})` }}
            />
          </div>
          {decider && <p className="px-3 pb-2 text-center text-xs font-semibold text-gold">{t("เกมตัดสิน: ไม่มี Global Ban")}</p>}
        </section>

        {/* Active 3-column draft layout */}
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-2 sm:gap-3 lg:grid-cols-[240px_minmax(0,1fr)_240px] lg:grid-rows-[minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)_300px] xl:gap-3.5 2xl:grid-cols-[340px_minmax(0,1fr)_340px]">
          {/* Compact mobile/tablet teams */}
          <div className="grid min-w-0 grid-cols-2 gap-2 lg:hidden">
            <div className="min-w-0">
              <TeamColumn
                side="blue"
                teamName={blueTeamName}
                picks={state.blue_picks}
                bans={state.blue_bans}
                previewHero={blueHover}
                pickLanes={state.pick_lanes}
                usedHeroes={globalBanActive ? blueUsed : undefined}
                gameNumber={globalBanActive ? state.game_number : 1}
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
                previewHero={redHover}
                pickLanes={state.pick_lanes}
                usedHeroes={globalBanActive ? redUsed : undefined}
                gameNumber={globalBanActive ? state.game_number : 1}
                heroMap={heroMap}
                currentStep={currentStep}
                variant="compact"
              />
            </div>
          </div>

          <div className="hidden min-h-0 min-w-0 lg:block">
            <TeamColumn
              side="blue"
              teamName={blueTeamName}
              picks={state.blue_picks}
              bans={state.blue_bans}
              previewHero={blueHover}
              pickLanes={state.pick_lanes}
              usedHeroes={globalBanActive ? blueUsed : undefined}
              gameNumber={globalBanActive ? state.game_number : 1}
              heroMap={heroMap}
              currentStep={currentStep}
              variant="full"
            />
          </div>

          {/* Center Column (independently scrollable hero grid on desktop) */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
            {/* Optional Private AI Strip (never shown to Spectators or when ai_mode=off) */}
            {config.ai_mode === "private" && currentStep && state.status === "drafting" &&
              (you.seat !== "spectator" || controlsSide(you, state, seats, currentStep.side)) && (
              <div className="shrink-0 clip-chamfer max-lg:hidden border border-line-strong bg-panel px-3 py-2">
                <div className="flex flex-wrap items-center gap-2 pb-1.5">
                  <Sparkles className="size-3.5 text-gold" aria-hidden="true" />
                  <span className="font-display text-[11px] font-bold text-gold">{t("AI ส่วนตัว")}</span>
                  {aiLoading && <span className="text-[11px] text-dim">{t("กำลังคำนวณ…")}</span>}
                  {!bothCoachesOnline && (
                    <span className="text-[11px] text-muted">
                      {t("AI ส่วนตัวจะทำงานเมื่อมีโค้ชออนไลน์ครบทั้ง 2 ฝั่ง")}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(aiPrediction?.recommendations ?? []).slice(0, 5).map((rec) => {
                    const reasonText =
                      rec.trigger_reason === "counter"
                        ? formatMatchupExplanations(rec.matchup_explanations, t)
                        : "";
                    return (
                      <button
                        key={rec.hero_name}
                        type="button"
                        disabled={!canAct || unavailableHeroes.has(rec.hero_name)}
                        title={reasonText || undefined}
                        onClick={() => handleSelectHero(rec.hero_name)}
                        className="inline-flex min-h-8 items-center gap-1.5 clip-chamfer-sm bg-panel-2 px-2 py-1 text-xs text-ink hover:bg-line-strong disabled:opacity-45"
                      >
                        <span className="truncate font-brand font-semibold">{displayName(rec.hero_name)}</span>
                        <span className="font-mono text-[11px] text-gold tabular-nums">
                          {rec.probability_pct.toFixed(0)}%
                        </span>
                      </button>
                    );
                  })}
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
                    loadPlan={roomGamePlanUnmetered ? loadRoomGamePlan : undefined}
                    onSignIn={onOpenAuthModal}
                  />
                </Suspense>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <HeroGrid
                  heroes={heroes}
                  unavailableHeroes={unavailableHeroes}
                  blueUsedHeroes={globalBanActive ? blueUsed : undefined}
                  redUsedHeroes={globalBanActive ? redUsed : undefined}
                  universalBans={globalBanActive ? state.global_bans.universal_bans : undefined}
                  blueTeamName={blueTeamName}
                  redTeamName={redTeamName}
                  recommendedRanks={recommendedRanks}
                  missingAllyLanes={EMPTY_MISSING_LANES}
                  currentStep={currentStep}
                  allowLock={canAct}
                  isHeroesLoading={isHeroesLoading}
                  compactFiltersOnShortScreens
                  turnSide={canAct ? currentStep?.side ?? null : null}
                  onLockHero={handleSelectHero}
                />
              </div>
            )}
          </div>

          <div className="hidden min-h-0 min-w-0 lg:block">
            <TeamColumn
              side="red"
              teamName={redTeamName}
              picks={state.red_picks}
              bans={state.red_bans}
              previewHero={redHover}
              pickLanes={state.pick_lanes}
              usedHeroes={globalBanActive ? redUsed : undefined}
              gameNumber={globalBanActive ? state.game_number : 1}
              heroMap={heroMap}
              currentStep={currentStep}
              variant="full"
            />
          </div>
        </div>
      </div>

      {/* Confirm sits just above the bottom navigation, where a thumb rests; the chosen hero previews in its slot. */}
      {canAct && !countdownActive && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] [@media(display-mode:standalone)]:bottom-[max(5.5rem,calc(4.5rem+env(safe-area-inset-bottom)))] z-30 flex justify-center px-3">
          <Button
            variant="primary"
            icon={pendingCandidate ? undefined : Lock}
            disabled={!pendingCandidate}
            onClick={handleConfirmLock}
            className="pointer-events-auto min-h-12 min-w-[12rem] px-5 shadow-[0_8px_24px_rgba(0,0,0,0.7)]"
          >
            {pendingCandidate && (
              <span aria-hidden="true" className="-ml-2 size-8 shrink-0 overflow-hidden clip-chamfer-sm">
                <HeroPortrait name={pendingCandidate} hero={heroMap.get(pendingCandidate)} />
              </span>
            )}
            <StableButtonLabel message="ยืนยันตัวละคร" />
          </Button>
        </div>
      )}

      {canAct && turnCueKey > 0 && (
        <div className="pointer-events-none fixed inset-x-0 top-1/3 z-40 flex justify-center p-2">
          <output
            key={turnCueKey}
            className={`inline-flex animate-turn-cue items-center gap-2 clip-chamfer border-2 bg-panel surface-overlay px-6 py-3 font-brand text-xl font-bold sm:text-2xl ${
              currentStep?.side === "red" ? "border-red text-red" : "border-blue text-blue"
            }`}
          >
            {t("ถึงตาคุณแล้ว")}
          </output>
        </div>
      )}
    </div>
  );
}

function YouBadge({ side, label }: { side: "blue" | "red"; label: string }) {
  return (
    <span
      className={`shrink-0 clip-chamfer-sm px-1.5 py-0.5 font-display text-[10px] leading-none font-bold ${
        side === "blue" ? "bg-blue text-bg" : "bg-red text-bg"
      }`}
    >
      {label}
    </span>
  );
}
