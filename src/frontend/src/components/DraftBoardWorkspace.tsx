import { SegmentedControl } from "./ui/SegmentedControl";
import { ArrowRight, CircleCheck, ChevronDown, ClipboardList, Grid2x2, Lock, X } from "@keyline-icons/react/sharp";
import {
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  lazy,
  Suspense,
  useCallback,
  useId,
  useMemo,
  useState,
} from "react";
import type { HeroPoolItem } from "../api/heroPools";
import { type useDraft } from "../hooks/useDraft";
import { translateMessage, useLanguage } from "../i18n/language";
import type { LaneKey, RecordedDraftGame, TeamId } from "../types/draft";
import type { MobileDraftView } from "../types/draftBoard";
import { heroesByStep, type DraftSlot, type DraftSlotEditor, type GameUnlockStatus } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { AiPanel } from "./AiPanel";
import { Alert } from "./Alert";
import type { PromoClaimState } from "./DraftBoardModals";
import { HeroGrid } from "./HeroGrid";
import { HeroPortrait } from "./HeroPortrait";
import { InlineTeamName } from "./InlineTeamName";
import { StableButtonLabel } from "./StableButtonLabel";
import { TeamColumn } from "./TeamColumn";
import { TeamPoolButton } from "./TeamPoolButton";
import { Button } from "./ui/Button";

const DraftGamePlanPanel = lazy(() =>
  import("./DraftGamePlanPanel").then((m) => ({ default: m.DraftGamePlanPanel })),
);

export type { MobileDraftView } from "../types/draftBoard";

type GlobalBanConflict = ReturnType<typeof useDraft>["globalBanConflicts"][number];

export interface DraftBoardWorkspaceProps {
  draft: ReturnType<typeof useDraft>;
  editingSlot: DraftSlot | null;
  editingSlotStep: ReturnType<typeof useDraft>["currentStep"];
  conflictMessage: string | null;
  globalBanConflict: GlobalBanConflict | undefined;
  conflictMessageId: string;
  conflictCountLabel: string;
  openHeroReplace: (slot: DraftSlot) => void;
  closeSlotEditor: () => void;
  isMobileViewport: boolean;
  isHistoryModalOpen: boolean;
  promoClaim: PromoClaimState | null;
  promoClaimNotice: ReactNode;
  showBoardPoolButtons: boolean;
  bName: string;
  rName: string;
  blueTeamId: TeamId;
  redTeamId: TeamId;
  renameTeamOnBoard: (team: TeamId, name: string) => void;
  bluePoolHeroes: Set<string>;
  redPoolHeroes: Set<string>;
  openBoardPool: (teamName: string) => void;
  blueWins: number;
  redWins: number;
  gameUnlockStatuses: GameUnlockStatus[];
  recordedGamesByNumber: Map<number, RecordedDraftGame>;
  isDraftComplete: boolean;
  isResultSaved: boolean;
  promptLockedGame: (g: number, unlockStatus: GameUnlockStatus) => void;
  setIsFinishGameModalOpen: (open: boolean) => void;
  isCurrentGameLocked: boolean;
  mobileView: MobileDraftView;
  swapCount: number;
  blueTeamColumnProps: ComponentProps<typeof TeamColumn>;
  redTeamColumnProps: ComponentProps<typeof TeamColumn>;
  assistantEnabled: boolean;
  showGamePlan: boolean;
  canShowGamePlan: boolean;
  isPaidUser: boolean;
  onOpenAuthModal?: () => void;
  setIsGamePlanOpen: (open: boolean) => void;
  hasUnsavedCompleteDraft: boolean;
  openFinishOrUpgradeModal: () => void;
  handleSelectOrLockHero: (heroName: string, filteredLane?: LaneKey) => void | boolean;
  activeAllyPool?: HeroPoolItem | null;
  activeAllyPoolHeroes: Set<string>;
  effectivePoolHeroLanes: Map<string, Set<LaneKey>> | undefined;
  activeEnemyPool?: HeroPoolItem | null;
  activeEnemyPoolHeroes: Set<string>;
  poolMode: "high" | "low" | "off";
  heroGridSpotlightRef: RefObject<HTMLDivElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  activeUnavailableHeroes: Set<string>;
  bUsed: string[];
  rUsed: string[];
  recommendedRanks: Map<string, number>;
  editingHero: string | undefined;
  laneResetKey: number;
  setSlotEditor: Dispatch<SetStateAction<DraftSlotEditor | null>>;
}

const EMPTY_RECOMMENDED_RANKS = new Map<string, number>();
const EMPTY_MISSING_LANES: string[] = [];

export function DraftBoardWorkspace({
  draft,
  editingSlot,
  editingSlotStep,
  conflictMessage,
  globalBanConflict,
  conflictMessageId,
  conflictCountLabel,
  openHeroReplace,
  closeSlotEditor,
  isMobileViewport,
  isHistoryModalOpen,
  promoClaim,
  promoClaimNotice,
  showBoardPoolButtons,
  bName,
  rName,
  blueTeamId,
  redTeamId,
  renameTeamOnBoard,
  bluePoolHeroes,
  redPoolHeroes,
  openBoardPool,
  blueWins,
  redWins,
  gameUnlockStatuses,
  recordedGamesByNumber,
  isDraftComplete,
  isResultSaved,
  promptLockedGame,
  setIsFinishGameModalOpen,
  isCurrentGameLocked,
  mobileView,
  swapCount,
  blueTeamColumnProps,
  redTeamColumnProps,
  assistantEnabled,
  showGamePlan,
  canShowGamePlan,
  isPaidUser,
  onOpenAuthModal,
  setIsGamePlanOpen,
  hasUnsavedCompleteDraft,
  openFinishOrUpgradeModal,
  handleSelectOrLockHero,
  activeAllyPool,
  activeAllyPoolHeroes,
  effectivePoolHeroLanes,
  activeEnemyPool,
  activeEnemyPoolHeroes,
  poolMode,
  heroGridSpotlightRef,
  searchRef,
  activeUnavailableHeroes,
  bUsed,
  rUsed,
  recommendedRanks,
  editingHero,
  laneResetKey,
  setSlotEditor,
}: DraftBoardWorkspaceProps) {
  const { t } = useLanguage();
  const {
    heroes,
    heroMap,
    currentStep,
    globalBans,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    displayLanes,
    recommendations,
    banUnlockedHeroes,
    missingAllyLanes,
    blueWinRate,
    winHistory,
    isLoading,
    isHeroesLoading,
    error,
    syncError,
    retryPredict,
    heroesFallback,
    selectGameNumber,
  } = draft;
  // Phones keep the G1–G7 row folded under the game chip so the hero grid starts higher.
  const [seriesNavOpen, setSeriesNavOpen] = useState(false);
  const seriesNavId = useId();
  const predictQuota = draft.predictQuota;
  const predictQuotaBlocked = draft.predictQuotaBlocked;
  const allyPoolName = activeAllyPool?.team_name;
  const enemyPoolName = activeEnemyPool?.team_name;
  const filterByAllyPool = poolMode === "high";
  const allowGridLock = !isCurrentGameLocked;
  const completedStepHeroes = useMemo(
    () => (currentStep ? undefined : heroesByStep({ bluePicks, redPicks, blueBans, redBans })),
    [currentStep, bluePicks, redPicks, blueBans, redBans],
  );
  const mobileGridTopContent = useMemo(
    () =>
      assistantEnabled && !editingSlot && (predictQuotaBlocked || !currentStep) ? (
        <div className="border-b border-line p-2 md:hidden">
          <AiPanel
            variant="full"
            stepHeroes={completedStepHeroes}
            quota={predictQuota}
            quotaBlocked={predictQuotaBlocked}
            onSignIn={onOpenAuthModal}
            recommendations={recommendations}
            banUnlockedHeroes={banUnlockedHeroes}
            missingAllyLanes={missingAllyLanes}
            currentStep={currentStep}
            heroMap={heroMap}
            isLoading={isLoading}
            blueWinRate={blueWinRate}
            winHistory={winHistory}
            allowLock={allowGridLock}
            onLockHero={handleSelectOrLockHero}
            allyPoolName={allyPoolName}
            allyPoolHeroes={activeAllyPoolHeroes}
            allyPoolHeroLanes={effectivePoolHeroLanes}
            enemyPoolName={enemyPoolName}
            enemyPoolHeroes={activeEnemyPoolHeroes}
            filterByAllyPool={filterByAllyPool}
          />
        </div>
      ) : null,
    [
      assistantEnabled,
      editingSlot,
      predictQuotaBlocked,
      currentStep,
      completedStepHeroes,
      predictQuota,
      onOpenAuthModal,
      recommendations,
      banUnlockedHeroes,
      missingAllyLanes,
      heroMap,
      isLoading,
      blueWinRate,
      winHistory,
      allowGridLock,
      handleSelectOrLockHero,
      allyPoolName,
      activeAllyPoolHeroes,
      effectivePoolHeroLanes,
      enemyPoolName,
      activeEnemyPoolHeroes,
      filterByAllyPool,
    ],
  );
  const renderMobileDetailView = useCallback(
    ({
      recommendations: gridRecs,
      selectedLane,
      searchQuery,
      onLockHero,
    }: {
      recommendations: typeof recommendations;
      selectedLane: LaneKey | null;
      searchQuery: string;
      onLockHero: (name: string, filteredLane?: LaneKey) => void;
    }) => (
      <AiPanel
        variant="full"
        embeddedList
        externalLane={selectedLane ?? "ALL"}
        maxItems={10}
        searchQuery={searchQuery}
        quota={predictQuota}
        quotaBlocked={predictQuotaBlocked}
        onSignIn={onOpenAuthModal}
        recommendations={gridRecs}
        banUnlockedHeroes={banUnlockedHeroes}
        missingAllyLanes={missingAllyLanes}
        currentStep={currentStep}
        heroMap={heroMap}
        isLoading={isLoading}
        blueWinRate={blueWinRate}
        winHistory={winHistory}
        allowLock={allowGridLock}
        onLockHero={onLockHero}
        allyPoolName={allyPoolName}
        allyPoolHeroes={activeAllyPoolHeroes}
        allyPoolHeroLanes={effectivePoolHeroLanes}
        enemyPoolName={enemyPoolName}
        enemyPoolHeroes={activeEnemyPoolHeroes}
        filterByAllyPool={filterByAllyPool}
      />
    ),
    [
      predictQuota,
      predictQuotaBlocked,
      onOpenAuthModal,
      banUnlockedHeroes,
      missingAllyLanes,
      currentStep,
      heroMap,
      isLoading,
      blueWinRate,
      winHistory,
      allowGridLock,
      allyPoolName,
      activeAllyPoolHeroes,
      effectivePoolHeroLanes,
      enemyPoolName,
      activeEnemyPoolHeroes,
      filterByAllyPool,
    ],
  );
  const canUseMobileDetail = assistantEnabled && !editingSlot && Boolean(currentStep) && !predictQuotaBlocked;

  return (
    <>
      {editingSlot && (
        <div
          aria-hidden="true"
          data-replace-backdrop
          className="fixed inset-0 z-30 overlay-scrim"
        />
      )}

      <main
        data-turn-stage={!currentStep ? "complete" : currentStep.side}
        className="mx-auto flex min-h-0 w-full max-w-[1920px] flex-1 flex-col gap-1 overflow-hidden px-2 py-1.5 sm:gap-1.5 sm:px-3 sm:py-2"
      >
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
                <Button
                  type="button"
                  aria-label={t("แก้เทิร์นนี้")}
                  aria-haspopup={isMobileViewport ? "dialog" : undefined}
                  onClick={() => openHeroReplace(globalBanConflict.slot)}
                  variant="secondary" size="toolbar" bold className="min-w-12"
                >
                  <StableButtonLabel message="แก้" className="sm:hidden" />
                  <StableButtonLabel message="แก้เทิร์นนี้" className="hidden sm:inline-grid" />
                </Button>
              </div>
            </Alert>
          </div>
        )}
        {error && !conflictMessage && (
          <div className="shrink-0">
            <Alert>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{translateMessage(t, error)}</span>
                <Button
                  type="button"
                  onClick={retryPredict}
                  variant="danger" size="toolbar" bold
                >
                  <StableButtonLabel message="ลองใหม่" />
                </Button>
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
              {t("โหลดฮีโร่ไม่สำเร็จ · ใช้ข้อมูลสำรอง")}
            </Alert>
          </div>
        )}

        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 clip-chamfer border border-line/80 bg-panel px-2.5 py-1.5 surface-card md:grid-cols-[minmax(0,1fr)_auto_auto_minmax(0,1fr)] md:gap-x-3 md:px-3">
          <div className="flex min-w-0 items-center gap-1.5 text-blue">
            {showBoardPoolButtons && (
              <TeamPoolButton name={bName} side="blue" hasPool={bluePoolHeroes.size > 0} onOpen={() => openBoardPool(bName)} />
            )}
            <InlineTeamName key={blueTeamId} name={bName} side="blue" locked={isCurrentGameLocked}
              onRename={(name) => renameTeamOnBoard(blueTeamId, name)} />
            <span className="min-w-6 shrink-0 clip-chamfer-sm bg-blue/15 px-1.5 py-0.5 text-center font-mono text-xs font-bold tabular-nums">{blueWins}</span>
          </div>
          <Button
            type="button"
            onClick={() => setSeriesNavOpen((open) => !open)}
            aria-expanded={seriesNavOpen}
            aria-controls={seriesNavId}
            variant="secondary" size="toolbar" bold className="tabular-nums md:pointer-events-none"
          >
            <span className="inline-grid place-items-center">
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
            <ChevronDown
              aria-hidden="true"
              className={`size-3.5 shrink-0 md:hidden motion-safe:transition-transform ${seriesNavOpen ? "rotate-180" : ""}`}
            />
          </Button>
          <div className="col-start-3 row-start-1 flex min-w-0 items-center justify-end gap-1.5 text-red md:col-start-4">
            <span className="min-w-6 shrink-0 clip-chamfer-sm bg-red/15 px-1.5 py-0.5 text-center font-mono text-xs font-bold tabular-nums">{redWins}</span>
            <InlineTeamName key={redTeamId} name={rName} side="red" locked={isCurrentGameLocked}
              onRename={(name) => renameTeamOnBoard(redTeamId, name)} />
            {showBoardPoolButtons && (
              <TeamPoolButton name={rName} side="red" hasPool={redPoolHeroes.size > 0} onOpen={() => openBoardPool(rName)} />
            )}
          </div>
          <nav id={seriesNavId} aria-label={t("ความคืบหน้าแมตช์")} className={`relative isolate col-span-3 row-start-2 grid min-w-0 grid-cols-7 gap-1 md:col-span-1 md:col-start-3 md:row-start-1 ${seriesNavOpen ? "" : "max-md:hidden"}`}>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 col-start-1 col-end-2 row-start-1 row-end-2 clip-chamfer-sm border border-gold bg-gold/20 ring-1 ring-gold/40 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-reduce:transition-none"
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
                title = t("Game {0} ล็อก: จบ {1} หรือใส่ Global Ban ฝั่งละ {2} ตัว (A: {3}/{4}, B: {5}/{6})", g, missing, unlockStatus.requiredCount, unlockStatus.aCount, unlockStatus.requiredCount, unlockStatus.bCount, unlockStatus.requiredCount);
              } else {
                title = g === 7
                  ? t("Game 7 · รีเซ็ต Global Ban ทั้งสองทีม")
                  : t("Game {0} (ซิงค์ Global Ban แล้ว)", g);
                if (isUnsaved) title += ` · ${t("ดราฟต์ครบแล้ว ยังไม่ได้บันทึก")}`;
                else if (recorded) title += ` · ${winner ? t("{0} ชนะ", winnerIsBlue ? bName : rName) : t("บันทึกแล้ว")}`;
              }

              let slotClass = "border-transparent bg-panel-2 text-muted hover:bg-line-strong hover:text-ink";
              if (isCurrent) slotClass = "border-transparent text-ink";
              else if (isLocked) slotClass = "cursor-not-allowed border-transparent bg-bg/60 text-dim";
              else if (recorded) slotClass = "border-transparent bg-panel-2 text-ink";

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
                  className={`relative inline-flex min-h-7 min-w-8 items-center justify-center clip-chamfer-sm border px-0.5 font-mono text-[11px] font-bold motion-safe:transition-colors focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-gold md:w-10 ${slotClass}`}
                >
                  <span className="relative z-20 inline-flex items-center gap-0.5">
                    G{g}
                    {isLocked && <Lock className="size-2.5 shrink-0" aria-hidden="true" />}
                    {!isCurrent && !isLocked && recorded && (
                      <CircleCheck
                        className={`size-2.5 shrink-0 ${!winner ? "text-muted" : winnerIsBlue ? "text-blue" : "text-red"}`}
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  {isUnsaved && <span className="absolute -top-0.5 -right-0.5 z-20 size-2 rounded-full bg-warn ring-1 ring-bg" aria-hidden="true" />}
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
          <div className="grid min-h-0 flex-1 grid-cols-2 content-start gap-2 overflow-y-auto pb-24 md:hidden">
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
            {/* Full AI Panel: Shown on iPad left pane (5 cols) and Laptop top deck; mobile embeds AI inside HeroGrid */}
            {assistantEnabled && (
              <div
                aria-hidden={Boolean(editingSlot)}
                className={`hidden min-h-0 flex-col transition-opacity md:col-span-5 md:flex lg:shrink-0 ${
                  editingSlot ? "pointer-events-none select-none opacity-30" : ""
                }`}
              >
                <AiPanel
                  variant="full"
                  stepHeroes={currentStep ? undefined : heroesByStep({ bluePicks, redPicks, blueBans, redBans })}
                  quota={draft.predictQuota}
                  quotaBlocked={draft.predictQuotaBlocked}
                  onSignIn={onOpenAuthModal}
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

            <div
              ref={heroGridSpotlightRef}
              className={`min-h-0 min-w-0 flex-1 flex-col flex ${assistantEnabled ? "md:col-span-7" : "md:col-span-12"} ${
                editingSlot ? "relative z-40" : ""
              }`}
            >
              {canShowGamePlan && (
                <div className="mb-1 flex min-w-0 shrink-0 flex-wrap items-center gap-1">
                  <SegmentedControl
                    options={[
                      { value: false, label: <StableButtonLabel message="ฮีโร่" />, icon: <Grid2x2 className="size-3.5 shrink-0" aria-hidden="true" /> },
                      { value: true, label: <StableButtonLabel message="แผนการเล่น" />, icon: <ClipboardList className="size-3.5 shrink-0" aria-hidden="true" /> },
                    ]}
                    value={showGamePlan}
                    onChange={setIsGamePlanOpen}
                    ariaLabel={t("รูปแบบการแสดงผล")}
                  />
                  {hasUnsavedCompleteDraft && (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={CircleCheck}
                      onClick={openFinishOrUpgradeModal}
                      className="ml-auto shrink-0 whitespace-nowrap"
                    >
                      <StableButtonLabel message={["บันทึกเกม {0}", globalBans.gameNumber]} />
                    </Button>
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
                    pickLanes={displayLanes}
                    heroMap={heroMap}
                    blueName={bName}
                    redName={rName}
                    onSignIn={onOpenAuthModal}
                    isPaidUser={isPaidUser}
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
                recommendations={assistantEnabled && !editingSlot ? recommendations : undefined}
                allyPoolHeroes={activeAllyPoolHeroes}
                enemyPoolHeroes={activeEnemyPoolHeroes}
                filterByAllyPool={poolMode === "high"}
                gridTopContent={mobileGridTopContent}
                renderDetailView={canUseMobileDetail ? renderMobileDetailView : undefined}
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
                      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-gold/12 px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="flex shrink-0 items-center gap-1.5">
                          <div className="size-8 overflow-hidden clip-chamfer-sm border border-gold bg-bg sm:size-9">
                            <HeroPortrait name={editingHero} hero={heroMap.get(editingHero)} />
                          </div>
                          <ArrowRight className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
                          <div className="grid size-8 place-items-center clip-chamfer-sm border border-dashed border-gold/50 bg-gold/15 font-mono text-sm font-bold text-gold animate-pulse sm:size-9">
                            ?
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`shrink-0 clip-chamfer-sm px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-wider ${
                                editingSlot.side === "blue"
                                  ? "bg-blue/15 text-blue"
                                  : "bg-red/15 text-red"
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
                            {t("เลือกฮีโร่ใหม่ (Esc ยกเลิก)")}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {editingSlot.action === "pick" && (
                          <Button
                            type="button"
                            onClick={() => setSlotEditor({ slot: editingSlot, view: "lane" })}
                            size="toolbar" bold
                          >
                            <StableButtonLabel message="เปลี่ยนเลน" />
                          </Button>
                        )}
                        <Button
                          type="button"
                          onClick={closeSlotEditor}
                          variant="secondary" size="toolbar" bold
                        >
                          <X className="size-3.5 shrink-0" aria-hidden="true" />
                          <StableButtonLabel message="ยกเลิก" />
                        </Button>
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
    </>
  );
}
