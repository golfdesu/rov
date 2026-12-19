import { CheckCircle2, X } from "lucide-react";
import { lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "../../i18n/language";
import type { Hero, RecordedDraftGame, TournamentRef } from "../../types/draft";
import type { DraftShareCardData } from "../../utils/draftShareCard";
import type { SeriesShareCardData } from "../../utils/seriesShareCard";
import { ConfirmDialog } from "../ConfirmDialog";
import { CreateTournamentDialog } from "../CreateTournamentDialog";
import { type HistoryNameEditor, RenameHistoryItemDialog } from "../RenameHistoryItemDialog";

const DraftShareModal = lazy(() =>
  import("../DraftShareModal").then((m) => ({ default: m.DraftShareModal })),
);
const SeriesShareModal = lazy(() =>
  import("../SeriesShareModal").then((m) => ({ default: m.SeriesShareModal })),
);
const DraftReplayModal = lazy(() =>
  import("../DraftReplayModal").then((m) => ({ default: m.DraftReplayModal })),
);

interface SeriesChoiceLike {
  key: string;
  name: string;
  count: number;
  latestTimestamp: string;
  tournament: TournamentRef | null;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
}

interface DraftHistoryOverlaysProps {
  confirmState: ConfirmState | null;
  onCancelConfirm: () => void;
  createTournamentOpen: boolean;
  tournamentChoices: readonly SeriesChoiceLike[];
  tournaments: readonly TournamentRef[];
  onCreateTournament: (keys: ReadonlySet<string>, tournament: TournamentRef) => void | Promise<void>;
  onCloseCreateTournament: () => void;
  nameEdit: HistoryNameEditor | null;
  onCloseNameEdit: () => void;
  toast: { title: string; detail: string } | null;
  onDismissToast: () => void;
  shareCardData: DraftShareCardData | null;
  onCloseShareCard: () => void;
  seriesShareData: SeriesShareCardData | null;
  onCloseSeriesShare: () => void;
  replayGame: RecordedDraftGame | null;
  heroMap: Map<string, Hero>;
  onCloseReplay: () => void;
}

export function DraftHistoryOverlays({
  confirmState,
  onCancelConfirm,
  createTournamentOpen,
  tournamentChoices,
  tournaments,
  onCreateTournament,
  onCloseCreateTournament,
  nameEdit,
  onCloseNameEdit,
  toast,
  onDismissToast,
  shareCardData,
  onCloseShareCard,
  seriesShareData,
  onCloseSeriesShare,
  replayGame,
  heroMap,
  onCloseReplay,
}: DraftHistoryOverlaysProps) {
  const { t } = useLanguage();

  return (
    <>
      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          cancelLabel="ยกเลิก"
          tone="danger"
          dangerTextOnly
          onConfirm={confirmState.onConfirm}
          onCancel={onCancelConfirm}
        />
      )}
      {createTournamentOpen && createPortal(
        <CreateTournamentDialog series={tournamentChoices} tournaments={tournaments}
          onCreate={onCreateTournament} onClose={onCloseCreateTournament} />,
        document.body,
      )}
      {nameEdit && createPortal(
        <RenameHistoryItemDialog {...nameEdit} onClose={onCloseNameEdit} />,
        document.body,
      )}
      {toast &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="fixed right-4 bottom-4 left-4 z-[60] flex items-start gap-3 border border-good/60 bg-panel px-4 py-3 surface-overlay sm:left-auto sm:w-96"
          >
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-good" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-display text-xs font-bold text-good sm:text-sm">{toast.title}</p>
              <p className="mt-0.5 break-words text-xs text-ink">{toast.detail}</p>
            </div>
            <button
              type="button"
              onClick={onDismissToast}
              aria-label={t("ปิด")}
              className="inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center rounded text-dim hover:bg-panel-2 hover:text-ink"
            >
              <X className="size-4" />
            </button>
          </div>,
          document.body,
        )}
      {shareCardData &&
        createPortal(
          <Suspense fallback={null}>
            <DraftShareModal
              data={shareCardData}
              onClose={onCloseShareCard}
            />
          </Suspense>,
          document.body,
        )}
      {seriesShareData && createPortal(
        <Suspense fallback={null}>
          <SeriesShareModal data={seriesShareData} onClose={onCloseSeriesShare} />
        </Suspense>,
        document.body,
      )}
      {replayGame && createPortal(
        <Suspense fallback={null}>
          <DraftReplayModal game={replayGame} heroMap={heroMap} onClose={onCloseReplay} />
        </Suspense>,
        document.body,
      )}
    </>
  );
}
