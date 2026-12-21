import { browserStorage } from "../utils/storage";
import { BANGKOK_TIME_ZONE, bangkokDate } from "../utils/bangkokTime";
import { translateMessage } from "../i18n/language";
import { X } from "lucide-react";
import { lazy, Suspense, useCallback, useState } from "react";
import { captureAnalyticsEvent } from "../utils/analytics";
import { navigateTo } from "../utils/navigation";
import type { DraftSavedOffer } from "./DraftSavedToast";
import { ErrorBoundary } from "./ErrorBoundary";
import { type TelemetryMetricKey, trackTelemetryEvent } from "../utils/telemetry";
import { Alert } from "./Alert";
import { DraftBoardHeader } from "./DraftBoardHeader";
import { DraftBoardMobileNav } from "./DraftBoardMobileNav";
import { DraftBoardWorkspace } from "./DraftBoardWorkspace";
import { ScoreBar } from "./ScoreBar";
import { StableButtonLabel } from "./StableButtonLabel";
import { buttonClassName } from "./ui/Button";
import { useDraftBoardTurn, FREE_PRO_DRAFT_NUDGE_KEY, type DraftBoardViewProps } from "../hooks/useDraftBoardTurn";
import { useDraftBoardSeries, RESULT_MESSAGES } from "../hooks/useDraftBoardSeries";

/** The day (local YYYY-MM-DD) a Guest or Free account last saw the upgrade step after saving a game. */
const DRAFT_SAVED_OFFER_DAY_KEY = "minidraft_draft_saved_offer_day_v1";

const loadBoardModals = () => import("./DraftBoardModals");
// Shown only after a save, so it stays out of the entry bundle.
const DraftSavedToast = lazy(() => import("./DraftSavedToast").then((m) => ({ default: m.DraftSavedToast })));
const DraftBoardModals = lazy(() => loadBoardModals().then((m) => ({ default: m.DraftBoardModals })));

export function DraftBoardView({
  draft,
  isActiveTab,
  disableShortcuts = false,
  assistantEnabled = true,
  onToggleAssistant,
  teamHistoryUsername,
  isPaidUser = false,
  isAuthenticated = false,
  billingEnabled = false,
  freePromoUntil = null,
  freePromoShortDate = "",
  promoClaimUsername,
  onOpenAuthModal,
  activeDraftTool = null,
  onCloseDraftTool,
}: DraftBoardViewProps) {
  const turn = useDraftBoardTurn({
    draft,
    isActiveTab,
    assistantEnabled,
    teamHistoryUsername,
    isPaidUser,
    isAuthenticated,
    billingEnabled,
    freePromoUntil,
    promoClaimUsername,
    onOpenAuthModal,
    activeDraftTool,
    loadBoardModals,
  });
  const {
    heroes,
    currentStepIndex,
    currentStep,
    totalSteps,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    globalBans,
    seriesGames,
    personalHistoryLimit,
    currentSavedGameId,
    isCurrentGameLocked,
    toggleRecordedGameLock,
    league,
    setLeague,
    recommendations,
    blueWinRate,
    isLoading,
    redo,
    canUndo,
    canRedo,
  } = draft;
  const {
    language,
    t,
    searchRef,
    heroGridSpotlightRef,
    conflictMessageId,
    mobileView,
    setMobileView,
    globalBanModalCat,
    setGlobalBanModalCat,
    isHistoryModalOpen,
    setIsHistoryModalOpen,
    newSeriesContext,
    setNewSeriesContext,
    isFinishGameModalOpen,
    setIsFinishGameModalOpen,
    isShareModalOpen,
    setIsShareModalOpen,
    historyUpgradeOpen,
    setHistoryUpgradeOpen,
    promoClaim,
    promoNudgeDismissed,
    setPromoNudgeDismissed,
    boardPoolTeam,
    setBoardPoolTeam,
    isPoolsModalOpen,
    setHeroPoolOverview,
    setTimerSettingsOpen,
    poolMode,
    cyclePoolMode,
    setSlotEditor,
    confirmState,
    setConfirmState,
    swapCount,
    swapMenuRef,
    laneResetKey,
    setLateHeroMap,
    globalBanConflict,
    isMobileViewport,
    editingHero,
    activeSlotEditor,
    editingSlot,
    editingSlotStep,
    activeUnavailableHeroes,
    emphasizeGlobalBanConflict,
    closeSlotEditor,
    openHeroReplace,
    effectiveHistoryLimit,
    recordedGamesByNumber,
    blueTeamId,
    redTeamId,
    renameTeamOnBoard,
    isFreePromoActive,
    isClaimingPromo,
    promoClaimButton,
    promoClaimAlternatives,
    paidHistoryLimit,
    handleDraftPromo,
    hasOpenDialog,
    timer,
    canSwapBoardAndTeams,
    isSwapMenuOpen,
    handleSwapTeamOnly,
    handleSwapTeamAndBoard,
    handleSwapSides,
    bUsed,
    rUsed,
    bName,
    rName,
    bluePoolHeroes,
    showBoardPoolButtons,
    openBoardPool,
    redPoolHeroes,
    savedPoolTeamNames,
    activeAllyPool,
    activeEnemyPool,
    activeAllyPoolHeroes,
    activeEnemyPoolHeroes,
    effectivePoolHeroLanes,
    recommendedRanks,
    handleSelectOrLockHero,
  } = turn;
  const {
    blueWins,
    redWins,
    hasAnyAction,
    isDraftComplete,
    game7PromptTimerRef,
    conflictCountLabel,
    conflictMessage,
    canShowGamePlan,
    setIsGamePlanOpen,
    showGamePlan,
    activeBoardHeroes,
    existingSeriesNames,
    isCurrentGameSavedUnchanged,
    isResultSaved,
    hasUnsavedCompleteDraft,
    resultMessage,
    openFinishOrUpgradeModal,
    promptLockedGame,
    promptReset,
    openNewSeries,
    handleUndoWithTimer,
    gameUnlockStatuses,
    blueTeamColumnProps,
    redTeamColumnProps,
    shareCardData,
    promptNewMatchAfterGame7,
  } = useDraftBoardSeries({ draft, isActiveTab, disableShortcuts, assistantEnabled }, turn);

  const [savedToast, setSavedToast] = useState<{ key: number; gameNumber: number; offer: DraftSavedOffer } | null>(null);
  const closeSavedToast = useCallback(() => setSavedToast(null), []);
  const handleGameSaved = (gameNumber: number) => {
    let offer: DraftSavedOffer = null;
    if (billingEnabled && !isPaidUser && !isFreePromoActive && personalHistoryLimit !== undefined) {
      const today = bangkokDate();
      let shownToday = true;
      try {
        shownToday = browserStorage.getItem(DRAFT_SAVED_OFFER_DAY_KEY) === today;
        if (!shownToday) browserStorage.setItem(DRAFT_SAVED_OFFER_DAY_KEY, today);
      } catch {
        // Storage may be blocked; skip the offer rather than repeat it on every save.
      }
      if (!shownToday) {
        offer = isAuthenticated || !onOpenAuthModal ? "plans" : "sign_in";
        captureAnalyticsEvent("plans_cta_shown", { source: "draft_saved", offer, signed_in: isAuthenticated });
        trackTelemetryEvent("plans_cta_shown", 1, false);
      }
    }
    setSavedToast((prev) => ({ key: (prev?.key ?? 0) + 1, gameNumber, offer }));
  };
  const handleSavedToastAction = () => {
    const offer = savedToast?.offer;
    captureAnalyticsEvent("plans_cta_clicked", { source: "draft_saved", offer, signed_in: isAuthenticated });
    trackTelemetryEvent("plans_cta_clicked", 1, false);
    setSavedToast(null);
    if (offer === "sign_in" && onOpenAuthModal) onOpenAuthModal();
    else navigateTo("/plans");
  };

  const showHistoryPromoNudge = isFreePromoActive && !promoNudgeDismissed &&
    (isDraftComplete || seriesGames.length >= 2);
  const promoClaimNotice = promoClaim?.status === "claimed" ? (
    <p role="status" className="text-xs text-good">
      {t("รับ Pro ฟรีแล้ว ใช้ได้ถึง {0}", new Intl.DateTimeFormat(
        language === "th" ? "th-TH" : "en-GB", { day: "numeric", month: "short", timeZone: BANGKOK_TIME_ZONE },
      ).format(promoClaim.expiresAt * 1000))}
    </p>
  ) : promoClaim?.status === "error" ? (
    <Alert>{translateMessage(t, promoClaim.message)}</Alert>
  ) : null;
  const historyPromo = showHistoryPromoNudge || promoClaimNotice ? (
    <div className="space-y-2 border-b border-line px-3 py-2 sm:px-4">
      {showHistoryPromoNudge && (
        <aside aria-label={t("แจกสิทธิ์ Pro ฟรี")} className="flex min-w-0 items-start gap-2 bg-gold/[0.07] py-2 pr-2 pl-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 flex-1 basis-44 text-xs text-ink">
              {isAuthenticated
                ? t("รับ Pro ฟรีถึง {0} เก็บได้ {1} เกม พร้อม Hero Pools และวิเคราะห์ซ้อมทีม", freePromoShortDate, paidHistoryLimit)
                : t("เข้าสู่ระบบแล้วรับ Pro ฟรีถึง {0} เก็บได้ {1} เกม พร้อม Hero Pools และวิเคราะห์ซ้อมทีม", freePromoShortDate, paidHistoryLimit)}
            </p>
            <button
              type="button"
              disabled={isClaimingPromo}
              onClick={() => void handleDraftPromo("draft_history", () => {
                if (!isAuthenticated) setIsHistoryModalOpen(false);
              })}
              className={`${buttonClassName({ variant: "secondary", size: "sm", bold: true })} max-w-full`}
            >
              <StableButtonLabel message={promoClaimButton} alternatives={promoClaimAlternatives} />
            </button>
          </div>
          <button
            type="button"
            aria-label={t("ซ่อนข้อเสนอ Pro ฟรี")}
            onClick={() => {
              setPromoNudgeDismissed(true);
              try { browserStorage.setItem(FREE_PRO_DRAFT_NUDGE_KEY, "1"); } catch { /* Session dismissal still applies. */ }
            }}
            className="inline-flex size-8 shrink-0 items-center justify-center text-muted hover:bg-line hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </aside>
      )}
      {promoClaimNotice}
    </div>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <DraftBoardHeader
        globalBans={globalBans}
        openNewSeries={openNewSeries}
        swapMenuRef={swapMenuRef}
        isCurrentGameLocked={isCurrentGameLocked}
        handleSwapSides={handleSwapSides}
        canSwapBoardAndTeams={canSwapBoardAndTeams}
        isSwapMenuOpen={isSwapMenuOpen}
        swapCount={swapCount}
        bName={bName}
        rName={rName}
        handleSwapTeamOnly={handleSwapTeamOnly}
        handleSwapTeamAndBoard={handleSwapTeamAndBoard}
        setIsHistoryModalOpen={setIsHistoryModalOpen}
        personalHistoryLimit={personalHistoryLimit}
        savedGameCount={seriesGames.length}
        setIsShareModalOpen={setIsShareModalOpen}
        boardActionCount={bluePicks.length + redPicks.length + blueBans.length + redBans.length}
        currentSavedGameId={currentSavedGameId}
        toggleRecordedGameLock={toggleRecordedGameLock}
        globalBanConflict={Boolean(globalBanConflict)}
        conflictMessageId={conflictMessageId}
        emphasizeGlobalBanConflict={emphasizeGlobalBanConflict}
        openFinishOrUpgradeModal={openFinishOrUpgradeModal}
        isDraftComplete={isDraftComplete}
        isResultSaved={isResultSaved}
        resultMessage={resultMessage}
        resultAlternatives={Object.values(RESULT_MESSAGES)}
        lockedMessage={RESULT_MESSAGES.locked}
        conflictMessage={conflictMessage}
      />

      <ScoreBar
        blueWinRate={blueWinRate}
        isLoading={isLoading}
        currentStep={currentStep}
        currentStepIndex={currentStepIndex}
        totalSteps={totalSteps}
        league={league}
        setLeague={(nextLeague) => {
          setLeague(nextLeague);
          trackTelemetryEvent(`league_${nextLeague}` as TelemetryMetricKey);
        }}
        assistantEnabled={assistantEnabled}
        onToggleAssistant={onToggleAssistant}
        poolToggle={
          bluePoolHeroes.size > 0 || redPoolHeroes.size > 0
            ? {
                mode: poolMode,
                activeTeamName: currentStep
                  ? currentStep.action === "ban"
                    ? (activeEnemyPool?.team_name ?? (currentStep.side === "blue" ? rName : bName))
                    : (activeAllyPool?.team_name ?? (currentStep.side === "blue" ? bName : rName))
                  : undefined,
                disabled:
                  !currentStep ||
                  (currentStep.action === "ban" ? activeEnemyPoolHeroes.size === 0 : activeAllyPoolHeroes.size === 0),
                onCycle: cyclePoolMode,
              }
            : undefined
        }
        timer={{
          enabled: timer.enabled,
          preset: timer.preset,
          soundEnabled: timer.soundEnabled,
          autoLock: timer.autoLock,
          paused: timer.paused,
          secondsLeft: timer.secondsLeft,
          totalSeconds: timer.totalSeconds,
          isWarning: timer.isWarning,
          isCritical: timer.isCritical,
          isExpired: timer.isExpired,
          onToggleEnabled: () => {
            if (!timer.enabled) trackTelemetryEvent("feat_timer_start");
            timer.toggleEnabled();
          },
          onSetEnabled: timer.setEnabled,
          onTogglePaused: timer.togglePaused,
          onResetTurn: timer.resetTurnTimer,
          onSetPreset: timer.setPreset,
          onToggleSound: timer.toggleSound,
          onToggleAutoLock: timer.toggleAutoLock,
        }}
        onTimerSettingsOpenChange={setTimerSettingsOpen}
        mobileViewSwitch={
          <DraftBoardMobileNav
            mobileView={mobileView}
            setMobileView={setMobileView}
            setIsGamePlanOpen={setIsGamePlanOpen}
            assistantEnabled={assistantEnabled}
            topRecommendation={recommendations[0]?.hero_name}
            heroesCount={heroes.length}
            usedBoardCount={bUsed.length + rUsed.length}
          />
        }
        onUndo={handleUndoWithTimer}
        onRedo={() => {
          if (!isCurrentGameLocked) redo();
        }}
        onReset={promptReset}
        canReset={!isCurrentGameLocked && (hasAnyAction || canUndo || canRedo)}
        canUndo={canUndo && !isCurrentGameLocked}
        canRedo={canRedo && !isCurrentGameLocked}
      />

      {hasOpenDialog && (
        <Suspense fallback={null}>
          <DraftBoardModals
            draft={draft}
            globalBanModalCat={globalBanModalCat}
            setGlobalBanModalCat={setGlobalBanModalCat}
            activeBoardHeroes={activeBoardHeroes}
            isMobileViewport={isMobileViewport}
            activeSlotEditor={activeSlotEditor}
            editingHero={editingHero}
            closeSlotEditor={closeSlotEditor}
            openHeroReplace={openHeroReplace}
            isHistoryModalOpen={isHistoryModalOpen}
            setIsHistoryModalOpen={setIsHistoryModalOpen}
            historyPromo={historyPromo}
            hasAnyAction={hasAnyAction}
            isCurrentGameSavedUnchanged={isCurrentGameSavedUnchanged}
            conflictMessage={conflictMessage}
            game7PromptTimerRef={game7PromptTimerRef}
            promptNewMatchAfterGame7={promptNewMatchAfterGame7}
            isPaidUser={isPaidUser}
            teamHistoryUsername={teamHistoryUsername}
            openNewSeries={openNewSeries}
            historyUpgradeOpen={historyUpgradeOpen}
            setHistoryUpgradeOpen={setHistoryUpgradeOpen}
            newSeriesContext={newSeriesContext}
            setNewSeriesContext={setNewSeriesContext}
            existingSeriesNames={existingSeriesNames}
            savedPoolTeamNames={savedPoolTeamNames}
            isPoolsModalOpen={isPoolsModalOpen}
            boardPoolTeam={boardPoolTeam}
            setBoardPoolTeam={setBoardPoolTeam}
            bName={bName}
            rName={rName}
            setHeroPoolOverview={setHeroPoolOverview}
            onCloseDraftTool={onCloseDraftTool}
            isFinishGameModalOpen={isFinishGameModalOpen}
            setIsFinishGameModalOpen={setIsFinishGameModalOpen}
            isDraftComplete={isDraftComplete}
            blueWins={blueWins}
            redWins={redWins}
            setTimerEnabled={timer.setEnabled}
            isShareModalOpen={isShareModalOpen}
            setIsShareModalOpen={setIsShareModalOpen}
            shareCardData={shareCardData}
            isFreePromoActive={isFreePromoActive}
            isAuthenticated={isAuthenticated}
            effectiveHistoryLimit={effectiveHistoryLimit}
            freePromoShortDate={freePromoShortDate}
            promoClaim={promoClaim}
            promoClaimNotice={promoClaimNotice}
            isClaimingPromo={isClaimingPromo}
            handleDraftPromo={handleDraftPromo}
            onOpenAuthModal={onOpenAuthModal}
            promoClaimButton={promoClaimButton}
            promoClaimAlternatives={promoClaimAlternatives}
            setLateHeroMap={setLateHeroMap}
            confirmState={confirmState}
            onCancelConfirm={() => setConfirmState(null)}
            onGameSaved={handleGameSaved}
          />
        </Suspense>
      )}

      <DraftBoardWorkspace
        draft={draft}
        editingSlot={editingSlot}
        editingSlotStep={editingSlotStep}
        conflictMessage={conflictMessage}
        globalBanConflict={globalBanConflict}
        conflictMessageId={conflictMessageId}
        conflictCountLabel={conflictCountLabel}
        openHeroReplace={openHeroReplace}
        closeSlotEditor={closeSlotEditor}
        isMobileViewport={isMobileViewport}
        isHistoryModalOpen={isHistoryModalOpen}
        promoClaim={promoClaim}
        promoClaimNotice={promoClaimNotice}
        showBoardPoolButtons={showBoardPoolButtons}
        bName={bName}
        rName={rName}
        blueTeamId={blueTeamId}
        redTeamId={redTeamId}
        renameTeamOnBoard={renameTeamOnBoard}
        bluePoolHeroes={bluePoolHeroes}
        redPoolHeroes={redPoolHeroes}
        openBoardPool={openBoardPool}
        blueWins={blueWins}
        redWins={redWins}
        gameUnlockStatuses={gameUnlockStatuses}
        recordedGamesByNumber={recordedGamesByNumber}
        isDraftComplete={isDraftComplete}
        isResultSaved={isResultSaved}
        promptLockedGame={promptLockedGame}
        setIsFinishGameModalOpen={setIsFinishGameModalOpen}
        isCurrentGameLocked={isCurrentGameLocked}
        mobileView={mobileView}
        swapCount={swapCount}
        blueTeamColumnProps={blueTeamColumnProps}
        redTeamColumnProps={redTeamColumnProps}
        assistantEnabled={assistantEnabled}
        showGamePlan={showGamePlan}
        canShowGamePlan={canShowGamePlan}
        isPaidUser={isPaidUser}
        onOpenAuthModal={onOpenAuthModal}
        setIsGamePlanOpen={setIsGamePlanOpen}
        hasUnsavedCompleteDraft={hasUnsavedCompleteDraft}
        openFinishOrUpgradeModal={openFinishOrUpgradeModal}
        onToggleAssistant={onToggleAssistant}
        handleSelectOrLockHero={handleSelectOrLockHero}
        activeAllyPool={activeAllyPool}
        activeAllyPoolHeroes={activeAllyPoolHeroes}
        effectivePoolHeroLanes={effectivePoolHeroLanes}
        activeEnemyPool={activeEnemyPool}
        activeEnemyPoolHeroes={activeEnemyPoolHeroes}
        poolMode={poolMode}
        heroGridSpotlightRef={heroGridSpotlightRef}
        searchRef={searchRef}
        activeUnavailableHeroes={activeUnavailableHeroes}
        bUsed={bUsed}
        rUsed={rUsed}
        recommendedRanks={recommendedRanks}
        editingHero={editingHero}
        laneResetKey={laneResetKey}
        setSlotEditor={setSlotEditor}
      />

      {savedToast && (
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <DraftSavedToast
              key={savedToast.key}
              gameNumber={savedToast.gameNumber}
              used={seriesGames.length}
              limit={effectiveHistoryLimit}
              offer={savedToast.offer}
              onAction={handleSavedToastAction}
              onClose={closeSavedToast}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}
