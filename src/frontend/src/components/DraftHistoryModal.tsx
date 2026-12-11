import { StableButtonLabel } from "./StableButtonLabel";
import { formatMatchCount, useLanguage } from "../i18n/language";
import {
  BookmarkPlus,
  ChevronDown,
  Clock,
  Copy,
  Download,
  History,
  Layers,
  Lock,
  MoreVertical,
  PlusCircle,
  Search,
  Share2,
  Trash2,
  Trophy,
  Unlock,
  Upload,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { type ChangeEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { deleteJson, getJson } from "../api/client";
import { assignTeamSeriesTournaments, editTeamHistorySeries, getTeam, renameTeamHistoryTournament, shareTeamGame, teamErrorMessage, teamPath, type Team, type TeamGame } from "../api/team";
import { MAX_SERIES_GAMES, parseImportedDraftGames } from "../hooks/useDraft";
import type { Hero, HistorySeriesEdit, RecordedDraftGame, TeamId, TournamentRef } from "../types/draft";
import { getGameSeriesGroup, getGameSeriesKey, getRecordedTeamNames, listTournaments } from "../utils/draft";
import type { DraftShareCardData } from "../utils/draftShareCard";
import { displayName } from "../utils/heroNames";
import { groupByTournament, groupHistoryEntries } from "../utils/historyGrouping";
import type { SeriesShareCardData } from "../utils/seriesShareCard";
import { shareTeamSeriesInChunks } from "../utils/teamHistoryShare";
import { Alert } from "./Alert";
import { DraftHistoryExportPicker } from "./history/DraftHistoryExportPicker";
import { DraftHistoryFooter } from "./history/DraftHistoryFooter";
import { DraftHistoryOverlays } from "./history/DraftHistoryOverlays";
import { DraftHeroPreview, ShareSeriesButton } from "./history/DraftHistoryPreviews";
import { DraftHistoryTeamList } from "./history/DraftHistoryTeamList";
import { Modal } from "./Modal";
import { RenameHistoryButton, type HistoryNameEditor } from "./RenameHistoryItemDialog";

const historyMenuItemClass = "flex min-h-9 w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left font-display text-xs font-semibold hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50";

const UNKNOWN_UPLOADER = "?";
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const ALL_TOURNAMENTS = "*";

interface DraftHistoryModalProps {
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
  onImportGames?: (
    games: RecordedDraftGame[],
  ) => { imported: number; skipped: number; remaining?: number; error?: "history_full" };
  onDeleteGame: (id: string) => void;
  onDeleteGroup: (groupName: string) => void;
  onClearAllSeries: () => Promise<boolean>;
  onClose: () => void;
}

function canEditTeamSeries(items: readonly TeamGame[], team: Team | null, username?: string) {
  return team?.is_owner || items.every(({ author }) => author === username);
}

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
  onClose,
}: DraftHistoryModalProps) {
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
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamNotice, setTeamNotice] = useState<string | null>(null);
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
      pickLanes: game.pickLanes,
      blueWinRate: null,
      gameLabel: t("เกม {0}", game.gameNumber),
      contextLabel: contextParts.join(" · "),
      winnerSide,
      inProgress: !game.winner && (game.bluePicks.length < 5 || game.redPicks.length < 5),
      isTeamHistory,
      heroMap,
      language,
    });
  }
  const showTeamHistory = team !== null && destination === "team";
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

  useEffect(() => {
    if (!teamHistoryUsername) return;
    const ctrl = new AbortController();
    getTeam(ctrl.signal)
      .then(({ team }) => {
        if (!ctrl.signal.aborted) setTeam(team?.tier === "team_pro" ? team : null);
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
    getJson<TeamGame[]>(`${teamPath}/history`, ctrl.signal).then(setTeamGames).catch((error: unknown) => {
      if (!ctrl.signal.aborted) {
        setTeamGames(null);
        setTeamError(translateRef.current(teamErrorMessage(error)));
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
        const msgMap = {
          too_many_games: "ไฟล์มีจำนวนเกมเกินกำหนด (สูงสุด 500 เกม)",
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
                        setConfirmState({
                          title: t("รีเซ็ตประวัติทั้งแมตช์?"),
                          message: t("ล้างประวัติแมตช์, Global Ban และกระดานปัจจุบันทั้งหมดเพื่อเริ่มแมตช์ใหม่? (ไม่สามารถย้อนกลับได้)"),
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
      {teamError && <Alert className="m-2">{teamError}</Alert>}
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
          teamError={teamError}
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
          setConfirmState={setConfirmState}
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
          <div className="flex flex-col gap-3.5">
            {personalTournamentBuckets.map((bucket) => {
                const tKey = `personal:${bucket.id || "__none"}`;
                const tExpanded = isTournamentExpanded(tKey, personalTournamentBuckets.length);
                const isNamed = bucket.tournament !== null;
                return (
                  <section
                    key={tKey}
                    className={isNamed
                      ? "border border-gold/35 border-l-2 border-l-gold bg-panel/40"
                      : "border border-line bg-panel/25"}
                  >
                    <div className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${isNamed ? "border-b border-gold/25 bg-gradient-to-r from-gold/12 via-gold/5 to-transparent" : "border-b border-line bg-panel-2/40"}`}>
                      <button
                        type="button"
                        aria-expanded={tExpanded}
                        onClick={() => setCollapsedTournaments((prev) => ({ ...prev, [tKey]: tExpanded }))}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <ChevronDown
                          className={`size-4 shrink-0 transition-transform ${isNamed ? "text-gold" : "text-muted"} ${tExpanded ? "rotate-0" : "-rotate-90"}`}
                          aria-hidden="true"
                        />
                        {isNamed
                          ? <Trophy className="size-4 shrink-0 text-gold" aria-hidden="true" />
                          : <Layers className="size-3.5 shrink-0 text-muted" aria-hidden="true" />}
                        <h3 className={`min-w-0 truncate font-display text-xs font-extrabold tracking-wide sm:text-sm ${isNamed ? "text-gold" : "text-muted"}`}>
                          {bucket.tournament?.name ?? t("ไม่สังกัดทัวร์นาเมนต์")}
                        </h3>
                        <span className="shrink-0 border border-line bg-bg/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink sm:px-2">
                          <span className="sm:hidden">{bucket.groups.length}s·{bucket.gameCount}g</span>
                          <span className="hidden sm:inline">{t("{0} · {1} เกม", formatMatchCount(t, bucket.groups.length), bucket.gameCount)}</span>
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        {onRenameTournament && bucket.tournament && (
                          <RenameHistoryButton target="tournament"
                            onClick={() => {
                              const tournament = bucket.tournament;
                              if (!tournament) return;
                              setNameEdit({
                                target: "tournament",
                                currentName: tournament.name,
                                onSave: (name) => onRenameTournament(tournament.id, name),
                              });
                            }} />
                        )}
                        {onOpenNewSeries && bucket.tournament && (
                          <button
                            type="button"
                            onClick={() => requestClose(() => onOpenNewSeries(bucket.tournament, tournaments))}
                            title={t("เริ่มแมตช์ใหม่ในทัวร์นาเมนต์นี้")}
                            aria-label={t("เริ่มแมตช์ใหม่ในทัวร์นาเมนต์นี้")}
                            className="inline-flex h-8 items-center gap-1 border border-gold/50 bg-gold/10 px-2 font-display text-[11px] font-bold text-gold hover:bg-gold hover:text-bg"
                          >
                            <PlusCircle className="size-3.5" aria-hidden="true" />
                            <span className="hidden sm:inline">{t("+ แมตช์ใหม่")}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {tExpanded && (
                      <div className="flex flex-col gap-2.5 p-2.5 sm:p-3">
                        {bucket.groups.map((grp) => {
                          const expanded = isGroupExpanded(grp.key);
                          const { aWins, bWins } = grp;
                          return (
                            <div key={grp.key} className="flex flex-col gap-2.5 border border-line bg-panel/75 p-2.5 sm:p-3">
                              {/* Group Section Header */}
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <button
                                  type="button"
                                  aria-expanded={expanded}
                                  onClick={() =>
                                    setExpandedGroups((prev) => ({
                                      ...prev,
                                      [grp.key]: !expanded,
                                    }))
                                  }
                                  className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-left"
                                >
                                  <ChevronDown
                                    className={`size-4 shrink-0 text-gold transition-transform ${expanded ? "rotate-0" : "-rotate-90"}`}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate border border-gold/60 bg-gold/15 px-2 py-0.5 font-display text-xs font-bold text-gold lg:text-sm">
                                    {grp.name}
                                  </span>
                                  <span className="shrink-0 font-mono text-xs text-muted">
                                    ({grp.count})
                                  </span>
                                  {aWins + bWins > 0 && (
                                    <span className="shrink-0 border border-line bg-bg px-1.5 py-0.5 font-mono text-[11px] font-bold text-ink">
                                      {aWins}-{bWins}
                                    </span>
                                  )}
                                  {grp.latestTimestamp && (
                                    <span className="hidden shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11px] text-dim md:flex">
                                      <Clock className="h-3 w-3" />
                                      {grp.latestTimestamp}
                                    </span>
                                  )}
                                </button>

                                <div className="flex flex-wrap items-center gap-1">
                                  <ShareSeriesButton onClick={() => openSeriesShare(grp.name, grp.tournament, grp.items, false)} />
                                  {onEditSeries && (
                                    <RenameHistoryButton target="series"
                                      onClick={() => openSeriesEditor(grp.name, grp.commonGameName, grp.items[0], (edit) => onEditSeries(grp.key, edit))} />
                                  )}
                                  {team && (
                                    <button
                                      type="button"
                                      disabled={teamBusy}
                                      onClick={() => {
                                        const orderedGames = [...grp.items].sort((a, b) => a.gameNumber - b.gameNumber);
                                        void updateTeamHistory(
                                          () => shareTeamSeriesInChunks(team, orderedGames),
                                          ({ copied, skipped }) =>
                                            copied === 0
                                              ? t("แมตช์นี้ถูกคัดลอกเข้าประวัติทีมครบแล้ว")
                                              : skipped > 0
                                                ? t("คัดลอกเข้าประวัติทีมแล้ว {0} เกม (มีอยู่แล้ว {1} เกม)", copied, skipped)
                                                : t("คัดลอกแมตช์เข้าประวัติทีมแล้ว ({0} เกม)", copied),
                                        );
                                      }}
                                      title={t("คัดลอกแมตช์ \"{0}\" ({1} เกม) เข้าประวัติทีม", grp.name, grp.count)}
                                      aria-label={t("คัดลอกแมตช์ \"{0}\" ({1} เกม) เข้าประวัติทีม", grp.name, grp.count)}
                                      className="inline-flex h-8 w-8 items-center justify-center gap-1 border border-line bg-bg font-display text-xs font-semibold text-muted transition-colors enabled:hover:border-gold/50 enabled:hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50 lg:w-auto lg:px-2"
                                    >
                                      <Copy className="size-3.5 shrink-0" aria-hidden="true" />
                                      <span className="hidden lg:inline"><StableButtonLabel message="คัดลอกเข้าทีม" /></span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={grp.items.some((g) => Boolean(g.locked))}
                                    onClick={() =>
                                      setConfirmState({
                                        title: t("ลบประวัติกลุ่ม \"{0}\"?", grp.name),
                                        message: t("ต้องการลบประวัติทั้งหมดของกลุ่ม \"{0}\" ({1} เกม) ออกจากระบบหรือไม่?", grp.name, grp.count),
                                        confirmLabel: "ลบกลุ่มนี้",
                                        onConfirm: () => {
                                          setConfirmState(null);
                                          onDeleteGroup(grp.key);
                                        },
                                      })
                                    }
                                    title={t(
                                      grp.items.some((g) => Boolean(g.locked))
                                        ? "มีเกมที่ถูกล็อกอยู่ในแมตช์นี้ ปลดล็อกก่อนลบ"
                                        : "ลบประวัติเฉพาะกลุ่ม {0}",
                                      grp.name,
                                    )}
                                    aria-label={t("ลบประวัติเฉพาะกลุ่ม {0}", grp.name)}
                                    className="inline-flex h-8 w-8 items-center justify-center gap-1 border border-red/40 bg-bg font-display text-xs font-semibold text-red transition-colors enabled:hover:bg-red enabled:hover:text-ink disabled:cursor-not-allowed disabled:opacity-35 xl:w-auto xl:px-2"
                                  >
                                    <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
                                    <span className="hidden xl:inline"><StableButtonLabel message="ลบเฉพาะกลุ่มนี้" /></span>
                                  </button>
                                </div>
                              </div>

                              {/* Games in this Group */}
                              {expanded && <div className="flex flex-col gap-2.5 border-t border-line pt-2.5">
                                {grp.items.map((g) => {
                                  const blueTeamId: TeamId = g.blueSideTeam;
                                  const redTeamId: TeamId = g.blueSideTeam === "A" ? "B" : "A";
                                  const isGameLocked = Boolean(g.locked);
                                  return (
                                    <div
                                      key={g.id}
                                      className={`flex flex-col gap-2.5 border p-3 transition-colors ${
                                        isGameLocked
                                          ? "border-gold/35 bg-panel-2/75"
                                          : "border-line bg-panel-2/60 hover:border-line-strong"
                                      }`}
                                    >
                                      {/* Top Bar: Game Number, Teams, Winner, Actions */}
                                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="border border-line-strong bg-panel-2 px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-ink lg:text-sm">
                                            GAME {g.gameNumber}
                                          </span>
                                          {g.gameName && <span className="min-w-0 font-display text-xs font-bold break-words text-ink lg:text-sm">{g.gameName}</span>}
                                          <span className="font-display text-xs font-bold text-blue lg:text-sm">{g.blueTeamName} (BLUE)</span>
                                          <span className="font-mono text-[11px] text-dim lg:text-xs">vs</span>
                                          <span className="font-display text-xs font-bold text-red lg:text-sm">{g.redTeamName} (RED)</span>
                                          <span className="flex items-center gap-1 font-mono text-[11px] text-dim lg:text-xs">
                                            <Clock className="h-3 w-3 lg:h-3.5 lg:w-3.5" />
                                            {g.timestamp}
                                          </span>
                                          {onSetGameWinner && (
                                            <div title={isGameLocked ? t("ปลดล็อกเกมนี้ก่อนเปลี่ยนผู้ชนะ") : "WINNER"} className="inline-flex items-center gap-1 border border-line bg-bg px-1.5 py-0.5 lg:px-2">
                                              <Trophy className="h-3 w-3 text-gold lg:h-3.5 lg:w-3.5" aria-hidden="true" />
                                              <button
                                                type="button"
                                                disabled={isGameLocked}
                                                onClick={() =>
                                                  onSetGameWinner(g.id, g.winner === blueTeamId ? undefined : blueTeamId)
                                                }
                                                className={`inline-flex min-h-6 min-w-7 max-w-[96px] items-center justify-center px-1.5 py-0.5 font-display text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 lg:px-2 lg:text-xs ${
                                                  g.winner === blueTeamId
                                                    ? "bg-blue text-bg"
                                                    : "text-blue enabled:hover:bg-blue/15"
                                                }`}
                                              >
                                                <span className="truncate">{g.blueTeamName}</span>
                                              </button>
                                              <button
                                                type="button"
                                                disabled={isGameLocked}
                                                onClick={() =>
                                                  onSetGameWinner(g.id, g.winner === redTeamId ? undefined : redTeamId)
                                                }
                                                className={`inline-flex min-h-6 min-w-7 max-w-[96px] items-center justify-center px-1.5 py-0.5 font-display text-[10px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 lg:px-2 lg:text-xs ${
                                                  g.winner === redTeamId
                                                    ? "bg-red text-bg"
                                                    : "text-red enabled:hover:bg-red/15"
                                                }`}
                                              >
                                                <span className="truncate">{g.redTeamName}</span>
                                              </button>
                                            </div>
                                          )}
                                        </div>

                                        <div className="flex flex-wrap items-center gap-2">
                                          {onToggleGameLock && (
                                            <button
                                              type="button"
                                              onClick={() => onToggleGameLock(g.id)}
                                              aria-pressed={isGameLocked}
                                              aria-label={t(isGameLocked ? "ปลดล็อกเกมที่ {0}" : "ล็อกเกมที่ {0}", g.gameNumber)}
                                              title={t(isGameLocked ? "ปลดล็อกเกมนี้ (แก้ไขได้)" : "ล็อกเกมนี้ (อ่านอย่างเดียว)")}
                                              className={`flex h-7 w-7 items-center justify-center border transition-colors lg:h-8 lg:w-8 ${
                                                isGameLocked
                                                  ? "border-gold/60 bg-gold/15 text-gold hover:bg-gold/25"
                                                  : "border-line bg-bg text-dim hover:border-gold/50 hover:text-gold"
                                              }`}
                                            >
                                              {isGameLocked ? <Lock className="h-3.5 w-3.5 lg:h-4 lg:w-4" /> : <Unlock className="h-3.5 w-3.5 lg:h-4 lg:w-4" />}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => openShareCard(g, grp.name)}
                                            title={t("แชร์รูปการ์ดดราฟต์")}
                                            className="flex h-7 items-center gap-1 border border-line-strong bg-bg px-2 font-display text-[11px] font-bold text-ink transition-colors hover:border-gold/50 hover:text-gold lg:h-8 lg:px-2.5 lg:text-xs"
                                          >
                                            <Share2 className="h-3 w-3 lg:h-3.5 lg:w-3.5" aria-hidden="true" />
                                            <span><StableButtonLabel message="แชร์รูป" /></span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              onLoadGame(g, "personal");
                                              requestClose();
                                            }}
                                            title={t(isGameLocked ? "โหลดขึ้นกระดานแบบอ่านอย่างเดียว (เกมนี้ถูกล็อกไว้)" : "โหลดเกมนี้ขึ้นกระดาน")}
                                            className="flex h-7 items-center gap-1 border border-gold/60 bg-gold/15 px-2.5 font-display text-[11px] font-bold text-gold transition-colors hover:bg-gold hover:text-bg lg:h-8 lg:px-3 lg:text-xs"
                                          >
                                            <Download className="h-3 w-3 lg:h-3.5 lg:w-3.5" aria-hidden="true" />
                                            <span><StableButtonLabel message="โหลดขึ้นกระดาน" /></span>
                                          </button>
                                          <button
                                            type="button"
                                            disabled={isGameLocked}
                                            onClick={() =>
                                              setConfirmState({
                                                title: t("ลบเกมที่ {0}?", g.gameNumber),
                                                message: t(
                                                  'ต้องการลบ GAME {0} ({1} vs {2}) ออกจากกลุ่ม "{3}" หรือไม่?',
                                                  g.gameNumber,
                                                  g.blueTeamName,
                                                  g.redTeamName,
                                                  grp.name,
                                                ),
                                                confirmLabel: "ลบเกมนี้",
                                                onConfirm: () => {
                                                  setConfirmState(null);
                                                  onDeleteGame(g.id);
                                                },
                                              })
                                            }
                                            title={t(isGameLocked ? "ปลดล็อกเกมนี้ก่อนลบ" : "ลบเกมนี้")}
                                            aria-label={t("ลบเกมที่ {0}", g.gameNumber)}
                                            className="flex h-7 w-7 items-center justify-center border border-line bg-bg text-dim transition-colors enabled:hover:border-red/50 enabled:hover:text-red disabled:pointer-events-none disabled:opacity-35 lg:h-8 lg:w-8"
                                          >
                                            <Trash2 className="h-3.5 w-3.5 lg:h-4 lg:w-4" />
                                          </button>
                                        </div>
                                      </div>

                                      <DraftHeroPreview game={g} heroMap={heroMap} />
                                    </div>
                                  );
                                })}
                              </div>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
          </div>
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
