import { ArrowRight, CheckCircle2, ChevronDown, ClipboardList, LayoutGrid, Lock, Sparkles, X } from "lucide-react";
import {
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  lazy,
  Suspense,
  useId,
  useState,
} from "react";
import type { HeroPoolItem } from "../api/heroPools";
import { type useDraft } from "../hooks/useDraft";
import { translateMessage, useLanguage } from "../i18n/language";
import type { LaneKey, RecordedDraftGame, TeamId } from "../types/draft";
import type { MobileDraftView } from "../types/draftBoard";
import type { DraftSlot, DraftSlotEditor, GameUnlockStatus } from "../utils/draft";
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
  onToggleAssistant?: () => void;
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
  onToggleAssistant,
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

  return (
    <>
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
          <button
            type="button"
            onClick={() => setSeriesNavOpen((open) => !open)}
            aria-expanded={seriesNavOpen}
            aria-controls={seriesNavId}
            className="inline-flex min-h-7 items-center gap-1 border border-gold/65 bg-gold/15 px-2 font-display text-sm font-bold whitespace-nowrap text-gold tabular-nums md:pointer-events-none md:min-h-6"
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
          </button>
          <div className="col-start-3 row-start-1 flex min-w-0 items-center justify-end gap-1.5 text-red md:col-start-4">
            <span className="min-w-5 shrink-0 border border-red/40 bg-red/10 px-1 text-center font-mono text-xs font-bold tabular-nums">{redWins}</span>
            <InlineTeamName key={redTeamId} name={rName} side="red" locked={isCurrentGameLocked}
              onRename={(name) => renameTeamOnBoard(redTeamId, name)} />
            {showBoardPoolButtons && (
              <TeamPoolButton name={rName} side="red" hasPool={redPoolHeroes.size > 0} onOpen={() => openBoardPool(rName)} />
            )}
          </div>
          <nav id={seriesNavId} aria-label={t("ความคืบหน้าแมตช์")} className={`relative isolate col-span-3 row-start-2 grid min-w-0 grid-cols-7 gap-1 md:col-span-1 md:col-start-3 md:row-start-1 ${seriesNavOpen ? "" : "max-md:hidden"}`}>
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
    </>
  );
}
