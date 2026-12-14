import { History, Trophy, X } from "lucide-react";
import { type Dispatch, type ReactNode, type RefObject, type SetStateAction, lazy, Suspense, useId } from "react";
import type { HeroPoolOverview } from "../api/heroPools";
import type { useDraft } from "../hooks/useDraft";
import { type Message, useLanguage } from "../i18n/language";
import type { GlobalBanCategoryKey, LaneKey, RecordedDraftGame, TournamentRef } from "../types/draft";
import { listTournaments, type DraftSlot, type DraftSlotEditor, resolveSeriesName } from "../utils/draft";
import type { DraftShareCardData } from "../utils/draftShareCard";
import { displayName } from "../utils/heroNames";
import { handleSpaLinkClick } from "../utils/navigation";
import { trackTelemetryEvent } from "../utils/telemetry";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";
import type { LateHeroMap, PromoClaimState, NewSeriesContext, BoardConfirm } from "../types/draftBoard";
export type { LateHeroMap, PromoClaimState, NewSeriesContext, BoardConfirm } from "../types/draftBoard";

const DraftCompareModal = lazy(() =>
  import("./DraftCompareModal").then((m) => ({ default: m.DraftCompareModal })),
);
const DraftHistoryModal = lazy(() =>
  import("./DraftHistoryModal").then((m) => ({ default: m.DraftHistoryModal })),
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

export interface DraftBoardModalsProps {
  draft: ReturnType<typeof useDraft>;
  globalBanModalCat: GlobalBanCategoryKey | null;
  setGlobalBanModalCat: (cat: GlobalBanCategoryKey | null) => void;
  activeBoardHeroes: Set<string>;
  isMobileViewport: boolean;
  activeSlotEditor: DraftSlotEditor | null;
  editingHero: string | undefined;
  closeSlotEditor: () => void;
  openHeroReplace: (slot: DraftSlot) => void;
  isHistoryModalOpen: boolean;
  setIsHistoryModalOpen: (open: boolean) => void;
  historyPromo: ReactNode;
  hasAnyAction: boolean;
  isCurrentGameSavedUnchanged: boolean;
  conflictMessage: string | null;
  game7PromptTimerRef: RefObject<number | null>;
  promptNewMatchAfterGame7: () => void;
  isPaidUser: boolean;
  teamHistoryUsername?: string;
  openNewSeries: (tournament: TournamentRef | null, options?: TournamentRef[]) => void;
  historyUpgradeOpen: boolean;
  setHistoryUpgradeOpen: (open: boolean) => void;
  newSeriesContext: NewSeriesContext | null;
  setNewSeriesContext: (context: NewSeriesContext | null) => void;
  existingSeriesNames: string[];
  savedPoolTeamNames: string[];
  isPoolsModalOpen: boolean;
  boardPoolTeam: string | null;
  setBoardPoolTeam: (teamName: string | null) => void;
  bName: string;
  rName: string;
  setHeroPoolOverview: Dispatch<SetStateAction<HeroPoolOverview | null>>;
  onCloseDraftTool?: () => void;
  isFinishGameModalOpen: boolean;
  setIsFinishGameModalOpen: (open: boolean) => void;
  isDraftComplete: boolean;
  blueWins: number;
  redWins: number;
  setTimerEnabled: (enabled: boolean) => void;
  isShareModalOpen: boolean;
  setIsShareModalOpen: (open: boolean) => void;
  shareCardData: DraftShareCardData;
  isFreePromoActive: boolean;
  isAuthenticated: boolean;
  effectiveHistoryLimit: number;
  freePromoShortDate: string;
  promoClaim: PromoClaimState | null;
  promoClaimNotice: ReactNode;
  isClaimingPromo: boolean;
  handleDraftPromo: (surface: "draft_history" | "history_limit", onAccepted?: () => void) => void;
  onOpenAuthModal?: () => void;
  promoClaimButton: Message;
  setLateHeroMap: Dispatch<SetStateAction<LateHeroMap>>;
  confirmState: BoardConfirm | null;
  onCancelConfirm: () => void;
  comparePicks: readonly string[] | null;
  canCompare: boolean;
  onCloseCompare: () => void;
  onLockCompared: (heroName: string) => void;
}

/** Every dialog of the draft board. Loaded after the board, which mounts it only while one is open. */
export function DraftBoardModals({
  draft,
  globalBanModalCat,
  setGlobalBanModalCat,
  activeBoardHeroes,
  isMobileViewport,
  activeSlotEditor,
  editingHero,
  closeSlotEditor,
  openHeroReplace,
  isHistoryModalOpen,
  setIsHistoryModalOpen,
  historyPromo,
  hasAnyAction,
  isCurrentGameSavedUnchanged,
  conflictMessage,
  game7PromptTimerRef,
  promptNewMatchAfterGame7,
  isPaidUser,
  teamHistoryUsername,
  openNewSeries,
  historyUpgradeOpen,
  setHistoryUpgradeOpen,
  newSeriesContext,
  setNewSeriesContext,
  existingSeriesNames,
  savedPoolTeamNames,
  isPoolsModalOpen,
  boardPoolTeam,
  setBoardPoolTeam,
  bName,
  rName,
  setHeroPoolOverview,
  onCloseDraftTool,
  isFinishGameModalOpen,
  setIsFinishGameModalOpen,
  isDraftComplete,
  blueWins,
  redWins,
  setTimerEnabled,
  isShareModalOpen,
  setIsShareModalOpen,
  shareCardData,
  isFreePromoActive,
  isAuthenticated,
  effectiveHistoryLimit,
  freePromoShortDate,
  promoClaim,
  promoClaimNotice,
  isClaimingPromo,
  handleDraftPromo,
  onOpenAuthModal,
  promoClaimButton,
  setLateHeroMap,
  confirmState,
  onCancelConfirm,
  comparePicks,
  canCompare,
  onCloseCompare,
  onLockCompared,
}: DraftBoardModalsProps) {
  const { t } = useLanguage();
  const historyUpgradeTitleId = useId();
  const {
    heroes,
    heroMap,
    globalBans,
    setGlobalBans,
    seriesGames,
    fromTeamHistory,
    selectGameNumber,
    saveCurrentDraftSnapshot,
    switchSeries,
    loadRecordedGame,
    setRecordedGameWinner,
    toggleRecordedGameLock,
    importSeriesGames,
    deleteRecordedGame,
    deleteSeriesGroup,
    clearAllHistory,
    applyRestoredGames,
    assignSeriesTournament,
    renameHistoryTournament,
    editHistorySeries,
    startNewSeries,
    replaceHero,
    setPickLane,
    recordGameToSeries,
    getUnavailableHeroesForSlot,
    personalHistoryLimit,
    currentDraftSnapshot,
    pickLanes,
    displayLanes,
    bluePicks,
    redPicks,
  } = draft;

  return (
    <>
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
            onAssignTournament={assignSeriesTournament}
            onRenameTournament={renameHistoryTournament}
            onEditSeries={editHistorySeries}
            onSwitchSeries={(...args) => {
              setIsFinishGameModalOpen(false);
              switchSeries(...args);
            }}
            onLoadGame={(game: RecordedDraftGame, source) => {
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
            onRestoreGames={applyRestoredGames}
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
            onChanged={setHeroPoolOverview}
            onClose={() => {
              setBoardPoolTeam(null);
              onCloseDraftTool?.();
            }}
          />
        )}

        {comparePicks && (
          <DraftCompareModal
            board={draft.predictPayload}
            initialPicks={comparePicks}
            heroes={heroes}
            heroMap={heroMap}
            unavailableHeroes={draft.unavailableHeroes}
            canCompare={canCompare}
            isAuthenticated={isAuthenticated}
            onOpenAuthModal={onOpenAuthModal}
            onLockHero={onLockCompared}
            onClose={onCloseCompare}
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
            autoLane={pickLanes[editingHero] ? undefined : displayLanes[editingHero]}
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
                setTimerEnabled(false);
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
          onCancel={onCancelConfirm}
        />
      )}
    </>
  );
}
