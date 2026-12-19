import { Bot, RotateCcw, Undo } from "@keyline-icons/react/sharp";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { consumePracticeQuota } from "../api/billing";
import { ApiError } from "../api/client";
import { useDraft } from "../hooks/useDraft";
import { usePracticeBotTurn } from "../hooks/usePracticeBotTurn";
import { type Message, translateMessage, useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import { CANONICAL_DRAFT_STEPS, type LaneKey } from "../types/draft";
import {
  blueUsedHeroes,
  heroOriginGameMap,
  reconstructDraftHistory,
  redUsedHeroes,
  resolveSeriesKey,
} from "../utils/draft";
import { type TelemetryMetricKey, trackTelemetryEvent } from "../utils/telemetry";
import {
  clearPracticeActiveRound,
  computePracticeQuota,
  FREE_WEEKLY_PRACTICE_LIMIT,
  getResetCountdownParts,
  GUEST_WEEKLY_PRACTICE_LIMIT,
  incrementGuestWeeklyPracticeCount,
  loadGuestWeeklyPracticeCount,
  loadPracticeMeta,
  loadUserWeeklyPracticeCache,
  nextBangkokMondayTs,
  PRACTICE_QUOTA_CONSUME_STEP,
  type PracticeRoundMeta,
  practiceDraftStorageKey,
  savePracticeMeta,
  saveUserWeeklyPracticeCache,
} from "../utils/practiceHistory";
import { extractPlayerComfortHeroes, loadPracticeComfortCounts, mergeComfortHeroes, personaToLeague, recordPracticeComfortPicks } from "../utils/practicePersona";
import { AiPanel } from "./AiPanel";
import { Alert } from "./Alert";
import { ConfirmDialog } from "./ConfirmDialog";
import { HeroGrid } from "./HeroGrid";
import { StableButtonLabel } from "./StableButtonLabel";
import { BUTTON_CLASS, type Side } from "./practiceShared";
import { PracticeHeaderBar } from "./practice/PracticeHeaderBar";
import { PracticeQuotaBanner } from "./PracticeQuotaBanner";
import { PredictQuotaNotice } from "./PredictQuotaNotice";
import { PracticeReview } from "./PracticeReview";
import { TeamColumn } from "./TeamColumn";

const EMPTY_MISSING_LANES: string[] = [];

interface PracticeDraftViewProps {
  scope: string;
  authUser?: AuthUser | null;
  isAuthenticated?: boolean;
  billingEnabled?: boolean;
  onOpenAuthModal?: () => void;
  onOpenPlans?: () => void;
}

export function PracticeDraftView({
  scope,
  authUser = null,
  isAuthenticated = false,
  billingEnabled = false,
  onOpenAuthModal,
  onOpenPlans,
}: PracticeDraftViewProps) {
  const [meta, setMeta] = useState<PracticeRoundMeta>(() => loadPracticeMeta(scope));
  const [roundId, setRoundId] = useState(0);
  const initialQuotaUsed =
    !billingEnabled || authUser?.is_paid
      ? 0
      : isAuthenticated && authUser
        ? Math.max(authUser.practice_weekly_used ?? 0, loadUserWeeklyPracticeCache(authUser.id))
        : loadGuestWeeklyPracticeCount();
  const [actualUsed, setActualUsed] = useState<number>(initialQuotaUsed);
  const [displayedUsed, setDisplayedUsed] = useState<number>(initialQuotaUsed);
  const actualUsedRef = useRef<number>(initialQuotaUsed);
  const quotaSeqRef = useRef(0);
  const userId = authUser?.id ?? null;
  const serverWeeklyUsed = authUser?.practice_weekly_used ?? 0;
  const serverWeeklyLimit = authUser?.practice_weekly_limit;
  const isPaidUser = Boolean(authUser?.is_paid);

  useEffect(() => {
    const resolved =
      !billingEnabled || isPaidUser
        ? 0
        : isAuthenticated && userId !== null
          ? Math.max(serverWeeklyUsed, loadUserWeeklyPracticeCache(userId))
          : loadGuestWeeklyPracticeCount();
    if (isAuthenticated && userId !== null && serverWeeklyUsed >= loadUserWeeklyPracticeCache(userId)) {
      saveUserWeeklyPracticeCache(userId, serverWeeklyUsed);
    }
    actualUsedRef.current = resolved;
    setActualUsed(resolved);
    setDisplayedUsed(resolved);
    return () => {
      quotaSeqRef.current += 1;
    };
  }, [billingEnabled, isAuthenticated, isPaidUser, serverWeeklyUsed, userId]);

  const consumeQuota = useCallback(() => {
    if (!billingEnabled || isPaidUser) return;
    const limit = isAuthenticated ? (serverWeeklyLimit ?? FREE_WEEKLY_PRACTICE_LIMIT) : GUEST_WEEKLY_PRACTICE_LIMIT;
    if (!isAuthenticated || userId === null) {
      const next = incrementGuestWeeklyPracticeCount();
      actualUsedRef.current = next;
      setActualUsed(next);
      return;
    }
    const seq = ++quotaSeqRef.current;
    const optimistic = actualUsedRef.current + 1;
    actualUsedRef.current = optimistic;
    setActualUsed(optimistic);
    saveUserWeeklyPracticeCache(userId, optimistic);
    void consumePracticeQuota()
      .then((res) => {
        if (seq !== quotaSeqRef.current) return;
        actualUsedRef.current = res.used;
        setActualUsed(res.used);
        saveUserWeeklyPracticeCache(userId, res.used);
      })
      .catch((error: unknown) => {
        if (seq !== quotaSeqRef.current) return;
        if (error instanceof ApiError && error.status === 403) {
          actualUsedRef.current = limit;
          setActualUsed(limit);
          setDisplayedUsed(limit);
          saveUserWeeklyPracticeCache(userId, limit);
        }
      });
  }, [billingEnabled, isAuthenticated, isPaidUser, serverWeeklyLimit, userId]);

  const syncDisplayedQuota = useCallback(() => {
    setDisplayedUsed(actualUsedRef.current);
  }, []);

  function updateMeta(updater: (prev: PracticeRoundMeta) => PracticeRoundMeta) {
    setMeta((prev) => {
      const next = updater(prev);
      savePracticeMeta(scope, next);
      return next;
    });
  }

  function startNewRound(nextSide: Side) {
    syncDisplayedQuota();
    const fresh = clearPracticeActiveRound(scope, nextSide, meta.gameCount, meta.showHints, meta.persona, meta.difficulty);
    setMeta(fresh);
    setRoundId((id) => id + 1);
  }

  return (
    <PracticeRound
      key={roundId}
      scope={scope}
      meta={meta}
      authUser={authUser}
      isAuthenticated={isAuthenticated}
      billingEnabled={billingEnabled}
      actualUsed={actualUsed}
      displayedUsed={displayedUsed}
      onConsumeQuota={consumeQuota}
      onSyncDisplayedQuota={syncDisplayedQuota}
      onOpenAuthModal={onOpenAuthModal}
      onOpenPlans={onOpenPlans}
      onUpdateMeta={updateMeta}
      onSwitchSide={startNewRound}
      onRestart={() => startNewRound(meta.startingSide)}
    />
  );
}

interface PracticeRoundProps {
  scope: string;
  meta: PracticeRoundMeta;
  authUser: AuthUser | null;
  isAuthenticated: boolean;
  billingEnabled: boolean;
  actualUsed: number;
  displayedUsed: number;
  onConsumeQuota: () => void;
  onSyncDisplayedQuota: () => void;
  onOpenAuthModal?: () => void;
  onOpenPlans?: () => void;
  onUpdateMeta: (updater: (prev: PracticeRoundMeta) => PracticeRoundMeta) => void;
  onSwitchSide: (nextSide: Side) => void;
  onRestart: () => void;
}

function PracticeRound({
  scope,
  meta,
  authUser,
  isAuthenticated,
  billingEnabled,
  actualUsed,
  displayedUsed,
  onConsumeQuota,
  onSyncDisplayedQuota,
  onOpenAuthModal,
  onOpenPlans,
  onUpdateMeta,
  onSwitchSide,
  onRestart,
}: PracticeRoundProps) {
  const { t } = useLanguage();
  const { startingSide, gameCount, showHints, previousEstimates } = meta;
  const persona = meta.persona ?? "global";
  const difficulty = meta.difficulty ?? "standard";
  const [confirmAction, setConfirmAction] = useState<"reset" | "restart" | { kind: "switch_side"; side: Side } | null>(
    null,
  );
  const [laneResetKey, setLaneResetKey] = useState(0);
  const startedGamesRef = useRef(new Set<string>());
  const completedGamesRef = useRef(new Set<string>());
  const consumedGamesRef = useRef(new Set<string>());
  const playerTeam = startingSide === "blue" ? "A" : "B";
  const aiTeam = playerTeam === "A" ? "B" : "A";
  const draft = useDraft({
    persistSession: false,
    predictPath: "/practice/predict",
    predictUnlimited: Boolean(authUser?.is_paid),
    trackHistorySaves: false,
    storageKey: practiceDraftStorageKey(scope),
    predictionTeam: showHints ? undefined : aiTeam,
  });
  const { currentStep, currentStepIndex, hasPrediction, isLoading, lockHero, recommendations, unavailableHeroes } = draft;
  const gameNumber = draft.globalBans.gameNumber;
  const practiceGameKey = `${meta.sessionId}|G${gameNumber}`;
  const playerSide = draft.globalBans.blueSideTeam === playerTeam ? "blue" : "red";
  const playerTurn = currentStep?.side === playerSide;
  const aiTurn = currentStep !== null && !playerTurn;
  const hasAnyAction = draft.bluePicks.length + draft.redPicks.length + draft.blueBans.length + draft.redBans.length > 0;

  const {
    limit: quotaLimit,
    remaining: quotaRemaining,
    exhausted: quotaExhausted,
    blockedNewGame: quotaBlockedNewGame,
    showBanner: showQuotaBanner,
  } = computePracticeQuota({
    billingEnabled,
    isPaid: Boolean(authUser?.is_paid),
    isAuthenticated,
    serverLimit: authUser?.practice_weekly_limit,
    used: actualUsed,
    displayedUsed,
    hasAnyAction,
  });
  const resetAtSec = authUser?.practice_weekly_reset_at ?? nextBangkokMondayTs();
  const countdown = getResetCountdownParts(resetAtSec);
  const resetCountdown =
    countdown.days > 0
      ? t("{0} วัน {1} ชม.", countdown.days, countdown.hours)
      : countdown.hours > 0
        ? t("{0} ชม. {1} นาที", countdown.hours, countdown.minutes)
        : t("{0} นาที", Math.max(1, countdown.minutes));
  const finalBlueEstimate = draft.winHistory[draft.totalSteps];
  const playerEstimate = Number.isFinite(finalBlueEstimate)
    ? playerSide === "blue"
      ? finalBlueEstimate
      : 100 - finalBlueEstimate
    : null;
  const evaluationFailed = !isLoading && (Boolean(draft.error) || draft.predictQuotaBlocked);
  const { setLeague } = draft;
  useEffect(() => { setLeague(personaToLeague(persona)); }, [persona, setLeague]);
  const [comfortCounts, setComfortCounts] = useState<Record<string, number>>(() => loadPracticeComfortCounts(scope));
  const playerComfortHeroes = useMemo(
    () => mergeComfortHeroes(extractPlayerComfortHeroes(draft.seriesGames, [], playerTeam), comfortCounts, unavailableHeroes),
    [draft.seriesGames, comfortCounts, playerTeam, unavailableHeroes],
  );
  const bot = usePracticeBotTurn(draft, aiTurn, quotaBlockedNewGame, { persona, difficulty, playerComfortHeroes });
  const hintedRanks = useMemo(
    () => new Map(showHints ? recommendations.slice(0, 10).map((hero) => [hero.hero_name, hero.rank]) : []),
    [recommendations, showHints],
  );

  useEffect(() => {
    const reachedChargeStep =
      currentStepIndex >= PRACTICE_QUOTA_CONSUME_STEP ||
      (currentStep === null && draft.bluePicks.length === 5 && draft.redPicks.length === 5);
    if (!reachedChargeStep) return;
    const alreadyConsumed = meta.consumedSignatures.some(
      (signature) => signature === practiceGameKey || signature.startsWith(practiceGameKey + "|"),
    );
    if (alreadyConsumed || consumedGamesRef.current.has(practiceGameKey)) return;

    consumedGamesRef.current.add(practiceGameKey);
    onConsumeQuota();
    onUpdateMeta((prev) => ({
      ...prev,
      consumedSignatures: [...prev.consumedSignatures.slice(-19), practiceGameKey],
    }));
  }, [
    currentStep,
    currentStepIndex,
    draft.bluePicks.length,
    draft.redPicks.length,
    meta.consumedSignatures,
    onConsumeQuota,
    onUpdateMeta,
    practiceGameKey,
  ]);

  useEffect(() => {
    if (currentStep !== null || draft.bluePicks.length !== 5 || draft.redPicks.length !== 5) return;
    // Existing rounds stored full draft signatures. The game prefix still identifies the same round.
    const alreadyCompleted = meta.recordedSignatures.some(
      (signature) => signature === practiceGameKey || signature.startsWith(practiceGameKey + "|"),
    );
    if (alreadyCompleted || completedGamesRef.current.has(practiceGameKey)) return;

    completedGamesRef.current.add(practiceGameKey);
    const picks = playerSide === "blue" ? draft.bluePicks : draft.redPicks;
    if (picks.length > 0) setComfortCounts(recordPracticeComfortPicks(scope, picks));
    trackTelemetryEvent("practice_completed_18");
    trackTelemetryEvent(`mode_bo${gameCount}` as TelemetryMetricKey);
    onSyncDisplayedQuota();
    onUpdateMeta((prev) => ({
      ...prev,
      recordedSignatures: [...prev.recordedSignatures.slice(-19), practiceGameKey],
    }));
  }, [
    currentStep,
    draft.bluePicks,
    draft.redPicks,
    gameCount,
    meta.recordedSignatures,
    onSyncDisplayedQuota,
    onUpdateMeta,
    playerSide,
    practiceGameKey,
    scope,
  ]);

  const aiError: Message | null =
    !draft.predictQuotaBlocked && aiTurn && !isLoading && !bot.hasCandidate
      ? draft.error ?? (hasPrediction && !draft.isHeroesLoading ? "AI เลือกฮีโร่ไม่สำเร็จ ลองกดใหม่อีกครั้ง" : null)
      : null;
  const turnText = !currentStep
    ? t("ดราฟต์จบแล้ว")
    : playerTurn
      ? t(currentStep.action === "ban" ? "เทิร์นคุณ · แบนฮีโร่" : "เทิร์นคุณ · เลือกฮีโร่")
      : t(currentStep.action === "ban" ? "AI กำลังแบน" : "AI กำลังเลือกฮีโร่");

  const blueTeamName = t(playerSide === "blue" ? "คุณ" : "AI");
  const redTeamName = t(playerSide === "red" ? "คุณ" : "AI");
  const bUsed = useMemo(() => blueUsedHeroes(draft.globalBans), [draft.globalBans]);
  const rUsed = useMemo(() => redUsedHeroes(draft.globalBans), [draft.globalBans]);
  const originMap = useMemo(
    () => heroOriginGameMap(draft.seriesGames, resolveSeriesKey(draft.globalBans)),
    [draft.seriesGames, draft.globalBans],
  );
  const blueOriginGames = draft.globalBans.blueSideTeam === "A" ? originMap.teamAGameByHero : originMap.teamBGameByHero;
  const redOriginGames = draft.globalBans.blueSideTeam === "A" ? originMap.teamBGameByHero : originMap.teamAGameByHero;

  const lastPlayerStep = useMemo(
    () => CANONICAL_DRAFT_STEPS.slice(0, currentStepIndex).findLast((step) => step.side === playerSide),
    [currentStepIndex, playerSide],
  );
  const canUndoPlayerTurn = Boolean(lastPlayerStep) && currentStep !== null;

  const handlePlayerLock = useCallback(
    (hero: string, filteredLane?: LaneKey): boolean => {
      if (quotaBlockedNewGame || !playerTurn || unavailableHeroes.has(hero)) return false;
      if (!lastPlayerStep && !startedGamesRef.current.has(practiceGameKey)) {
        startedGamesRef.current.add(practiceGameKey);
        trackTelemetryEvent("practice_started");
      }
      lockHero(hero, currentStepIndex, filteredLane);
      setLaneResetKey((k) => k + 1);
      return true;
    },
    [quotaBlockedNewGame, playerTurn, unavailableHeroes, lastPlayerStep, practiceGameKey, currentStepIndex, lockHero],
  );

  function handleUndoPlayerTurn() {
    if (!lastPlayerStep) return;
    const { history } = reconstructDraftHistory(draft);
    const snapshot = history[lastPlayerStep.step];
    if (!snapshot) return;
    draft.importDraft(snapshot);
  }

  function handleNextGame(nextSide: Side) {
    onSyncDisplayedQuota();
    if (quotaExhausted || currentStep || gameNumber >= gameCount || (playerEstimate === null && !evaluationFailed)) return;
    onUpdateMeta((prev) => ({
      ...prev,
      previousEstimates: { ...prev.previousEstimates, [gameNumber]: playerEstimate },
    }));
    draft.recordGameToSeries({ swapAfter: nextSide !== playerSide });
  }

  const teamShared = {
    pickLanes: draft.pickLanes,
    displayLanes: draft.displayLanes,
    gameNumber,
    heroMap: draft.heroMap,
    currentStep,
    predictedNextPicks: showHints ? draft.blueNextPicks : [],
    predictedNextBans: showHints ? draft.blueNextBans : [],
    onLockHero: playerTurn ? handlePlayerLock : undefined,
  };
  const blueTeam = {
    ...teamShared,
    side: "blue" as const,
    teamName: blueTeamName,
    picks: draft.bluePicks,
    bans: draft.blueBans,
    usedHeroes: bUsed,
    usedHeroOriginGames: blueOriginGames,
    rawUsedCount:
      draft.globalBans.blueSideTeam === "A" ? draft.globalBans.teamAUsed.length : draft.globalBans.teamBUsed.length,
  };
  const redTeam = {
    ...teamShared,
    side: "red" as const,
    teamName: redTeamName,
    picks: draft.redPicks,
    bans: draft.redBans,
    usedHeroes: rUsed,
    usedHeroOriginGames: redOriginGames,
    rawUsedCount:
      draft.globalBans.blueSideTeam === "A" ? draft.globalBans.teamBUsed.length : draft.globalBans.teamAUsed.length,
    predictedNextPicks: showHints ? draft.redNextPicks : [],
    predictedNextBans: showHints ? draft.redNextBans : [],
  };

  const showWinBar = showHints || !currentStep;
  const safeBlue = Number.isFinite(draft.blueWinRate) ? draft.blueWinRate : 50.0;
  const bluePct = Math.min(Math.max(safeBlue, 0), 100);
  const redPct = 100 - bluePct;
  const progressPct = Math.min(100, Math.round((currentStepIndex / draft.totalSteps) * 100));

  // Before the first ban or pick the board is an even 50/50, so show it neutral.
  const isBaseline = !hasAnyAction;
  const renderCenterBar = (compact: boolean) => (
    <div
      className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2.5"
      title={isBaseline ? t("ค่าเริ่มต้นก่อนเริ่มดราฟต์") : undefined}
    >
      <div className="shrink-0 text-right leading-none">
        {showWinBar ? (
          <>
            <span className="mr-1.5 hidden font-brand text-[10px] font-semibold tracking-wide text-blue sm:inline">
              {blueTeamName}
            </span>
            <span
              className={`font-mono font-bold tabular-nums ${
                compact ? "text-xs sm:text-base" : "text-sm sm:text-lg lg:text-xl"
              } ${!isBaseline && bluePct >= 50 ? "text-blue" : "text-muted"}`}
            >
              {bluePct.toFixed(1)}
              <span className="text-[10px] text-dim">%</span>
            </span>
          </>
        ) : (
          <span className="font-brand text-xs font-bold text-blue">{blueTeamName} (BLUE)</span>
        )}
      </div>

      {showWinBar ? (
        <div
          className={`relative w-full overflow-hidden clip-chamfer-sm bg-panel-2 ${
            compact ? "h-2" : "h-2.5 min-w-[40px] flex-1 sm:h-3 sm:min-w-[56px]"
          }`}
        >
          <div
            className={`absolute inset-y-0 left-0 bg-gradient-to-r from-blue-deep to-blue transition-[width] duration-700 ease-out ${isBaseline ? "opacity-35" : ""}`}
            style={{ width: `${bluePct}%` }}
          />
          <div
            className={`absolute inset-y-0 right-0 bg-gradient-to-l from-red-deep to-red transition-[width] duration-700 ease-out ${isBaseline ? "opacity-35" : ""}`}
            style={{ width: `${redPct}%` }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-px -translate-x-1/2 bg-ink/70"
          />
          {isLoading && <div className="absolute inset-0 animate-pulse bg-ink/10" />}
        </div>
      ) : (
        <div
          role="progressbar"
          aria-label={t("ความคืบหน้าดราฟต์")}
          aria-valuenow={currentStepIndex}
          aria-valuemin={0}
          aria-valuemax={draft.totalSteps}
          title={t("เปิดตัวช่วยเพื่อดูโอกาสชนะระหว่างดราฟต์")}
          className={`relative w-full overflow-hidden clip-chamfer-sm bg-panel-2 ${compact ? "h-2" : "h-2.5 flex-1 sm:h-3"}`}
        >
          <div
            className={`h-full transition-[width] duration-300 ease-out ${
              playerTurn ? "bg-gold/80" : "bg-muted/60"
            }`}
            style={{ width: `${progressPct}%` }}
          />
          {aiTurn && <div className="absolute inset-0 animate-pulse bg-ink/10" />}
        </div>
      )}

      <div className="shrink-0 leading-none">
        {showWinBar ? (
          <>
            <span
              className={`font-mono font-bold tabular-nums ${
                compact ? "text-xs sm:text-base" : "text-sm sm:text-lg lg:text-xl"
              } ${!isBaseline && redPct >= 50 ? "text-red" : "text-muted"}`}
            >
              {redPct.toFixed(1)}
              <span className="text-[10px] text-dim">%</span>
            </span>
            <span className="ml-1.5 hidden font-brand text-[10px] font-semibold tracking-wide text-red sm:inline">
              {redTeamName}
            </span>
          </>
        ) : (
          <span className="font-brand text-xs font-bold text-red">{redTeamName} (RED)</span>
        )}
      </div>
    </div>
  );

  function requestSwitchSide(targetSide: Side, allowSameSide = false) {
    if (!hasAnyAction && gameNumber === 1) {
      if (!allowSameSide && targetSide === playerSide) return;
      onSwitchSide(targetSide);
      return;
    }
    setConfirmAction({ kind: "switch_side", side: targetSide });
  }

  const stepTone = !currentStep
    ? "text-gold"
    : playerTurn
      ? playerSide === "blue"
        ? "text-blue"
        : "text-red"
      : playerSide === "blue"
        ? "text-red"
        : "text-blue";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PracticeHeaderBar
        gameCount={gameCount}
        gameNumber={gameNumber}
        quotaLimit={quotaLimit}
        quotaRemaining={quotaRemaining}
        resetCountdown={resetCountdown}
        playerSide={playerSide}
        currentStep={currentStep}
        showHints={showHints}
        persona={persona}
        difficulty={difficulty}
        hasAnyAction={hasAnyAction}
        onUpdateMeta={onUpdateMeta}
        requestSwitchSide={requestSwitchSide}
        onRequestRestart={() => setConfirmAction("restart")}
        onRestart={onRestart}
      />

      {/* Broadcast Score & Turn Status Header (Matches ScoreBar layout) */}
      <header className="shrink-0 border-b border-line bg-bg/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1920px] items-center justify-between gap-2 px-2.5 py-1.5 sm:gap-4 sm:px-4 sm:py-2">
          <div
            role="status"
            className={`flex min-w-0 flex-col clip-chamfer-sm border-l-2 pl-2 leading-tight ${
              !currentStep
                ? "border-transparent bg-gold/10 pr-2 py-0.5"
                : playerTurn
                  ? playerSide === "blue"
                    ? "border-transparent bg-blue/10 pr-2 py-0.5"
                    : "border-transparent bg-red/10 pr-2 py-0.5"
                  : playerSide === "blue"
                    ? "border-transparent bg-red/10 pr-2 py-0.5"
                    : "border-transparent bg-blue/10 pr-2 py-0.5"
            }`}
          >
            <span className="font-mono text-[9.5px] font-semibold tabular-nums text-dim sm:text-xs">
              STEP {currentStep ? currentStepIndex + 1 : draft.totalSteps}/{draft.totalSteps}
            </span>
            <strong className={`font-brand text-xs font-bold tracking-wide sm:text-base ${stepTone}`}>
              {turnText}
            </strong>
          </div>

          <div className="hidden min-w-0 max-w-3xl flex-1 items-center px-4 lg:flex xl:max-w-4xl">
            {renderCenterBar(false)}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={!canUndoPlayerTurn}
              onClick={handleUndoPlayerTurn}
              title={t("ย้อนเทิร์นของคุณ")}
              aria-label={t("ย้อนเทิร์นของคุณ")}
              className="flex h-8 items-center gap-1.5 clip-chamfer-sm border border-transparent bg-line px-2.5 font-display text-xs font-bold text-ink transition-colors hover:bg-line-strong disabled:pointer-events-none disabled:opacity-35 sm:h-8.5"
            >
              <Undo className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline"><StableButtonLabel message="ย้อนกลับ" /></span>
            </button>
            <button
              type="button"
              disabled={!hasAnyAction}
              onClick={() => setConfirmAction("reset")}
              title={t("รีเซ็ตเกมนี้")}
              aria-label={t("รีเซ็ตเกมนี้")}
              className="flex h-8 items-center gap-1.5 clip-chamfer-sm border border-transparent bg-red/10 px-2.5 font-display text-xs font-bold text-red transition-colors hover:bg-red/25 disabled:pointer-events-none disabled:opacity-35 sm:h-8.5"
            >
              <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline">{t("รีเซ็ต")}</span>
            </button>
          </div>
        </div>

        <div className="border-t border-line/60 bg-panel/60 px-2.5 py-1.5 sm:px-4 lg:hidden">
          <div className="mx-auto flex max-w-[1920px] items-center gap-2">
            {renderCenterBar(true)}
          </div>
        </div>
      </header>

      {/* Main 3-Column Broadcast Workspace */}
      <main className="mx-auto flex min-h-0 w-full max-w-[1920px] flex-1 flex-col gap-1.5 overflow-hidden px-2 py-1.5 sm:px-3 sm:py-2">
        {showQuotaBanner && (
          <PracticeQuotaBanner
            isAuthenticated={isAuthenticated}
            resetCountdown={resetCountdown}
            onOpenAuthModal={onOpenAuthModal}
            onOpenPlans={onOpenPlans}
          />
        )}
        {draft.predictQuotaBlocked && draft.predictQuota && (
          <PredictQuotaNotice quota={draft.predictQuota} onSignIn={onOpenAuthModal} practice />
        )}
        {aiError && (
          <div className="shrink-0">
            <Alert className="flex flex-wrap items-center justify-between gap-2">
              <span>{translateMessage(t, aiError)}</span>
              <button
                type="button"
                className={`${BUTTON_CLASS} clip-chamfer-sm border-transparent bg-red/15 text-ink hover:bg-red/25`}
                onClick={() => {
                  bot.restartThinking();
                  draft.retryPredict();
                }}
              >
                <StableButtonLabel message="ให้ AI ลองอีกครั้ง" />
              </button>
            </Alert>
          </div>
        )}

        {/* Compact Top Matchup HUD (< lg) */}
        <div className="grid shrink-0 grid-cols-2 gap-1.5 sm:gap-2 lg:hidden">
          <TeamColumn {...blueTeam} variant="compact" />
          <TeamColumn {...redTeam} variant="compact" />
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2 md:grid md:grid-cols-12 md:gap-3 lg:grid-cols-[240px_minmax(0,1fr)_240px] lg:gap-3 xl:grid-cols-[300px_minmax(0,1fr)_300px] xl:gap-3.5 2xl:grid-cols-[340px_minmax(0,1fr)_340px]">
          <div className="hidden min-h-0 flex-col lg:order-1 lg:flex">
            <TeamColumn {...blueTeam} />
          </div>
          <div className="hidden min-h-0 flex-col lg:order-3 lg:flex">
            <TeamColumn {...redTeam} />
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 md:col-span-12 md:grid md:grid-cols-12 md:gap-2.5 lg:order-2 lg:col-span-1 lg:flex lg:flex-col lg:gap-2">
            {currentStep ? (
              <>
                {showHints && (
                  <>
                    <div className="shrink-0 md:hidden">
                      <AiPanel
                        variant="ribbon"
                        recommendations={recommendations}
                        banUnlockedHeroes={draft.banUnlockedHeroes}
                        missingAllyLanes={draft.missingAllyLanes}
                        currentStep={currentStep}
                        heroMap={draft.heroMap}
                        isLoading={isLoading}
                        blueWinRate={draft.blueWinRate}
                        winHistory={draft.winHistory}
                        allowLock={playerTurn && !quotaBlockedNewGame}
                        onLockHero={handlePlayerLock}
                      />
                    </div>
                    <div className="hidden min-h-0 flex-col md:col-span-5 md:flex lg:shrink-0">
                      <AiPanel
                        variant="full"
                        recommendations={recommendations}
                        banUnlockedHeroes={draft.banUnlockedHeroes}
                        missingAllyLanes={draft.missingAllyLanes}
                        currentStep={currentStep}
                        heroMap={draft.heroMap}
                        isLoading={isLoading}
                        blueWinRate={draft.blueWinRate}
                        winHistory={draft.winHistory}
                        allowLock={playerTurn && !quotaBlockedNewGame}
                        onLockHero={handlePlayerLock}
                      />
                    </div>
                  </>
                )}
                  <div
                    className={`flex min-h-0 flex-1 flex-col gap-1.5 ${
                      showHints ? "md:col-span-7" : "md:col-span-12"
                    }`}
                  >
                    {aiTurn && !quotaBlockedNewGame && !draft.predictQuotaBlocked && (
                      <div
                        role="status"
                        className="flex shrink-0 items-center justify-center gap-2 clip-chamfer-sm border border-transparent bg-line px-3 py-1.5 font-display text-xs font-semibold text-gold"
                      >
                        <Bot className="size-3.5 shrink-0 animate-pulse" aria-hidden="true" />
                        <span>{t("AI กำลังคิด…")}</span>
                      </div>
                    )}
                    <HeroGrid
                      heroes={draft.heroes}
                      unavailableHeroes={unavailableHeroes}
                      blueUsedHeroes={bUsed}
                      redUsedHeroes={rUsed}
                      universalBans={draft.globalBans.universalBans}
                      blueTeamName={blueTeamName}
                      redTeamName={redTeamName}
                      recommendedRanks={hintedRanks}
                      missingAllyLanes={showHints ? draft.missingAllyLanes : EMPTY_MISSING_LANES}
                      currentStep={currentStep}
                      allowLock={playerTurn && !quotaBlockedNewGame}
                      isLoading={showHints && isLoading}
                      isHeroesLoading={draft.isHeroesLoading}
                      laneResetKey={laneResetKey}
                      onLockHero={handlePlayerLock}
                    />
                  </div>
              </>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto md:col-span-12">
                <PracticeReview
                  draft={draft}
                  playerSide={playerSide}
                  playerEstimate={playerEstimate}
                  evaluationFailed={evaluationFailed}
                  gameCount={gameCount}
                  previousEstimates={previousEstimates}
                  quotaExhausted={quotaExhausted}
                  onNextGame={handleNextGame}
                />
              </div>
            )}
          </div>
        </div>
      </main>

      {confirmAction && (
        <ConfirmDialog
          title={t(confirmAction === "reset" ? "รีเซ็ตเกมนี้?" : "เริ่มรอบใหม่ทั้งหมด?")}
          message={t(
            confirmAction === "reset"
              ? "ล้างตัวที่เลือกและแบนทั้งหมดในเกมปัจจุบันเพื่อเริ่มเกมนี้ใหม่ใช่ไหม?"
              : "ล้างกระดานและ Global Ban ทั้งแมตช์เพื่อเริ่มฝึกดราฟต์รอบใหม่ใช่ไหม?",
          )}
          confirmLabel={confirmAction === "reset" ? "รีเซ็ตกระดาน" : "เริ่มรอบใหม่"}
          cancelLabel="ยกเลิก"
          tone="danger"
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => {
            const action = confirmAction;
            setConfirmAction(null);
            if (action === "restart") onRestart();
            else if (action === "reset") {
              draft.reset();
              startedGamesRef.current.delete(practiceGameKey);
              completedGamesRef.current.delete(practiceGameKey);
              consumedGamesRef.current.delete(practiceGameKey);
              onSyncDisplayedQuota();
              onUpdateMeta((prev) => ({
                ...prev,
                recordedSignatures: prev.recordedSignatures.filter(
                  (signature) => signature !== practiceGameKey && !signature.startsWith(practiceGameKey + "|"),
                ),
                consumedSignatures: prev.consumedSignatures.filter(
                  (signature) => signature !== practiceGameKey && !signature.startsWith(practiceGameKey + "|"),
                ),
              }));
            }
            else onSwitchSide(action.side);
          }}
        />
      )}
    </div>
  );
}
