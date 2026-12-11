import { Search, Upload, X } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { createPortal } from "react-dom";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import type { RecordedDraftGame } from "../../types/draft";
import type { HistoryGroup } from "../../utils/historyGrouping";
import { Modal } from "../Modal";
import { StableButtonLabel } from "../StableButtonLabel";

interface DraftHistoryExportPickerProps {
  open: boolean;
  exportTitleId: string;
  exportGroups: readonly HistoryGroup<RecordedDraftGame>[];
  filteredExportGroups: readonly HistoryGroup<RecordedDraftGame>[];
  exportSearch: string;
  onExportSearchChange: (value: string) => void;
  selectedExportGroups: ReadonlySet<string>;
  setSelectedExportGroups: Dispatch<SetStateAction<Set<string>>>;
  selectedExportGroupList: readonly HistoryGroup<RecordedDraftGame>[];
  selectedExportGames: readonly RecordedDraftGame[];
  onToggleGroup: (groupName: string) => void;
  onConfirm: () => void;
  onClose: () => void;
}

export function DraftHistoryExportPicker({
  open,
  exportTitleId,
  exportGroups,
  filteredExportGroups,
  exportSearch,
  onExportSearchChange,
  selectedExportGroups,
  setSelectedExportGroups,
  selectedExportGroupList,
  selectedExportGames,
  onToggleGroup,
  onConfirm,
  onClose,
}: DraftHistoryExportPickerProps) {
  const { t } = useLanguage();

  if (!open) return null;

  return createPortal(
    <Modal
      labelledBy={exportTitleId}
      className="max-w-md overflow-hidden"
      onClose={onClose}
    >
      {(closePicker) => {
        const allVisibleSelected =
          filteredExportGroups.length > 0 &&
          filteredExportGroups.every((grp) => selectedExportGroups.has(grp.key));
        return (
          <>
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="flex items-center gap-2">
                <Upload className="size-4 text-gold" aria-hidden="true" />
                <h3 id={exportTitleId} className="font-display text-sm font-bold text-ink">
                  {t("เลือกแมตช์ที่ต้องการส่งออก")}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => closePicker()}
                aria-label={t("ปิด")}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-dim hover:bg-panel-2 hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel-2/60 px-4 py-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedExportGroups((prev) => {
                    const next = new Set(prev);
                    if (allVisibleSelected) {
                      for (const grp of filteredExportGroups) next.delete(grp.key);
                    } else {
                      for (const grp of filteredExportGroups) next.add(grp.key);
                    }
                    return next;
                  });
                }}
                className="min-h-8 border border-gold/60 bg-gold/10 px-2.5 font-display text-xs font-bold text-gold transition-colors hover:bg-gold hover:text-bg"
              >
                <StableButtonLabel
                  message={allVisibleSelected ? "ล้างการเลือก" : "เลือกทั้งหมด"}
                  alternatives={["ล้างการเลือก", "เลือกทั้งหมด"]}
                />
              </button>
              <span className="font-mono text-xs text-muted">
                {t(
                  "เลือกแล้ว {0} ({1} เกม)",
                  formatMatchCount(t, selectedExportGroupList.length),
                  selectedExportGames.length,
                )}
              </span>
            </div>

            {exportGroups.length > 6 && (
              <div className="border-b border-line px-4 py-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim" />
                  <input
                    type="text"
                    value={exportSearch}
                    onChange={(e) => onExportSearchChange(e.target.value)}
                    placeholder={t("ค้นหาแมตช์ / ทีม / ฮีโร่…")}
                    className="h-8 w-full border border-line-strong bg-bg pr-3 pl-8 text-xs text-ink focus:border-gold focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div className="max-h-[48vh] min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
              {filteredExportGroups.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted">
                  {t("ไม่พบแมตช์หรือฮีโร่ที่ตรงกับคำค้นหา")}
                </p>
              ) : (
                filteredExportGroups.map((grp) => {
                  const checked = selectedExportGroups.has(grp.key);
                  return (
                    <label
                      key={grp.key}
                      className={`flex min-h-10 cursor-pointer items-center justify-between gap-2 border px-3 py-2 text-xs transition-colors ${
                        checked
                          ? "border-gold bg-gold/10 text-ink"
                          : "border-line bg-bg/60 text-muted hover:border-line-strong hover:text-ink"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleGroup(grp.key)}
                          className="size-4 accent-gold"
                        />
                        <span className="truncate font-display font-bold text-ink">
                          {grp.name}
                          {grp.tournament && <span className="ml-1.5 font-normal text-muted">· {grp.tournament.name}</span>}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-dim">
                        {t("{0} เกม", grp.count)}
                        {grp.latestTimestamp && <span className="hidden sm:inline"> · {grp.latestTimestamp}</span>}
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line bg-bg px-4 py-2.5">
              <button
                type="button"
                onClick={() => closePicker()}
                className="min-h-8 border border-line-strong bg-panel px-3 font-display text-xs font-semibold text-muted hover:text-ink"
              >
                <StableButtonLabel message="ยกเลิก" />
              </button>
              <button
                type="button"
                disabled={selectedExportGames.length === 0}
                onClick={onConfirm}
                className="inline-flex min-h-8 items-center gap-1.5 border border-gold bg-gold px-3.5 font-display text-xs font-bold text-bg hover:bg-gold/90 disabled:opacity-40"
              >
                <Upload className="size-3.5" aria-hidden="true" />
                <span>
                  {t("ส่งออก JSON")} ({selectedExportGames.length})
                </span>
              </button>
            </div>
          </>
        );
      }}
    </Modal>,
    document.body,
  );
}
