import { StableButtonLabel } from "./StableButtonLabel";
import { formatMatchCount } from "../i18n/language";
import {
  ArchiveRestore,
  BookmarkPlus,
  Download,
  History,
  Layers,
  MoreVertical,
  PlusCircle,
  Search,
  Trash2,
  Trophy,
  Upload,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { Alert } from "./Alert";
import { DraftHistoryExportPicker } from "./history/DraftHistoryExportPicker";
import { DraftHistoryFooter } from "./history/DraftHistoryFooter";
import { DraftHistoryOverlays } from "./history/DraftHistoryOverlays";
import { DraftHistoryPersonalList } from "./history/DraftHistoryPersonalList";
import { DraftHistoryTrash } from "./history/DraftHistoryTrash";
import { DraftHistoryTeamList } from "./history/DraftHistoryTeamList";
import { Modal } from "./Modal";
import { useDraftHistoryModal, UNKNOWN_UPLOADER, ALL_TOURNAMENTS, type DraftHistoryModalProps } from "../hooks/useDraftHistoryModal";

const historyMenuItemClass = "flex min-h-9 w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left font-display text-xs font-semibold hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50";

export function DraftHistoryModal({
  games,
  promoContent,
  heroMap,
  hasCurrentDraftActions,
  onSaveCurrentSnapshot,
  onHistoryFullUpgrade,
  teamHistoryUsername,
  currentDraftSnapshot,
  personalHistoryLimit,
  onOpenNewSeries,
  onAssignTournament,
  onRenameTournament,
  onEditSeries,
  onLoadGame,
  onSetGameWinner,
  onToggleGameLock,
  onImportGames,
  onDeleteGame,
  onDeleteGroup,
  onClearAllSeries,
  onRestoreGames,
  onClose,
}: DraftHistoryModalProps) {
  const {
    t,
    titleId,
    exportTitleId,
    titleRef,
    importInputRef,
    manageRef,
    manageButtonRef,
    manageMenuId,
    manageOpen,
    setManageOpen,
    shareCardData,
    setShareCardData,
    seriesShareData,
    setSeriesShareData,
    clearStatus,
    setClearStatus,
    clearing,
    hasLockedGames,
    setSelectedGroup,
    setTournamentFilter,
    createTournamentOpen,
    setCreateTournamentOpen,
    nameEdit,
    setNameEdit,
    historySearch,
    setHistorySearch,
    setExpandedGroups,
    setCollapsedTournaments,
    setExpandAllOverride,
    team,
    destination,
    setDestination,
    teamGames,
    setSelectedUploader,
    setTeamRevision,
    teamBusy,
    teamNotice,
    trashOpen,
    setTrashOpen,
    exportPickerOpen,
    setExportPickerOpen,
    selectedExportGroups,
    setSelectedExportGroups,
    exportSearch,
    setExportSearch,
    toast,
    closeManage,
    dismissToast,
    openShareCard,
    showTeamHistory,
    shownTeamError,
    uploaders,
    activeUploader,
    tournaments,
    selectedTournament,
    activeTournament,
    editableTeamSeriesKeys,
    tournamentChoices,
    restrictedTeamTournaments,
    displayedTeamGroups,
    historyLimit,
    confirmState,
    setConfirmState,
    hasTrash,
    confirmDelete,
    updateTeamHistory,
    onRenameTeamTournament,
    onSaveSeriesEdit,
    onDeleteTeamGame,
    openSeriesShare,
    createTournament,
    saveTeamNames,
    openSeriesEditor,
    saveSnapshot,
    exportGroups,
    filteredExportGroups,
    selectedExportGroupList,
    selectedExportGames,
    openExportPicker,
    toggleExportGroup,
    handleConfirmExport,
    handleImportFile,
    groups,
    activeGroup,
    displayedGroups,
    scopeGroupsCount,
    tournamentSummaries,
    personalTournamentBuckets,
    teamTournamentBuckets,
    totalPersonalGamesCount,
    isTournamentExpanded,
    isGroupExpanded,
    hasAnyCollapsedPersonalGroup,
  } = useDraftHistoryModal({
    games,
    heroMap,
    onSaveCurrentSnapshot,
    onHistoryFullUpgrade,
    teamHistoryUsername,
    currentDraftSnapshot,
    personalHistoryLimit,
    onAssignTournament,
    onImportGames,
  });

  return (
    <Modal
      labelledBy={titleId}
      className="max-w-4xl overflow-hidden lg:max-w-5xl"
      dismissDisabled={clearing}
      onClose={onClose}
    >
      {(requestClose) => (
        <>
      {/* Header */}
      <div inert={clearing} className="flex shrink-0 flex-col gap-2 border-b border-line px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-4 sm:py-3">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <History className="h-4 w-4 shrink-0 text-gold lg:h-5 lg:w-5" />
            <div className="min-w-0">
              <h2 id={titleId} ref={titleRef} tabIndex={-1} className="flex flex-wrap items-center gap-1.5 font-display text-xs font-bold tracking-wider text-ink sm:gap-2 sm:text-sm lg:text-base">
                <span>
                  {t("ประวัติดราฟต์")}
                </span>
                <span className="border border-line-strong bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums text-ink sm:px-2 sm:text-xs lg:text-[13px]">
                  {showTeamHistory ? `${teamGames?.length ?? "—"}/500` : `${games.length}/${historyLimit}`}
                </span>
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={() => requestClose()}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-dim transition-colors hover:bg-panel-2 hover:text-ink sm:hidden"
            aria-label={t("ปิด")}
          >
            <X size={18} />
          </button>
        </div>

        <div className="relative flex min-w-0 flex-wrap items-center gap-1.5 sm:shrink-0 sm:gap-2">
          {onOpenNewSeries && (
            <button
              type="button"
              onClick={() => requestClose(() => onOpenNewSeries(selectedTournament, tournaments))}
              title={t("เริ่มแมตช์ใหม่ (แยกประวัติออกจากแมตช์เดิม)")}
              className="flex h-7 items-center gap-1 border border-gold bg-gold px-2 font-display text-[10px] font-bold tracking-wide whitespace-nowrap text-bg transition-colors hover:bg-gold/90 sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-[11px] lg:px-3 lg:text-xs"
            >
              <PlusCircle className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
              <span><StableButtonLabel message="แมตช์ใหม่" /></span>
            </button>
          )}
          {hasCurrentDraftActions && (
            <button
              type="button"
              onClick={() => {
                titleRef.current?.focus({ preventScroll: true });
                saveSnapshot();
              }}
              disabled={teamBusy}
              title={t("บันทึกกระดานดราฟต์ปัจจุบันเก็บเข้าประวัติโดยไม่ล้างกระดาน")}
              className="flex h-7 items-center gap-1 border border-line-strong bg-panel-2 px-2 font-display text-[10px] font-bold tracking-wide whitespace-nowrap text-ink transition-colors hover:border-gold/60 hover:text-gold sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-[11px] lg:px-3 lg:text-xs"
            >
              <BookmarkPlus className="h-3 w-3 text-gold sm:h-3.5 sm:w-3.5" />
              {team ? (
                <StableButtonLabel
                  message={showTeamHistory ? "บันทึกเข้าทีม" : "บันทึกส่วนตัว"}
                  alternatives={["บันทึกเข้าทีม", "บันทึกส่วนตัว"]}
                />
              ) : (
                <>
                  <span className="sm:hidden"><StableButtonLabel message="บันทึกปัจจุบัน" /></span>
                  <span className="hidden sm:inline"><StableButtonLabel message="บันทึกกระดานปัจจุบัน" /></span>
                </>
              )}
            </button>
          )}
          {(onImportGames || showTeamHistory) && (
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportFile(e)}
              className="hidden"
            />
          )}
          <div
            ref={manageRef}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setManageOpen(false);
            }}
            onKeyDown={(event) => {
              if (!manageOpen) return;
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeManage();
              } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
                  : event.key === "ArrowDown" ? (index + 1) % items.length
                  : (index <= 0 ? items.length : index) - 1;
                items[next]?.focus();
              }
            }}
          >
            <button
              ref={manageButtonRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={manageOpen}
              aria-controls={manageOpen ? manageMenuId : undefined}
              onClick={() => setManageOpen((open) => !open)}
              className="inline-flex min-h-8 items-center gap-1 border border-line-strong bg-panel px-2 font-display text-xs font-bold whitespace-nowrap text-ink hover:border-gold/60 hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
            >
              <MoreVertical className="size-3.5 shrink-0" aria-hidden="true" />
              <StableButtonLabel message="จัดการ" />
            </button>
            {manageOpen && (
              <div
                id={manageMenuId}
                role="menu"
                aria-label={t("จัดการ")}
                className="absolute top-full right-0 z-30 mt-1 grid w-56 max-w-full min-w-0 gap-0.5 border border-line-strong bg-panel p-1 whitespace-normal shadow-xl"
              >
                {(onImportGames || showTeamHistory) && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={teamBusy}
                    onClick={() => {
                      closeManage();
                      importInputRef.current?.click();
                    }}
                    title={t("นำเข้าประวัติจากไฟล์ JSON")}
                    className={historyMenuItemClass}
                  >
                    <Download className="size-3.5 shrink-0" aria-hidden="true" />
                    <StableButtonLabel message="นำเข้า JSON" />
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  disabled={showTeamHistory ? !teamGames?.length : games.length === 0}
                  onClick={() => {
                    closeManage();
                    openExportPicker();
                  }}
                  title={t("ส่งออกประวัติเป็นไฟล์ JSON")}
                  className={historyMenuItemClass}
                >
                  <Upload className="size-3.5 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="ส่งออก JSON" />
                </button>
                {tournamentChoices.length > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={showTeamHistory && teamBusy}
                    onClick={() => { closeManage(); setCreateTournamentOpen(true); }}
                    className={historyMenuItemClass}
                  >
                    <Trophy className="size-3.5 shrink-0" aria-hidden="true" />
                    <StableButtonLabel message={tournaments.length ? "จัดแมตช์เข้าทัวร์นาเมนต์" : "สร้างทัวร์นาเมนต์"} />
                  </button>
                )}
                {hasTrash && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { closeManage(); setTrashOpen(true); }}
                    className={historyMenuItemClass}
                  >
                    <ArchiveRestore className="size-3.5 shrink-0" aria-hidden="true" />
                    <StableButtonLabel message="ถังขยะ" />
                  </button>
                )}
                {!showTeamHistory && (
                  <>
                    <div role="separator" className="my-0.5 border-t border-line" />
                    <button
                      type="button"
                      role="menuitem"
                      aria-disabled={games.length === 0 || hasLockedGames}
                      title={hasLockedGames ? t("มีเกมที่ถูกล็อกอยู่ในระบบ ปลดล็อกก่อนล้างทั้งหมด") : undefined}
                      onClick={() => {
                        if (games.length === 0 || hasLockedGames) return;
                        closeManage();
                        confirmDelete({
                          title: t("รีเซ็ตประวัติทั้งแมตช์?"),
                          message: t(hasTrash
                            ? "ล้างประวัติแมตช์, Global Ban และกระดานปัจจุบันทั้งหมดเพื่อเริ่มแมตช์ใหม่?"
                            : "ล้างประวัติแมตช์, Global Ban และกระดานปัจจุบันทั้งหมดเพื่อเริ่มแมตช์ใหม่? (ไม่สามารถย้อนกลับได้)"),
                          confirmLabel: "ล้างทั้งหมด",
                          onConfirm: async () => {
                            setConfirmState(null);
                            setClearStatus("pending");
                            const cleared = await onClearAllSeries();
                            setClearStatus(cleared ? "idle" : "failed");
                            if (cleared) requestClose();
                          },
                        });
                      }}
                      className={`${historyMenuItemClass} text-red aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
                    >
                      <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                      <StableButtonLabel message="ล้างทั้งหมด" />
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => requestClose()}
            className="hidden h-8 w-8 shrink-0 items-center justify-center text-dim transition-colors hover:bg-panel-2 hover:text-ink sm:inline-flex"
            aria-label={t("ปิด")}
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {clearStatus !== "idle" && (
        <p role="status" className={`border-b border-line px-3 py-2 text-xs sm:px-4 ${clearing ? "text-muted" : "text-warn"}`}>
          {t(clearing ? "กำลังล้างประวัติ…" : "ล้างประวัติไม่สำเร็จ กรุณาลองอีกครั้ง")}
        </p>
      )}
      <div inert={clearing} className="flex min-h-0 flex-1 flex-col overflow-y-auto sm:overflow-hidden">
      {!showTeamHistory && promoContent}
      {(team || tournaments.length > 0) && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-line bg-panel/70 px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:flex-1 sm:justify-start">
            {team && (
              <div className="grid grid-cols-2 gap-0.5 border border-line bg-bg p-0.5">
                {(["personal", "team"] as const).map((option) => {
                  const Icon = option === "team" ? UsersRound : UserRound;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={destination === option}
                      onClick={() => {
                        if (destination === option) return;
                        setDestination(option);
                        setTournamentFilter(ALL_TOURNAMENTS);
                        setSelectedGroup("ALL");
                      }}
                      className="inline-flex min-h-8 items-center justify-center gap-1.5 border border-transparent px-2.5 font-display text-xs font-semibold text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-gold aria-pressed:border-gold/40 aria-pressed:bg-gold/10 aria-pressed:text-gold"
                    >
                      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                      <StableButtonLabel message={option === "team" ? "ประวัติทีม" : "ประวัติส่วนตัว"} />
                    </button>
                  );
                })}
              </div>
            )}


            {tournaments.length > 0 && (
              tournamentSummaries.length <= 5 ? (
                <div role="group" aria-label={t("ทัวร์นาเมนต์")} className="flex w-full min-w-0 items-center gap-1 overflow-x-auto pb-0.5 sm:w-auto sm:flex-wrap sm:overflow-visible sm:pb-0">
                  <button
                    type="button"
                    aria-pressed={activeTournament === ALL_TOURNAMENTS}
                    onClick={() => {
                      setTournamentFilter(ALL_TOURNAMENTS);
                      setSelectedGroup("ALL");
                    }}
                    className="inline-flex min-h-8 shrink-0 items-center gap-1.5 border border-line bg-bg px-2.5 font-display text-xs font-semibold whitespace-nowrap text-muted transition-colors hover:border-line-strong hover:text-ink aria-pressed:border-gold aria-pressed:bg-gold/15 aria-pressed:text-gold"
                  >
                    <span>{t("ทั้งหมด")}</span>
                    <span className="font-mono text-[10px] opacity-80">{scopeGroupsCount}</span>
                  </button>
                  {tournamentSummaries.map((bucket) => {
                    const isActive = activeTournament === bucket.id;
                    const isNamed = bucket.tournament !== null;
                    return (
                      <button
                        key={bucket.id || "__none"}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => {
                          setTournamentFilter(bucket.id);
                          setSelectedGroup("ALL");
                        }}
                        className="inline-flex min-h-8 max-w-[200px] shrink-0 items-center gap-1.5 border border-line bg-bg px-2.5 font-display text-xs font-semibold whitespace-nowrap text-muted transition-colors hover:border-line-strong hover:text-ink aria-pressed:border-gold aria-pressed:bg-gold/15 aria-pressed:text-gold"
                      >
                        {isNamed && <Trophy className="size-3 shrink-0 text-gold" aria-hidden="true" />}
                        <span className="truncate">{bucket.tournament?.name ?? t("ไม่มีทัวร์นาเมนต์")}</span>
                        <span className="shrink-0 font-mono text-[10px] opacity-80">{bucket.groups.length}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <label className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                  <Trophy className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
                  <select
                    aria-label={t("ทัวร์นาเมนต์")}
                    className="h-8 min-w-0 max-w-xs border border-line-strong bg-bg px-2 font-display text-xs font-semibold text-ink focus:border-gold focus:outline-none"
                    value={activeTournament}
                    onChange={(event) => {
                      setTournamentFilter(event.target.value);
                      setSelectedGroup("ALL");
                    }}
                  >
                    <option value={ALL_TOURNAMENTS}>{t("ทุกทัวร์นาเมนต์")}</option>
                    <option value="">{t("ไม่มีทัวร์นาเมนต์")}</option>
                    {tournaments.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </select>
                </label>
              )
            )}
          </div>

          {showTeamHistory && uploaders.length > 0 && (
            <label className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
              <span className="hidden shrink-0 sm:inline">{t("กรองตามผู้บันทึก")}</span>
              <select
                aria-label={t("กรองตามผู้บันทึก")}
                className="min-h-8 min-w-0 border border-line-strong bg-bg px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-gold"
                value={activeUploader}
                onChange={(event) => setSelectedUploader(event.target.value)}
              >
                <option value="">{t("ผู้บันทึกทุกคน")}</option>
                {uploaders.map((name) => (
                  <option key={name} value={name}>
                    {name === UNKNOWN_UPLOADER ? t("ไม่ทราบผู้บันทึก") : `@${name}`}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {shownTeamError && <Alert className="m-2">{shownTeamError}</Alert>}
      {teamNotice && <p role="status" className="px-3 py-2 text-sm text-good">{teamNotice}</p>}
      {showTeamHistory && teamGames && teamGames.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel-2/60 px-3 py-1.5 sm:px-4 sm:py-2">
          <div className="relative min-w-[160px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim" aria-hidden="true" />
            <input
              type="text"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder={t("ค้นหาแมตช์ / ทีม / ฮีโร่…")}
              aria-label={t("ค้นหาแมตช์ / ทีม / ฮีโร่…")}
              className="h-8 w-full border border-line-strong bg-bg pr-8 pl-8 text-base text-ink placeholder:text-dim focus:border-gold focus:outline-none sm:text-xs"
            />
            {historySearch && (
              <button
                type="button"
                onClick={() => setHistorySearch("")}
                aria-label={t("ล้างคำค้นหา")}
                className="absolute top-1/2 right-0.5 grid size-7 -translate-y-1/2 place-items-center text-dim hover:text-ink"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      )}
      {showTeamHistory ? (
        <DraftHistoryTeamList
          teamGames={teamGames}
          teamError={shownTeamError}
          displayedTeamGroups={displayedTeamGroups}
          teamTournamentBuckets={teamTournamentBuckets}
          isTournamentExpanded={isTournamentExpanded}
          setCollapsedTournaments={setCollapsedTournaments}
          restrictedTeamTournaments={restrictedTeamTournaments}
          editableTeamSeriesKeys={editableTeamSeriesKeys}
          teamBusy={teamBusy}
          setNameEdit={setNameEdit}
          saveTeamNames={saveTeamNames}
          onRenameTeamTournament={onRenameTeamTournament}
          onSaveSeriesEdit={onSaveSeriesEdit}
          onDeleteTeamGame={onDeleteTeamGame}
          openSeriesShare={openSeriesShare}
          openSeriesEditor={openSeriesEditor}
          onLoadGame={onLoadGame}
          requestClose={requestClose}
          setConfirmState={confirmDelete}
          heroMap={heroMap}
          team={team}
          teamHistoryUsername={teamHistoryUsername}
          openShareCard={openShareCard}
        />
      ) : (
        <>
      {/* Series Filter & Search Bar */}
      {groups.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel-2/60 px-3 py-1.5 sm:px-4 sm:py-2">
          <div className="relative min-w-[160px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim" aria-hidden="true" />
            <input
              type="text"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder={t("ค้นหาแมตช์ / ทีม / ฮีโร่…")}
              aria-label={t("ค้นหาแมตช์ / ทีม / ฮีโร่…")}
              className="h-8 w-full border border-line-strong bg-bg pr-8 pl-8 text-base text-ink placeholder:text-dim focus:border-gold focus:outline-none sm:text-xs"
            />
            {historySearch && (
              <button
                type="button"
                onClick={() => setHistorySearch("")}
                aria-label={t("ล้างคำค้นหา")}
                className="absolute top-1/2 right-0.5 grid size-7 -translate-y-1/2 place-items-center text-dim hover:text-ink"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <label className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            <Layers className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
            <select
              value={activeGroup}
              onChange={(e) => setSelectedGroup(e.target.value)}
              aria-label={t("เลือกแมตช์")}
              className="h-8 max-w-[210px] border border-line-strong bg-bg px-2 font-display text-xs font-semibold text-ink focus:border-gold focus:outline-none sm:max-w-[260px]"
            >
              <option value="ALL">{t("ทั้งหมด ({0} เกม · {1})", totalPersonalGamesCount, formatMatchCount(t, groups.length))}</option>
              {groups.map((grp) => (
                <option key={grp.key} value={grp.key}>
                  {grp.name} ({grp.count})
                </option>
              ))}
            </select>
          </label>

          {activeGroup === "ALL" && historySearch.trim() === "" && displayedGroups.length > 1 && (
            <button
              type="button"
              onClick={() => {
                setExpandedGroups({});
                setExpandAllOverride(hasAnyCollapsedPersonalGroup);
              }}
              className="h-8 shrink-0 border border-line-strong bg-panel px-2.5 font-display text-[11px] font-semibold text-muted transition-colors hover:border-gold/60 hover:text-gold"
            >
              <StableButtonLabel
                message={hasAnyCollapsedPersonalGroup ? "ขยายทั้งหมด" : "ยุบทั้งหมด"}
                alternatives={["ขยายทั้งหมด", "ยุบทั้งหมด"]}
              />
            </button>
          )}
        </div>
      )}

      {/* Saved Games List Grouped by Tournament -> Series */}
      <div className="min-h-[240px] p-2.5 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:p-4">
        {games.length === 0 ? (
          <div className="flex h-52 flex-col items-center justify-center gap-2 border border-dashed border-line bg-bg/40 p-6 text-center text-dim">
            <History className="h-7 w-7 text-muted/60 lg:h-8 lg:w-8" />
            <p className="font-display text-sm font-semibold text-muted lg:text-base">{t("ยังไม่มีประวัติเกมที่บันทึกไว้ในระบบ")}</p>
            <p className="max-w-md text-xs text-dim lg:max-w-lg lg:text-sm">
              {t("กด “บันทึกผล” หลังจบดราฟต์ หรือกด “บันทึกกระดานปัจจุบัน” เพื่อเก็บเกมไว้ที่นี่")}
            </p>
          </div>
        ) : displayedGroups.length === 0 ? (
          <div className="flex h-40 flex-col items-center justify-center gap-2 border border-dashed border-line bg-bg/40 p-6 text-center text-muted">
            <Search className="size-6 text-dim" />
            <p className="text-xs sm:text-sm">{t("ไม่พบแมตช์หรือฮีโร่ที่ตรงกับคำค้นหา")}</p>
          </div>
        ) : (
          <DraftHistoryPersonalList
            personalTournamentBuckets={personalTournamentBuckets}
            isTournamentExpanded={isTournamentExpanded}
            setCollapsedTournaments={setCollapsedTournaments}
            onRenameTournament={onRenameTournament}
            setNameEdit={setNameEdit}
            onOpenNewSeries={onOpenNewSeries}
            requestClose={requestClose}
            tournaments={tournaments}
            isGroupExpanded={isGroupExpanded}
            setExpandedGroups={setExpandedGroups}
            onEditSeries={onEditSeries}
            team={team}
            teamBusy={teamBusy}
            setConfirmState={confirmDelete}
            onDeleteGroup={onDeleteGroup}
            onSetGameWinner={onSetGameWinner}
            onToggleGameLock={onToggleGameLock}
            onLoadGame={onLoadGame}
            onDeleteGame={onDeleteGame}
            heroMap={heroMap}
            openSeriesShare={openSeriesShare}
            openSeriesEditor={openSeriesEditor}
            updateTeamHistory={updateTeamHistory}
            openShareCard={openShareCard}
          />
        )}
      </div>
        </>
      )}
      </div>

      {/* Footer */}
      <DraftHistoryFooter
        showTeamHistory={showTeamHistory}
        teamGames={teamGames}
        personalHistoryLimit={personalHistoryLimit}
        games={games}
        historyLimit={historyLimit}
        clearing={clearing}
        requestClose={() => requestClose()}
      />

      <DraftHistoryOverlays
        confirmState={confirmState}
        onCancelConfirm={() => setConfirmState(null)}
        createTournamentOpen={createTournamentOpen}
        tournamentChoices={tournamentChoices}
        tournaments={tournaments}
        onCreateTournament={createTournament}
        onCloseCreateTournament={() => setCreateTournamentOpen(false)}
        nameEdit={nameEdit}
        onCloseNameEdit={() => setNameEdit(null)}
        toast={toast}
        onDismissToast={dismissToast}
        shareCardData={shareCardData}
        onCloseShareCard={() => setShareCardData(null)}
        seriesShareData={seriesShareData}
        onCloseSeriesShare={() => setSeriesShareData(null)}
      />
      {trashOpen && (
        <DraftHistoryTrash
          scope={showTeamHistory ? "team" : "personal"}
          heroMap={heroMap}
          onRestored={(restoredIds, session) => {
            if (session) onRestoreGames?.(restoredIds, session);
            else setTeamRevision((value) => value + 1);
          }}
          onClose={() => setTrashOpen(false)}
        />
      )}
      <DraftHistoryExportPicker
        open={exportPickerOpen}
        exportTitleId={exportTitleId}
        exportGroups={exportGroups}
        filteredExportGroups={filteredExportGroups}
        exportSearch={exportSearch}
        onExportSearchChange={setExportSearch}
        selectedExportGroups={selectedExportGroups}
        setSelectedExportGroups={setSelectedExportGroups}
        selectedExportGroupList={selectedExportGroupList}
        selectedExportGames={selectedExportGames}
        onToggleGroup={toggleExportGroup}
        onConfirm={handleConfirmExport}
        onClose={() => setExportPickerOpen(false)}
      />        </>
      )}
    </Modal>
  );
}
