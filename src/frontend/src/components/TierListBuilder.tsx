import {
  ArrowDown,
  ArrowUp,
  Cloud,
  Copy,
  HardDrive,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Share2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useTierListCardMotion } from "../hooks/useTierListCardMotion";
import { type TierListSyncStatus, useTierListSync } from "../hooks/useTierListSync";
import { useTierListDrag } from "../hooks/useTierListDrag";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import type { Hero, LaneKey } from "../types/draft";
import {
  addTierRow,
  assignHeroToTier,
  clearTierHeroes,
  countPlacedHeroes,
  createFromProMeta,
  createNewTierList,
  type CustomTierListCollection,
  type CustomTierListState,
  DEFAULT_TIER_LIST_TITLE,
  deleteTierList,
  duplicateTierList,
  getActiveTierList,
  getAssignedHeroSet,
  loadTierListCollection,
  MAX_TIER_LISTS,
  moveTierRow,
  removeHeroFromTiers,
  removeTierRow,
  saveTierListCollection,
  selectTierList,
  TIER_COLOR_KEYS,
  TIER_COLOR_PALETTE,
  updateActiveTierList,
  updateTierRow,
} from "../utils/customTierList";
import { heroLanes, LANE_CYCLE, LANE_SHORT } from "../utils/draft";
import { displayName, matchesHeroQuery } from "../utils/heroNames";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { StableButtonLabel } from "./StableButtonLabel";
import { TierShareModal } from "./TierShareModal";

interface TierListBuilderProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  authUser?: AuthUser | null;
  onOpenPlans?: () => void;
  quickAssignHost: HTMLDivElement | null;
}

const DROP_PREVIEW_DELAY_MS = 100;

function syncBadgeLabel(status: TierListSyncStatus): string {
  if (status === "loading" || status === "syncing") return "กำลังซิงก์…";
  if (status === "error") return "ซิงก์ไม่สำเร็จ";
  if (status === "synced") return "ซิงก์ข้ามเครื่องแล้ว";
  return "บันทึกในเครื่องนี้";
}

export function TierListBuilder({ heroes, heroMap, authUser = null, onOpenPlans, quickAssignHost }: TierListBuilderProps) {
  const { language, t } = useLanguage();
  const [collection, setCollection] = useState<CustomTierListCollection>(() => loadTierListCollection());
  const [selectedHero, setSelectedHero] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<{ hero: string; rowId: string; index?: number } | null>(null);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [poolLane, setPoolLane] = useState<LaneKey | null>(null);
  const [poolSearch, setPoolSearch] = useState("");
  const [showShareModal, setShowShareModal] = useState(false);

  const syncEnabled = Boolean(authUser && (!authUser.stripe_sandbox_enabled || authUser.is_paid));
  const userKey = authUser ? `user:${authUser.username}` : "guest";

  const handleRemoteCollection = useCallback((remote: CustomTierListCollection) => {
    setCollection(remote);
    setSelectedHero(null);
    setEditingRowId(null);
  }, []);

  const { syncStatus, markEdited } = useTierListSync({
    enabled: syncEnabled,
    userKey,
    collection,
    onRemoteCollection: handleRemoteCollection,
  });

  useEffect(() => {
    saveTierListCollection(collection);
  }, [collection]);

  const board = useMemo(() => getActiveTierList(collection), [collection]);
  const boardRef = useTierListCardMotion(board.id);
  const assignedHeroes = useMemo(() => getAssignedHeroSet(board), [board]);

  const poolHeroes = useMemo(() => {
    const query = poolSearch.trim().toLowerCase();
    return heroes
      .filter((hero) => !assignedHeroes.has(hero.name))
      .filter((hero) => poolLane === null || heroLanes(hero.lane).includes(poolLane))
      .filter((hero) => !query || matchesHeroQuery(hero.name, query))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [assignedHeroes, heroes, poolLane, poolSearch]);

  const placedCount = assignedHeroes.size;

  const updateCollection = (updater: (prev: CustomTierListCollection) => CustomTierListCollection) => {
    markEdited();
    setCollection(updater);
  };

  const mutateActive = (updater: (active: CustomTierListState) => CustomTierListState) => {
    updateCollection((prev) => updateActiveTierList(prev, updater));
  };

  const handleSelectList = (listId: string) => {
    if (listId === collection.activeId) return;
    updateCollection((prev) => selectTierList(prev, listId));
    setSelectedHero(null);
    setEditingRowId(null);
  };

  const handleCreateList = () => {
    const label = t("ชุดที่ {0}", collection.lists.length + 1);
    updateCollection((prev) => createNewTierList(prev, label));
    setSelectedHero(null);
    setEditingRowId(null);
  };

  const handleDuplicateList = () => {
    updateCollection((prev) => duplicateTierList(prev, board.id, t("(สำเนา)")));
    setSelectedHero(null);
    setEditingRowId(null);
  };

  const handleDeleteList = () => {
    if (collection.lists.length <= 1) return;
    updateCollection((prev) => deleteTierList(prev, board.id));
    setSelectedHero(null);
    setEditingRowId(null);
  };

  const handleAssignHero = (heroName: string, rowId: string, index?: number) => {
    mutateActive((prev) => assignHeroToTier(prev, heroName, rowId, index));
    setSelectedHero(null);
  };

  const handleRemoveHero = (heroName: string) => {
    mutateActive((prev) => removeHeroFromTiers(prev, heroName));
    if (selectedHero === heroName) setSelectedHero(null);
  };

  const drag = useTierListDrag((hero, target) => {
    if (target.rowId === null) handleRemoveHero(hero);
    else handleAssignHero(hero, target.rowId, dragTarget?.rowId === target.rowId ? dragTarget.index : target.index);
  });
  const draggingHero = drag.preview?.hero;
  const hoveredTarget = drag.hover;
  const hoveredRow = hoveredTarget?.rowId ?? null;
  const hoveredIndex = hoveredTarget?.rowId != null ? hoveredTarget.index : undefined;
  const dragTarget = draggingHero && dropPreview?.hero === draggingHero && dropPreview.rowId === hoveredRow
    ? dropPreview
    : null;

  useEffect(() => {
    if (!draggingHero) {
      const reset = window.setTimeout(() => setDropPreview(null), 0);
      return () => window.clearTimeout(reset);
    }
    if (hoveredRow === null) return;
    const timer = window.setTimeout(() => {
      setDropPreview({ hero: draggingHero, rowId: hoveredRow, index: hoveredIndex });
    }, DROP_PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [draggingHero, hoveredRow, hoveredIndex]);

  const handleLoadProMeta = () => {
    mutateActive((prev) => createFromProMeta(heroes, poolLane, prev.title, prev.subtitle, prev.id));
    setSelectedHero(null);
    setEditingRowId(null);
  };

  const handleClearBoard = () => {
    mutateActive((prev) => clearTierHeroes(prev));
    setSelectedHero(null);
  };

  return (
    <div ref={drag.rootRef} className="min-w-0 space-y-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-3 lg:space-y-0">
      {drag.preview && createPortal(
        <div
          ref={drag.previewRef}
          data-tier-drag-preview
          aria-hidden="true"
          className="pointer-events-none fixed z-50 -mt-2 size-14 -translate-x-1/2 -translate-y-full border border-gold bg-panel shadow-lg clip-chamfer-sm"
          style={{ left: drag.preview.x, top: drag.preview.y }}
        >
          <HeroPortrait name={drag.preview.hero} hero={heroMap.get(drag.preview.hero)} alt="" />
        </div>,
        document.body,
      )}
      <section className="shrink-0 space-y-2.5 border border-line bg-panel p-3 sm:p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" role="group" aria-label={t("ชุด Tier List ของคุณ")}>
            {collection.lists.map((item) => {
              const isActive = item.id === board.id;
              const heroCount = countPlacedHeroes(item);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => handleSelectList(item.id)}
                  className={`inline-flex min-h-8 max-w-48 min-w-0 items-center gap-1.5 border px-2.5 text-xs font-medium transition-colors ${
                    isActive
                      ? "border-gold/70 bg-gold/15 font-semibold text-gold"
                      : "border-line bg-panel-2 text-muted hover:text-ink"
                  }`}
                >
                  <span className="truncate">{item.title.trim() || DEFAULT_TIER_LIST_TITLE}</span>
                  <span className="shrink-0 text-[10px] opacity-80">({heroCount})</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={handleCreateList}
              disabled={collection.lists.length >= MAX_TIER_LISTS}
              className="inline-flex min-h-8 items-center gap-1 border border-dashed border-line-strong bg-panel-2 px-2.5 text-xs font-medium text-ink transition-colors hover:border-gold/60 hover:text-gold disabled:opacity-40"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <StableButtonLabel message="สร้างใหม่" />
            </button>
            <button
              type="button"
              onClick={handleDuplicateList}
              disabled={collection.lists.length >= MAX_TIER_LISTS}
              title={t("ทำสำเนา")}
              aria-label={t("ทำสำเนา")}
              className="inline-flex min-h-8 items-center gap-1 border border-line bg-panel-2 px-2.5 text-xs text-muted transition-colors hover:border-gold/60 hover:text-ink disabled:opacity-40"
            >
              <Copy className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline"><StableButtonLabel message="ทำสำเนา" /></span>
            </button>
            <button
              type="button"
              onClick={handleDeleteList}
              disabled={collection.lists.length <= 1}
              title={t("ลบชุด")}
              aria-label={t("ลบชุด")}
              className="inline-flex min-h-8 min-w-8 items-center justify-center border border-line bg-panel-2 text-rose-400 transition-colors hover:border-rose-400/60 disabled:opacity-35"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2 text-xs">
            {syncEnabled ? (
              <span
                data-tier-sync-status={syncStatus}
                className={`inline-flex min-h-7 items-center gap-1.5 border px-2 py-0.5 text-[11px] font-medium ${
                  syncStatus === "error"
                    ? "border-rose-400/50 bg-rose-500/10 text-rose-300"
                    : "border-line bg-panel-2 text-muted"
                }`}
              >
                <Cloud className="size-3.5 text-gold" aria-hidden="true" />
                {t(syncBadgeLabel(syncStatus))}
              </span>
            ) : (
              <div className="inline-flex flex-wrap items-center gap-1.5" data-tier-sync-status="local">
                <span className="inline-flex min-h-7 items-center gap-1 border border-line bg-panel-2 px-2 py-0.5 text-[11px] text-muted">
                  <HardDrive className="size-3 text-dim" aria-hidden="true" />
                  {t("บันทึกในเครื่องนี้")}
                </span>
                {onOpenPlans && (
                  <button
                    type="button"
                    onClick={onOpenPlans}
                    className="inline-flex min-h-7 items-center border border-gold/45 bg-gold/10 px-2 py-0.5 text-[11px] font-semibold text-gold transition-colors hover:bg-gold hover:text-bg"
                  >
                    {t("ซิงก์ข้ามเครื่อง")}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="min-w-0 space-y-1">
            <span className="block text-[11px] font-medium text-muted">{t("ชื่อ Tier List")}</span>
            <input
              type="text"
              maxLength={60}
              value={board.title}
              onChange={(event) => mutateActive((prev) => ({ ...prev, title: event.target.value }))}
              placeholder={DEFAULT_TIER_LIST_TITLE}
              className="min-h-9 w-full border border-line bg-panel-2 px-2.5 text-sm font-medium text-ink focus:border-gold focus:outline-none"
            />
          </label>
          <label className="min-w-0 space-y-1">
            <span className="block text-[11px] font-medium text-muted">{t("ผู้จัดหรือหมายเหตุ")}</span>
            <input
              type="text"
              maxLength={80}
              value={board.subtitle}
              onChange={(event) => mutateActive((prev) => ({ ...prev, subtitle: event.target.value }))}
              placeholder={t("เช่น เมต้าแพตช์ล่าสุด")}
              className="min-h-9 w-full border border-line bg-panel-2 px-2.5 text-sm text-ink placeholder:text-dim focus:border-gold focus:outline-none"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLoadProMeta}
            className="inline-flex min-h-9 items-center gap-1.5 border border-line bg-panel-2 px-3 text-xs font-medium text-ink transition-colors hover:border-gold/60 hover:text-gold"
          >
            <Sparkles className="size-3.5 text-gold" aria-hidden="true" />
            <StableButtonLabel message="ดึงจาก Pro Meta" />
          </button>
          <button
            type="button"
            onClick={() => mutateActive((prev) => addTierRow(prev))}
            disabled={board.rows.length >= 12}
            className="inline-flex min-h-9 items-center gap-1.5 border border-line bg-panel-2 px-3 text-xs font-medium text-ink transition-colors hover:border-gold/60 disabled:opacity-45"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <StableButtonLabel message="เพิ่มแถว" />
          </button>
          <button
            type="button"
            onClick={handleClearBoard}
            disabled={placedCount === 0}
            className="inline-flex min-h-9 items-center gap-1.5 border border-line bg-panel-2 px-3 text-xs font-medium text-muted transition-colors hover:text-ink disabled:opacity-45"
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            <StableButtonLabel message="ล้างทั้งหมด" />
          </button>
          <button
            type="button"
            onClick={() => setShowShareModal(true)}
            disabled={placedCount === 0}
            className="ml-auto inline-flex min-h-9 items-center gap-1.5 border border-gold bg-gold px-3.5 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:opacity-45"
          >
            <Share2 className="size-3.5" aria-hidden="true" />
            <StableButtonLabel message="แชร์" />
          </button>
        </div>
      </section>

      <div className="space-y-3 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1.4fr)_minmax(340px,0.85fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-3 lg:space-y-0 xl:grid-cols-[minmax(0,1.55fr)_minmax(380px,0.9fr)]">
        <section
          ref={boardRef}
          aria-label={t("ตาราง Tier List ที่กำลังสร้าง")}
          data-custom-tier-board
          className="min-h-0 min-w-0 space-y-1.5 lg:overflow-y-auto lg:pr-1"
        >
        {board.rows.map((row, rowIndex) => {
          const palette = TIER_COLOR_PALETTE[row.color] ?? TIER_COLOR_PALETTE.slate;
          const isEditing = editingRowId === row.id;
          const isDropTarget = hoveredRow === row.id;
          const canTapPlace = selectedHero !== null;
          const sourceIndex = draggingHero ? row.heroes.indexOf(draggingHero) : -1;
          const lastIndex = row.heroes.length - Number(sourceIndex >= 0);
          const gapIndex = dragTarget?.rowId === row.id ? Math.min(dragTarget.index ?? lastIndex, lastIndex) : undefined;

          return (
            <div
              key={row.id}
              data-custom-tier-row={row.label}
              className={`border bg-panel transition-colors ${
                isDropTarget ? "border-gold" : canTapPlace ? "border-gold/45" : "border-line"
              }`}
            >
              <div data-tier-drop-row={row.id} className="flex min-w-0">
                <button
                  type="button"
                  aria-expanded={isEditing}
                  aria-label={t("แก้ไขแถว {0}", row.label)}
                  onClick={() => setEditingRowId((prev) => (prev === row.id ? null : row.id))}
                  className={`group flex w-14 shrink-0 flex-col items-center justify-center gap-1 border-r border-line px-1 py-2 font-display text-sm font-bold transition-opacity hover:opacity-90 sm:w-16 sm:text-base ${palette.badgeClass}`}
                >
                  <span className="max-w-full truncate">{row.label || "-"}</span>
                  <Settings2 className="size-3 opacity-60 group-hover:opacity-100" aria-hidden="true" />
                </button>

                <div
                  onClick={() => {
                    if (selectedHero) handleAssignHero(selectedHero, row.id);
                  }}
                  className={`min-h-20 min-w-0 flex-1 p-1.5 sm:p-2 ${canTapPlace ? "cursor-pointer" : ""}`}
                >
                  {row.heroes.length === 0 && gapIndex === undefined ? (
                    <div className="flex h-full min-h-16 items-center justify-center border border-dashed border-line/70 px-2 text-center text-xs text-dim">
                      {selectedHero
                        ? t("แตะเพื่อวาง {0} ลงแถว {1}", displayName(selectedHero), row.label)
                        : t("ลากหรือเลือกฮีโร่มาวางในแถวนี้")}
                    </div>
                  ) : (
                    <ul className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1 sm:grid-cols-[repeat(auto-fill,minmax(76px,1fr))]">
                      {gapIndex !== undefined && sourceIndex < 0 && (
                        <li
                          aria-hidden="true"
                          data-tier-drop-index={gapIndex}
                          data-tier-drop-gap
                          style={{ order: gapIndex }}
                          className="min-h-18 min-w-0 border border-dashed border-gold/70 bg-gold/10"
                        />
                      )}
                      {row.heroes.map((heroName, heroIndex) => {
                        const hero = heroMap.get(heroName);
                        const isSelected = selectedHero === heroName;
                        const isSource = draggingHero === heroName;
                        const remainingIndex = heroIndex - Number(sourceIndex >= 0 && heroIndex > sourceIndex);
                        const visualIndex = gapIndex === undefined
                          ? heroIndex
                          : isSource ? gapIndex : remainingIndex + Number(remainingIndex >= gapIndex);
                        const isGap = isSource && gapIndex !== undefined;
                        return (
                          <li
                            key={heroName}
                            data-tier-motion-hero={heroName}
                            data-tier-drop-index={visualIndex}
                            data-tier-drop-gap={isGap || undefined}
                            style={{ order: visualIndex }}
                            className={`relative min-w-0 ${
                              isGap ? "outline outline-1 -outline-offset-1 outline-dashed outline-gold/70 bg-gold/10" : ""
                            }`}
                          >
                            <div className={draggingHero ? "pointer-events-none" : undefined}>
                              <button
                                type="button"
                                data-tier-drag-hero={heroName}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (selectedHero && selectedHero !== heroName) {
                                    handleAssignHero(selectedHero, row.id, heroIndex);
                                  } else {
                                    setSelectedHero((prev) => (prev === heroName ? null : heroName));
                                  }
                                }}
                                className={`group flex w-full min-w-0 flex-col items-center gap-1 p-1 transition-colors select-none hover:bg-panel-2 [-webkit-touch-callout:none] ${
                                  isSelected ? "bg-gold/15 ring-1 ring-gold" : ""
                                } ${
                                  isGap ? "opacity-0" : isSource ? "opacity-35" : draggingHero ? "motion-safe:animate-tier-edit-wiggle" : ""
                                }`}
                                style={draggingHero && !isSource ? { animationDelay: heroIndex % 2 === 0 ? "0ms" : "-320ms" } : undefined}
                              >
                                <span className="size-12 shrink-0 overflow-hidden border border-line clip-chamfer-sm group-hover:border-gold/60 sm:size-13">
                                  <HeroPortrait name={heroName} hero={hero} alt="" />
                                </span>
                                <span className="w-full text-center text-[11px] leading-tight wrap-anywhere text-ink">
                                  {displayName(heroName)}
                                </span>
                              </button>
                              <button
                                type="button"
                                aria-label={t("นำ {0} ออกจากแถว", displayName(heroName))}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleRemoveHero(heroName);
                                }}
                                className={`absolute top-0 right-0 flex size-6 items-center justify-center border border-line bg-bg/90 text-muted hover:border-gold/60 hover:text-ink ${isGap ? "opacity-0" : ""}`}
                              >
                                <X className="size-3" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>

              {isEditing && (
                <div className="flex flex-wrap items-center gap-2 border-t border-line bg-panel-2 px-3 py-2">
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    <span>{t("ชื่อ Tier")}</span>
                    <input
                      type="text"
                      maxLength={12}
                      value={row.label}
                      onChange={(event) =>
                        mutateActive((prev) => updateTierRow(prev, row.id, { label: event.target.value }))
                      }
                      className="min-h-8 w-20 border border-line bg-panel px-2 text-xs font-bold text-ink focus:border-gold focus:outline-none"
                    />
                  </label>

                  <div role="group" aria-label={t("สีแถว")} className="flex items-center gap-1.5">
                    {TIER_COLOR_KEYS.map((colorKey) => {
                      const swatch = TIER_COLOR_PALETTE[colorKey];
                      return (
                        <button
                          key={colorKey}
                          type="button"
                          aria-label={colorKey}
                          aria-pressed={row.color === colorKey}
                          onClick={() => mutateActive((prev) => updateTierRow(prev, row.id, { color: colorKey }))}
                          className={`flex size-6 items-center justify-center border ${
                            row.color === colorKey ? "border-ink" : "border-line"
                          }`}
                        >
                          <span className={`size-3.5 ${swatch.swatchClass}`} />
                        </button>
                      );
                    })}
                  </div>

                  <div className="ml-auto flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-label={t("เลื่อนแถวขึ้น")}
                      disabled={rowIndex === 0}
                      onClick={() => mutateActive((prev) => moveTierRow(prev, row.id, "up"))}
                      className="inline-flex min-h-8 min-w-8 items-center justify-center border border-line bg-panel text-muted hover:text-ink disabled:opacity-35"
                    >
                      <ArrowUp className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("เลื่อนแถวลง")}
                      disabled={rowIndex === board.rows.length - 1}
                      onClick={() => mutateActive((prev) => moveTierRow(prev, row.id, "down"))}
                      className="inline-flex min-h-8 min-w-8 items-center justify-center border border-line bg-panel text-muted hover:text-ink disabled:opacity-35"
                    >
                      <ArrowDown className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("ลบแถว")}
                      disabled={board.rows.length <= 1}
                      onClick={() => {
                        mutateActive((prev) => removeTierRow(prev, row.id));
                        setEditingRowId(null);
                      }}
                      className="inline-flex min-h-8 min-w-8 items-center justify-center border border-line bg-panel text-rose-400 hover:border-rose-400/60 disabled:opacity-35"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        </section>

        <section
          data-custom-tier-pool
          className={`flex min-h-0 min-w-0 flex-col gap-2.5 border bg-panel p-3 sm:p-4 lg:overflow-hidden ${drag.hover?.rowId === null ? "border-gold" : "border-line"}`}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-ink">
              {t("คลังฮีโร่ ({0})", poolHeroes.length)}
            </h2>
            <label className="relative min-w-0 flex-1 sm:max-w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim" aria-hidden="true" />
              <input
                type="search"
                value={poolSearch}
                onChange={(event) => setPoolSearch(event.target.value)}
                placeholder={t("ค้นหาฮีโร่…")}
                aria-label={t("ค้นหาฮีโร่ในคลัง")}
                className="min-h-9 w-full border border-line bg-panel-2 pr-2.5 pl-8 text-xs text-ink placeholder:text-dim focus:border-gold focus:outline-none"
              />
            </label>
          </div>

          <div role="group" aria-label={t("กรองเลนในคลัง")} className="grid shrink-0 grid-cols-6 gap-1 sm:flex sm:gap-1.5">
            {[null, ...LANE_CYCLE].map((key) => (
              <button
                key={key ?? "all"}
                type="button"
                aria-pressed={poolLane === key}
                aria-label={key ? t(LANE_SHORT[key].th) : t("ทั้งหมด")}
                onClick={() => setPoolLane(key)}
                className={`inline-flex min-h-9 min-w-0 items-center justify-center gap-1 border px-1 font-display text-[11px] font-semibold transition-colors sm:px-2.5 sm:text-xs ${
                  poolLane === key ? "border-gold/70 bg-gold/15 text-gold" : "border-line bg-panel-2 text-muted hover:text-ink"
                }`}
              >
                {key ? (
                  <>
                    <span aria-hidden="true" className="hidden sm:inline"><LaneIcon lane={key} className="size-3.5" /></span>
                    <span className="sm:hidden">{LANE_SHORT[key].en}</span>
                    <span className="hidden sm:inline">{language === "en" ? LANE_SHORT[key].en : t(LANE_SHORT[key].th)}</span>
                  </>
                ) : (
                  t("ทั้งหมด")
                )}
              </button>
            ))}
          </div>

          <div data-custom-tier-pool-scroll className="min-h-0 flex-1 lg:overflow-y-auto lg:pr-1">
            {poolHeroes.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted">
                {heroes.length > 0 && assignedHeroes.size === heroes.length
                  ? t("จัดฮีโร่ครบทุกตัวแล้ว")
                  : t("ไม่พบฮีโร่ในตัวกรองนี้")}
              </p>
            ) : (
              <ul className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1 sm:grid-cols-[repeat(auto-fill,minmax(76px,1fr))]">
                {poolHeroes.map((hero) => {
                  const isSelected = selectedHero === hero.name;
                  return (
                    <li key={hero.name} className="min-w-0">
                      <button
                        type="button"
                        data-tier-drag-hero={hero.name}
                        onClick={() => setSelectedHero((prev) => (prev === hero.name ? null : hero.name))}
                        className={`group flex w-full min-w-0 flex-col items-center gap-1 p-1 transition-colors select-none hover:bg-panel-2 [-webkit-touch-callout:none] ${
                          isSelected ? "bg-gold/15 ring-1 ring-gold" : ""
                        }`}
                      >
                        <span className="size-12 shrink-0 overflow-hidden border border-line clip-chamfer-sm group-hover:border-gold/60 sm:size-13">
                          <HeroPortrait name={hero.name} hero={hero} alt="" />
                        </span>
                        <span className="w-full text-center text-[11px] leading-tight wrap-anywhere text-ink">
                          {displayName(hero.name)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>

      {selectedHero && quickAssignHost && createPortal(
        <div
          role="region"
          aria-label={t("แถบวางฮีโร่ที่เลือก")}
          className="flex min-w-0 flex-col gap-1.5 border border-gold/60 bg-panel p-2 shadow-lg sm:flex-row sm:items-center sm:gap-2"
        >
          <div className="flex min-w-0 items-center gap-2 sm:shrink-0">
            <span className="size-8 shrink-0 overflow-hidden border border-line">
              <HeroPortrait name={selectedHero} hero={heroMap.get(selectedHero)} alt="" />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-gold sm:max-w-40">
              {displayName(selectedHero)}
            </span>
            {assignedHeroes.has(selectedHero) && (
              <button
                type="button"
                onClick={() => handleRemoveHero(selectedHero)}
                className="min-h-8 shrink-0 border border-line bg-panel-2 px-2 text-xs text-muted hover:text-ink"
              >
                {t("นำออก")}
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedHero(null)}
              aria-label={t("ยกเลิก")}
              title={t("ยกเลิก")}
              className="grid size-8 shrink-0 place-items-center border border-line bg-panel-2 text-muted hover:text-ink"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {board.rows.map((row) => {
              const palette = TIER_COLOR_PALETTE[row.color] ?? TIER_COLOR_PALETTE.slate;
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => handleAssignHero(selectedHero, row.id)}
                  title={row.label}
                  className={`min-h-9 min-w-10 flex-1 shrink-0 whitespace-nowrap border border-line px-2 font-display text-xs font-bold hover:brightness-125 sm:flex-none ${palette.badgeClass}`}
                >
                  {row.label}
                </button>
              );
            })}
          </div>
        </div>,
        quickAssignHost,
      )}

      {showShareModal && (
        <TierShareModal
          title={board.title}
          subtitle={board.subtitle}
          rows={board.rows}
          heroMap={heroMap}
          onClose={() => setShowShareModal(false)}
        />
      )}
    </div>
  );
}
