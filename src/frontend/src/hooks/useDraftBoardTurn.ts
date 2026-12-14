/** The turn on the draft board: dialogs, slot editing, timer, hero pools and locking a hero. */
import { browserStorage } from "../utils/storage";
import { type Message, useLanguage } from "../i18n/language";
import { claimFreeProPromo, getFreeProPromoError } from "../api/billing";
import { captureAnalyticsEvent } from "../utils/analytics";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  findMatchingHeroPool,
  getHeroPools,
  getPoolHeroSet,
  getSavedPoolTeamNames,
  type HeroPoolOverview,
} from "../api/heroPools";
import { MAX_SERIES_GAMES, type useDraft } from "./useDraft";
import { useDraftTimer } from "./useDraftTimer";
import type { GlobalBanCategoryKey, LaneKey, RecordedDraftGame, TeamId } from "../types/draft";
import {
  blueTeamName,
  blueUsedHeroes,
  buildPoolHeroLaneMap,
  type DraftSlot,
  draftSlotKey,
  getDraftSlotStep,
  getGameSeriesKey,
  type DraftSlotEditor,
  heroFitsLaneSet,
  missingLaneKeys,
  type PoolMode,
  redTeamName,
  redUsedHeroes,
  resolveSeriesBaseName,
  resolveSeriesKey,
} from "../utils/draft";
import { aiAdoptionMetricForRank, trackTelemetryEvent } from "../utils/telemetry";
import type {
  BoardConfirm,
  LateHeroMap,
  MobileDraftView,
  NewSeriesContext,
  PromoClaimState,
} from "../types/draftBoard";

const MODALS_PRELOAD_DELAY_MS = 1000;

const EMPTY_RECOMMENDED_RANKS = new Map<string, number>();

const MOBILE_MEDIA_QUERY = "(max-width: 767px)";

const DEFAULT_TEAM_NAMES = new Set(["TEAM A", "TEAM B"]);

function subscribeMobileViewport(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia(MOBILE_MEDIA_QUERY);
  mq.addEventListener("change", onStoreChange);
  return () => mq.removeEventListener("change", onStoreChange);
}

function getIsMobileViewport() {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

export const FREE_PRO_DRAFT_NUDGE_KEY = "minidraft_free_pro_draft_nudge_v1";

export interface DraftBoardViewProps {
  draft: ReturnType<typeof useDraft>;
  isActiveTab: boolean;
  disableShortcuts?: boolean;
  assistantEnabled?: boolean;
  onToggleAssistant?: () => void;
  teamHistoryUsername?: string;
  isPaidUser?: boolean;
  isAuthenticated?: boolean;
  sandboxBilling?: boolean;
  freePromoUntil?: number | null;
  freePromoShortDate?: string;
  promoClaimUsername?: string;
  onOpenAuthModal?: () => void;
  activeDraftTool?: "pools" | null;
  onCloseDraftTool?: () => void;
}

function getVisibleDraftSlot({ side, action, index }: DraftSlot) {
  const slots = document.querySelectorAll<HTMLElement>(`[data-draft-slot="${side}-${action}-${index}"]`);
  return Array.from(slots).find((slot) => slot.getClientRects().length > 0);
}

export function useDraftBoardTurn({
  draft,
  isActiveTab,
  assistantEnabled,
  teamHistoryUsername,
  isPaidUser,
  isAuthenticated,
  sandboxBilling,
  freePromoUntil,
  promoClaimUsername,
  onOpenAuthModal,
  activeDraftTool,
  loadBoardModals,
}: Required<
  Pick<DraftBoardViewProps, "draft" | "isActiveTab" | "assistantEnabled" | "isPaidUser" | "isAuthenticated" | "sandboxBilling" | "freePromoUntil" | "activeDraftTool">
> &
  Pick<DraftBoardViewProps, "teamHistoryUsername" | "promoClaimUsername" | "onOpenAuthModal"> & { loadBoardModals: () => Promise<unknown> }) {
  const { language, t } = useLanguage();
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
    setGlobalBans,
    seriesGames,
    personalHistoryLimit,
    isCurrentGameLocked,
    swapTeamSides,
    swapTeamAndBoardSides,
    globalBanConflicts,
    unavailableHeroes,
    recommendations,
    missingAllyLanes,
    isLoading,
    isHeroesLoading,
    error,
    setPausePredict,
    lockHero,
    replaceHero,
    getUnavailableHeroesForSlot,
  } = draft;

  const searchRef = useRef<HTMLInputElement>(null);
  const heroGridSpotlightRef = useRef<HTMLDivElement>(null);
  const conflictAnimationRef = useRef<Animation | null>(null);
  const conflictMessageId = useId();
  const [mobileView, setMobileView] = useState<MobileDraftView>("draft");
  const [globalBanModalCat, setGlobalBanModalCatState] = useState<GlobalBanCategoryKey | null>(null);
  const setGlobalBanModalCat = useCallback(
    (cat: GlobalBanCategoryKey | null) => {
      if (cat !== null) trackTelemetryEvent("feat_global_ban");
      setGlobalBanModalCatState(cat);
      setPausePredict?.(cat !== null);
    },
    [setPausePredict],
  );
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [newSeriesContext, setNewSeriesContext] = useState<NewSeriesContext | null>(null);
  const isNewSeriesModalOpen = newSeriesContext !== null;
  const [isFinishGameModalOpen, setIsFinishGameModalOpen] = useState(false);
  const finishPromptGameRef = useRef<string | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [historyUpgradeOpen, setHistoryUpgradeOpen] = useState(false);
  const [promoClaim, setPromoClaim] = useState<PromoClaimState | null>(null);
  const [promoNudgeDismissed, setPromoNudgeDismissed] = useState(() => {
    try {
      return browserStorage.getItem(FREE_PRO_DRAFT_NUDGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [boardPoolTeam, setBoardPoolTeam] = useState<string | null>(null);
  const isPoolsModalOpen = activeDraftTool === "pools" || boardPoolTeam !== null;
  const [heroPoolOverview, setHeroPoolOverview] = useState<HeroPoolOverview | null>(null);
  const [poolRevision, setPoolRevision] = useState(0);
  const lastPoolRefreshAtRef = useRef(0);
  const [timerSettingsOpen, setTimerSettingsOpen] = useState(false);
  const [poolMode, setPoolMode] = useState<PoolMode>("low");
  const cyclePoolMode = useCallback(
    () => setPoolMode((m) => (m === "low" ? "high" : m === "high" ? "off" : "low")),
    [],
  );
  const [slotEditor, setSlotEditor] = useState<DraftSlotEditor | null>(null);
  const [confirmState, setConfirmState] = useState<BoardConfirm | null>(null);
  // Picks to compare belong to one turn: once the board moves on, the dialog is gone.
  const [compareContext, setCompareContext] = useState<{ stepIndex: number; picks: readonly string[] } | null>(null);
  const comparePicks = compareContext?.stepIndex === currentStepIndex && currentStep?.action === "pick" && !isCurrentGameLocked
    ? compareContext.picks
    : null;
  const openCompare = useCallback(
    (picks: readonly string[]) => setCompareContext({ stepIndex: currentStepIndex, picks }),
    [currentStepIndex],
  );
  const closeCompare = useCallback(() => setCompareContext(null), []);
  const [swapCount, setSwapCount] = useState(0);
  const [swapMenuOpen, setSwapMenuOpen] = useState(false);
  const swapMenuRef = useRef<HTMLDivElement>(null);
  const [laneResetKey, setLaneResetKey] = useState(0);
  const [lateHeroMap, setLateHeroMap] = useState<LateHeroMap>({});
  const currentSeriesGroup = resolveSeriesKey(globalBans);
  const currentGameKey = `${currentSeriesGroup}#${globalBans.gameNumber}`;
  const [globalBanConflict] = globalBanConflicts;
  const conflictingHero = globalBanConflict?.hero;
  const isMobileViewport = useSyncExternalStore(subscribeMobileViewport, getIsMobileViewport, () => false);
  const editingHero = slotEditor
    ? { bluePicks, redPicks, blueBans, redBans }[draftSlotKey(slotEditor.slot)][slotEditor.slot.index]
    : undefined;
  const activeSlotEditor = editingHero && !isCurrentGameLocked ? slotEditor : null;
  const editingSlot = !isMobileViewport && activeSlotEditor?.view === "hero" ? activeSlotEditor.slot : null;
  const editingSlotStep = editingSlot ? (getDraftSlotStep(editingSlot) ?? currentStep) : currentStep;
  const activeUnavailableHeroes = editingSlot ? getUnavailableHeroesForSlot(editingSlot) : unavailableHeroes;

  useEffect(() => () => conflictAnimationRef.current?.cancel(), [globalBanConflict]);

  const emphasizeGlobalBanConflict = useCallback(() => {
    if (!globalBanConflict) return;
    const slot = getVisibleDraftSlot(globalBanConflict.slot);
    const outline = slot?.querySelector<HTMLElement>("[data-conflict-outline]");
    if (!slot || !outline) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (window.matchMedia("(max-width: 767px)").matches) {
      slot.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion ? "instant" : "smooth" });
    }
    conflictAnimationRef.current?.cancel();
    // Reduced motion uses a held outline that clears after the same interval.
    conflictAnimationRef.current = reducedMotion
      ? outline.animate([{ opacity: 1 }, { opacity: 1 }], { duration: 840 })
      : outline.animate(
          [{ opacity: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 0 }],
          { duration: 420, iterations: 2, easing: "ease-in-out" },
        );
  }, [globalBanConflict]);

  const closeSlotEditor = useCallback(() => {
    if (!slotEditor) return;
    const { slot } = slotEditor;
    setSlotEditor(null);
    window.requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      getVisibleDraftSlot(slot)?.focus({ preventScroll: true });
    });
  }, [slotEditor]);

  const openHeroReplace = useCallback((slot: DraftSlot) => {
    setSlotEditor({ slot, view: "hero" });
  }, []);

  useEffect(() => {
    if (!editingSlot) return;
    const frame = window.requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editingSlot]);

  const effectiveHistoryLimit = personalHistoryLimit ?? MAX_SERIES_GAMES;
  const recordedGamesByNumber = useMemo(() => {
    const games = new Map<number, RecordedDraftGame>();
    for (const game of seriesGames) {
      if (getGameSeriesKey(game) === currentSeriesGroup && !games.has(game.gameNumber)) {
        games.set(game.gameNumber, game);
      }
    }
    return games;
  }, [seriesGames, currentSeriesGroup]);
  const savedCurrentGame = recordedGamesByNumber.get(globalBans.gameNumber) ?? null;
  const blueTeamId = globalBans.blueSideTeam;
  const redTeamId: TeamId = blueTeamId === "A" ? "B" : "A";
  const renameTeamOnBoard = (team: TeamId, name: string) => {
    const field = team === "A" ? "teamAName" : "teamBName";
    const nextName = name.trim() || `TEAM ${team}`;
    setGlobalBans((prev) => {
      if (prev[field] === nextName) return prev;
      const needsAnchor = !prev.seriesId && !prev.seriesName?.trim()
        && (recordedGamesByNumber.size > 0 || prev.gameNumber > 1);
      return {
        ...prev,
        ...(needsAnchor ? { seriesName: resolveSeriesBaseName(prev) } : {}),
        [field]: nextName,
      };
    });
  };
  const isUpdatingSavedGame = savedCurrentGame !== null;
  const isPersonalHistoryBlocked =
    !isPaidUser && personalHistoryLimit !== undefined && seriesGames.length >= effectiveHistoryLimit && !isUpdatingSavedGame;
  // App supplies the deadline only while billing is enabled, auth is settled, and the offer is current.
  const isFreePromoActive = Boolean(sandboxBilling && !isPaidUser && freePromoUntil &&
    (isAuthenticated ? promoClaimUsername : onOpenAuthModal) &&
    promoClaim?.status !== "claimed" && !(promoClaim?.status === "error" && promoClaim.terminal));
  const isClaimingPromo = promoClaim?.status === "claiming";
  const promoClaimButton: Message = isClaimingPromo
    ? "กำลังรับสิทธิ์…"
    : isAuthenticated ? "รับ Pro ฟรี เก็บได้ 500 เกม" : "เข้าสู่ระบบเพื่อรับ Pro ฟรี";

  async function handleDraftPromo(surface: "draft_history" | "history_limit", onAccepted?: () => void) {
    if (!isFreePromoActive || isClaimingPromo) return;
    if (!freePromoUntil || freePromoUntil * 1000 <= Date.now()) {
      setPromoClaim({ status: "error", message: "หมดเวลารับสิทธิ์ Pro ฟรีแล้ว", terminal: true });
      return;
    }
    captureAnalyticsEvent("promo_nudge_clicked", { surface });
    if (!promoClaimUsername) {
      onAccepted?.();
      onOpenAuthModal?.();
      return;
    }
    setPromoClaim({ status: "claiming" });
    try {
      const pass = await claimFreeProPromo(promoClaimUsername);
      setPromoClaim({ status: "claimed", expiresAt: pass.expires_at });
      onAccepted?.();
    } catch (error) {
      const detail = getFreeProPromoError(error);
      setPromoClaim({ status: "error", ...detail });
      if (detail.terminal) window.dispatchEvent(new Event("activepasschange"));
    }
  }
  const lockDraftHero = useCallback((heroName: string, filteredLane?: LaneKey) => {
    lockHero(heroName, currentStepIndex, filteredLane);
    if (currentStepIndex === totalSteps - 1) {
      setMobileView("draft");
      finishPromptGameRef.current = currentGameKey;
    }
  }, [currentGameKey, currentStepIndex, lockHero, totalSteps]);

  const fallbackTimerHero = useMemo(
    () =>
      (assistantEnabled ? recommendations.find((r) => !unavailableHeroes.has(r.hero_name))?.hero_name : undefined) ??
      heroes.find((h) => !unavailableHeroes.has(h.name))?.name ??
      null,
    [assistantEnabled, heroes, recommendations, unavailableHeroes],
  );

  const handleAutoLockWithTimer = useCallback(
    (heroName: string) => {
      if (conflictingHero || unavailableHeroes.has(heroName)) return;
      setLateHeroMap((prev) => ({
        ...prev,
        [heroName]: { gameKey: currentGameKey, reason: "autolock" },
      }));
      lockDraftHero(heroName);
    },
    [conflictingHero, unavailableHeroes, currentGameKey, lockDraftHero],
  );

  // DraftBoardModals is mounted only while one of these is open, so every dialog it renders must be listed.
  const hasOpenDialog =
    Boolean(activeSlotEditor) || globalBanModalCat !== null || isHistoryModalOpen || isNewSeriesModalOpen ||
    isFinishGameModalOpen || isShareModalOpen || historyUpgradeOpen || isPoolsModalOpen || confirmState !== null ||
    comparePicks !== null;
  useEffect(() => {
    // A failed preload is harmless: opening a dialog loads the file again.
    const timeout = window.setTimeout(() => void loadBoardModals().catch(() => {}), MODALS_PRELOAD_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [loadBoardModals]);

  const timer = useDraftTimer({
    currentStep,
    currentStepIndex,
    resetSignal: currentGameKey,
    isBusy:
      isLoading ||
      isHeroesLoading ||
      Boolean(conflictingHero) ||
      (assistantEnabled && currentStep !== null && recommendations.length === 0 && !error),
    suspended: hasOpenDialog || Boolean(globalBanConflict) || timerSettingsOpen || !isActiveTab,
    fallbackHero: fallbackTimerHero,
    onExpireAutoLock: handleAutoLockWithTimer,
  });

  const canSwapBoardAndTeams =
    currentStep === null &&
    bluePicks.length === 5 &&
    redPicks.length === 5 &&
    blueBans.length === 4 &&
    redBans.length === 4;
  const isSwapMenuOpen = canSwapBoardAndTeams && swapMenuOpen && !isCurrentGameLocked;

  useEffect(() => {
    if (!isSwapMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!swapMenuRef.current?.contains(event.target as Node)) {
        setSwapMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSwapMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isSwapMenuOpen]);

  const handleSwapTeamOnly = () => {
    if (isCurrentGameLocked) return;
    swapTeamSides();
    setSwapCount((c) => c + 1);
    setSwapMenuOpen(false);
  };

  const handleSwapTeamAndBoard = () => {
    if (isCurrentGameLocked) return;
    swapTeamAndBoardSides();
    setSwapCount((c) => c + 1);
    setSwapMenuOpen(false);
  };

  const handleSwapSides = () => {
    if (isCurrentGameLocked) return;
    if (canSwapBoardAndTeams) {
      setSwapMenuOpen((open) => !open);
      return;
    }
    handleSwapTeamOnly();
  };

  const bUsed = useMemo(() => blueUsedHeroes(globalBans), [globalBans]);
  const rUsed = useMemo(() => redUsedHeroes(globalBans), [globalBans]);
  const bName = blueTeamName(globalBans);
  const rName = redTeamName(globalBans);
  useEffect(() => {
    if (!teamHistoryUsername) return;
    const ctrl = new AbortController();
    getHeroPools(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) {
          lastPoolRefreshAtRef.current = Date.now();
          setHeroPoolOverview(data);
        }
      })
      .catch(() => {
        // Keep previously loaded Hero Pools on transient network failures.
      });
    return () => ctrl.abort();
  }, [teamHistoryUsername, poolRevision]);

  useEffect(() => {
    if (!teamHistoryUsername) return;
    const onBillingChange = () => setPoolRevision((v) => v + 1);
    const onFocus = () => {
      if (Date.now() - lastPoolRefreshAtRef.current < 30_000) return;
      setPoolRevision((v) => v + 1);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("billingchange", onBillingChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("billingchange", onBillingChange);
    };
  }, [teamHistoryUsername]);

  const activePoolOverview = teamHistoryUsername ? heroPoolOverview : null;
  const bluePool = useMemo(() => findMatchingHeroPool(bName, activePoolOverview), [bName, activePoolOverview]);
  const redPool = useMemo(() => findMatchingHeroPool(rName, activePoolOverview), [rName, activePoolOverview]);
  const bluePoolHeroes = useMemo(() => getPoolHeroSet(bluePool), [bluePool]);
  // Board shortcut to Hero Pools: signed-in accounts open the editor, guests are sent to sign in.
  const showBoardPoolButtons = sandboxBilling && (Boolean(teamHistoryUsername) || (!isAuthenticated && Boolean(onOpenAuthModal)));
  const openBoardPool = (teamName: string) => {
    if (!teamHistoryUsername) {
      onOpenAuthModal?.();
      return;
    }
    trackTelemetryEvent("feat_hero_pools");
    // A saved pool opens under its name, even a placeholder one ("TEAM A"/"TEAM B") that users keep as their
    // default-board pool. Only a new pool skips the placeholder, so the user names the team first.
    const isPlaceholder = DEFAULT_TEAM_NAMES.has(teamName.trim().toUpperCase());
    setBoardPoolTeam(isPlaceholder && !findMatchingHeroPool(teamName, activePoolOverview) ? "" : teamName);
  };
  const redPoolHeroes = useMemo(() => getPoolHeroSet(redPool), [redPool]);
  const savedPoolTeamNames = useMemo(() => getSavedPoolTeamNames(activePoolOverview), [activePoolOverview]);
  const activeAllyPool = currentStep?.side === "red" ? redPool : bluePool;
  const activeEnemyPool = currentStep?.side === "red" ? bluePool : redPool;
  const activeAllyPoolHeroes = currentStep?.side === "red" ? redPoolHeroes : bluePoolHeroes;
  const activeEnemyPoolHeroes = currentStep?.side === "red" ? bluePoolHeroes : redPoolHeroes;
  const allyPoolHeroLanes = useMemo(() => buildPoolHeroLaneMap(activeAllyPool?.lanes), [activeAllyPool]);
  const effectivePoolHeroLanes = poolMode === "off" ? undefined : allyPoolHeroLanes;

  const recommendedRanks = useMemo(() => {
    if (!assistantEnabled) return EMPTY_RECOMMENDED_RANKS;
    const missing = currentStep?.action === "ban" ? new Set<string>() : missingLaneKeys(missingAllyLanes);
    const fits =
      missing.size > 0 && missing.size < 5
        ? recommendations.filter((r) => heroFitsLaneSet(r.hero_name, r.primary_lane, missing, effectivePoolHeroLanes, r.flex_lanes))
        : recommendations;
    const poolForRanks = fits.length > 0 ? fits : recommendations;
    return new Map(poolForRanks.slice(0, 10).map((r, i) => [r.hero_name, i + 1]));
  }, [assistantEnabled, currentStep?.action, missingAllyLanes, recommendations, effectivePoolHeroLanes]);

  // Board size right after the user's latest lock. A draft counts as newly completed only when the board
  // still has that size, so loading, importing or syncing a finished draft is not counted.
  const userLockedSizeRef = useRef(-1);
  const handleLockHeroWithTimer = useCallback(
    (heroName: string, filteredLane?: LaneKey) => {
      if (isCurrentGameLocked) return false;
      if (globalBanConflict) {
        emphasizeGlobalBanConflict();
        return false;
      }
      if (unavailableHeroes.has(heroName)) return false;
      if (timer.enabled && timer.isExpired) {
        setLateHeroMap((prev) => ({
          ...prev,
          [heroName]: { gameKey: currentGameKey, reason: "late" },
        }));
      } else {
        setLateHeroMap((prev) => {
          if (!prev[heroName]) return prev;
          const next = { ...prev };
          delete next[heroName];
          return next;
        });
      }
      if (bluePicks.length + redPicks.length + blueBans.length + redBans.length === 0) {
        trackTelemetryEvent("draft_started");
      }
      if (assistantEnabled && recommendations.length > 0) {
        trackTelemetryEvent(aiAdoptionMetricForRank(recommendedRanks.get(heroName)));
      }
      userLockedSizeRef.current = bluePicks.length + redPicks.length + blueBans.length + redBans.length + 1;
      lockDraftHero(heroName, filteredLane);
      return true;
    },
    [
      isCurrentGameLocked,
      bluePicks.length,
      redPicks.length,
      blueBans.length,
      redBans.length,
      assistantEnabled,
      recommendations.length,
      recommendedRanks,
      globalBanConflict,
      emphasizeGlobalBanConflict,
      unavailableHeroes,
      timer.enabled,
      timer.isExpired,
      currentGameKey,
      lockDraftHero,
    ],
  );

  const handleSelectOrLockHero = useCallback(
    (heroName: string, filteredLane?: LaneKey) => {
      if (isCurrentGameLocked) return false;
      if (editingSlot && editingHero) {
        if (!replaceHero(editingSlot, heroName)) return false;
        trackTelemetryEvent("feat_replace_hero");
        setLateHeroMap((prev) => {
          if (!prev[editingHero]) return prev;
          const next = { ...prev };
          delete next[editingHero];
          return next;
        });
        setSlotEditor(null);
        setLaneResetKey((k) => k + 1);
        return true;
      }
      const locked = handleLockHeroWithTimer(heroName, filteredLane);
      if (locked !== false) {
        setLaneResetKey((k) => k + 1);
      }
      return locked;
    },
    [isCurrentGameLocked, editingSlot, editingHero, replaceHero, handleLockHeroWithTimer],
  );

  return {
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
    isNewSeriesModalOpen,
    isFinishGameModalOpen,
    setIsFinishGameModalOpen,
    finishPromptGameRef,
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
    timerSettingsOpen,
    setTimerSettingsOpen,
    poolMode,
    cyclePoolMode,
    slotEditor,
    setSlotEditor,
    confirmState,
    setConfirmState,
    comparePicks,
    openCompare,
    closeCompare,
    swapCount,
    swapMenuRef,
    laneResetKey,
    lateHeroMap,
    setLateHeroMap,
    currentSeriesGroup,
    currentGameKey,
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
    savedCurrentGame,
    blueTeamId,
    redTeamId,
    renameTeamOnBoard,
    isPersonalHistoryBlocked,
    isFreePromoActive,
    isClaimingPromo,
    promoClaimButton,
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
    bluePool,
    redPool,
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
    userLockedSizeRef,
    handleLockHeroWithTimer,
    handleSelectOrLockHero,
  };
}
