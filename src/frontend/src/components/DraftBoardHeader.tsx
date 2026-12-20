import {
  ArrowLeftRight,
  ChevronDown,
  CircleCheck as CheckCircle2,
  CirclePlus as PlusCircle,
  History,
  Lock,
  Share2,
} from "@keyline-icons/react/sharp";
import type { RefObject } from "react";
import { MAX_SERIES_GAMES } from "../hooks/useDraft";
import { type Message, translateMessage, useLanguage } from "../i18n/language";
import type { GlobalBanState, TournamentRef } from "../types/draft";
import { resolveSeriesName } from "../utils/draft";
import { StableButtonLabel } from "./StableButtonLabel";
import { Button } from "./ui/Button";
import { MenuRow } from "./ui/MenuRow";

const MOBILE_RESULT_ALTERNATIVES = ["ล็อก", "บันทึก", "บันทึกแล้ว"] as const;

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
  const newMatchPrimary = boardActionCount === 0 && !isDraftComplete && !isCurrentGameLocked;
  const savePrimary = isDraftComplete && !isResultSaved && !globalBanConflict;
  return (
    <div className="relative z-[35] shrink-0 border-b border-line bg-panel/60 px-2 py-1.5 backdrop-blur-md sm:px-3 xl:px-4">
      <div className="mx-auto flex max-w-[1920px] flex-wrap items-center justify-between gap-1.5 sm:flex-nowrap xl:gap-2">
        {/* Series name */}
        <div className="hidden min-w-0 flex-1 items-center gap-2 sm:flex">
          {globalBans.tournament && (
            <span title={globalBans.tournament.name} className="max-w-40 truncate clip-chamfer-sm bg-gold/12 px-2 py-0.5 text-[11px] font-semibold text-gold">
              {globalBans.tournament.name}
            </span>
          )}
          <span
            className="max-w-[200px] truncate font-display text-xs font-semibold tracking-wide text-muted"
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
          <Button
            size="toolbar"
            bold
            variant={newMatchPrimary ? "primary" : "ghost"}
            icon={PlusCircle}
            onClick={() => openNewSeries(globalBans.tournament ?? null)}
            aria-label={t("เริ่มแมตช์ใหม่")}
            title={t("เริ่มแมตช์ใหม่ (แยกประวัติออกจากแมตช์เดิม)")}
          >
            <StableButtonLabel message="แมตช์ใหม่" />
          </Button>

          {/* Direct 1-Tap Swap (or 2-Mode Menu when 10 picks complete), History & Record Result Actions */}
          <div className="flex shrink-0 items-center gap-1 min-[375px]:gap-1.5">
            <div ref={swapMenuRef} className="relative flex">
              <Button
                size="toolbar"
                variant={isSwapMenuOpen ? "secondary" : "ghost"}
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
              >
                <ArrowLeftRight
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 shrink-0 transition-transform duration-300 ${
                    swapCount % 2 === 1 ? "rotate-180" : "rotate-0"
                  }`}
                />
                <span className="md:hidden"><StableButtonLabel message="สลับ" /></span>
                <span className="hidden md:inline"><StableButtonLabel message="สลับฝั่ง" /></span>
                <ChevronDown
                  aria-hidden="true"
                  className={`h-3 w-3 shrink-0 transition-transform ${
                    !canSwapBoardAndTeams
                      ? "hidden sm:inline invisible"
                      : isSwapMenuOpen
                        ? "rotate-180"
                        : ""
                  }`}
                />
              </Button>
              {isSwapMenuOpen && (
                <div
                  role="menu"
                  aria-label={t("ตัวเลือกสลับฝั่ง")}
                  onKeyDown={(e) => {
                    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
                    if (!items.length) return;
                    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      items[(idx + 1) % items.length]?.focus();
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      items[(idx <= 0 ? items.length : idx) - 1]?.focus();
                    } else if (e.key === "Home") {
                      e.preventDefault();
                      items[0]?.focus();
                    } else if (e.key === "End") {
                      e.preventDefault();
                      items[items.length - 1]?.focus();
                    }
                  }}
                  className="absolute left-1/2 top-full z-40 mt-1.5 w-64 max-w-[calc(100vw-1.5rem)] -translate-x-1/2 whitespace-normal clip-chamfer border border-line-strong bg-panel p-1.5 surface-overlay sm:left-auto sm:right-0 sm:translate-x-0"
                >
                  <MenuRow
                    role="menuitem"
                    size="compact"
                    onClick={handleSwapTeamOnly}
                    className="clip-chamfer-sm px-3 py-2"
                    description={t("สลับชื่อทีม, Global Ban และ Hero Pool (ฮีโร่บนกระดานอยู่เดิม)")}
                  >
                    <span className="max-w-full text-xs font-bold break-words text-ink">{t("สลับเฉพาะฝั่งทีม")}</span>
                  </MenuRow>
                  <MenuRow
                    role="menuitem"
                    size="compact"
                    onClick={handleSwapTeamAndBoard}
                    className="mt-1 clip-chamfer-sm px-3 py-2 hover:bg-gold/10"
                    description={t("สลับชื่อทีม, Global Ban และย้าย Pick/Ban ทั้งหมดข้ามฝั่ง")}
                  >
                    <span className="max-w-full text-xs font-bold break-words text-gold">{t("สลับทั้งทีมและฮีโร่บนกระดาน")}</span>
                  </MenuRow>
                </div>
              )}
            </div>

            <Button
              size="toolbar"
              icon={History}
              onClick={() => setIsHistoryModalOpen(true)}
              aria-label={t("ประวัติแมตช์")}
              title={t("ดูประวัติการดราฟต์แยกตามแมตช์ (บันทึกสูงสุด {0} เกมล่าสุด)", personalHistoryLimit ?? MAX_SERIES_GAMES)}
            >
              <span className="hidden pr-0.5 sm:inline"><StableButtonLabel message="ประวัติ" /></span>
              <span
                className={`min-w-[3ch] clip-chamfer-sm text-center font-mono text-[10px] font-bold leading-none tabular-nums sm:min-w-[calc(7ch+0.75rem+2px)] sm:px-2 sm:py-0.5 ${
                  savedGameCount > 0 ? "text-ink sm:bg-white/[0.10]" : "text-muted sm:bg-bg/70"
                }`}
              >
                {savedGameCount}
                <span className="hidden sm:inline">/{personalHistoryLimit ?? MAX_SERIES_GAMES}</span>
              </span>
            </Button>

            <Button
              size="toolbar"
              icon={Share2}
              disabled={boardActionCount === 0}
              onClick={() => setIsShareModalOpen(true)}
              aria-label={t("แชร์รูปการ์ดดราฟต์")}
              title={t("แชร์รูปการ์ดดราฟต์")}
            >
              <span className="hidden sm:inline lg:hidden"><StableButtonLabel message="แชร์" /></span>
              <span className="hidden lg:inline"><StableButtonLabel message="แชร์รูป" /></span>
            </Button>

            {isCurrentGameLocked && currentSavedGameId ? (
              <Button
                size="toolbar"
                bold
                variant="secondary"
                icon={Lock}
                onClick={() => toggleRecordedGameLock(currentSavedGameId)}
                aria-label={t("ปลดล็อกเกมนี้")}
                title={t("เกมนี้ล็อกอยู่ — คลิกเพื่อปลดล็อก")}
              >
                <StableButtonLabel message="ล็อก" alternatives={MOBILE_RESULT_ALTERNATIVES} className="inline-grid sm:hidden" />
                <StableButtonLabel
                  message={lockedMessage}
                  alternatives={resultAlternatives}
                  className="hidden text-center sm:grid"
                />
              </Button>
            ) : (
              <Button
                size="toolbar"
                bold
                variant={savePrimary ? "primary" : "ghost"}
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
                settled={isResultSaved}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-45"
              >
                <CheckCircle2 className={`size-3.5 shrink-0 ${isResultSaved ? "text-good" : ""}`} aria-hidden="true" />
                <StableButtonLabel
                  message={isResultSaved ? "บันทึกแล้ว" : "บันทึก"}
                  alternatives={MOBILE_RESULT_ALTERNATIVES}
                  className="inline-grid sm:hidden"
                />
                <StableButtonLabel
                  message={resultMessage}
                  alternatives={resultAlternatives}
                  className="hidden text-center sm:grid"
                />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
