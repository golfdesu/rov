/** The series around the draft board: score, unlocks, saving results, shortcuts, team columns and share card. */
import { type Message } from "../i18n/language";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { POOL_LANES } from "../api/heroPools";
import { useDraftBoardShortcuts } from "./useDraftBoardShortcuts";
import type { GlobalBanCategoryKey, TournamentRef } from "../types/draft";
import {
  type DraftSlot,
  type GameUnlockStatus,
  getGameSeriesGroup,
  getGameUnlockStatus,
  getMaxUnlockedGame,
  getSeriesScore,
  heroOriginGameMap,
  isSameRecordedDraft,
  resolveSeriesName,
  resolveSeriesKey,
} from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { trackTelemetryEvent } from "../utils/telemetry";
import type { DraftBoardViewProps, useDraftBoardTurn } from "./useDraftBoardTurn";

export const RESULT_MESSAGES = { save: "บันทึกผล", saved: "บันทึกแล้ว", update: "อัปเดตผล", locked: "ล็อกอยู่" };

const FINISH_GAME_DELAY_MS = 1800;

export function useDraftBoardSeries({
  draft,
  isActiveTab,
  disableShortcuts,
  assistantEnabled,
}: Required<Pick<DraftBoardViewProps, "draft" | "isActiveTab" | "disableShortcuts" | "assistantEnabled">>, {
  language,
  t,
  searchRef,
  heroGridSpotlightRef,
  globalBanModalCat,
  setGlobalBanModalCat,
  isHistoryModalOpen,
  setIsHistoryModalOpen,
  setNewSeriesContext,
  isNewSeriesModalOpen,
  isFinishGameModalOpen,
  setIsFinishGameModalOpen,
  finishPromptGameRef,
  isShareModalOpen,
  historyUpgradeOpen,
  setHistoryUpgradeOpen,
  isPoolsModalOpen,
  timerSettingsOpen,
  poolMode,
  slotEditor,
  setSlotEditor,
  confirmState,
  setConfirmState,
  lateHeroMap,
  setLateHeroMap,
  currentSeriesGroup,
  currentGameKey,
  globalBanConflict,
  isMobileViewport,
  activeSlotEditor,
  editingSlot,
  emphasizeGlobalBanConflict,
  closeSlotEditor,
  openHeroReplace,
  savedCurrentGame,
  isPersonalHistoryBlocked,
  hasOpenDialog,
  timer,
  bUsed,
  rUsed,
  bName,
  rName,
  bluePool,
  redPool,
  activeAllyPool,
  activeEnemyPool,
  poolContextReady,
  activeAllyPoolHeroes,
  activeEnemyPoolHeroes,
  userLockedSizeRef,
  handleLockHeroWithTimer,
}: ReturnType<typeof useDraftBoardTurn>) {
  const {
    heroMap,
    currentStepIndex,
    currentStep,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    pickLanes,
    displayLanes,
    shareLanes,
    globalBans,
    setGlobalBans,
    selectGameNumber,
    seriesGames,
    reportHistoryLimitBlocked,
    fromTeamHistory,
    isCurrentGameLocked,
    globalBanConflicts,
    unavailableHeroes,
    recommendations,
    blueNextPicks,
    redNextPicks,
    blueNextBans,
    redNextBans,
    winHistory,
    isLoading,
    setPoolContext,
    undo,
    redo,
    reset,
  } = draft;


  // The draft hook outlives this view when switching tabs. Each mounted board must provide its pool context.
  useEffect(() => () => setPoolContext(null), [setPoolContext]);
  useEffect(() => {
    if (!poolContextReady) {
      setPoolContext(null);
      return;
    }
    setPoolContext({
      allyPool: Array.from(activeAllyPoolHeroes),
      enemyPool: Array.from(activeEnemyPoolHeroes),
      poolMode,
      allyPoolLanes: activeAllyPool?.lanes,
      enemyPoolLanes: activeEnemyPool?.lanes,
    });
  }, [activeAllyPool, activeEnemyPool, activeAllyPoolHeroes, activeEnemyPoolHeroes, poolMode, poolContextReady, setPoolContext]);
  const seriesScore = useMemo(
    () => getSeriesScore(seriesGames, currentSeriesGroup),
    [seriesGames, currentSeriesGroup],
  );
  const blueWins = globalBans.blueSideTeam === "A" ? seriesScore.aWins : seriesScore.bWins;
  const redWins = globalBans.blueSideTeam === "A" ? seriesScore.bWins : seriesScore.aWins;
  const blueCategoryKey: GlobalBanCategoryKey = globalBans.blueSideTeam === "A" ? "teamAUsed" : "teamBUsed";
  const redCategoryKey: GlobalBanCategoryKey = globalBans.blueSideTeam === "A" ? "teamBUsed" : "teamAUsed";

  const originMap = useMemo(
    () => heroOriginGameMap(fromTeamHistory ? [] : seriesGames, resolveSeriesKey(globalBans)),
    [seriesGames, globalBans, fromTeamHistory],
  );
  const blueOriginGames = globalBans.blueSideTeam === "A" ? originMap.teamAGameByHero : originMap.teamBGameByHero;
  const redOriginGames = globalBans.blueSideTeam === "A" ? originMap.teamBGameByHero : originMap.teamAGameByHero;

  const removeUsedHero = useCallback(
    (catKey: "teamAUsed" | "teamBUsed", heroName: string) => {
      const candidateState = {
        ...globalBans,
        [catKey]: globalBans[catKey].filter((n) => n !== heroName),
      };
      const statusAfter = getGameUnlockStatus(globalBans.gameNumber, candidateState, seriesGames);
      if (!fromTeamHistory && globalBans.gameNumber > 1 && !statusAfter.isUnlocked) {
        const maxUnlocked = getMaxUnlockedGame(candidateState, seriesGames);
        setConfirmState({
          title: t("ยืนยันการลบ {0}?", displayName(heroName)),
          message: t(
            "การลบ {0} จะทำให้จำนวน Global Ban ไม่ครบตามเงื่อนไขของ Game {1} (ต้องมีอย่างน้อยฝั่งละ {2} ตัว)\n\nระบบจะย้อนกลับไปยัง Game {3} อัตโนมัติ",
            displayName(heroName),
            globalBans.gameNumber,
            statusAfter.requiredCount,
            maxUnlocked,
          ),
          confirmLabel: ["ย้อนไป Game {0}", maxUnlocked],
          cancelLabel: "ยกเลิก",
          tone: "danger",
          onConfirm: () => {
            setConfirmState(null);
            setIsFinishGameModalOpen(false);
            selectGameNumber(maxUnlocked, candidateState);
          },
        });
        return;
      }
      setGlobalBans(candidateState);
    },
    [globalBans, seriesGames, fromTeamHistory, t, setGlobalBans, selectGameNumber, setConfirmState, setIsFinishGameModalOpen],
  );

  const hasAnyAction = bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
  const isDraftComplete = currentStep === null;
  const prevDraftCompleteRef = useRef(isDraftComplete);
  const game7PromptTimerRef = useRef<number | null>(null);
  const conflictCount = globalBanConflicts.length;
  const conflictCountLabel = conflictCount === 1 ? t("เหลือ 1 ช่อง") : t("เหลือ {0} ช่อง", conflictCount);
  const conflictMessage = globalBanConflict
    ? t(globalBanConflict.slot.action === "pick"
      ? "{0} ติด Global Ban แล้ว แก้ Pick {1} ก่อนดราฟต์ต่อ"
      : "{0} ติด Global Ban แล้ว แก้ Ban {1} ก่อนดราฟต์ต่อ",
      displayName(globalBanConflict.hero), globalBanConflict.slot.index + 1)
    : null;
  const canShowGamePlan = isDraftComplete && !activeSlotEditor && !conflictMessage &&
    bluePicks.length === 5 && redPicks.length === 5;
  const [isGamePlanOpen, setIsGamePlanOpen] = useState(false);
  const [previousGameKey, setPreviousGameKey] = useState(currentGameKey);
  if (previousGameKey !== currentGameKey) {
    setPreviousGameKey(currentGameKey);
    setIsGamePlanOpen(false);
  } else if (!canShowGamePlan && isGamePlanOpen) {
    setIsGamePlanOpen(false);
  }
  const showGamePlan = canShowGamePlan && isGamePlanOpen;
  const activeBoardHeroes = useMemo(
    () => new Set([...bluePicks, ...redPicks, ...blueBans, ...redBans]),
    [bluePicks, redPicks, blueBans, redBans],
  );
  const timedOutHeroes = useMemo(() => {
    const out: Record<string, "late" | "autolock"> = {};
    for (const [hero, entry] of Object.entries(lateHeroMap)) {
      if (entry.gameKey === currentGameKey && activeBoardHeroes.has(hero)) {
        out[hero] = entry.reason;
      }
    }
    return out;
  }, [lateHeroMap, currentGameKey, activeBoardHeroes]);
  const existingSeriesNames = useMemo(
    () => Array.from(new Set(seriesGames.map(getGameSeriesGroup).filter(Boolean))),
    [seriesGames],
  );
  const isCurrentGameSavedUnchanged = isSameRecordedDraft(savedCurrentGame, {
    blueSideTeam: globalBans.blueSideTeam,
    blueBans,
    redBans,
    bluePicks,
    redPicks,
    pickLanes,
  });
  const isResultSaved = isDraftComplete && isCurrentGameSavedUnchanged;
  const hasUnsavedCompleteDraft = isDraftComplete && !isResultSaved && !conflictMessage && !isCurrentGameLocked;
  const resultMessage = RESULT_MESSAGES[isResultSaved ? "saved" : savedCurrentGame ? "update" : "save"];

  const openFinishOrUpgradeModal = () => {
    if (isPersonalHistoryBlocked) {
      reportHistoryLimitBlocked();
      setHistoryUpgradeOpen(true);
    } else {
      setIsFinishGameModalOpen(true);
    }
  };

  const promptSaveCompletedDraft = (
    title: string,
    message: string,
    discardAction?: { label: Message; onClick: () => void },
  ) => {
    setConfirmState({
      title,
      message,
      confirmLabel: ["บันทึกเกม {0}", globalBans.gameNumber],
      cancelLabel: discardAction ? "ยกเลิก" : "ปิด",
      discardAction: discardAction && {
        label: discardAction.label,
        onClick: () => {
          setConfirmState(null);
          discardAction.onClick();
        },
      },
      onConfirm: () => {
        setConfirmState(null);
        openFinishOrUpgradeModal();
      },
    });
  };

  const promptLockedGame = (g: number, unlockStatus: GameUnlockStatus) => {
    if (hasUnsavedCompleteDraft && g === globalBans.gameNumber + 1) {
      promptSaveCompletedDraft(
        t("บันทึกเกม {0} ก่อนไปเกม {1}?", globalBans.gameNumber, g),
        t("ดราฟต์เกม {0} ครบแล้ว บันทึกเพื่อปลดล็อกเกม {1} และซิงค์ Global Ban อัตโนมัติ (ระบุผู้ชนะทีหลังได้)", globalBans.gameNumber, g),
      );
      return;
    }

    const missingStr = unlockStatus.missingGames.map((mg) => `Game ${mg}`).join(", ");
    const teamAName = globalBans.teamAName || "Team A";
    const teamBName = globalBans.teamBName || "Team B";
    setConfirmState({
      title: t("Game {0} ยังไม่ปลดล็อก", g),
      message: t("ต้องบันทึกผล {1} หรือใส่ Global Ban ฝั่งละ {2} ตัวขึ้นไป\nปัจจุบัน: {3} {4}/{5} · {6} {7}/{8}", g, missingStr, unlockStatus.requiredCount, teamAName, unlockStatus.aCount, unlockStatus.requiredCount, teamBName, unlockStatus.bCount, unlockStatus.requiredCount),
      confirmLabel: "เปิด Global Ban",
      cancelLabel: "ปิด",
      onConfirm: () => {
        setConfirmState(null);
        setGlobalBanModalCat(blueCategoryKey);
      },
    });
  };

  const performReset = () => {
    setIsFinishGameModalOpen(false);
    setLateHeroMap((prev) => {
      const next: typeof prev = {};
      for (const [hero, entry] of Object.entries(prev)) {
        if (entry.gameKey !== currentGameKey) next[hero] = entry;
      }
      return next;
    });
    timer.setEnabled(false);
    reset();
  };

  const promptReset = () => {
    if (isCurrentGameLocked) return;
    if (hasUnsavedCompleteDraft) {
      promptSaveCompletedDraft(
        t("เกม {0} ยังไม่ได้บันทึก", globalBans.gameNumber),
        t("หากรีเซ็ตตอนนี้ ดราฟต์เกม {0} จะหายไป ต้องการบันทึกก่อนหรือไม่?", globalBans.gameNumber),
        { label: "รีเซ็ตโดยไม่บันทึก", onClick: performReset },
      );
      return;
    }
    setConfirmState({
      title: t("เริ่มดราฟต์ใหม่ทั้งหมด?"),
      message: t("ล้างตัวที่เลือกและแบนบนกระดานนี้ (ประวัติและ Global Ban ยังอยู่)"),
      confirmLabel: "รีเซ็ตกระดาน",
      tone: "danger",
      onConfirm: () => {
        setConfirmState(null);
        performReset();
      },
    });
  };

  const openNewSeries = (tournament: TournamentRef | null, options?: TournamentRef[]) => {
    if (hasUnsavedCompleteDraft) {
      promptSaveCompletedDraft(
        t("เกม {0} ยังไม่ได้บันทึก", globalBans.gameNumber),
        t("ต้องการบันทึกดราฟต์เกม {0} ก่อนเริ่มแมตช์ใหม่หรือไม่?", globalBans.gameNumber),
        {
          label: "เริ่มแมตช์โดยไม่บันทึก",
          onClick: () => setNewSeriesContext({ tournament, options, discardCurrentDraft: true }),
        },
      );
      return;
    }
    setNewSeriesContext({ tournament, options });
  };

  useEffect(() => {
    const justCompleted = !prevDraftCompleteRef.current && isDraftComplete;
    prevDraftCompleteRef.current = isDraftComplete;
    const boardSize = bluePicks.length + redPicks.length + blueBans.length + redBans.length;
    if (justCompleted && userLockedSizeRef.current === boardSize) trackTelemetryEvent("draft_completed_18");
    if (justCompleted) userLockedSizeRef.current = -1;
  }, [isDraftComplete, bluePicks.length, redPicks.length, blueBans.length, redBans.length, userLockedSizeRef]);

  const canAutoPromptResult = isDraftComplete && isActiveTab && !isResultSaved && !conflictMessage &&
    !fromTeamHistory && !isCurrentGameLocked && !isPersonalHistoryBlocked && !hasOpenDialog && !timerSettingsOpen;
  useEffect(() => {
    const promptedGame = finishPromptGameRef.current;
    finishPromptGameRef.current = null;
    if (!canAutoPromptResult || promptedGame !== currentGameKey) return;

    const timeout = window.setTimeout(() => setIsFinishGameModalOpen(true), FINISH_GAME_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [canAutoPromptResult, currentGameKey, finishPromptGameRef, setIsFinishGameModalOpen]);

  useEffect(
    () => () => {
      if (game7PromptTimerRef.current !== null) {
        window.clearTimeout(game7PromptTimerRef.current);
      }
    },
    [],
  );

  const { enabled: timerEnabled, isExpired: timerExpired, resetTurnTimer } = timer;
  const handleUndoWithTimer = useCallback(() => {
    if (isCurrentGameLocked) return;
    if (timerEnabled && timerExpired) {
      resetTurnTimer();
    }
    undo();
  }, [isCurrentGameLocked, timerEnabled, timerExpired, resetTurnTimer, undo]);

  useDraftBoardShortcuts({
    isActiveTab,
    disableShortcuts,
    globalBanModalCat,
    isHistoryModalOpen,
    isNewSeriesModalOpen,
    isFinishGameModalOpen,
    isShareModalOpen,
    historyUpgradeOpen,
    isPoolsModalOpen,
    activeSlotEditor,
    isMobileViewport,
    confirmState,
    editingSlot,
    closeSlotEditor,
    heroGridSpotlightRef,
    isCurrentGameLocked,
    redo,
    handleUndoWithTimer,
    searchRef,
    globalBanConflict,
    currentStep,
    emphasizeGlobalBanConflict,
    assistantEnabled,
    recommendations,
    isLoading,
    unavailableHeroes,
    handleLockHeroWithTimer,
    slotEditor,
  });

  const handleTeamEditSlot = useCallback(
    (slot: DraftSlot) => {
      if (isCurrentGameLocked) return;
      if (
        editingSlot &&
        editingSlot.side === slot.side &&
        editingSlot.action === slot.action &&
        editingSlot.index === slot.index
      ) {
        closeSlotEditor();
        return;
      }
      if (slot.action === "pick") {
        setSlotEditor({ slot, view: "lane" });
      } else {
        openHeroReplace(slot);
      }
    },
    [isCurrentGameLocked, editingSlot, closeSlotEditor, openHeroReplace, setSlotEditor],
  );

  const conflictingSlots = useMemo(() => globalBanConflicts.map(({ slot }) => slot), [globalBanConflicts]);
  const openBlueGlobalBan = useCallback(() => {
    if (!isCurrentGameLocked) setGlobalBanModalCat(blueCategoryKey);
  }, [isCurrentGameLocked, setGlobalBanModalCat, blueCategoryKey]);
  const openRedGlobalBan = useCallback(() => {
    if (!isCurrentGameLocked) setGlobalBanModalCat(redCategoryKey);
  }, [isCurrentGameLocked, setGlobalBanModalCat, redCategoryKey]);
  const removeBlueUsedHero = useCallback((heroName: string) => {
    if (!isCurrentGameLocked) removeUsedHero(blueCategoryKey, heroName);
  }, [isCurrentGameLocked, removeUsedHero, blueCategoryKey]);
  const removeRedUsedHero = useCallback((heroName: string) => {
    if (!isCurrentGameLocked) removeUsedHero(redCategoryKey, heroName);
  }, [isCurrentGameLocked, removeUsedHero, redCategoryKey]);

  const bluePoolLaneStats = useMemo(() => {
    if (!bluePool) return [];
    const poolUsedSet = new Set([...bUsed, ...globalBans.universalBans, ...activeBoardHeroes]);
    return POOL_LANES.flatMap((lane) => {
      const list = bluePool.lanes[lane] ?? [];
      if (list.length === 0) return [];
      const remaining = list.filter((h) => !poolUsedSet.has(h)).length;
      return [{ lane, remaining, total: list.length }];
    });
  }, [bluePool, bUsed, globalBans.universalBans, activeBoardHeroes]);

  const redPoolLaneStats = useMemo(() => {
    if (!redPool) return [];
    const poolUsedSet = new Set([...rUsed, ...globalBans.universalBans, ...activeBoardHeroes]);
    return POOL_LANES.flatMap((lane) => {
      const list = redPool.lanes[lane] ?? [];
      if (list.length === 0) return [];
      const remaining = list.filter((h) => !poolUsedSet.has(h)).length;
      return [{ lane, remaining, total: list.length }];
    });
  }, [redPool, rUsed, globalBans.universalBans, activeBoardHeroes]);

  const gameUnlockStatuses = useMemo(() => {
    const effectiveGb = fromTeamHistory
      ? { ...globalBans, teamAUsed: [], teamBUsed: [], universalBans: [] }
      : globalBans;
    const effectiveGames = fromTeamHistory ? [] : seriesGames;
    return [1, 2, 3, 4, 5, 6, 7].map((g) => getGameUnlockStatus(g, effectiveGb, effectiveGames));
  }, [fromTeamHistory, globalBans, seriesGames]);

  const blueTeamColumnProps = useMemo(
    () => ({
      side: "blue" as const,
      teamName: bName,
      picks: bluePicks,
      bans: blueBans,
      pickLanes,
      displayLanes,
      timedOutHeroes,
      conflictingSlots,
      editingSlot,
      banOpensDialog: isMobileViewport,
      onEditSlot: isCurrentGameLocked ? undefined : handleTeamEditSlot,
      usedHeroes: bUsed,
      usedHeroOriginGames: blueOriginGames,
      rawUsedCount: globalBans.blueSideTeam === "A" ? globalBans.teamAUsed.length : globalBans.teamBUsed.length,
      gameNumber: globalBans.gameNumber,
      poolLaneStats: bluePoolLaneStats,
      heroMap,
      currentStep,
      predictedNextPicks: assistantEnabled ? blueNextPicks : [],
      predictedNextBans: assistantEnabled ? blueNextBans : [],
      onLockHero: isCurrentGameLocked ? undefined : handleLockHeroWithTimer,
      onOpenGlobalBanForTeam: isCurrentGameLocked ? undefined : openBlueGlobalBan,
      onRemoveUsedHero: isCurrentGameLocked ? undefined : removeBlueUsedHero,
    }),
    [
      isCurrentGameLocked,
      bName,
      bluePicks,
      blueBans,
      pickLanes,
      displayLanes,
      timedOutHeroes,
      conflictingSlots,
      editingSlot,
      isMobileViewport,
      handleTeamEditSlot,
      bUsed,
      blueOriginGames,
      globalBans.blueSideTeam,
      globalBans.teamAUsed.length,
      globalBans.teamBUsed.length,
      globalBans.gameNumber,
      bluePoolLaneStats,
      heroMap,
      currentStep,
      assistantEnabled,
      blueNextPicks,
      blueNextBans,
      handleLockHeroWithTimer,
      openBlueGlobalBan,
      removeBlueUsedHero,
    ],
  );

  const redTeamColumnProps = useMemo(
    () => ({
      side: "red" as const,
      teamName: rName,
      picks: redPicks,
      bans: redBans,
      pickLanes,
      displayLanes,
      timedOutHeroes,
      conflictingSlots,
      editingSlot,
      banOpensDialog: isMobileViewport,
      onEditSlot: isCurrentGameLocked ? undefined : handleTeamEditSlot,
      usedHeroes: rUsed,
      usedHeroOriginGames: redOriginGames,
      rawUsedCount: globalBans.blueSideTeam === "A" ? globalBans.teamBUsed.length : globalBans.teamAUsed.length,
      gameNumber: globalBans.gameNumber,
      poolLaneStats: redPoolLaneStats,
      heroMap,
      currentStep,
      predictedNextPicks: assistantEnabled ? redNextPicks : [],
      predictedNextBans: assistantEnabled ? redNextBans : [],
      onLockHero: isCurrentGameLocked ? undefined : handleLockHeroWithTimer,
      onOpenGlobalBanForTeam: isCurrentGameLocked ? undefined : openRedGlobalBan,
      onRemoveUsedHero: isCurrentGameLocked ? undefined : removeRedUsedHero,
    }),
    [
      isCurrentGameLocked,
      rName,
      redPicks,
      redBans,
      pickLanes,
      displayLanes,
      timedOutHeroes,
      conflictingSlots,
      editingSlot,
      isMobileViewport,
      handleTeamEditSlot,
      rUsed,
      redOriginGames,
      globalBans.blueSideTeam,
      globalBans.teamBUsed.length,
      globalBans.teamAUsed.length,
      globalBans.gameNumber,
      redPoolLaneStats,
      heroMap,
      currentStep,
      assistantEnabled,
      redNextPicks,
      redNextBans,
      handleLockHeroWithTimer,
      openRedGlobalBan,
      removeRedUsedHero,
    ],
  );

  const shareEstimate = winHistory[currentStepIndex] ?? null;
  const shareWinner = isResultSaved && !fromTeamHistory ? savedCurrentGame?.winner : undefined;
  const shareWinnerSide: "blue" | "red" | undefined = shareWinner
    ? shareWinner === globalBans.blueSideTeam ? "blue" : "red"
    : undefined;
  const shareCardData = useMemo(
    () => ({
      mode: "draft" as const,
      blueTeamName: bName,
      redTeamName: rName,
      blueBans,
      redBans,
      bluePicks,
      redPicks,
      pickLanes: shareLanes,
      blueWinRate: shareEstimate,
      winnerSide: shareWinnerSide,
      inProgress: !isDraftComplete,
      isTeamHistory: fromTeamHistory,
      gameLabel: t("เกม {0}", globalBans.gameNumber),
      contextLabel: resolveSeriesName(globalBans),
      heroMap,
      language,
    }),
    [bName, blueBans, bluePicks, fromTeamHistory, globalBans, heroMap, isDraftComplete, language, shareLanes, rName, redBans, redPicks, shareEstimate, shareWinnerSide, t],
  );

  const promptNewMatchAfterGame7 = () => {
    setConfirmState({
      title: t("บันทึกเกมที่ 7 เรียบร้อยแล้ว"),
      message: t('แมตช์ "{0}" จบครบ 7 เกมแล้ว เริ่มแมตช์ใหม่เลยไหม?', resolveSeriesName(globalBans)),
      confirmLabel: "เริ่มแมตช์ใหม่",
      cancelLabel: "ภายหลัง",
      tone: "gold",
      onConfirm: () => {
        setConfirmState(null);
        setIsHistoryModalOpen(false);
        setNewSeriesContext({ tournament: globalBans.tournament ?? null });
      },
    });
  };

  return {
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
  };
}
