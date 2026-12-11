import { useEffect, type RefObject } from "react";
import type { DraftStep, HeroRecommendation } from "../types/draft";
import type { DraftSlot } from "../utils/draft";
import type { DraftSlotEditor } from "../components/DraftBoardModals";
import type { GlobalBanCategoryKey } from "../components/GlobalBanModal";

export interface DraftBoardShortcutsDeps {
  isActiveTab: boolean;
  disableShortcuts: boolean;
  globalBanModalCat: GlobalBanCategoryKey | null;
  isHistoryModalOpen: boolean;
  isNewSeriesModalOpen: boolean;
  isFinishGameModalOpen: boolean;
  isShareModalOpen: boolean;
  historyUpgradeOpen: boolean;
  isPoolsModalOpen: boolean;
  activeSlotEditor: DraftSlotEditor | null;
  isMobileViewport: boolean;
  confirmState: object | null;
  editingSlot: DraftSlot | null;
  closeSlotEditor: () => void;
  heroGridSpotlightRef: RefObject<HTMLDivElement | null>;
  isCurrentGameLocked: boolean;
  redo: () => void;
  handleUndoWithTimer: () => void;
  searchRef: RefObject<HTMLInputElement | null>;
  globalBanConflict: { hero: string; slot: DraftSlot } | undefined;
  currentStep: DraftStep | null;
  emphasizeGlobalBanConflict: () => void;
  assistantEnabled: boolean;
  recommendations: HeroRecommendation[];
  isLoading: boolean;
  unavailableHeroes: Set<string>;
  handleLockHeroWithTimer: (heroName: string) => false | undefined;
  slotEditor: DraftSlotEditor | null;
}

/** Draft board keyboard shortcuts, moved verbatim from DraftBoardView. */
export function useDraftBoardShortcuts({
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
}: DraftBoardShortcutsDeps) {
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
    searchRef,
    heroGridSpotlightRef,
  ]);
}
