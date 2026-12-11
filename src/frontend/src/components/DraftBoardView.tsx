import { browserStorage } from "../utils/storage";
import { type Message, translateMessage, useLanguage } from "../i18n/language";
import { handleSpaLinkClick } from "../utils/navigation";
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Gift,
  History,
  LayoutGrid,
  Lock,
  Pencil,
  Plus,
  PlusCircle,
  Share2,
  Sparkles,
  Trophy,
  Users,
  X,
} from "lucide-react";
import { claimFreeProPromo, getFreeProPromoError } from "../api/billing";
import { captureAnalyticsEvent } from "../utils/analytics";
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import type { LaneKey, RecordedDraftGame, TeamId, TournamentRef } from "../types/draft";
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
  listTournaments,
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
import { AiPanel } from "./AiPanel";
import { Alert } from "./Alert";
import { ConfirmDialog } from "./ConfirmDialog";
import type { GlobalBanCategoryKey } from "./GlobalBanModal";
import { HeroGrid } from "./HeroGrid";
import { HeroPortrait } from "./HeroPortrait";
import { Modal } from "./Modal";
import { ScoreBar } from "./ScoreBar";
import { StableButtonLabel } from "./StableButtonLabel";
import { TeamColumn } from "./TeamColumn";

const DraftHistoryModal = lazy(() =>
  import("./DraftHistoryModal").then((m) => ({ default: m.DraftHistoryModal })),
);
const DraftGamePlanPanel = lazy(() =>
  import("./DraftGamePlanPanel").then((m) => ({ default: m.DraftGamePlanPanel })),
);
const DraftShareModal = lazy(() =>
  import("./DraftShareModal").then((m) => ({ default: m.DraftShareModal })),
);
const FinishGameModal = lazy(() =>
  import("./FinishGameModal").then((m) => ({ default: m.FinishGameModal })),
);
const GlobalBanModal = lazy(() =>
  import("./GlobalBanModal").then((m) => ({ default: m.GlobalBanModal })),
);
const HeroPoolsModal = lazy(() =>
  import("./HeroPoolsModal").then((m) => ({ default: m.HeroPoolsModal })),
);
const NewSeriesModal = lazy(() =>
  import("./NewSeriesModal").then((m) => ({ default: m.NewSeriesModal })),
);
const PickLaneModal = lazy(() =>
  import("./PickLaneModal").then((m) => ({ default: m.PickLaneModal })),
);
const HeroPickerModal = lazy(() =>
  import("./lab/HeroPickerModal").then((m) => ({ default: m.HeroPickerModal })),
);

const EMPTY_RECOMMENDED_RANKS = new Map<string, number>();
const EMPTY_MISSING_LANES: string[] = [];
const RESULT_MESSAGES = { save: "บันทึกผล", saved: "บันทึกแล้ว", update: "อัปเดตผล", locked: "ล็อกอยู่" };
const FINISH_GAME_DELAY_MS = 1800;
const MOBILE_MEDIA_QUERY = "(max-width: 767px)";

function InlineTeamName({ name, side, locked, onRename }: {
  name: string;
  side: "blue" | "red";
  locked: boolean;
  onRename: (name: string) => void;
}) {
  const { t } = useLanguage();
  const [draftName, setDraftName] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef(false);
  const editing = draftName !== null && !locked;
  const sideLabel = side === "blue" ? t("ฝั่งน้ำเงิน") : t("ฝั่งแดง");

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [editing]);

  return editing ? (
    <input
      ref={inputRef}
      type="text"
      aria-label={t("ชื่อทีม {0}", sideLabel)}
      value={draftName}
      onChange={(event) => setDraftName(event.target.value)}
      onBlur={(event) => {
        if (!cancelRef.current) onRename(event.target.value);
        setDraftName(null);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        event.stopPropagation();
        cancelRef.current = event.key === "Escape";
        event.currentTarget.blur();
        window.requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
      }}
      maxLength={32}
      className={`h-7 w-full min-w-0 border border-current bg-bg px-1 font-display text-base font-bold focus-visible:outline-1 focus-visible:outline-current sm:text-sm ${side === "red" ? "text-right" : ""}`}
    />
  ) : (
    <button
      ref={buttonRef}
      type="button"
      disabled={locked}
      aria-label={t("แก้ชื่อทีม {0}: {1}", sideLabel, name)}
      title={locked ? name : t("แตะเพื่อแก้ชื่อทีม")}
      onClick={() => { cancelRef.current = false; setDraftName(name); }}
      className={`group flex min-h-6 min-w-6 max-w-full items-center gap-1 font-display text-xs font-bold focus-visible:outline-2 focus-visible:outline-current sm:text-sm ${side === "red" ? "flex-row-reverse" : ""}`}
    >
      <span className="min-w-0 truncate">{name}</span>
      {!locked && <Pencil className="size-3 shrink-0 opacity-50 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />}
    </button>
  );
}

const DEFAULT_TEAM_NAMES = new Set(["TEAM A", "TEAM B"]);

function TeamPoolButton({ name, side, hasPool, onOpen }: {
  name: string;
  side: "blue" | "red";
  hasPool: boolean;
  onOpen: () => void;
}) {
  const { t } = useLanguage();
  const label = hasPool ? t("เปิด Hero Pool ของ {0}", name) : t("ตั้ง Hero Pool ให้ {0}", name);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      title={label}
      className={`inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-0.5 border px-1 font-mono text-[10px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-gold sm:px-1.5 ${side === "red" ? "flex-row-reverse" : ""} ${hasPool
        ? "border-gold/60 bg-gold/10 text-gold hover:bg-gold/20"
        : "border-line-strong bg-panel-2 text-muted hover:border-gold/60 hover:text-gold"}`}
    >
      <span className="relative shrink-0">
        <Users className="size-3.5" aria-hidden="true" />
        {/* Shape cue for the icon-only mobile button: check = pool ready, plus = create one. */}
        <span aria-hidden="true" className="absolute -right-1 -bottom-1 grid size-2.5 place-items-center bg-panel-2 sm:hidden">
          {hasPool ? <Check className="size-2.5" strokeWidth={3} /> : <Plus className="size-2.5" strokeWidth={3} />}
        </span>
      </span>
      <span className="hidden sm:inline">{hasPool ? t("Pool ✓") : t("+ Pool")}</span>
    </button>
  );
}

function subscribeMobileViewport(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia(MOBILE_MEDIA_QUERY);
  mq.addEventListener("change", onStoreChange);
  return () => mq.removeEventListener("change", onStoreChange);
}

function getIsMobileViewport() {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

export type MobileDraftView = "draft" | "ai" | "teams";

const MOBILE_TAB_CLASS =
  "flex min-h-10 min-w-0 items-center justify-center gap-1 px-1.5 py-2 font-display text-[11px] font-bold tracking-wide transition-colors sm:flex-col sm:gap-0.5 sm:text-xs";

const FREE_PRO_DRAFT_NUDGE_KEY = "minidraft_free_pro_draft_nudge_v1";

type PromoClaimState =
  | { status: "claiming" }
  | { status: "claimed"; expiresAt: number }
  | ({ status: "error" } & ReturnType<typeof getFreeProPromoError>);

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
    setPickLane,
    globalBans,
    setGlobalBans,
    selectGameNumber,
    seriesGames,
    saveCurrentDraftSnapshot,
    reportHistoryLimitBlocked,
    currentDraftSnapshot,
    personalHistoryLimit,
    startNewSeries,
    switchSeries,
    loadRecordedGame,
    fromTeamHistory,
    currentSavedGameId,
    isCurrentGameLocked,
    deleteRecordedGame,
    deleteSeriesGroup,
    clearAllHistory,
    swapTeamSides,
    swapTeamAndBoardSides,
    recordGameToSeries,
    globalBanConflicts,
    setRecordedGameWinner,
    toggleRecordedGameLock,
    importSeriesGames,
    unavailableHeroes,
    league,
    setLeague,
    recommendations,
    blueNextPicks,
    redNextPicks,
    blueNextBans,
    redNextBans,
    banUnlockedHeroes,
    missingAllyLanes,
    blueWinRate,
    winHistory,
    isLoading,
    isHeroesLoading,
    error,
    syncError,
    retryPredict,
    setPausePredict,
    setPoolContext,
    heroesFallback,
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
  const [newSeriesContext, setNewSeriesContext] = useState<{
    tournament: TournamentRef | null;
    options?: TournamentRef[];
    discardCurrentDraft?: boolean;
  } | null>(null);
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
  const historyUpgradeTitleId = useId();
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
  const [slotEditor, setSlotEditor] = useState<{ slot: DraftSlot; view: "hero" | "lane" } | null>(null);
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
  const [lateHeroMap, setLateHeroMap] = useState<
    Record<string, { gameKey: string; reason: "late" | "autolock" }>
  >({});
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
      {/* Sub-header mode & series bar */}
      <div className="shrink-0 border-b border-line bg-panel/60 px-2 py-1.5 sm:px-3 xl:px-4">
        <div className="mx-auto flex max-w-[1920px] flex-wrap items-center justify-between gap-1.5 sm:flex-nowrap xl:gap-2">
          {/* Series name */}
          <div className="hidden min-w-0 flex-1 items-center gap-2 sm:flex">
            {globalBans.tournament && (
              <span title={globalBans.tournament.name} className="max-w-40 truncate border border-gold/35 bg-gold/10 px-1.5 py-0.5 text-[10px] font-semibold text-gold">
                {globalBans.tournament.name}
              </span>
            )}
            <span
              className="max-w-[200px] truncate font-display text-xs font-bold tracking-wider text-muted"
              title={resolveSeriesName(globalBans)}
            >
              {resolveSeriesName(globalBans)}
            </span>
          </div>

          {/* Right: Series/Global Ban Controls */}
          <div
            aria-label={t("ตัวควบคุมแมตช์และโหมดดราฟต์")}
            className="flex w-full shrink-0 items-center justify-between gap-1 whitespace-nowrap sm:w-auto sm:justify-end xl:gap-1.5"
          >
            <button
              type="button"
              onClick={() => openNewSeries(globalBans.tournament ?? null)}
              aria-label={t("เริ่มแมตช์ใหม่")}
              title={t("เริ่มแมตช์ใหม่ (แยกประวัติออกจากแมตช์เดิม)")}
              className="flex h-8 shrink-0 items-center gap-1 border border-line-strong bg-panel-2 px-1.5 font-display text-xs font-semibold tracking-wide whitespace-nowrap text-ink transition-colors hover:border-gold/60 hover:text-gold sm:h-7 sm:gap-1.5 sm:px-2"
            >
              <PlusCircle className="h-3.5 w-3.5 shrink-0 text-gold" />
              <StableButtonLabel message="แมตช์ใหม่" />
            </button>

            {/* Direct 1-Tap Swap (or 2-Mode Menu when 10 picks complete), History & Record Result Actions */}
            <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
              <div ref={swapMenuRef} className="relative">
                <button
                  type="button"
                  disabled={isCurrentGameLocked}
                  onClick={handleSwapSides}
                  aria-label={t("สลับฝั่งทีม")}
                  aria-haspopup={canSwapBoardAndTeams ? "menu" : undefined}
                  aria-expanded={canSwapBoardAndTeams ? isSwapMenuOpen : undefined}
                  title={
                    isCurrentGameLocked
                      ? t("เกมนี้ถูกล็อกไว้ — ปลดล็อกก่อนสลับฝั่ง")
                      : canSwapBoardAndTeams
                        ? t("สลับฝั่ง ({0} ⇄ {1}) — เลือกสลับเฉพาะทีมหรือสลับพร้อมฮีโร่บนกระดาน", bName, rName)
                        : t("สลับฝั่งทีม ({0} ⇄ {1}) — ฮีโร่ที่แต่ละทีมเคยใช้จะย้ายฝั่งตามทีมไปอัตโนมัติ", bName, rName)
                  }
                  className={`flex h-8 shrink-0 items-center gap-1 border px-1.5 font-display text-xs font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-35 sm:h-7 sm:gap-1.5 sm:px-2 ${
                    isSwapMenuOpen
                      ? "border-gold/70 bg-gold/10 text-gold"
                      : "border-line-strong bg-panel-2 text-ink hover:border-gold/60 hover:text-gold"
                  }`}
                >
                  <ArrowLeftRight
                    className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-300 ${
                      swapCount % 2 === 1 ? "rotate-180" : "rotate-0"
                    }`}
                  />
                  <span className="hidden md:inline"><StableButtonLabel message="สลับฝั่ง" /></span>
                  <ChevronDown
                    aria-hidden="true"
                    className={`h-3 w-3 shrink-0 text-gold transition-transform ${
                      !canSwapBoardAndTeams
                        ? "hidden sm:inline invisible"
                        : isSwapMenuOpen
                          ? "rotate-180"
                          : ""
                    }`}
                  />
                </button>
                {isSwapMenuOpen && (
                  <div
                    role="menu"
                    aria-label={t("ตัวเลือกสลับฝั่ง")}
                    className="absolute left-1/2 top-full z-40 mt-1 w-64 max-w-[calc(100vw-1.5rem)] -translate-x-1/2 whitespace-normal border border-line-strong bg-panel p-1 shadow-2xl sm:left-auto sm:right-0 sm:translate-x-0"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleSwapTeamOnly}
                      className="flex min-h-10 w-full flex-col items-start gap-0.5 px-2.5 py-2 text-left transition-colors hover:bg-panel-2"
                    >
                      <span className="max-w-full font-display text-xs font-bold break-words text-ink">{t("สลับเฉพาะฝั่งทีม")}</span>
                      <span className="max-w-full text-[11px] leading-snug break-words text-muted">
                        {t("สลับชื่อทีม, Global Ban และ Hero Pool (ฮีโร่บนกระดานอยู่เดิม)")}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleSwapTeamAndBoard}
                      className="mt-0.5 flex min-h-10 w-full flex-col items-start gap-0.5 border-t border-line px-2.5 py-2 text-left transition-colors hover:bg-gold/10"
                    >
                      <span className="max-w-full font-display text-xs font-bold break-words text-gold">{t("สลับทั้งทีมและฮีโร่บนกระดาน")}</span>
                      <span className="max-w-full text-[11px] leading-snug break-words text-muted">
                        {t("สลับชื่อทีม, Global Ban และย้าย Pick/Ban ทั้งหมดข้ามฝั่ง")}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setIsHistoryModalOpen(true)}
                aria-label={t("ประวัติแมตช์")}
                title={t("ดูประวัติการดราฟต์แยกตามแมตช์ (บันทึกสูงสุด {0} เกมล่าสุด)", personalHistoryLimit ?? MAX_SERIES_GAMES)}
                className="flex h-8 shrink-0 items-center gap-0.5 border border-line-strong bg-panel-2 px-1.5 font-display text-xs font-semibold whitespace-nowrap text-ink transition-colors hover:border-gold/60 hover:text-gold sm:h-7 sm:gap-1.5 sm:px-2"
              >
                <History className="h-3.5 w-3.5 shrink-0 text-muted" />
                <span className="hidden md:inline"><StableButtonLabel message="ประวัติ" /></span>
                <span
                  className={`min-w-0 text-center font-mono text-[10px] font-bold leading-none tabular-nums sm:min-w-[calc(7ch+0.75rem+2px)] sm:border sm:px-1.5 sm:py-0.5 ${
                    seriesGames.length > 0 ? "text-ink sm:border-ink/40 sm:bg-bg" : "text-muted sm:border-line-strong sm:bg-bg"
                  }`}
                >
                  {seriesGames.length}
                  <span className="hidden sm:inline">/{personalHistoryLimit ?? MAX_SERIES_GAMES}</span>
                </span>
              </button>

              <button
                type="button"
                disabled={bluePicks.length + redPicks.length + blueBans.length + redBans.length === 0}
                onClick={() => setIsShareModalOpen(true)}
                aria-label={t("แชร์รูปการ์ดดราฟต์")}
                title={t("แชร์รูปการ์ดดราฟต์")}
                className="flex h-8 shrink-0 items-center gap-1 border border-line-strong bg-panel-2 px-1.5 font-display text-xs font-semibold whitespace-nowrap text-ink transition-colors hover:border-gold/60 hover:text-gold disabled:pointer-events-none disabled:opacity-35 sm:h-7 sm:gap-1.5 sm:px-2"
              >
                <Share2 className="h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />
                <span className="hidden lg:inline"><StableButtonLabel message="แชร์รูป" /></span>
              </button>

              {isCurrentGameLocked && currentSavedGameId ? (
                <button
                  type="button"
                  onClick={() => toggleRecordedGameLock(currentSavedGameId)}
                  aria-label={t("ปลดล็อกเกมนี้")}
                  title={t("เกมนี้ล็อกอยู่ — คลิกเพื่อปลดล็อก")}
                  className="flex h-8 shrink-0 items-center gap-1 border border-gold/60 bg-gold/15 px-1.5 font-display text-xs font-bold whitespace-nowrap text-gold transition-colors hover:bg-gold hover:text-bg sm:h-7 sm:gap-1.5 sm:px-2"
                >
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="sm:hidden">{t("ล็อก")}</span>
                  <StableButtonLabel
                    message={RESULT_MESSAGES.locked}
                    alternatives={Object.values(RESULT_MESSAGES)}
                    className="hidden text-center sm:grid"
                  />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!globalBanConflict && (!isDraftComplete || isResultSaved)}
                  aria-disabled={globalBanConflict ? true : undefined}
                  aria-describedby={globalBanConflict ? conflictMessageId : undefined}
                  onClick={() => {
                    if (globalBanConflict) {
                      emphasizeGlobalBanConflict();
                    } else {
                      openFinishOrUpgradeModal();
                    }
                  }}
                  aria-label={language === "en" ? t(resultMessage) : t("บันทึกผลเกม")}
                  title={conflictMessage ?? (
                    isResultSaved
                      ? t("บันทึกผลแล้ว (เปลี่ยนผู้ชนะได้ที่หน้าประวัติ)")
                      : isDraftComplete
                        ? t("เลือกผู้ชนะเกมนี้")
                        : t("เลือกให้ครบ 10 ตัวก่อนจบเกม ({0}/10)", bluePicks.length + redPicks.length)
                  )}
                  className={`flex h-8 shrink-0 items-center gap-1 border px-1.5 font-display text-xs font-bold whitespace-nowrap transition-colors disabled:pointer-events-none aria-disabled:cursor-not-allowed aria-disabled:opacity-35 sm:h-7 sm:gap-1.5 sm:px-2 ${
                    isResultSaved
                      ? "border-good/50 bg-good/15 text-good disabled:opacity-75"
                      : isDraftComplete
                        ? "border-gold bg-gold text-bg hover:bg-gold/90 disabled:opacity-35"
                        : "border-good/60 bg-good/15 text-good hover:bg-good hover:text-bg disabled:opacity-35"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="sm:hidden">{isResultSaved ? t("บันทึกแล้ว") : t("บันทึก")}</span>
                  <StableButtonLabel
                    message={resultMessage}
                    alternatives={Object.values(RESULT_MESSAGES)}
                    className="hidden text-center sm:grid"
                  />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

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

      <Suspense fallback={null}>
      {globalBanModalCat !== null && (
        <GlobalBanModal
          heroes={heroes}
          heroMap={heroMap}
          globalBans={globalBans}
          seriesGames={fromTeamHistory ? undefined : seriesGames}
          fromTeamHistory={fromTeamHistory}
          activeBoardHeroes={activeBoardHeroes}
          initialCategory={globalBanModalCat}
          onChange={setGlobalBans}
          onSelectGameNumber={(...args) => {
            setIsFinishGameModalOpen(false);
            selectGameNumber(...args);
          }}
          onClose={() => setGlobalBanModalCat(null)}
        />
      )}

      {isHistoryModalOpen && (
        <DraftHistoryModal
          games={seriesGames}
          promoContent={historyPromo}
          heroMap={heroMap}
          hasCurrentDraftActions={hasAnyAction && !isCurrentGameSavedUnchanged && !conflictMessage}
          onSaveCurrentSnapshot={() => {
            const saved = saveCurrentDraftSnapshot();
            if (saved && globalBans.gameNumber >= 7) {
              if (game7PromptTimerRef.current !== null) {
                window.clearTimeout(game7PromptTimerRef.current);
              }
              game7PromptTimerRef.current = window.setTimeout(() => {
                game7PromptTimerRef.current = null;
                promptNewMatchAfterGame7();
              }, 900);
            }
            return saved;
          }}
          onHistoryFullUpgrade={
            isPaidUser
              ? undefined
              : () => {
                  setIsHistoryModalOpen(false);
                  setHistoryUpgradeOpen(true);
                }
          }
          teamHistoryUsername={teamHistoryUsername}
          currentDraftSnapshot={currentDraftSnapshot}
          personalHistoryLimit={personalHistoryLimit}
          onOpenNewSeries={openNewSeries}
          onAssignTournament={draft.assignSeriesTournament}
          onRenameTournament={draft.renameHistoryTournament}
          onEditSeries={draft.editHistorySeries}
          onSwitchSeries={(...args) => {
            setIsFinishGameModalOpen(false);
            switchSeries(...args);
          }}
          onLoadGame={(game, source) => {
            setIsFinishGameModalOpen(false);
            loadRecordedGame(game, { fromTeamHistory: source === "team" });
          }}
          onSetGameWinner={setRecordedGameWinner}
          onToggleGameLock={toggleRecordedGameLock}
          onImportGames={importSeriesGames}
          onDeleteGame={(...args) => {
            setIsFinishGameModalOpen(false);
            deleteRecordedGame(...args);
          }}
          onDeleteGroup={(...args) => {
            setIsFinishGameModalOpen(false);
            deleteSeriesGroup(...args);
          }}
          onClearAllSeries={async () => {
            const cleared = await clearAllHistory();
            if (cleared) setIsFinishGameModalOpen(false);
            return cleared;
          }}
          onClose={() => setIsHistoryModalOpen(false)}
        />
      )}

      {newSeriesContext && (
        <NewSeriesModal
          currentSeriesName={resolveSeriesName(globalBans)}
          existingSeriesNames={existingSeriesNames}
          savedPoolTeamNames={savedPoolTeamNames}
          defaultTeamA={globalBans.teamAName}
          defaultTeamB={globalBans.teamBName}
          tournaments={newSeriesContext.options ?? listTournaments(seriesGames)}
          initialTournament={newSeriesContext.tournament}
          hasCurrentActions={hasAnyAction && !isCurrentGameSavedUnchanged && !fromTeamHistory && !newSeriesContext.discardCurrentDraft}
          onConfirm={(teamA, teamB, seriesName, tournament) => {
            if (game7PromptTimerRef.current !== null) {
              window.clearTimeout(game7PromptTimerRef.current);
              game7PromptTimerRef.current = null;
            }
            setIsFinishGameModalOpen(false);
            startNewSeries(teamA, teamB, seriesName, tournament, {
              discardCurrentDraft: newSeriesContext.discardCurrentDraft,
            });
          }}
          onClose={() => setNewSeriesContext(null)}
        />
      )}

      {isPoolsModalOpen && teamHistoryUsername && (
        <HeroPoolsModal
          heroes={heroes}
          heroMap={heroMap}
          initialTeamName={boardPoolTeam ?? bName}
          createIfMissing={boardPoolTeam !== null}
          onChanged={(overview) => setHeroPoolOverview(overview)}
          onClose={() => {
            setBoardPoolTeam(null);
            onCloseDraftTool?.();
          }}
        />
      )}

      {isMobileViewport && activeSlotEditor?.view === "hero" && editingHero && (
        <HeroPickerModal
          heroes={heroes}
          currentHero={editingHero}
          heroMap={heroMap}
          title={t(
            activeSlotEditor.slot.action === "pick" ? "แก้ Pick {0} ({1})" : "แก้ Ban {0} ({1})",
            activeSlotEditor.slot.index + 1,
            displayName(editingHero),
          )}
          mobileSheet
          unavailableHeroes={getUnavailableHeroesForSlot(activeSlotEditor.slot)}
          onSelect={(hero) => {
            if (!replaceHero(activeSlotEditor.slot, hero)) return false;
            trackTelemetryEvent("feat_replace_hero");
            setLateHeroMap((prev) => {
              if (!prev[editingHero]) return prev;
              const next = { ...prev };
              delete next[editingHero];
              return next;
            });
            return true;
          }}
          onClose={closeSlotEditor}
        />
      )}

      {activeSlotEditor?.view === "lane" && editingHero && (
        <PickLaneModal
          heroName={editingHero}
          side={activeSlotEditor.slot.side}
          teamName={activeSlotEditor.slot.side === "blue" ? bName : rName}
          hero={heroMap.get(editingHero)}
          currentLane={pickLanes[editingHero]}
          lockedByLane={Object.fromEntries(
            (activeSlotEditor.slot.side === "blue" ? bluePicks : redPicks)
              .filter((h) => h !== editingHero && pickLanes[h])
              .map((h) => [pickLanes[h] as LaneKey, h]),
          )}
          onSelectLane={(lane) => {
            trackTelemetryEvent("feat_pick_lane");
            setPickLane(editingHero, lane);
          }}
          onReplaceHero={() => openHeroReplace(activeSlotEditor.slot)}
          onClose={closeSlotEditor}
        />
      )}

      {isFinishGameModalOpen && isDraftComplete && !conflictMessage && (
        <FinishGameModal
          gameNumber={globalBans.gameNumber}
          seriesName={resolveSeriesName(globalBans)}
          blueTeamName={bName}
          redTeamName={rName}
          blueSideTeam={globalBans.blueSideTeam}
          blueWins={blueWins}
          redWins={redWins}
          onSave={(winner, destination) => {
            const saved = recordGameToSeries({ winner, advance: destination === "next" });
            if (saved) {
              timer.setEnabled(false);
              setIsFinishGameModalOpen(false);
              if (destination === "newMatch") setNewSeriesContext({ tournament: globalBans.tournament ?? null });
            }
            return saved;
          }}
          onClose={() => setIsFinishGameModalOpen(false)}
        />
      )}
      {isShareModalOpen && (
        <DraftShareModal
          data={shareCardData}
          onClose={() => setIsShareModalOpen(false)}
        />
      )}
      </Suspense>

      {historyUpgradeOpen && (
        <Modal
          labelledBy={historyUpgradeTitleId}
          className="max-w-lg overflow-hidden"
          onClose={() => setHistoryUpgradeOpen(false)}
        >
          {(requestClose) => (
            <>
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-gold" aria-hidden="true" />
                  <h2 id={historyUpgradeTitleId} className="font-display text-sm font-bold tracking-wider text-ink sm:text-base">
                    {t("ประวัติเกมเต็มแล้ว")}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => requestClose()}
                  aria-label={t("ปิด")}
                  className="inline-flex h-8 w-8 items-center justify-center text-dim hover:bg-panel-2 hover:text-ink"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="space-y-4 p-6 text-center">
                <Trophy className="mx-auto size-10 text-gold" aria-hidden="true" />
                <p className="font-display text-base font-bold text-ink">
                  {isFreePromoActive
                    ? t("รับสิทธิ์ Pro ฟรี")
                    : !isAuthenticated
                    ? t("บันทึกประวัติแบบ Guest ครบ {0} เกมแล้ว", effectiveHistoryLimit)
                    : t("ประวัติส่วนตัวแบบ Free ครบ {0} เกมแล้ว", effectiveHistoryLimit)}
                </p>
                <p className="mx-auto max-w-md text-xs text-muted">
                  {isFreePromoActive
                    ? isAuthenticated
                      ? t("เพิ่มประวัติจาก {0} เป็น 500 เกม ใช้สิทธิ์ได้ถึง {1}", effectiveHistoryLimit, freePromoShortDate)
                      : t("เข้าสู่ระบบเพื่อรับ Pro ฟรีและเก็บประวัติได้ 500 เกม ใช้สิทธิ์ได้ถึง {0}", freePromoShortDate)
                    : !isAuthenticated
                    ? t("เข้าสู่ระบบฟรีเพื่อปลดล็อก 7 เกม + ซิงก์ข้ามอุปกรณ์ หรืออัปเกรดเพื่อเก็บ 500 เกม")
                    : t("อัปเกรดเป็น Pro, Duo หรือ Business เพื่อเก็บ 500 เกม, Hero Pools 50 ชุด และ Scrim Analytics")}
                </p>
                {promoClaim?.status === "error" && promoClaimNotice}
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  {isFreePromoActive ? (
                    <>
                      <button
                        type="button"
                        disabled={isClaimingPromo}
                        onClick={() => {
                          if (isAuthenticated) void handleDraftPromo("history_limit", () => requestClose());
                          else requestClose(() => void handleDraftPromo("history_limit"));
                        }}
                        className="inline-flex min-h-10 items-center justify-center border border-gold bg-gold px-4 font-display text-xs font-bold text-bg hover:bg-gold/90 disabled:opacity-60"
                      >
                        <StableButtonLabel message={promoClaimButton} alternatives={["กำลังรับสิทธิ์…", "รับ Pro ฟรี เก็บได้ 500 เกม", "เข้าสู่ระบบเพื่อรับ Pro ฟรี"]} />
                      </button>
                      <a
                        href="/plans"
                        onClick={(event) => {
                          if (!isAuthenticated && onOpenAuthModal) {
                            event.preventDefault();
                            requestClose(() => onOpenAuthModal());
                            return;
                          }
                          handleSpaLinkClick(event, "/plans");
                          requestClose();
                        }}
                        className="inline-flex min-h-10 items-center justify-center border border-line-strong bg-panel-2 px-4 font-display text-xs font-semibold text-ink hover:border-gold/60 hover:text-gold"
                      >
                        <StableButtonLabel message="ดูแพ็ก" />
                      </a>
                    </>
                  ) : !isAuthenticated && onOpenAuthModal ? (
                    <button
                      type="button"
                      onClick={() => requestClose(() => onOpenAuthModal())}
                      className="inline-flex min-h-10 items-center justify-center border border-gold bg-gold px-5 font-display text-xs font-bold text-bg hover:bg-gold/90"
                    >
                      <StableButtonLabel message="เข้าสู่ระบบ" />
                    </button>
                  ) : (
                    <a
                      href="/plans"
                      onClick={(e) => {
                        handleSpaLinkClick(e, "/plans");
                        requestClose();
                      }}
                      className="inline-flex min-h-10 items-center justify-center border border-gold bg-gold px-5 font-display text-xs font-bold text-bg hover:bg-gold/90"
                    >
                      <StableButtonLabel message="ดูแพ็ก" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => requestClose(() => setIsHistoryModalOpen(true))}
                    className="inline-flex min-h-10 items-center justify-center border border-line-strong bg-panel-2 px-4 font-display text-xs font-semibold text-ink hover:border-gold/60 hover:text-gold"
                  >
                    <StableButtonLabel message="จัดการประวัติ" />
                  </button>
                </div>
              </div>
            </>
          )}
        </Modal>
      )}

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

      {editingSlot && (
        <div
          aria-hidden="true"
          data-replace-backdrop
          className="fixed inset-0 z-30 bg-black/65 backdrop-blur-[1px]"
        />
      )}

      <main className="mx-auto flex min-h-0 w-full max-w-[1920px] flex-1 flex-col gap-1 overflow-hidden px-2 py-1.5 sm:gap-1.5 sm:px-3 sm:py-2">
        {conflictMessage && globalBanConflict && (
          <div className="shrink-0">
            <Alert tone="warning" className="max-sm:px-2 max-sm:py-1">
              <div className="flex items-center justify-between gap-2 sm:flex-wrap">
                <span id={conflictMessageId} className="sr-only sm:not-sr-only">
                  <strong>{conflictCountLabel}</strong>{" · "}{conflictMessage}
                </span>
                <span aria-hidden="true" className="flex min-w-0 items-center gap-1 sm:hidden">
                  <span className="shrink-0">Global Ban ·</span>
                  <strong className="shrink-0">{conflictCountLabel}</strong>
                  <span className="truncate">
                    {"· "}{globalBanConflict.slot.action === "pick" ? "Pick" : "Ban"} {globalBanConflict.slot.index + 1}
                    {" ("}{displayName(globalBanConflict.hero)}{")"}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={t("แก้เทิร์นนี้")}
                  aria-haspopup={isMobileViewport ? "dialog" : undefined}
                  onClick={() => openHeroReplace(globalBanConflict.slot)}
                  className="min-h-7 min-w-12 shrink-0 border border-gold/50 bg-gold/10 px-2 font-bold text-gold hover:bg-gold/20 sm:min-h-6"
                >
                  <StableButtonLabel message="แก้" className="sm:hidden" />
                  <StableButtonLabel message="แก้เทิร์นนี้" className="hidden sm:inline-grid" />
                </button>
              </div>
            </Alert>
          </div>
        )}
        {error && !conflictMessage && (
          <div className="shrink-0">
            <Alert>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{translateMessage(t, error)}</span>
                <button
                  type="button"
                  onClick={retryPredict}
                  className="inline-flex min-h-7 items-center border border-red/50 bg-red/15 px-2.5 font-display text-[11px] font-bold text-ink transition-colors hover:bg-red hover:text-bg"
                >
                  <StableButtonLabel message="ลองใหม่" />
                </button>
              </div>
            </Alert>
          </div>
        )}
        {!isHistoryModalOpen && promoClaim?.status === "claimed" && (
          <div className="shrink-0 px-2 py-1 sm:px-3">{promoClaimNotice}</div>
        )}
        {syncError && (
          <div className="shrink-0">
            <Alert tone="warning">{translateMessage(t, syncError)}</Alert>
          </div>
        )}
        {heroesFallback && (
          <div className="shrink-0">
            <Alert tone="warning">
              {t("โหลดข้อมูลฮีโร่จากเซิร์ฟเวอร์ไม่ได้ — ใช้รายชื่อสำรอง บทบาทและเลนอาจไม่ถูกต้อง")}
            </Alert>
          </div>
        )}

        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 border border-line bg-panel px-2 py-0.5 md:grid-cols-[minmax(0,1fr)_auto_auto_minmax(0,1fr)] md:gap-x-3 md:px-3">
          <div className="flex min-w-0 items-center gap-1.5 text-blue">
            {showBoardPoolButtons && (
              <TeamPoolButton name={bName} side="blue" hasPool={bluePoolHeroes.size > 0} onOpen={() => openBoardPool(bName)} />
            )}
            <InlineTeamName key={blueTeamId} name={bName} side="blue" locked={isCurrentGameLocked}
              onRename={(name) => renameTeamOnBoard(blueTeamId, name)} />
            <span className="min-w-5 shrink-0 border border-blue/40 bg-blue/10 px-1 text-center font-mono text-xs font-bold tabular-nums">{blueWins}</span>
          </div>
          <span className="inline-grid min-h-6 place-items-center border border-gold/65 bg-gold/15 px-2 font-display text-sm font-bold whitespace-nowrap text-gold tabular-nums">
            <span
              aria-hidden="true"
              className="invisible pointer-events-none select-none col-start-1 row-start-1"
            >
              {t("เกม {0}", 7)}
            </span>
            <span className="col-start-1 row-start-1">
              {t("เกม {0}", globalBans.gameNumber)}
            </span>
          </span>
          <div className="col-start-3 row-start-1 flex min-w-0 items-center justify-end gap-1.5 text-red md:col-start-4">
            <span className="min-w-5 shrink-0 border border-red/40 bg-red/10 px-1 text-center font-mono text-xs font-bold tabular-nums">{redWins}</span>
            <InlineTeamName key={redTeamId} name={rName} side="red" locked={isCurrentGameLocked}
              onRename={(name) => renameTeamOnBoard(redTeamId, name)} />
            {showBoardPoolButtons && (
              <TeamPoolButton name={rName} side="red" hasPool={redPoolHeroes.size > 0} onOpen={() => openBoardPool(rName)} />
            )}
          </div>
          <nav aria-label={t("ความคืบหน้าแมตช์")} className="relative isolate col-span-3 row-start-2 grid min-w-0 grid-cols-7 gap-1 md:col-span-1 md:col-start-3 md:row-start-1">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 col-start-1 col-end-2 row-start-1 row-end-2 border border-gold bg-gold/20 ring-1 ring-gold/50 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-reduce:transition-none"
              style={{ transform: `translateX(calc((100% + var(--spacing)) * ${globalBans.gameNumber - 1}))` }}
            />
            {gameUnlockStatuses.map((unlockStatus, index) => {
              const g = index + 1;
              const isCurrent = globalBans.gameNumber === g;
              const isLocked = !isCurrent && !unlockStatus.isUnlocked;
              const isUnsaved = isCurrent && isDraftComplete && !isResultSaved;
              const recorded = recordedGamesByNumber.get(g);
              const winner = recorded?.winner;
              const winnerIsBlue = winner === globalBans.blueSideTeam;

              let title: string;
              if (isLocked) {
                const missing = unlockStatus.missingGames.map((game) => `G${game}`).join(", ");
                title = t("Game {0} ถูกล็อก: ต้องจบ {1} หรือใส่ Global Ban ฝั่งละอย่างน้อย {2} ตัว (Team A: {3}/{4}, Team B: {5}/{6})", g, missing, unlockStatus.requiredCount, unlockStatus.aCount, unlockStatus.requiredCount, unlockStatus.bCount, unlockStatus.requiredCount);
              } else {
                title = g === 7
                  ? t("Game 7 Ultimate Battle — รีเซ็ต Global Ban ของทั้งสองทีม")
                  : t("Game {0} (ซิงค์ Global Ban จากเกมก่อนหน้าอัตโนมัติ)", g);
                if (isUnsaved) title += ` · ${t("ดราฟต์ครบแล้ว ยังไม่ได้บันทึก")}`;
                else if (recorded) title += ` · ${winner ? t("{0} ชนะ", winnerIsBlue ? bName : rName) : t("บันทึกแล้ว")}`;
              }

              let slotClass = "border-line-strong bg-panel text-muted hover:text-ink";
              if (isCurrent) slotClass = "border-transparent text-ink";
              else if (isLocked) slotClass = "cursor-not-allowed border-line bg-bg/60 text-dim";
              else if (recorded) slotClass = "border-line-strong bg-panel-2 text-ink";

              return (
                <button
                  key={g}
                  type="button"
                  onClick={() => {
                    if (isLocked) {
                      promptLockedGame(g, unlockStatus);
                      return;
                    }
                    setIsFinishGameModalOpen(false);
                    selectGameNumber(g);
                  }}
                  title={title}
                  aria-current={isCurrent ? "step" : undefined}
                  className={`relative inline-flex min-h-7 min-w-8 items-center justify-center border px-0.5 font-mono text-[11px] font-bold motion-safe:transition-colors focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-gold md:w-10 ${slotClass}`}
                >
                  <span className="relative z-20 inline-flex items-center gap-0.5">
                    G{g}
                    {isLocked && <Lock className="size-2.5 shrink-0" aria-hidden="true" />}
                    {!isCurrent && !isLocked && recorded && (
                      <CheckCircle2
                        className={`size-2.5 shrink-0 ${!winner ? "text-muted" : winnerIsBlue ? "text-blue" : "text-red"}`}
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  {isUnsaved && <span className="absolute -top-0.5 -right-0.5 z-20 size-2 rounded-full bg-amber-400 ring-1 ring-bg" aria-hidden="true" />}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Compact Top Matchup HUD — Pinned on Mobile (except in full teams view) & iPad (< lg) */}
        <div
          className={`shrink-0 grid-cols-2 gap-1.5 sm:gap-2 lg:hidden ${
            mobileView === "teams" ? "hidden md:grid" : "grid"
          }`}
        >
          <div
            key={`compact-blue-${swapCount}`}
            className={`min-w-0 transition-opacity ${
              editingSlot
                ? editingSlot.side === "blue"
                  ? "relative z-40 pointer-events-none"
                  : "opacity-45 pointer-events-none"
                : ""
            } ${!editingSlot && swapCount > 0 ? "animate-side-swap-flash" : ""}`}
          >
            <TeamColumn variant="compact" {...blueTeamColumnProps} />
          </div>
          <div
            key={`compact-red-${swapCount}`}
            className={`min-w-0 transition-opacity ${
              editingSlot
                ? editingSlot.side === "red"
                  ? "relative z-40 pointer-events-none"
                  : "opacity-45 pointer-events-none"
                : ""
            } ${!editingSlot && swapCount > 0 ? "animate-side-swap-flash" : ""}`}
          >
            <TeamColumn variant="compact" {...redTeamColumnProps} />
          </div>
        </div>

        {/* Mobile Full Teams & Global Ban View (< md when mobileView === "teams") */}
        {mobileView === "teams" && (
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-2 overflow-y-auto md:hidden">
            <div
              key={`mobile-blue-${swapCount}`}
              className={`flex min-h-0 min-w-0 flex-col ${swapCount > 0 ? "animate-side-swap-flash" : ""}`}
            >
              <TeamColumn variant="full" {...blueTeamColumnProps} />
            </div>
            <div
              key={`mobile-red-${swapCount}`}
              className={`flex min-h-0 min-w-0 flex-col ${swapCount > 0 ? "animate-side-swap-flash" : ""}`}
            >
              <TeamColumn variant="full" {...redTeamColumnProps} />
            </div>
          </div>
        )}

        {/* Main Single-Screen Workspace (Mobile Draft/AI, iPad Split-View, Laptop 3-Column) */}
        <div
          className={`min-h-0 flex-1 flex-col gap-2 md:grid md:grid-cols-12 md:gap-3 lg:grid-cols-[240px_minmax(0,1fr)_240px] lg:gap-3 xl:grid-cols-[300px_minmax(0,1fr)_300px] xl:gap-3.5 2xl:grid-cols-[340px_minmax(0,1fr)_340px] ${
            mobileView === "teams" ? "hidden md:grid" : "flex"
          }`}
        >
          {/* Laptop / Desktop Left Column: Blue Team Full Board */}
          <div
            key={`desktop-blue-${swapCount}`}
            className={`hidden min-h-0 flex-col transition-opacity lg:order-1 lg:flex ${
              editingSlot
                ? editingSlot.side === "blue"
                  ? "relative z-40 pointer-events-none"
                  : "opacity-45 pointer-events-none"
                : ""
            } ${!editingSlot && swapCount > 0 ? "animate-side-swap-flash" : ""}`}
          >
            <TeamColumn variant="full" {...blueTeamColumnProps} />
          </div>

          {/* Laptop / Desktop Right Column: Red Team Full Board */}
          <div
            key={`desktop-red-${swapCount}`}
            className={`hidden min-h-0 flex-col transition-opacity lg:order-3 lg:flex ${
              editingSlot
                ? editingSlot.side === "red"
                  ? "relative z-40 pointer-events-none"
                  : "opacity-45 pointer-events-none"
                : ""
            } ${!editingSlot && swapCount > 0 ? "animate-side-swap-flash" : ""}`}
          >
            <TeamColumn variant="full" {...redTeamColumnProps} />
          </div>

          {/* Center / Split-View Workspace: AI Suggestions + Hero Grid */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 md:col-span-12 md:grid md:grid-cols-12 md:gap-2.5 lg:order-2 lg:col-span-1 lg:flex lg:flex-col lg:gap-2">
            {/* Mobile live AI ribbon & draft completion summary */}
            {mobileView === "draft" && assistantEnabled && !showGamePlan && (
              <div
                aria-hidden={Boolean(editingSlot)}
                className={`shrink-0 transition-opacity md:hidden ${
                  editingSlot ? "pointer-events-none select-none opacity-30" : ""
                }`}
              >
                <AiPanel
                  variant="ribbon"
                  recommendations={recommendations}
                  banUnlockedHeroes={banUnlockedHeroes}
                  missingAllyLanes={missingAllyLanes}
                  currentStep={currentStep}
                  heroMap={heroMap}
                  isLoading={isLoading}
                  blueWinRate={blueWinRate}
                  winHistory={winHistory}
                  allowLock={!editingSlot && !isCurrentGameLocked}
                  onLockHero={handleSelectOrLockHero}
                  allyPoolName={activeAllyPool?.team_name}
                  allyPoolHeroes={activeAllyPoolHeroes}
                  allyPoolHeroLanes={effectivePoolHeroLanes}
                  enemyPoolName={activeEnemyPool?.team_name}
                  enemyPoolHeroes={activeEnemyPoolHeroes}
                  filterByAllyPool={poolMode === "high"}
                />
              </div>
            )}

            {/* Full AI Panel: Shown on Mobile 'ai' view, iPad left pane (5 cols), and Laptop top deck */}
            {assistantEnabled ? (
              <div
                aria-hidden={Boolean(editingSlot)}
                className={`min-h-0 flex-col transition-opacity md:col-span-5 md:flex lg:shrink-0 ${
                  mobileView === "ai" ? "flex flex-1" : "hidden"
                } ${editingSlot ? "pointer-events-none select-none opacity-30" : ""}`}
              >
                <AiPanel
                  variant="full"
                  recommendations={recommendations}
                  banUnlockedHeroes={banUnlockedHeroes}
                  missingAllyLanes={missingAllyLanes}
                  currentStep={currentStep}
                  heroMap={heroMap}
                  isLoading={isLoading}
                  blueWinRate={blueWinRate}
                  winHistory={winHistory}
                  allowLock={!editingSlot && !isCurrentGameLocked}
                  onLockHero={handleSelectOrLockHero}
                  allyPoolName={activeAllyPool?.team_name}
                  allyPoolHeroes={activeAllyPoolHeroes}
                  allyPoolHeroLanes={effectivePoolHeroLanes}
                  enemyPoolName={activeEnemyPool?.team_name}
                  enemyPoolHeroes={activeEnemyPoolHeroes}
                  filterByAllyPool={poolMode === "high"}
                />
              </div>
            ) : (
              mobileView === "ai" && (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 border border-line bg-panel px-4 py-8 text-center md:hidden">
                  <Sparkles className="size-7 text-dim" aria-hidden="true" />
                  <p className="font-display text-sm font-bold text-ink">{t("ปิดตัวช่วยอยู่")}</p>
                  <p className="max-w-xs text-xs text-muted">
                    {t("เปิดเพื่อดูฮีโร่แนะนำและโอกาสชนะ")}
                  </p>
                  {onToggleAssistant && (
                    <button
                      type="button"
                      onClick={onToggleAssistant}
                      className="inline-flex min-h-8 items-center gap-1.5 border border-gold bg-gold px-3 font-display text-xs font-bold text-bg"
                    >
                      <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                      <StableButtonLabel message="เปิดตัวช่วย" />
                    </button>
                  )}
                </div>
              )
            )}

            <div
              ref={heroGridSpotlightRef}
              className={`min-h-0 min-w-0 flex-1 flex-col md:flex ${assistantEnabled ? "md:col-span-7" : "md:col-span-12"} ${
                mobileView === "draft" ? "flex" : "hidden"
              } ${editingSlot ? "relative z-40" : ""}`}
            >
              {canShowGamePlan && (
                <div className="mb-1 flex min-w-0 shrink-0 flex-wrap items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={!showGamePlan}
                    onClick={() => setIsGamePlanOpen(false)}
                    className={`inline-flex min-h-8 min-w-0 items-center gap-1.5 border px-2 font-display text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                      showGamePlan ? "border-line-strong bg-panel text-muted hover:text-ink" : "border-gold bg-gold/10 text-gold"
                    }`}
                  >
                    <LayoutGrid className="size-3.5 shrink-0" aria-hidden="true" />
                    <StableButtonLabel message="ฮีโร่" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={showGamePlan}
                    onClick={() => setIsGamePlanOpen(true)}
                    className={`inline-flex min-h-8 min-w-0 items-center gap-1.5 border px-2 font-display text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                      showGamePlan ? "border-gold bg-gold/10 text-gold" : "border-line-strong bg-panel text-muted hover:text-ink"
                    }`}
                  >
                    <ClipboardList className="size-3.5 shrink-0" aria-hidden="true" />
                    <StableButtonLabel message="แผนการเล่น" />
                  </button>
                  {hasUnsavedCompleteDraft && (
                    <button
                      type="button"
                      onClick={openFinishOrUpgradeModal}
                      className="ml-auto inline-flex min-h-8 shrink-0 items-center gap-1 border border-gold bg-gold px-2 font-display text-xs font-bold whitespace-nowrap text-bg transition-colors hover:bg-gold/90 focus-visible:outline-2 focus-visible:outline-gold"
                    >
                      <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                      {t("บันทึกเกม {0}", globalBans.gameNumber)}
                    </button>
                  )}
                </div>
              )}
              {showGamePlan ? (
                <Suspense fallback={<p role="status" className="p-3 text-sm text-muted">{t("กำลังเตรียมแผนการเล่น…")}</p>}>
                  <DraftGamePlanPanel
                    bluePicks={bluePicks}
                    redPicks={redPicks}
                    blueBans={blueBans}
                    redBans={redBans}
                    pickLanes={pickLanes}
                    heroMap={heroMap}
                    blueName={bName}
                    redName={rName}
                  />
                </Suspense>
              ) : <HeroGrid
                ref={searchRef}
                heroes={heroes}
                unavailableHeroes={activeUnavailableHeroes}
                blueUsedHeroes={bUsed}
                redUsedHeroes={rUsed}
                universalBans={globalBans.universalBans}
                blueTeamName={bName}
                redTeamName={rName}
                recommendedRanks={editingSlot ? EMPTY_RECOMMENDED_RANKS : recommendedRanks}
                missingAllyLanes={editingSlot ? EMPTY_MISSING_LANES : assistantEnabled ? missingAllyLanes : EMPTY_MISSING_LANES}
                allyPoolHeroLanes={editingSlot ? undefined : effectivePoolHeroLanes}
                currentStep={editingSlotStep}
                allowLock={!isCurrentGameLocked}
                isLoading={assistantEnabled && isLoading}
                isHeroesLoading={isHeroesLoading}
                compactFiltersOnShortScreens
                replacingHero={editingSlot ? (editingHero ?? null) : null}
                laneResetKey={laneResetKey}
                replaceHeader={
                  editingSlot && editingHero ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gold/50 bg-gold/12 px-2.5 py-2 sm:px-3"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="flex shrink-0 items-center gap-1.5">
                          <div className="size-8 overflow-hidden border border-gold bg-bg sm:size-9">
                            <HeroPortrait name={editingHero} hero={heroMap.get(editingHero)} />
                          </div>
                          <ArrowRight className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
                          <div className="grid size-8 place-items-center border border-dashed border-gold bg-gold/15 font-mono text-sm font-bold text-gold animate-pulse sm:size-9">
                            ?
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`shrink-0 border px-1 py-0.2 font-mono text-[9px] font-bold tracking-wider ${
                                editingSlot.side === "blue"
                                  ? "border-blue/50 bg-blue/15 text-blue"
                                  : "border-red/50 bg-red/15 text-red"
                              }`}
                            >
                              {editingSlot.side === "blue" ? "BLUE" : "RED"}
                            </span>
                            <span className="truncate font-display text-xs font-bold text-gold sm:text-sm">
                              {t(
                                editingSlot.action === "pick" ? "แก้ Pick {0} ({1})" : "แก้ Ban {0} ({1})",
                                editingSlot.index + 1,
                                displayName(editingHero),
                              )}
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-ink/85">
                            {t("เลือกฮีโร่ใหม่จากตารางด้านล่าง หรือกด Esc เพื่อยกเลิก")}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {editingSlot.action === "pick" && (
                          <button
                            type="button"
                            onClick={() => setSlotEditor({ slot: editingSlot, view: "lane" })}
                            className="min-h-7 border border-line-strong bg-panel px-2.5 font-display text-[11px] font-bold text-ink transition-colors hover:border-gold/60 hover:text-gold"
                          >
                            <StableButtonLabel message="เปลี่ยนเลน" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={closeSlotEditor}
                          className="inline-flex min-h-7 items-center gap-1 border border-gold/60 bg-panel px-2.5 font-display text-[11px] font-bold text-gold transition-colors hover:bg-gold hover:text-bg"
                        >
                          <X className="size-3.5 shrink-0" aria-hidden="true" />
                          <StableButtonLabel message="ยกเลิก" />
                        </button>
                      </div>
                    </div>
                  ) : null
                }
                onLockHero={handleSelectOrLockHero}
              />}
            </div>
          </div>
        </div>
      </main>

      {/* Mobile App Bottom Navigation Bar (< md) */}
      <footer
        aria-label={t("มุมมองมือถือ")}
        className="grid shrink-0 grid-cols-3 border-t border-line bg-panel md:hidden"
      >
        <button
          type="button"
          onClick={() => {
            setMobileView("draft");
            setIsGamePlanOpen(false);
          }}
          className={`${MOBILE_TAB_CLASS} ${
            mobileView === "draft"
              ? "border-t-2 border-gold bg-gold/10 text-gold"
              : "border-t-2 border-transparent text-muted hover:text-ink"
          }`}
        >
          <LayoutGrid className="h-4 w-4 shrink-0 sm:h-4.5 sm:w-4.5" aria-hidden="true" />
          <span className="min-w-0 truncate text-center sm:w-full">
            <StableButtonLabel message="ฮีโร่" /> ({heroes.length})
          </span>
        </button>

        <button
          type="button"
          onClick={() => setMobileView("ai")}
          className={`${MOBILE_TAB_CLASS} ${
            mobileView === "ai"
              ? "border-t-2 border-gold bg-gold/10 text-gold"
              : "border-t-2 border-transparent text-muted hover:text-ink"
          }`}
        >
          <Sparkles className="h-4 w-4 shrink-0 sm:h-4.5 sm:w-4.5" />
          <span className="min-w-0 truncate text-center sm:w-full">
            {!assistantEnabled
              ? t("ปิดตัวช่วยอยู่")
              : recommendations[0]
                ? `AI #1: ${displayName(recommendations[0].hero_name)}`
                : t("วิเคราะห์ AI")}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setMobileView("teams")}
          aria-label={t("กระดาน & แบน ({0})", bUsed.length + rUsed.length)}
          className={`${MOBILE_TAB_CLASS} ${
            mobileView === "teams"
              ? "border-t-2 border-gold bg-gold/10 text-gold"
              : "border-t-2 border-transparent text-muted hover:text-ink"
          }`}
        >
          <Users className="h-4 w-4 shrink-0 sm:h-4.5 sm:w-4.5" />
          <span className="min-w-0 truncate text-center sm:hidden">
            <StableButtonLabel message="กระดาน" /> ({bUsed.length + rUsed.length})
          </span>
          <span className="hidden w-full truncate text-center sm:block">
            {t("กระดาน & แบน ({0})", bUsed.length + rUsed.length)}
          </span>
        </button>
      </footer>
    </div>
  );
}
