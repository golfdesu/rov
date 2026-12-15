import { ArrowLeftRight, CheckCircle2, ChevronDown, History, Lock, PlusCircle, Share2 } from "lucide-react";
import type { RefObject } from "react";
import { MAX_SERIES_GAMES } from "../hooks/useDraft";
import { type Message, translateMessage, useLanguage } from "../i18n/language";
import type { GlobalBanState, TournamentRef } from "../types/draft";
import { resolveSeriesName } from "../utils/draft";
import { StableButtonLabel } from "./StableButtonLabel";

export interface DraftBoardHeaderProps {
  globalBans: GlobalBanState;
  openNewSeries: (tournament: TournamentRef | null, options?: TournamentRef[]) => void;
  swapMenuRef: RefObject<HTMLDivElement | null>;
  isCurrentGameLocked: boolean;
  handleSwapSides: () => void;
  canSwapBoardAndTeams: boolean;
  isSwapMenuOpen: boolean;
  swapCount: number;
  bName: string;
  rName: string;
  handleSwapTeamOnly: () => void;
  handleSwapTeamAndBoard: () => void;
  setIsHistoryModalOpen: (open: boolean) => void;
  personalHistoryLimit: number | undefined;
  savedGameCount: number;
  setIsShareModalOpen: (open: boolean) => void;
  boardActionCount: number;
  currentSavedGameId: string | null;
  toggleRecordedGameLock: (gameId: string) => void;
  globalBanConflict: boolean;
  conflictMessageId: string;
  emphasizeGlobalBanConflict: () => void;
  openFinishOrUpgradeModal: () => void;
  isDraftComplete: boolean;
  isResultSaved: boolean;
  resultMessage: Message;
  resultAlternatives: readonly Message[];
  lockedMessage: Message;
  conflictMessage: string | null;
}

export function DraftBoardHeader({
  globalBans,
  openNewSeries,
  swapMenuRef,
  isCurrentGameLocked,
  handleSwapSides,
  canSwapBoardAndTeams,
  isSwapMenuOpen,
  swapCount,
  bName,
  rName,
  handleSwapTeamOnly,
  handleSwapTeamAndBoard,
  setIsHistoryModalOpen,
  personalHistoryLimit,
  savedGameCount,
  setIsShareModalOpen,
  boardActionCount,
  currentSavedGameId,
  toggleRecordedGameLock,
  globalBanConflict,
  conflictMessageId,
  emphasizeGlobalBanConflict,
  openFinishOrUpgradeModal,
  isDraftComplete,
  isResultSaved,
  resultMessage,
  resultAlternatives,
  lockedMessage,
  conflictMessage,
}: DraftBoardHeaderProps) {
  const { language, t } = useLanguage();
  return (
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
                <span className="md:hidden"><StableButtonLabel message="สลับ" /></span>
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
              <span className="hidden pr-0.5 sm:inline"><StableButtonLabel message="ประวัติ" /></span>
              <span
                className={`min-w-0 text-center font-mono text-[10px] font-bold leading-none tabular-nums sm:min-w-[calc(7ch+0.75rem+2px)] sm:border sm:px-1.5 sm:py-0.5 ${
                  savedGameCount > 0 ? "text-ink sm:border-ink/40 sm:bg-bg" : "text-muted sm:border-line-strong sm:bg-bg"
                }`}
              >
                {savedGameCount}
                <span className="hidden sm:inline">/{personalHistoryLimit ?? MAX_SERIES_GAMES}</span>
              </span>
            </button>

            <button
              type="button"
              disabled={boardActionCount === 0}
              onClick={() => setIsShareModalOpen(true)}
              aria-label={t("แชร์รูปการ์ดดราฟต์")}
              title={t("แชร์รูปการ์ดดราฟต์")}
              className="flex h-8 shrink-0 items-center gap-1 border border-line-strong bg-panel-2 px-1.5 font-display text-xs font-semibold whitespace-nowrap text-ink transition-colors hover:border-gold/60 hover:text-gold disabled:pointer-events-none disabled:opacity-35 sm:h-7 sm:gap-1.5 sm:px-2"
            >
              <Share2 className="h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />
              <span className="lg:hidden"><StableButtonLabel message="แชร์" /></span>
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
                  message={lockedMessage}
                  alternatives={resultAlternatives}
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
                aria-label={language === "en" ? translateMessage(t, resultMessage) : t("บันทึกผลเกม")}
                title={conflictMessage ?? (
                  isResultSaved
                    ? t("บันทึกผลแล้ว (เปลี่ยนผู้ชนะได้ที่หน้าประวัติ)")
                    : isDraftComplete
                      ? t("เลือกผู้ชนะเกมนี้")
                      : t("เลือกให้ครบ 10 ตัวก่อนจบเกม ({0}/10)", boardActionCount)
                )}
                className={`flex h-8 shrink-0 items-center gap-1 border px-1.5 font-display text-xs font-bold whitespace-nowrap transition-colors disabled:pointer-events-none aria-disabled:cursor-not-allowed aria-disabled:opacity-35 sm:h-7 sm:gap-1.5 sm:px-2 ${
                  isResultSaved
                    ? "border-line-strong bg-panel-2 text-ink disabled:opacity-75"
                    : isDraftComplete
                      ? "border-gold bg-gold text-bg hover:bg-gold/90 disabled:opacity-35"
                      : "border-line bg-panel text-muted disabled:opacity-60"
                }`}
              >
                <CheckCircle2 className={`h-3.5 w-3.5 shrink-0 ${isResultSaved ? "text-good" : ""}`} aria-hidden="true" />
                <span className="sm:hidden">{isResultSaved ? t("บันทึกแล้ว") : t("บันทึก")}</span>
                <StableButtonLabel
                  message={resultMessage}
                  alternatives={resultAlternatives}
                  className="hidden text-center sm:grid"
                />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
