import { browserStorage } from "../utils/storage";
import { type Message, translateMessage, useLanguage } from "../i18n/language";
import { Gift, X } from "lucide-react";
import { claimFreeProPromo, getFreeProPromoError } from "../api/billing";
import { captureAnalyticsEvent } from "../utils/analytics";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  findMatchingHeroPool,
  getHeroPools,
  getPoolHeroSet,
  getSavedPoolTeamNames,
  type HeroPoolOverview,
  POOL_LANES,
} from "../api/heroPools";
import { MAX_SERIES_GAMES, type useDraft } from "../hooks/useDraft";
import { useDraftTimer } from "../hooks/useDraftTimer";
import type { RecordedDraftGame, TeamId, TournamentRef } from "../types/draft";
import {
  blueTeamName,
  blueUsedHeroes,
  buildPoolHeroLaneMap,
  type DraftSlot,
  draftSlotKey,
  type GameUnlockStatus,
  getDraftSlotStep,
  getGameSeriesGroup,
  getGameSeriesKey,
  getGameUnlockStatus,
  getMaxUnlockedGame,
  getSeriesScore,
  heroFitsLaneSet,
  heroOriginGameMap,
  isSameRecordedDraft,
  missingLaneKeys,
  type PoolMode,
  redTeamName,
  redUsedHeroes,
  resolveSeriesBaseName,
  resolveSeriesName,
  resolveSeriesKey,
} from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { aiAdoptionMetricForRank, type TelemetryMetricKey, trackTelemetryEvent } from "../utils/telemetry";
import { Alert } from "./Alert";
import { ConfirmDialog } from "./ConfirmDialog";
import { DraftBoardHeader } from "./DraftBoardHeader";
import {
  DraftBoardModals,
  type DraftSlotEditor,
  type LateHeroMap,
  type NewSeriesContext,
  type PromoClaimState,
} from "./DraftBoardModals";
import { DraftBoardMobileNav } from "./DraftBoardMobileNav";
import { DraftBoardWorkspace, type MobileDraftView } from "./DraftBoardWorkspace";
import type { GlobalBanCategoryKey } from "./GlobalBanModal";
import { ScoreBar } from "./ScoreBar";
import { StableButtonLabel } from "./StableButtonLabel";

const EMPTY_RECOMMENDED_RANKS = new Map<string, number>();
const RESULT_MESSAGES = { save: "บันทึกผล", saved: "บันทึกแล้ว", update: "อัปเดตผล", locked: "ล็อกอยู่" };
const FINISH_GAME_DELAY_MS = 1800;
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

const FREE_PRO_DRAFT_NUDGE_KEY = "minidraft_free_pro_draft_nudge_v1";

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

export function DraftBoardView({
  draft,
  isActiveTab,
  disableShortcuts = false,
  assistantEnabled = true,
  onToggleAssistant,
  teamHistoryUsername,
  isPaidUser = false,
  isAuthenticated = false,
  sandboxBilling = false,
  freePromoUntil = null,
  freePromoShortDate = "",
  promoClaimUsername,
  onOpenAuthModal,
  activeDraftTool = null,
  onCloseDraftTool,
}: DraftBoardViewProps) {
  const { language, t } = useLanguage();
  const {
    heroes,
    heroMap,
    currentStepIndex,
    currentStep,
    totalSteps,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    pickLanes,
    globalBans,
    setGlobalBans,
    selectGameNumber,
    seriesGames,
    reportHistoryLimitBlocked,
    personalHistoryLimit,
    fromTeamHistory,
    currentSavedGameId,
    isCurrentGameLocked,
    swapTeamSides,
    swapTeamAndBoardSides,
    globalBanConflicts,
    toggleRecordedGameLock,
    unavailableHeroes,
    league,
    setLeague,
    recommendations,
    blueNextPicks,
    redNextPicks,
    blueNextBans,
    redNextBans,
    missingAllyLanes,
    blueWinRate,
    winHistory,
    isLoading,
    isHeroesLoading,
    error,
    setPausePredict,
    setPoolContext,
    lockHero,
    replaceHero,
    getUnavailableHeroesForSlot,
    undo,
    redo,
    reset,
    canUndo,
    canRedo,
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
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: Message;
    cancelLabel?: string;
    discardAction?: { label: Message; onClick: () => void };
    tone?: "gold" | "danger";
    onConfirm: () => void;
  } | null>(null);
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
  const redTeamId = blueTeamId === "A" ? "B" : "A";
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
  const lockDraftHero = useCallback((heroName: string) => {
    lockHero(heroName, currentStepIndex);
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

  const timer = useDraftTimer({
    currentStep,
    currentStepIndex,
    resetSignal: currentGameKey,
    isBusy:
      isLoading ||
      isHeroesLoading ||
      Boolean(conflictingHero) ||
      (assistantEnabled && currentStep !== null && recommendations.length === 0 && !error),
    suspended: Boolean(
      activeSlotEditor ||
        globalBanConflict ||
        timerSettingsOpen ||
        !isActiveTab ||
        globalBanModalCat !== null ||
        isHistoryModalOpen ||
        isNewSeriesModalOpen ||
        isFinishGameModalOpen ||
        isShareModalOpen ||
        historyUpgradeOpen ||
        isPoolsModalOpen ||
        confirmState !== null,
    ),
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
    (heroName: string) => {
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
      lockDraftHero(heroName);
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
    (heroName: string) => {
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
      const locked = handleLockHeroWithTimer(heroName);
      if (locked !== false) {
        setLaneResetKey((k) => k + 1);
      }
      return locked;
    },
    [isCurrentGameLocked, editingSlot, editingHero, replaceHero, handleLockHeroWithTimer],
  );

  useEffect(() => {
    setPoolContext({
      allyPool: Array.from(activeAllyPoolHeroes),
      enemyPool: Array.from(activeEnemyPoolHeroes),
      poolMode,
      allyPoolLanes: activeAllyPool?.lanes,
    });
  }, [activeAllyPool, activeAllyPoolHeroes, activeEnemyPoolHeroes, poolMode, setPoolContext]);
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
    [globalBans, seriesGames, fromTeamHistory, t, setGlobalBans, selectGameNumber],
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

  const showHistoryPromoNudge = isFreePromoActive && !promoNudgeDismissed &&
    (isDraftComplete || seriesGames.length >= 2);
  const promoClaimNotice = promoClaim?.status === "claimed" ? (
    <p role="status" className="text-xs text-good">
      {t("รับสิทธิ์ Pro ฟรีเรียบร้อยแล้ว ใช้งานได้ถึง {0}", new Intl.DateTimeFormat(
        language === "th" ? "th-TH" : "en-GB", { day: "numeric", month: "short", timeZone: "Asia/Bangkok" },
      ).format(promoClaim.expiresAt * 1000))}
    </p>
  ) : promoClaim?.status === "error" ? (
    <Alert>{translateMessage(t, promoClaim.message)}</Alert>
  ) : null;
  const historyPromo = showHistoryPromoNudge || promoClaimNotice ? (
    <div className="space-y-2 border-b border-line px-3 py-2 sm:px-4">
      {showHistoryPromoNudge && (
        <aside aria-label={t("แจกสิทธิ์ Pro ฟรี")} className="flex min-w-0 items-start gap-2 border border-gold/30 bg-gold/5 p-2">
          <Gift className="mt-1 size-4 shrink-0 text-gold" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 flex-1 basis-44 text-xs text-ink">
              {isAuthenticated
                ? t("รับ Pro ฟรีถึง {0} เก็บได้ 500 เกม พร้อม Hero Pools และวิเคราะห์ซ้อมทีม", freePromoShortDate)
                : t("เข้าสู่ระบบแล้วรับ Pro ฟรีถึง {0} เก็บได้ 500 เกม พร้อม Hero Pools และวิเคราะห์ซ้อมทีม", freePromoShortDate)}
            </p>
            <button
              type="button"
              disabled={isClaimingPromo}
              onClick={() => void handleDraftPromo("draft_history", () => {
                if (!isAuthenticated) setIsHistoryModalOpen(false);
              })}
              className="min-h-8 max-w-full border border-gold/60 bg-gold/10 px-2 font-display text-xs font-bold text-gold hover:bg-gold/20 disabled:opacity-60"
            >
              <StableButtonLabel message={promoClaimButton} alternatives={["กำลังรับสิทธิ์…", "รับ Pro ฟรี เก็บได้ 500 เกม", "เข้าสู่ระบบเพื่อรับ Pro ฟรี"]} />
            </button>
          </div>
          <button
            type="button"
            aria-label={t("ซ่อนข้อเสนอ Pro ฟรี")}
            onClick={() => {
              setPromoNudgeDismissed(true);
              try { browserStorage.setItem(FREE_PRO_DRAFT_NUDGE_KEY, "1"); } catch { /* Session dismissal still applies. */ }
            }}
            className="inline-flex size-8 shrink-0 items-center justify-center text-muted hover:bg-panel-2 hover:text-ink"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </aside>
      )}
      {promoClaimNotice}
    </div>
  ) : null;

  useEffect(() => {
    const justCompleted = !prevDraftCompleteRef.current && isDraftComplete;
    prevDraftCompleteRef.current = isDraftComplete;
    const boardSize = bluePicks.length + redPicks.length + blueBans.length + redBans.length;
    if (justCompleted && userLockedSizeRef.current === boardSize) trackTelemetryEvent("draft_completed_18");
    if (justCompleted) userLockedSizeRef.current = -1;
  }, [isDraftComplete, bluePicks.length, redPicks.length, blueBans.length, redBans.length]);

  const canAutoPromptResult = isDraftComplete && isActiveTab && !isResultSaved && !conflictMessage &&
    !fromTeamHistory && !isCurrentGameLocked && !isPersonalHistoryBlocked && !activeSlotEditor &&
    !isFinishGameModalOpen && !isHistoryModalOpen && !isNewSeriesModalOpen && !isShareModalOpen &&
    !isPoolsModalOpen && !timerSettingsOpen && !historyUpgradeOpen && !confirmState && globalBanModalCat === null;
  useEffect(() => {
    const promptedGame = finishPromptGameRef.current;
    finishPromptGameRef.current = null;
    if (!canAutoPromptResult || promptedGame !== currentGameKey) return;

    const timeout = window.setTimeout(() => setIsFinishGameModalOpen(true), FINISH_GAME_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [canAutoPromptResult, currentGameKey]);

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

  // Keyboard shortcuts: "/" focus search, Enter lock top suggestion, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y redo
  useEffect(() => {
    if (
      !isActiveTab ||
      disableShortcuts ||
      globalBanModalCat !== null ||
      isHistoryModalOpen ||
      isNewSeriesModalOpen ||
      isFinishGameModalOpen ||
      isShareModalOpen ||
      historyUpgradeOpen ||
      isPoolsModalOpen ||
      activeSlotEditor?.view === "lane" ||
      (activeSlotEditor?.view === "hero" && isMobileViewport) ||
      confirmState !== null
    ) {
      return;
    }
    function onKey(e: KeyboardEvent) {
      if (typeof document !== "undefined" && document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        return;
      }
      if (e.key === "Escape" && editingSlot) {
        e.preventDefault();
        closeSlotEditor();
        return;
      }
      if (e.key === "Tab" && editingSlot) {
        const container = heroGridSpotlightRef.current;
        if (!container) return;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.getClientRects().length > 0);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const activeEl = document.activeElement as HTMLElement | null;
        if (!activeEl || !container.contains(activeEl)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && activeEl === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && activeEl === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      const typing =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement;
      if (typing) return;

      if (!isCurrentGameLocked && !editingSlot && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          handleUndoWithTimer();
        }
      } else if (!isCurrentGameLocked && !editingSlot && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (
        !isCurrentGameLocked &&
        e.key === "Enter" &&
        !editingSlot &&
        !(e.target instanceof HTMLButtonElement) &&
        !(e.target instanceof HTMLAnchorElement) &&
        !(e.target instanceof HTMLElement && e.target.getAttribute("role") === "button")
      ) {
        if (globalBanConflict && currentStep) {
          emphasizeGlobalBanConflict();
          return;
        }
        const top = assistantEnabled ? recommendations[0] : undefined;
        if (top && currentStep && !isLoading && !unavailableHeroes.has(top.hero_name)) {
          handleLockHeroWithTimer(top.hero_name);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    isActiveTab,
    disableShortcuts,
    isCurrentGameLocked,
    assistantEnabled,
    globalBanModalCat,
    isHistoryModalOpen,
    isNewSeriesModalOpen,
    isFinishGameModalOpen,
    isShareModalOpen,
    historyUpgradeOpen,
    isPoolsModalOpen,
    slotEditor,
    activeSlotEditor,
    editingSlot,
    isMobileViewport,
    closeSlotEditor,
    confirmState,
    handleUndoWithTimer,
    redo,
    handleLockHeroWithTimer,
    recommendations,
    currentStep,
    isLoading,
    unavailableHeroes,
    globalBanConflict,
    emphasizeGlobalBanConflict,
  ]);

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
    [isCurrentGameLocked, editingSlot, closeSlotEditor, openHeroReplace],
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
      pickLanes,
      blueWinRate: shareEstimate,
      winnerSide: shareWinnerSide,
      inProgress: !isDraftComplete,
      isTeamHistory: fromTeamHistory,
      gameLabel: t("เกม {0}", globalBans.gameNumber),
      contextLabel: resolveSeriesName(globalBans),
      heroMap,
      language,
    }),
    [bName, blueBans, bluePicks, fromTeamHistory, globalBans, heroMap, isDraftComplete, language, pickLanes, rName, redBans, redPicks, shareEstimate, shareWinnerSide, t],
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
        onUndo={handleUndoWithTimer}
        onRedo={() => {
          if (!isCurrentGameLocked) redo();
        }}
        onReset={promptReset}
        canReset={!isCurrentGameLocked && (hasAnyAction || canUndo || canRedo)}
        canUndo={canUndo && !isCurrentGameLocked}
        canRedo={canRedo && !isCurrentGameLocked}
      />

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
        setLateHeroMap={setLateHeroMap}
      />

      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          cancelLabel={confirmState.cancelLabel}
          discardAction={confirmState.discardAction}
          tone={confirmState.tone}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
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

      <DraftBoardMobileNav
        mobileView={mobileView}
        setMobileView={setMobileView}
        setIsGamePlanOpen={setIsGamePlanOpen}
        assistantEnabled={assistantEnabled}
        topRecommendation={recommendations[0]?.hero_name}
        heroesCount={heroes.length}
        usedBoardCount={bUsed.length + rUsed.length}
      />
    </div>
  );
}
