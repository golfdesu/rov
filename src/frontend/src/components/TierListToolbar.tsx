import {
  Check,
  Cloud,
  Copy,
  HardDrive,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import type { TierListSyncStatus } from "../hooks/useTierListSync";
import { useLanguage } from "../i18n/language";
import type { LaneKey } from "../types/draft";
import {
  countPlacedHeroes,
  type CustomTierListCollection,
  type CustomTierListState,
  DEFAULT_TIER_LIST_TITLE,
  MAX_TIER_LISTS,
} from "../utils/customTierList";
import { LANE_SHORT } from "../utils/draft";
import { StableButtonLabel } from "./StableButtonLabel";

function syncBadgeLabel(status: TierListSyncStatus): string {
  if (status === "loading" || status === "syncing") return "กำลังซิงก์…";
  if (status === "error") return "ซิงก์ไม่สำเร็จ";
  if (status === "synced") return "ซิงก์ข้ามเครื่องแล้ว";
  return "บันทึกในเครื่องนี้";
}

interface TierListToolbarProps {
  collection: CustomTierListCollection;
  board: CustomTierListState;
  placedCount: number;
  poolLane: LaneKey | null;
  canUndo: boolean;
  linkCopied: boolean;
  syncEnabled: boolean;
  syncStatus: TierListSyncStatus;
  showMetaInputs: boolean;
  onToggleMetaInputs: () => void;
  onOpenPlans?: () => void;
  onSelectList: (listId: string) => void;
  onCreateList: () => void;
  onDuplicateList: () => void;
  onDeleteList: () => void;
  onUndo: () => void;
  onChangeTitle: (value: string) => void;
  onChangeSubtitle: (value: string) => void;
  onLoadProMeta: () => void;
  onAddRow: () => void;
  onClearBoard: () => void;
  onCopyLink: () => void;
  onOpenShare: () => void;
}

export function TierListToolbar({
  collection,
  board,
  placedCount,
  poolLane,
  canUndo,
  linkCopied,
  syncEnabled,
  syncStatus,
  showMetaInputs,
  onToggleMetaInputs,
  onOpenPlans,
  onSelectList,
  onCreateList,
  onDuplicateList,
  onDeleteList,
  onUndo,
  onChangeTitle,
  onChangeSubtitle,
  onLoadProMeta,
  onAddRow,
  onClearBoard,
  onCopyLink,
  onOpenShare,
}: TierListToolbarProps) {
  const { t } = useLanguage();

  return (
    <section className="shrink-0 space-y-2 bg-panel p-2.5 sm:p-3 surface-raised">
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-line pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0"
            role="group"
            aria-label={t("ชุด Tier List ของคุณ")}
          >
            {collection.lists.map((item) => {
              const isActive = item.id === board.id;
              const heroCount = countPlacedHeroes(item);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => onSelectList(item.id)}
                  className={`inline-flex min-h-8 max-w-44 shrink-0 items-center gap-1.5 border px-2.5 text-xs font-medium transition-colors ${
                    isActive
                      ? "border-transparent bg-gold/15 font-semibold text-gold"
                      : "border-transparent bg-line text-muted hover:text-ink"
                  }`}
                >
                  <span className="truncate">{item.title.trim() || DEFAULT_TIER_LIST_TITLE}</span>
                  <span className="shrink-0 text-[10px] opacity-80">({heroCount})</span>
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onCreateList}
              disabled={collection.lists.length >= MAX_TIER_LISTS}
              title={t("สร้างใหม่")}
              aria-label={t("สร้างใหม่")}
              className="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 border border-dashed border-line-strong bg-panel-2 px-2 text-xs font-medium text-ink transition-colors hover:border-gold/60 hover:text-gold disabled:opacity-40 sm:px-2.5"
            >
              <Plus className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline"><StableButtonLabel message="สร้างใหม่" /></span>
            </button>
            <button
              type="button"
              onClick={onDuplicateList}
              disabled={collection.lists.length >= MAX_TIER_LISTS}
              title={t("ทำสำเนา")}
              aria-label={t("ทำสำเนา")}
              className="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 border border-transparent bg-line px-2 text-xs text-muted transition-colors hover:bg-line-strong hover:text-ink disabled:opacity-40 sm:px-2.5"
            >
              <Copy className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden md:inline"><StableButtonLabel message="ทำสำเนา" /></span>
            </button>
            <button
              type="button"
              onClick={onDeleteList}
              disabled={collection.lists.length <= 1}
              title={t("ลบชุด")}
              aria-label={t("ลบชุด")}
              className="inline-flex min-h-8 min-w-8 items-center justify-center border border-transparent bg-line text-rose-400 transition-colors hover:bg-line-strong disabled:opacity-35"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-xs">
          {syncEnabled ? (
            <span
              data-tier-sync-status={syncStatus}
              title={t(syncBadgeLabel(syncStatus))}
              className={`inline-flex min-h-8 items-center gap-1.5 border px-2 py-0.5 text-[11px] font-medium ${
                syncStatus === "error"
                  ? "border-rose-400/50 bg-rose-500/10 text-rose-300"
                  : "border-transparent bg-line text-muted"
              }`}
            >
              <Cloud className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
              <span className="hidden sm:inline">{t(syncBadgeLabel(syncStatus))}</span>
            </span>
          ) : (
            <div className="inline-flex items-center gap-1.5" data-tier-sync-status="local">
              <span
                title={t("บันทึกในเครื่องนี้")}
                className="hidden min-h-8 items-center gap-1 bg-panel-2 px-2 py-0.5 text-[11px] text-muted sm:inline-flex"
              >
                <HardDrive className="size-3 shrink-0 text-dim" aria-hidden="true" />
                <span>{t("บันทึกในเครื่องนี้")}</span>
              </span>
              {onOpenPlans && (
                <button
                  type="button"
                  onClick={onOpenPlans}
                  className="inline-flex min-h-8 items-center border border-transparent bg-gold/10 px-2 py-0.5 text-[11px] font-semibold text-gold transition-colors hover:bg-gold/25"
                >
                  {t("ซิงก์ข้ามเครื่อง")}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          aria-expanded={showMetaInputs}
          onClick={onToggleMetaInputs}
          className={`inline-flex min-h-8 items-center gap-1 border px-2.5 text-xs font-medium transition-colors sm:hidden ${
            showMetaInputs ? "border-transparent bg-gold/15 text-gold" : "border-transparent bg-line text-muted hover:text-ink"
          }`}
        >
          <Pencil className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t("ตั้งชื่อ")}</span>
        </button>

        <div
          className={`${
            showMetaInputs ? "grid" : "hidden"
          } w-full grid-cols-1 gap-1.5 sm:flex sm:min-w-0 sm:flex-1 sm:items-center sm:gap-2`}
        >
          <input
            type="text"
            maxLength={60}
            aria-label={t("ชื่อ Tier List")}
            value={board.title}
            onChange={(event) => onChangeTitle(event.target.value)}
            placeholder={DEFAULT_TIER_LIST_TITLE}
            className="min-h-8 min-w-0 flex-1 border border-transparent bg-panel-2 px-2.5 text-sm font-medium text-ink focus:border-gold focus:outline-none sm:max-w-52"
          />
          <input
            type="text"
            maxLength={80}
            aria-label={t("ผู้จัดหรือหมายเหตุ")}
            value={board.subtitle}
            onChange={(event) => onChangeSubtitle(event.target.value)}
            placeholder={t("เช่น เมต้าแพตช์ล่าสุด")}
            className="min-h-8 min-w-0 flex-1 border border-transparent bg-line px-2.5 text-xs text-ink placeholder:text-dim focus:border-gold focus:outline-none sm:max-w-64 sm:text-sm"
          />
        </div>

        <button
          type="button"
          onClick={onLoadProMeta}
          className="inline-flex min-h-8 items-center gap-1.5 border border-transparent bg-line px-2.5 text-xs font-medium text-ink transition-colors hover:bg-line-strong hover:text-gold sm:px-3"
        >
          <Sparkles className="size-3.5 text-gold" aria-hidden="true" />
          <span>{poolLane ? t("ดึง Pro Meta ({0})", LANE_SHORT[poolLane].en) : t("ดึงจาก Pro Meta")}</span>
        </button>
        <button
          type="button"
          onClick={onAddRow}
          disabled={board.rows.length >= 12}
          className="inline-flex min-h-8 items-center gap-1 border border-transparent bg-line px-2.5 text-xs font-medium text-ink transition-colors hover:bg-line-strong disabled:opacity-45 sm:px-3"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <StableButtonLabel message="เพิ่มแถว" />
        </button>
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title={`${t("ย้อนกลับ")} (Ctrl+Z)`}
          aria-label={t("ย้อนกลับ")}
          className="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 border border-transparent bg-line px-2 text-xs font-medium text-muted transition-colors hover:bg-line-strong hover:text-ink disabled:opacity-35"
        >
          <Undo2 className="size-3.5" aria-hidden="true" />
          <span className="hidden xl:inline">{t("ย้อนกลับ")}</span>
        </button>
        <button
          type="button"
          onClick={onClearBoard}
          disabled={placedCount === 0}
          className="inline-flex min-h-8 items-center gap-1 border border-transparent bg-line px-2.5 text-xs font-medium text-muted transition-colors hover:text-ink disabled:opacity-45 sm:px-3"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          <StableButtonLabel message="ล้างทั้งหมด" />
        </button>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCopyLink}
            disabled={placedCount === 0}
            title={t("คัดลอกลิงก์")}
            className="inline-flex min-h-8 items-center gap-1 border border-transparent bg-line px-2.5 text-xs font-medium text-ink transition-colors hover:bg-line-strong hover:text-gold disabled:opacity-45 sm:px-3"
          >
            {linkCopied ? <Check className="size-3.5 text-good" aria-hidden="true" /> : <Link2 className="size-3.5" aria-hidden="true" />}
            <span>{t(linkCopied ? "คัดลอกลิงก์แล้ว" : "คัดลอกลิงก์")}</span>
          </button>
          <button
            type="button"
            onClick={onOpenShare}
            disabled={placedCount === 0}
            className="inline-flex min-h-8 items-center gap-1.5 border border-gold bg-gold px-3 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:opacity-45 sm:px-3.5 glow-gold"
          >
            <Share2 className="size-3.5" aria-hidden="true" />
            <StableButtonLabel message="แชร์" />
          </button>
        </div>
      </div>
    </section>
  );
}
