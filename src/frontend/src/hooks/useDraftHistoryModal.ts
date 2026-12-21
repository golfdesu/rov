/** State, team history loading, export and import of the draft history dialog. */
import { formatMatchCount, useLanguage } from "../i18n/language";
import { type ChangeEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { deleteJson, getJson } from "../api/client";
import { loadGameLanes, withGameLanes } from "../api/gameLanes";
import {
  assignTeamSeriesTournaments,
  editTeamHistoryNotes,
  editTeamHistorySeries,
  getTeam,
  renameTeamHistoryTournament,
  shareTeamGame,
  teamErrorMessage,
  teamPath,
  type Team,
  type TeamGame,
} from "../api/team";
import { MAX_SERIES_GAMES } from "./useDraft";
import { maxImportGames, parseImportedDraftGames } from "../utils/draftImport";
import { usePlanCatalog } from "../utils/planCatalog";
import { trackTelemetryEvent } from "../utils/telemetry";
import type {
  DraftSessionPayload,
  GameNotesEdit,
  Hero,
  HistorySeriesEdit,
  RecordedDraftGame,
  TeamId,
  TournamentRef,
} from "../types/draft";
import { getGameSeriesGroup, getGameSeriesKey, getRecordedTeamNames, listTournaments } from "../utils/draft";
import type { DraftShareCardData } from "../utils/draftShareCard";
import { displayName } from "../utils/heroNames";
import { groupByTournament, groupHistoryEntries } from "../utils/historyGrouping";
import type { SeriesShareCardData } from "../utils/seriesShareCard";
import { shareTeamSeriesInChunks } from "../utils/teamHistoryShare";
import type { HistoryNameEditor } from "../types/historyNames";

export const UNKNOWN_UPLOADER = "?";

const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;

export const ALL_TOURNAMENTS = "*";

export interface DraftHistoryModalProps {
  games: RecordedDraftGame[];
  promoContent?: ReactNode;
  heroMap: Map<string, Hero>;
  hasCurrentDraftActions: boolean;
  onSaveCurrentSnapshot: () => boolean;
  onHistoryFullUpgrade?: () => void;
  teamHistoryUsername?: string;
  currentDraftSnapshot?: () => RecordedDraftGame;
  personalHistoryLimit?: number;
  onOpenNewSeries?: (tournament: TournamentRef | null, options: TournamentRef[]) => void;
  onAssignTournament?: (seriesKeys: ReadonlySet<string>, tournament: TournamentRef | null) => void;
  onRenameTournament?: (key: string, name: string) => void;
  onEditSeries?: (key: string, edit: HistorySeriesEdit) => void;
  onSwitchSeries?: (groupName: string) => void;
  onLoadGame: (game: RecordedDraftGame, source: "personal" | "team") => void;
  onSetGameWinner?: (id: string, winner?: TeamId) => void;
  onToggleGameLock?: (id: string) => void;
  onUpdateGameMeta?: (id: string, meta: GameNotesEdit) => void;
  onImportGames?: (
    games: RecordedDraftGame[],
  ) => { imported: number; skipped: number; remaining?: number; error?: "history_full" };
  onDeleteGame: (id: string) => void;
  onDeleteGroup: (groupName: string) => void;
  onClearAllSeries: () => Promise<boolean>;
  onRestoreGames?: (restoredIds: string[], session: DraftSessionPayload) => void;
  onClose: () => void;
}

function canEditTeamSeries(items: readonly TeamGame[], team: Team | null, username?: string) {
  return team?.is_owner || items.every(({ author }) => author === username);
}

export function useDraftHistoryModal({
  games,
  heroMap,
  onSaveCurrentSnapshot,
  onHistoryFullUpgrade,
  teamHistoryUsername,
  currentDraftSnapshot,
  personalHistoryLimit,
  onAssignTournament,
  onImportGames,
}: Pick<DraftHistoryModalProps, "games" | "heroMap" | "onSaveCurrentSnapshot" | "onHistoryFullUpgrade" | "teamHistoryUsername" | "currentDraftSnapshot" | "personalHistoryLimit" | "onAssignTournament" | "onImportGames">) {
  const { t, language } = useLanguage();
  const titleId = useId();
  const exportTitleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const manageRef = useRef<HTMLDivElement>(null);
  const manageButtonRef = useRef<HTMLButtonElement>(null);
  const manageMenuId = useId();
  const [manageOpen, setManageOpen] = useState(false);
  const [shareCardData, setShareCardData] = useState<DraftShareCardData | null>(null);
  const [seriesShareData, setSeriesShareData] = useState<SeriesShareCardData | null>(null);
  const [replayGame, setReplayGame] = useState<RecordedDraftGame | null>(null);
  const [clearStatus, setClearStatus] = useState<"idle" | "pending" | "failed">("idle");
  const clearing = clearStatus === "pending";
  const hasLockedGames = games.some((game) => game.locked);
  const [selectedGroup, setSelectedGroup] = useState<string>("ALL");
  const [tournamentFilter, setTournamentFilter] = useState(ALL_TOURNAMENTS);
  const [createTournamentOpen, setCreateTournamentOpen] = useState(false);
  const [nameEdit, setNameEdit] = useState<HistoryNameEditor | null>(null);
  const [historySearch, setHistorySearch] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [collapsedTournaments, setCollapsedTournaments] = useState<Record<string, boolean>>({});
  const [expandAllOverride, setExpandAllOverride] = useState<boolean | null>(null);
  const [team, setTeam] = useState<Team | null>(null);
  const [destination, setDestination] = useState<"personal" | "team">("personal");
  const [teamGames, setTeamGames] = useState<TeamGame[] | null>(null);
  const [selectedUploader, setSelectedUploader] = useState("");
  const [teamRevision, setTeamRevision] = useState(0);
  const [teamBusy, setTeamBusy] = useState(false);
  // Kept apart: every team action reloads the list, and that reload must not clear the action's own error.
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamLoadError, setTeamLoadError] = useState<string | null>(null);
  const [teamNotice, setTeamNotice] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [exportPickerOpen, setExportPickerOpen] = useState(false);
  const [selectedExportGroups, setSelectedExportGroups] = useState<Set<string>>(() => new Set());
  const [exportSearch, setExportSearch] = useState("");
  const [toast, setToast] = useState<{ title: string; detail: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const teamSnapshot = useRef<RecordedDraftGame | null>(null);
  const teamBusyRef = useRef(false);
  const lastTeamFocusRefreshRef = useRef(0);
  const translateRef = useRef(t);
  translateRef.current = t;

  useEffect(() => {
    if (!manageOpen) return;
    manageRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!manageRef.current?.contains(event.target as Node)) setManageOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [manageOpen]);

  function closeManage() {
    setManageOpen(false);
    manageButtonRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  function showToast(title: string, detail: string) {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ title, detail });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 4000);
  }

  function dismissToast() {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }

  function openShareCard(game: RecordedDraftGame, seriesLabel?: string, isTeamHistory = false) {
    const contextParts = [
      seriesLabel?.trim() || getGameSeriesGroup(game),
      game.gameName?.trim(),
    ].filter((part): part is string => Boolean(part));
    const winnerSide = game.winner
      ? game.winner === game.blueSideTeam ? "blue" : "red"
      : undefined;

    setShareCardData({
      mode: "draft",
      blueTeamName: game.blueTeamName,
      redTeamName: game.redTeamName,
      blueBans: game.blueBans,
      redBans: game.redBans,
      bluePicks: game.bluePicks,
      redPicks: game.redPicks,
      pickLanes: withGameLanes([game])[0]!.pickLanes,
      blueWinRate: null,
      gameLabel: t("เกม {0}", game.gameNumber),
      contextLabel: contextParts.join(" · "),
      winnerSide,
      inProgress: !game.winner && (game.bluePicks.length < 5 || game.redPicks.length < 5),
      isTeamHistory,
      heroMap,
      language,
    });
    // Games saved without lanes get them from the server a moment later; without a reply the card stays as it is.
    loadGameLanes([game], new AbortController().signal).then(
      (loaded) => {
        if (!loaded) return;
        const { pickLanes } = withGameLanes([game])[0]!;
        setShareCardData((card) => (card?.bluePicks === game.bluePicks ? { ...card, pickLanes } : card));
      },
      () => {},
    );
  }
  const showTeamHistory = team !== null && destination === "team";
  const shownTeamError = teamError ?? (showTeamHistory ? teamLoadError : null);
  const uploaders = useMemo(() => {
    const names = new Set(teamGames?.map(({ author }) => author));
    const sorted = [...names].filter((name): name is string => name !== null).sort();
    if (names.has(null)) sorted.push(UNKNOWN_UPLOADER);
    return sorted;
  }, [teamGames]);
  const activeUploader = uploaders.includes(selectedUploader) ? selectedUploader : "";
  const tournaments = useMemo(
    () => listTournaments(showTeamHistory ? teamGames?.map(({ game }) => game) ?? [] : games),
    [showTeamHistory, teamGames, games],
  );
  const selectedTournament = tournaments.find(({ id }) => id === tournamentFilter) ?? null;
  const activeTournament = selectedTournament?.id ?? (tournamentFilter === "" ? "" : ALL_TOURNAMENTS);
  const teamGroups = useMemo(() => groupHistoryEntries(teamGames ?? [], ({ game }) => game), [teamGames]);
  const personalGroups = useMemo(() => groupHistoryEntries(games, (game) => game), [games]);
  const editableTeamSeries = useMemo(
    () => teamGroups.filter(({ items }) => canEditTeamSeries(items, team, teamHistoryUsername)),
    [teamGroups, team, teamHistoryUsername],
  );
  const editableTeamSeriesKeys = useMemo(
    () => new Set(editableTeamSeries.map((g) => g.key)),
    [editableTeamSeries],
  );
  const tournamentChoices = showTeamHistory ? editableTeamSeries : onAssignTournament ? personalGroups : [];
  const restrictedTeamTournaments = useMemo(() => {
    const restricted = new Set<string>();
    if (!team?.is_owner) {
      for (const { author, game } of teamGames ?? []) {
        if (author !== teamHistoryUsername && game.tournament) restricted.add(game.tournament.id);
      }
    }
    return restricted;
  }, [team, teamGames, teamHistoryUsername]);
  const displayedTeamGroups = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return teamGroups
      .filter((group) => activeTournament === ALL_TOURNAMENTS || (group.tournament?.id ?? "") === activeTournament)
      .map((group) => {
        const groupMatches = !q || group.name.toLowerCase().includes(q) || group.tournament?.name.toLowerCase().includes(q);
        return {
          ...group,
          visibleItems: group.items.filter(({ author, game }) => {
            if (activeUploader && (author ?? UNKNOWN_UPLOADER) !== activeUploader) return false;
            if (groupMatches) return true;
            if (game.gameName?.toLowerCase().includes(q) || game.blueTeamName.toLowerCase().includes(q) || game.redTeamName.toLowerCase().includes(q)) return true;
            if (game.notes?.toLowerCase().includes(q) || game.tags?.some((tag) => tag.toLowerCase().includes(q))) return true;
            return (
              game.bluePicks.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
              game.redPicks.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
              game.blueBans.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
              game.redBans.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q))
            );
          }),
        };
      })
      .filter(({ visibleItems }) => visibleItems.length > 0);
  }, [activeTournament, activeUploader, teamGroups, historySearch]);
  const historyLimit = personalHistoryLimit ?? MAX_SERIES_GAMES;
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);
  const { limits: planLimits } = usePlanCatalog();
  // Guests keep their games on this device only, so nothing can bring a deleted one back.
  const hasTrash = Boolean(teamHistoryUsername);
  const trashNote = !hasTrash ? "" : t(
    showTeamHistory || !onHistoryFullUpgrade
      ? "กู้คืนได้ภายใน {0} วันที่เมนู จัดการ > ถังขยะ"
      : "แพ็ก Pro, Duo หรือ Business กู้คืนได้ภายใน {0} วัน",
    planLimits.trash_retention_days,
  );
  const confirmDelete = (state: typeof confirmState) =>
    setConfirmState(state && { ...state, message: `${state.message} ${trashNote}`.trim() });

  useEffect(() => {
    if (!teamHistoryUsername) return;
    const ctrl = new AbortController();
    getTeam(ctrl.signal)
      .then(({ team }) => {
        if (!ctrl.signal.aborted) setTeam(team?.tier === "business" ? team : null);
      })
      .catch(() => {
        // Keep previously loaded team state on transient network failure.
      });
    return () => ctrl.abort();
  }, [teamHistoryUsername]);

  useEffect(() => {
    if (!teamHistoryUsername) return;
    const refresh = () => {
      if (teamBusyRef.current) return;
      const now = Date.now();
      if (now - lastTeamFocusRefreshRef.current < 15_000) return;
      lastTeamFocusRefreshRef.current = now;
      setTeamRevision((value) => value + 1);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [teamHistoryUsername]);

  useEffect(() => {
    if (!showTeamHistory) return;
    const ctrl = new AbortController();
    getJson<TeamGame[]>(`${teamPath}/history`, ctrl.signal)
      .then((games) => {
        if (ctrl.signal.aborted) return;
        setTeamGames(games);
        setTeamLoadError(null);
      })
      .catch((error: unknown) => {
      if (!ctrl.signal.aborted) {
        setTeamGames(null);
        setTeamLoadError(translateRef.current(teamErrorMessage(error)));
      }
    });
    return () => ctrl.abort();
  }, [showTeamHistory, teamRevision]);

  async function updateTeamHistory<T = void>(
    operation: () => Promise<T>,
    success?: string | ((result: T) => string),
  ) {
    teamBusyRef.current = true;
    setTeamBusy(true);
    setTeamError(null);
    setTeamNotice(null);
    try {
      const result = await operation();
      if (success) {
        setTeamNotice(typeof success === "function" ? success(result) : success);
      }
    } catch (error) {
      setTeamError(t(teamErrorMessage(error)));
    } finally {
      teamBusyRef.current = false;
      setTeamRevision((value) => value + 1);
      setTeamBusy(false);
    }
  }

  async function onRenameTeamTournament(gameId: number, name: string) {
    await renameTeamHistoryTournament(gameId, name);
  }

  async function onSaveSeriesEdit(anchorId: number, edit: HistorySeriesEdit) {
    await editTeamHistorySeries(anchorId, edit);
  }

  async function onSaveTeamGameNotes(gameId: number, edit: GameNotesEdit) {
    await editTeamHistoryNotes(gameId, edit);
    setTeamRevision((value) => value + 1);
  }

  function onDeleteTeamGame(id: number) {
    void updateTeamHistory(() => deleteJson<void>(`${teamPath}/history/${id}`));
  }

  function openSeriesShare(
    seriesTitle: string, tournament: TournamentRef | null, games: readonly RecordedDraftGame[], isTeamHistory: boolean,
  ) {
    const sorted = [...games].sort((a, b) => a.gameNumber - b.gameNumber);
    if (!sorted.length) return;
    setSeriesShareData({
      seriesTitle,
      tournamentName: tournament?.name,
      ...getRecordedTeamNames(sorted[0]),
      games: sorted,
      showBans: true,
      isTeamHistory,
      heroMap,
      language,
    });
  }

  async function createTournament(keys: ReadonlySet<string>, tournament: TournamentRef) {
    if (showTeamHistory) {
      const anchors = editableTeamSeries.filter(({ key }) => keys.has(key)).map(({ items }) => items[0].id);
      await assignTeamSeriesTournaments(anchors, tournament);
      setTeamGames((current) => current?.map((entry) => keys.has(getGameSeriesKey(entry.game))
        ? { ...entry, game: { ...entry.game, tournament } }
        : entry) ?? null);
      setTeamError(null);
      setTeamNotice(null);
      setTeamRevision((value) => value + 1);
      setSelectedUploader("");
    } else {
      onAssignTournament?.(keys, tournament);
    }
    setTournamentFilter(tournament.id);
    setSelectedGroup("ALL");
    setHistorySearch("");
  }

  async function saveTeamNames(action: () => Promise<void>) {
    await action();
    setTeamError(null);
    setTeamNotice(null);
    setTeamRevision((revision) => revision + 1);
  }

  function openSeriesEditor(
    seriesTitle: string, gameName: string | null, game: RecordedDraftGame, onSave: (edit: HistorySeriesEdit) => void | Promise<void>,
  ) {
    setNameEdit({
      target: "series",
      current: { seriesTitle, gameName, ...getRecordedTeamNames(game) },
      tournament: game.tournament ?? null,
      tournamentOptions: tournaments,
      onSave,
    });
  }

  function saveSnapshot() {
    if (!showTeamHistory || !team || !currentDraftSnapshot) {
      const saved = onSaveCurrentSnapshot();
      if (!saved && games.length >= historyLimit && onHistoryFullUpgrade) {
        setTeamError(null);
        onHistoryFullUpgrade();
        return;
      }
      setTeamError(saved ? null : t("ประวัติส่วนตัวเต็มแล้ว ลบเกมเดิมก่อนบันทึก"));
      return;
    }
    const game = teamSnapshot.current ?? currentDraftSnapshot();
    teamSnapshot.current = game;
    void updateTeamHistory(() => shareTeamGame(team, game.id, game), t("บันทึกลงประวัติทีมแล้ว"));
  }

  const teamExportGroups = useMemo(
    () => teamGroups.map((grp) => ({ ...grp, items: grp.items.map((entry) => entry.game) })),
    [teamGroups],
  );
  const exportGroups = showTeamHistory ? teamExportGroups : personalGroups;

  const filteredExportGroups = useMemo(() => {
    const q = exportSearch.trim().toLowerCase();
    if (!q) return exportGroups;
    return exportGroups.filter((grp) => {
      if (grp.name.toLowerCase().includes(q) || grp.tournament?.name.toLowerCase().includes(q)) return true;
      return grp.items.some((g) => {
        if (g.gameName?.toLowerCase().includes(q) || g.blueTeamName.toLowerCase().includes(q) || g.redTeamName.toLowerCase().includes(q)) {
          return true;
        }
        return (
          g.bluePicks.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
          g.redPicks.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
          g.blueBans.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
          g.redBans.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q))
        );
      });
    });
  }, [exportGroups, exportSearch]);

  const selectedExportGroupList = useMemo(
    () => exportGroups.filter((grp) => selectedExportGroups.has(grp.key)),
    [exportGroups, selectedExportGroups],
  );
  const selectedExportGames = useMemo(
    () => selectedExportGroupList.flatMap((grp) => grp.items),
    [selectedExportGroupList],
  );

  function openExportPicker() {
    setExportSearch("");
    setSelectedExportGroups(
      exportGroups.length === 1 ? new Set([exportGroups[0].key]) : new Set(),
    );
    setExportPickerOpen(true);
  }

  function toggleExportGroup(groupName: string) {
    setSelectedExportGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupName)) next.delete(groupName);
      else next.add(groupName);
      return next;
    });
  }

  function handleConfirmExport() {
    if (selectedExportGames.length === 0) return;
    const blob = new Blob([JSON.stringify(selectedExportGames, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const dateTag = new Date().toISOString().slice(0, 10);
    const scope = showTeamHistory ? "team" : "personal";
    const selectedNames = selectedExportGroupList.map((grp) => grp.name);
    const slug =
      selectedNames.length === 1
        ? selectedNames[0]
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")
        : "";
    const filename = slug
      ? `minidraft-${scope}-${slug}-${dateTag}.json`
      : `minidraft-${scope}-history-${dateTag}.json`;
    const seriesCount = selectedExportGroupList.length;
    const gameCount = selectedExportGames.length;
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setExportPickerOpen(false);
    trackTelemetryEvent("feat_history_export");
    showToast(
      t("ส่งออก JSON สำเร็จ"),
      `${t("ส่งออกแล้ว {0} ({1} เกม)", formatMatchCount(t, seriesCount), gameCount)} · ${filename}`,
    );
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setTeamError(null);
    setTeamNotice(null);
    try {
      if (file.size > MAX_IMPORT_FILE_BYTES) {
        setTeamError(t("ไฟล์มีขนาดใหญ่เกินไป (สูงสุด 2 MB)"));
        return;
      }
      const text = await file.text();
      const parsedJson: unknown = JSON.parse(text);
      const validHeroNames = new Set(heroMap.keys());
      const parsedResult = parseImportedDraftGames(parsedJson, validHeroNames);
      if (!parsedResult.ok) {
        if (parsedResult.error === "too_many_games") {
          setTeamError(t("ไฟล์มีจำนวนเกมเกินกำหนด (สูงสุด {0} เกม)", maxImportGames()));
          return;
        }
        const msgMap = {
          invalid_hero: "พบชื่อฮีโร่ที่ไม่ถูกต้องในไฟล์ JSON",
          duplicate_hero: "พบฮีโร่ซ้ำกันภายในเกมเดียวกันในไฟล์ JSON",
          out_of_bounds: "จำนวนช่องเลือก/แบน หรือค่าตัวเลขในไฟล์เกินขอบเขตที่ระบบรองรับ",
          invalid_format: "ไฟล์ JSON ไม่ถูกต้องหรือไม่พบข้อมูลเกม",
        } as const;
        setTeamError(t(msgMap[parsedResult.error]));
        return;
      }
      const parsedGames = parsedResult.games;
      if (showTeamHistory && team) {
        await updateTeamHistory(() => shareTeamSeriesInChunks(team, parsedGames), ({ copied, skipped }) => {
          trackTelemetryEvent("feat_history_import");
          const msg =
            copied === 0
              ? t("เกมทั้งหมดในไฟล์มีอยู่ในประวัติทีมแล้ว")
              : skipped > 0
                ? t("นำเข้าประวัติทีมแล้ว {0} เกม (มีอยู่แล้ว {1} เกม)", copied, skipped)
                : t("นำเข้าประวัติทีมแล้ว {0} เกม", copied);
          showToast(t("นำเข้า JSON สำเร็จ"), msg);
          return msg;
        });
        return;
      }
      if (!onImportGames) return;
      const res = onImportGames(parsedGames);
      if (res.error === "history_full") {
        setTeamError(
          t(
            "โควตาประวัติส่วนตัวไม่พอ (เหลือ {0} เกม แต่ไฟล์มี {1} เกมใหม่)",
            res.remaining ?? 0,
            parsedGames.length - res.skipped,
          ),
        );
        return;
      }
      trackTelemetryEvent("feat_history_import");
      const msg =
        res.imported === 0
          ? t("เกมทั้งหมดในไฟล์มีอยู่ในประวัติส่วนตัวแล้ว")
          : res.skipped > 0
            ? t("นำเข้าประวัติส่วนตัวแล้ว {0} เกม (มีอยู่แล้ว {1} เกม)", res.imported, res.skipped)
            : t("นำเข้าประวัติส่วนตัวแล้ว {0} เกม", res.imported);
      setTeamNotice(msg);
      showToast(t("นำเข้า JSON สำเร็จ"), msg);
    } catch {
      setTeamError(t("ไฟล์ JSON ไม่ถูกต้องหรือไม่พบข้อมูลเกม"));
    } finally {
      event.target.value = "";
    }
  }

  const groups = useMemo(() => personalGroups
    .filter((group) => activeTournament === ALL_TOURNAMENTS || (group.tournament?.id ?? "") === activeTournament),
  [activeTournament, personalGroups]);

  // If currently selected group no longer exists (e.g. deleted), revert to "ALL"
  const activeGroup =
    selectedGroup === "ALL" || groups.some((grp) => grp.key === selectedGroup)
      ? selectedGroup
      : "ALL";

  const displayedGroups = useMemo(() => {
    const byGroup = activeGroup === "ALL" ? groups : groups.filter((grp) => grp.key === activeGroup);
    const q = historySearch.trim().toLowerCase();
    if (!q) return byGroup;
    return byGroup.filter((grp) => {
      if (grp.name.toLowerCase().includes(q) || grp.tournament?.name.toLowerCase().includes(q)) return true;
      return grp.items.some((g) => {
        if (g.gameName?.toLowerCase().includes(q) || g.blueTeamName.toLowerCase().includes(q) || g.redTeamName.toLowerCase().includes(q)) return true;
        return (
          g.bluePicks.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
          g.redPicks.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
          g.blueBans.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q)) ||
          g.redBans.some((h) => h.toLowerCase().includes(q) || displayName(h).toLowerCase().includes(q))
        );
      });
    });
  }, [groups, activeGroup, historySearch]);

  const scopeGroupsCount = showTeamHistory ? teamGroups.length : personalGroups.length;
  const tournamentSummaries = useMemo(
    () => (showTeamHistory ? groupByTournament(teamGroups) : groupByTournament(personalGroups)),
    [showTeamHistory, teamGroups, personalGroups],
  );
  const personalTournamentBuckets = useMemo(() => groupByTournament(displayedGroups), [displayedGroups]);
  const teamTournamentBuckets = useMemo(() => groupByTournament(displayedTeamGroups), [displayedTeamGroups]);
  const firstVisibleSeriesKey = personalTournamentBuckets[0]?.groups[0]?.key ?? null;
  const totalPersonalGamesCount = useMemo(() => groups.reduce((sum, g) => sum + g.count, 0), [groups]);

  const isTournamentExpanded = (id: string, bucketCount: number): boolean => {
    if (activeTournament !== ALL_TOURNAMENTS || (!showTeamHistory && historySearch.trim() !== "") || bucketCount <= 1) return true;
    return !(collapsedTournaments[id] ?? false);
  };

  const isGroupExpanded = (groupName: string): boolean => {
    if (activeGroup !== "ALL" || historySearch.trim() !== "") return true;
    if (groupName in expandedGroups) return expandedGroups[groupName];
    if (expandAllOverride !== null) return expandAllOverride;
    return displayedGroups.length <= 3 || groupName === firstVisibleSeriesKey;
  };
  const hasAnyCollapsedPersonalGroup = useMemo(
    () => displayedGroups.some((grp) => !isGroupExpanded(grp.key)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mirrors exact expand rules for displayedGroups
    [displayedGroups, activeGroup, historySearch, expandedGroups, expandAllOverride, firstVisibleSeriesKey],
  );

  return {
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
    replayGame,
    setReplayGame,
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
    onSaveTeamGameNotes,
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
  };
}
