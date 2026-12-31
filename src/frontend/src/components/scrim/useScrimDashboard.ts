/** State, data loading and derived statistics of the /analytics dashboard. */
import { browserStorage } from "../../utils/storage";
import { BANGKOK_TIME_ZONE } from "../../utils/bangkokTime";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { ApiError, getJson, isAbortError } from "../../api/client";
import {
  fetchSampleAnalytics,
  type SampleAnalyticsResponse,
  type SampleDatasetId,
  type SampleTournamentOption,
} from "../../api/sampleAnalytics";
import { getTeam, teamPath, type Team, type TeamGame } from "../../api/team";
import { useGameLanes } from "../../hooks/useGameLanes";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import type { Hero, RecordedDraftGame } from "../../types/draft";
import { getGameSeriesGroup, getGameSeriesKey, listTournaments } from "../../utils/draft";
import { collectUniqueTags, gameMatchesTagAndNote } from "../../utils/gameNotes";
import { computePeriodDiff, computeScrimAdvancedStats, splitGamesForPeriodDiff } from "../../utils/scrimAdvancedStats";
import { buildAllTeamsInsights, buildTeamInsights, type ScrimInsight } from "../../utils/scrimInsights";
import type { ScrimShareCardData } from "../../utils/scrimShareCard";
import {
  computeAllTeamsAnalytics,
  computeScrimAnalytics,
  localCalendarDate,
  recordedGameTime,
} from "../../utils/scrimStats";
import {
  filterAndSortHeroes,
  type HeroSortKey,
  type LaneFilterKey,
  type ScrimDashboardTab,
} from "./scrimPresentation";
import {
  DEFAULT_SAMPLE_TEAM,
  DEFAULT_SAMPLE_TOURNAMENT_ID,
  SAVED_FILTERS_KEY_PREFIX,
  readSavedFilters,
  type DatePreset,
  type SavedScrimFilters,
} from "./scrimFilters";

export interface ScrimDashboardViewProps {
  personalGames: RecordedDraftGame[];
  heroMap: Map<string, Hero>;
  isPaid: boolean;
  isAuthenticated?: boolean;
  teamHistoryEnabled: boolean;
  freePromoUntil?: number | null;
  defaultTeamName?: string;
  onStartPrepDraft?: (ourTeamName: string, opponentName: string) => void;
  onOpenAuthModal?: () => void;
}

type TeamHistory = {
  team: Team | null;
  games: RecordedDraftGame[];
  status: "loading" | "ready" | "error";
};

export const ALL_TOURNAMENTS = "*";

const EMPTY_GAMES: RecordedDraftGame[] = [];

const SAMPLE_TOURNAMENT_DEFAULTS: readonly SampleTournamentOption[] = [
  { id: "rpl-2026-winter", name: "RPL 2026 Winter", totalGames: 307 },
  { id: "rpl-2026-summer", name: "RPL 2026 Summer", totalGames: 291 },
];

export function resolveSampleDatasetId(value: string): SampleDatasetId {
  if (value === "rpl-2026-summer" || value === "sample-league-2026") return "rpl-2026-summer";
  return "rpl-2026-winter";
}

export function useScrimDashboard({
  personalGames,
  heroMap,
  isPaid,
  teamHistoryEnabled,
  freePromoUntil,
}: Pick<ScrimDashboardViewProps, "personalGames" | "heroMap" | "isPaid" | "teamHistoryEnabled" | "freePromoUntil">) {
  const { language, t } = useLanguage();
  const [nowMs] = useState(Date.now);
  const demoPromoActive = Boolean(!isPaid && freePromoUntil && freePromoUntil * 1000 > nowMs);
  const demoPromoShortDate =
    demoPromoActive && freePromoUntil
      ? new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
          day: "numeric",
          month: "short",
          timeZone: BANGKOK_TIME_ZONE,
        }).format(freePromoUntil * 1000)
      : "";
  const [initialFilters] = useState(() => readSavedFilters(isPaid));
  const [source, setSource] = useState<"personal" | "team" | "sample">(initialFilters.source);
  const [enemyTab, setEnemyTab] = useState<"tough" | "favorable">("tough");
  const [activeTab, setActiveTab] = useState<ScrimDashboardTab>("overview");
  const [insightTarget, setInsightTarget] = useState<{ anchor: string; tab: ScrimDashboardTab } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [{ team, games: teamGames, status: teamStatus }, setTeamHistory] = useState<TeamHistory>({
    team: null,
    games: [],
    status: "loading",
  });
  const [teamReload, setTeamReload] = useState(0);
  const [selectedTeam, setSelectedTeam] = useState(initialFilters.selectedTeam);
  const [allTeamsSelected, setAllTeamsSelected] = useState(initialFilters.allTeamsSelected);
  const [opponentFilter, setOpponentFilter] = useState(initialFilters.opponentFilter);
  const [tournamentFilter, setTournamentFilter] = useState(initialFilters.tournamentFilter);
  const [seriesFilter, setSeriesFilter] = useState<string[]>(initialFilters.seriesFilter);
  const [datePreset, setDatePreset] = useState<DatePreset>(initialFilters.datePreset);
  const [dateFrom, setDateFrom] = useState(initialFilters.dateFrom);
  const [dateTo, setDateTo] = useState(initialFilters.dateTo);
  const [tagFilter, setTagFilter] = useState(initialFilters.tagFilter);
  const [noteSearch, setNoteSearch] = useState(initialFilters.noteSearch);
  const [today, setToday] = useState(() => localCalendarDate(new Date()));
  const [laneFilter, setLaneFilter] = useState<LaneFilterKey>(initialFilters.laneFilter);
  const [heroSearch, setHeroSearch] = useState("");
  const [sortBy, setSortBy] = useState<HeroSortKey>(initialFilters.sortBy);
  const [showAdvanced, setShowAdvanced] = useState(initialFilters.showAdvanced);
  const [samplePeriodMode, setSamplePeriodMode] = useState<"split_half" | "last7_vs_prev">("split_half");
  const [sampleReload, setSampleReload] = useState(0);
  const [sampleState, setSampleState] = useState<{
    key: string;
    data: SampleAnalyticsResponse | null;
    error: boolean;
  }>({ key: "", data: null, error: false });

  const demoMode = !isPaid;
  const showSampleData = demoMode || source === "sample";
  const canLoadTeamHistory = isPaid && teamHistoryEnabled;
  const showTeamHistory = canLoadTeamHistory && source === "team";

  const activeSampleDataset: SampleDatasetId = resolveSampleDatasetId(tournamentFilter);
  const sampleData = showSampleData ? sampleState.data : null;
  const sampleTournamentOptions = sampleData?.availableTournaments ?? SAMPLE_TOURNAMENT_DEFAULTS;
  const sampleEffectiveDatePreset = datePreset === "custom" ? "all" : datePreset;
  const knownSampleTeams = sampleState.data?.teamNames;
  const trimmedSelectedTeam = selectedTeam.trim();
  const sampleQueryTeam = allTeamsSelected
    ? ""
    : trimmedSelectedTeam &&
        (!knownSampleTeams || knownSampleTeams.some((n) => n.toLowerCase() === trimmedSelectedTeam.toLowerCase()))
      ? trimmedSelectedTeam
      : showSampleData
        ? DEFAULT_SAMPLE_TEAM
        : "";
  const knownSampleOpps = sampleState.data?.opponents;
  const sampleQueryOpp =
    allTeamsSelected || opponentFilter === "ALL" || (knownSampleOpps && knownSampleOpps.some((o) => o.toLowerCase() === opponentFilter.toLowerCase()))
      ? allTeamsSelected
        ? "ALL"
        : opponentFilter
      : "ALL";
  const sampleRequestKey = showSampleData
    ? `${activeSampleDataset}|${sampleQueryTeam}|${sampleQueryOpp}|${sampleEffectiveDatePreset}|${samplePeriodMode}|${sampleReload}`
    : "";
  const sampleLoading = Boolean(sampleRequestKey) && sampleState.key !== sampleRequestKey;
  const sampleError = Boolean(sampleRequestKey) && sampleState.key === sampleRequestKey && sampleState.error;

  useEffect(() => {
    if (!sampleRequestKey) return;
    let cancelled = false;
    const ctrl = new AbortController();
    void fetchSampleAnalytics({
      team: sampleQueryTeam,
      opponent: sampleQueryOpp,
      datePreset: sampleEffectiveDatePreset,
      periodMode: samplePeriodMode,
      dataset: activeSampleDataset,
      signal: ctrl.signal,
    })
      .then((data) => {
        if (!cancelled) setSampleState({ key: sampleRequestKey, data, error: false });
      })
      .catch((err) => {
        if (!cancelled && !isAbortError(err)) {
          if (
            err instanceof ApiError &&
            err.status === 422 &&
            ((sampleQueryTeam && sampleQueryTeam !== DEFAULT_SAMPLE_TEAM) || sampleQueryOpp !== "ALL")
          ) {
            setSelectedTeam(DEFAULT_SAMPLE_TEAM);
            setAllTeamsSelected(false);
            setOpponentFilter("ALL");
            return;
          }
          setSampleState((prev) => ({ key: sampleRequestKey, data: prev.data, error: true }));
        }
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [sampleRequestKey, activeSampleDataset, sampleQueryTeam, sampleQueryOpp, sampleEffectiveDatePreset, samplePeriodMode]);

  useEffect(() => {
    try {
      const payload: SavedScrimFilters = {
        source,
        tournamentFilter,
        allTeamsSelected,
        selectedTeam,
        opponentFilter,
        seriesFilter,
        datePreset,
        dateFrom,
        dateTo,
        tagFilter,
        noteSearch,
        laneFilter,
        sortBy,
        showAdvanced,
      };
      browserStorage.setItem(`${SAVED_FILTERS_KEY_PREFIX}${isPaid ? "paid" : "demo"}`, JSON.stringify(payload));
    } catch {
      // The controls remain available if browser storage is blocked.
    }
  }, [
    isPaid,
    source,
    tournamentFilter,
    allTeamsSelected,
    selectedTeam,
    opponentFilter,
    seriesFilter,
    datePreset,
    dateFrom,
    dateTo,
    tagFilter,
    noteSearch,
    laneFilter,
    sortBy,
    showAdvanced,
  ]);

  useEffect(() => {
    if (datePreset !== "last7" && datePreset !== "last30") return;
    const updateDay = () => setToday(localCalendarDate(new Date()));
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(updateDay, midnight.getTime() - Date.now());
    window.addEventListener("focus", updateDay);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", updateDay);
    };
  }, [datePreset, today]);

  useEffect(() => {
    if (!canLoadTeamHistory) return;
    const ctrl = new AbortController();
    async function loadTeamHistory() {
      let activeTeam: Team | null = null;
      try {
        const fetchedTeam = (await getTeam(ctrl.signal)).team;
        activeTeam = fetchedTeam?.tier === "business" ? fetchedTeam : null;
        if (ctrl.signal.aborted) return;
        if (!activeTeam) {
          setTeamHistory({ team: null, games: [], status: "ready" });
          setSource((prev) => (prev === "team" ? "personal" : prev));
          return;
        }
        setTeamHistory({ team: activeTeam, games: [], status: "loading" });
        const rows = await getJson<TeamGame[]>(`${teamPath}/history`, ctrl.signal);
        if (!ctrl.signal.aborted) {
          setTeamHistory({ team: activeTeam, games: rows.map(({ game }) => game), status: "ready" });
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setTeamHistory({ team: activeTeam, games: [], status: "error" });
        }
      }
    }
    void loadTeamHistory();
    return () => ctrl.abort();
  }, [canLoadTeamHistory, teamReload]);

  function reloadTeamHistory() {
    setTeamHistory((current) => ({ ...current, status: "loading" }));
    setTeamReload((count) => count + 1);
  }

  const activeGames = useGameLanes(showSampleData ? EMPTY_GAMES : showTeamHistory ? teamGames : personalGames);
  const personalTournaments = useMemo(() => listTournaments(personalGames), [personalGames]);
  const teamTournaments = useMemo(() => listTournaments(teamGames), [teamGames]);
  const personalHasUnassigned = useMemo(() => personalGames.some((g) => !g.tournament?.id), [personalGames]);
  const teamHasUnassigned = useMemo(() => teamGames.some((g) => !g.tournament?.id), [teamGames]);
  const tournaments = useMemo(
    () =>
      showSampleData
        ? sampleTournamentOptions.map(({ id, name }) => ({ id, name }))
        : showTeamHistory
          ? teamTournaments
          : personalTournaments,
    [showSampleData, sampleTournamentOptions, showTeamHistory, teamTournaments, personalTournaments],
  );
  const activeTournament = showSampleData
    ? activeSampleDataset
    : tournamentFilter === "" || tournaments.some(({ id }) => id === tournamentFilter)
      ? tournamentFilter
      : ALL_TOURNAMENTS;
  const tournamentGames = useMemo(() => activeTournament === ALL_TOURNAMENTS
    ? activeGames
    : activeGames.filter((game) => (game.tournament?.id ?? "") === activeTournament),
  [activeGames, activeTournament]);

  const teamNames = useMemo(() => {
    if (showSampleData) return sampleData?.teamNames ?? [];
    const counts = new Map<string, { display: string; count: number }>();
    for (const g of tournamentGames) {
      for (const name of [g.blueTeamName?.trim(), g.redTeamName?.trim()]) {
        if (!name) continue;
        const key = name.toLowerCase();
        const prev = counts.get(key);
        if (prev) prev.count += 1;
        else counts.set(key, { display: name, count: 1 });
      }
    }
    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count)
      .map((entry) => entry.display);
  }, [showSampleData, sampleData, tournamentGames]);

  const focusTeam = useMemo(() => {
    if (allTeamsSelected) return "";
    const target = selectedTeam.trim().toLowerCase();
    if (target) {
      const exact = teamNames.find((n) => n.toLowerCase() === target);
      if (exact) return exact;
      if (showSampleData && target === DEFAULT_SAMPLE_TEAM.toLowerCase()) return DEFAULT_SAMPLE_TEAM;
    }
    return "";
  }, [allTeamsSelected, selectedTeam, teamNames, showSampleData]);
  const allTeamsMode = focusTeam === "";

  const opponents = useMemo(() => {
    if (showSampleData) return sampleData?.opponents ?? [];
    if (!focusTeam) return [];
    const focusLower = focusTeam.toLowerCase();
    const map = new Map<string, string>();
    for (const g of tournamentGames) {
      const b = g.blueTeamName?.trim() ?? "";
      const r = g.redTeamName?.trim() ?? "";
      if (b.toLowerCase() === focusLower && r && r.toLowerCase() !== focusLower) {
        if (!map.has(r.toLowerCase())) map.set(r.toLowerCase(), r);
      } else if (r.toLowerCase() === focusLower && b && b.toLowerCase() !== focusLower) {
        if (!map.has(b.toLowerCase())) map.set(b.toLowerCase(), b);
      }
    }
    return Array.from(map.values()).sort();
  }, [showSampleData, sampleData, tournamentGames, focusTeam]);

  const seriesOptions = useMemo(() => {
    const selected = focusTeam.toLowerCase();
    const names = new Map<string, string>();
    for (const game of tournamentGames) {
      if (selected) {
        const onBlue = game.blueTeamName?.trim().toLowerCase() === selected;
        const onRed = game.redTeamName?.trim().toLowerCase() === selected;
        if (onBlue === onRed) continue;
      }
      const key = getGameSeriesKey(game);
      if (names.has(key)) continue;
      const name = getGameSeriesGroup(game);
      names.set(key, activeTournament === ALL_TOURNAMENTS && game.tournament ? `${name} · ${game.tournament.name}` : name);
    }
    const seen = new Map<string, number>();
    return [...names].sort(([, a], [, b]) => a.localeCompare(b)).map(([key, name]) => {
      const number = (seen.get(name) ?? 0) + 1;
      seen.set(name, number);
      return { key, name: number === 1 ? name : `${name} (${number})` };
    });
  }, [activeTournament, tournamentGames, focusTeam]);
  const activeSeries = useMemo(() => {
    const available = new Set(seriesOptions.map(({ key }) => key));
    return new Set(seriesFilter.filter((name) => available.has(name)));
  }, [seriesFilter, seriesOptions]);
  const invalidDateRange = datePreset === "custom" && Boolean(dateFrom && dateTo && dateFrom > dateTo);

  const scopeMatchesTeam = useMemo(() => {
    const focusLower = focusTeam.trim().toLowerCase();
    const oppLower = opponentFilter === "ALL" ? null : opponentFilter.trim().toLowerCase();
    return (game: RecordedDraftGame) => {
      if (!focusLower) return true;
      const bName = game.blueTeamName?.trim().toLowerCase() ?? "";
      const rName = game.redTeamName?.trim().toLowerCase() ?? "";
      const isBlue = bName === focusLower;
      const isRed = rName === focusLower;
      if (isBlue === isRed) return false;
      if (!oppLower) return true;
      return (isBlue ? rName : bName) === oppLower;
    };
  }, [focusTeam, opponentFilter]);

  const availableTags = useMemo(
    () => (showSampleData ? [] : collectUniqueTags(tournamentGames)),
    [showSampleData, tournamentGames],
  );
  const effectiveTagFilter = useMemo(
    () =>
      tagFilter !== "ALL" && availableTags.some((tag) => tag.toLowerCase() === tagFilter.toLowerCase())
        ? tagFilter
        : "ALL",
    [availableTags, tagFilter],
  );
  const hasTagOrNoteFilter = !showSampleData && (effectiveTagFilter !== "ALL" || noteSearch.trim().length > 0);
  const { scopedGames, undatedExcludedCount } = useMemo(() => {
    if (invalidDateRange) return { scopedGames: [] as RecordedDraftGame[], undatedExcludedCount: 0 };
    let from = "";
    let to = "";
    if (datePreset === "custom") {
      from = dateFrom;
      to = dateTo;
    } else if (datePreset !== "all") {
      const day = new Date(`${today}T00:00:00`);
      to = today;
      day.setDate(day.getDate() - (datePreset === "last7" ? 6 : 29));
      from = localCalendarDate(day);
    }
    if (activeSeries.size === 0 && !from && !to && !hasTagOrNoteFilter) {
      return { scopedGames: tournamentGames, undatedExcludedCount: 0 };
    }
    let undated = 0;
    const filtered = tournamentGames.filter((game) => {
      if (hasTagOrNoteFilter && !gameMatchesTagAndNote(game, effectiveTagFilter, noteSearch)) return false;
      if (activeSeries.size > 0 && !activeSeries.has(getGameSeriesKey(game))) return false;
      if (!from && !to) return true;
      const time = recordedGameTime(game);
      if (time === null) {
        if (scopeMatchesTeam(game)) undated += 1;
        return false;
      }
      const day = localCalendarDate(new Date(time));
      return (!from || day >= from) && (!to || day <= to);
    });
    return { scopedGames: filtered, undatedExcludedCount: undated };
  }, [tournamentGames, activeSeries, dateFrom, datePreset, dateTo, invalidDateRange, scopeMatchesTeam, today, hasTagOrNoteFilter, effectiveTagFilter, noteSearch]);

  const localStats = useMemo(
    () => (showSampleData ? computeScrimAnalytics(EMPTY_GAMES, "", "ALL") : computeScrimAnalytics(scopedGames, focusTeam, opponentFilter)),
    [showSampleData, scopedGames, focusTeam, opponentFilter],
  );
  const stats = showSampleData ? (sampleData?.stats ?? localStats) : localStats;
  const allStats = useMemo(
    () =>
      showSampleData
        ? (allTeamsMode ? sampleData?.allStats ?? null : null)
        : (allTeamsMode ? computeAllTeamsAnalytics(scopedGames) : null),
    [showSampleData, sampleData, allTeamsMode, scopedGames],
  );
  const localAdvancedStats = useMemo(
    () =>
      showSampleData
        ? computeScrimAdvancedStats(EMPTY_GAMES, heroMap, "", "ALL")
        : computeScrimAdvancedStats(scopedGames, heroMap, focusTeam, opponentFilter),
    [showSampleData, scopedGames, heroMap, focusTeam, opponentFilter],
  );
  const advancedStats = showSampleData ? (sampleData?.advanced ?? localAdvancedStats) : localAdvancedStats;
  const displayScopedCount = showSampleData ? (sampleData?.scopedGameCount ?? 0) : scopedGames.length;
  const sampleTotalCount =
    sampleData?.totalGames ??
    sampleTournamentOptions.find((item) => item.id === activeSampleDataset)?.totalGames ??
    307;

  const localPeriodDiff = useMemo(() => {
    if (showSampleData || scopedGames.length === 0) return null;
    const split = splitGamesForPeriodDiff(scopedGames, activeGames, "split_half", "", "", tournaments);
    return computePeriodDiff(split.periodAGames, split.periodBGames, focusTeam, opponentFilter, split.labelA, split.labelB);
  }, [showSampleData, scopedGames, activeGames, tournaments, focusTeam, opponentFilter]);
  const modalPeriodDiff = showSampleData ? (sampleData?.periodDiff ?? null) : localPeriodDiff;

  // Weighted sorts belong to the advanced view; fall back to game count while it is hidden.
  const effectiveSortBy: HeroSortKey = !showAdvanced && (sortBy === "bayesian" || sortBy === "delta") ? "games" : sortBy;
  const filteredHeroRows = useMemo(
    () => filterAndSortHeroes(stats.allyList, laneFilter, heroSearch, effectiveSortBy),
    [stats.allyList, laneFilter, heroSearch, effectiveSortBy],
  );
  const filteredAllHeroRows = useMemo(
    () => (allStats ? filterAndSortHeroes(allStats.heroList, laneFilter, heroSearch, effectiveSortBy) : []),
    [allStats, laneFilter, heroSearch, effectiveSortBy],
  );
  const insights = useMemo(
    () => (allTeamsMode ? (allStats ? buildAllTeamsInsights(allStats) : []) : buildTeamInsights(stats)),
    [allTeamsMode, allStats, stats],
  );

  useLayoutEffect(() => {
    if (!insightTarget || insightTarget.tab !== activeTab) return;
    document.getElementById(insightTarget.anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
    setInsightTarget(null);
  }, [activeTab, insightTarget]);

  function selectTab(tab: ScrimDashboardTab) {
    setInsightTarget(null);
    setActiveTab(tab);
  }

  function openInsight(insight: ScrimInsight) {
    if (insight.team) {
      selectSpecificTeam(insight.team);
      setActiveTab(insight.tab);
      setInsightTarget({ anchor: insight.anchor, tab: insight.tab });
      return;
    }
    if (insight.heroSearch !== undefined) {
      setHeroSearch(insight.heroSearch);
      setLaneFilter("ALL");
    }
    setActiveTab(insight.tab);
    setInsightTarget({ anchor: insight.anchor, tab: insight.tab });
  }

  const hasActiveFilters =
    (!showSampleData && (activeTournament !== ALL_TOURNAMENTS || activeSeries.size > 0 || effectiveTagFilter !== "ALL" || noteSearch.trim().length > 0)) ||
    (showSampleData ? sampleEffectiveDatePreset !== "all" : datePreset !== "all") ||
    (!allTeamsMode && opponentFilter !== "ALL");

  function resetFilters() {
    setTournamentFilter(showSampleData ? activeSampleDataset : ALL_TOURNAMENTS);
    setAllTeamsSelected(true);
    setSelectedTeam("");
    setOpponentFilter("ALL");
    setSeriesFilter([]);
    setDatePreset("all");
    setDateFrom("");
    setDateTo("");
    setTagFilter("ALL");
    setNoteSearch("");
    if (sortBy === "delta") setSortBy("games");
  }

  function enterSampleSource(datasetId: SampleDatasetId = DEFAULT_SAMPLE_TOURNAMENT_ID) {
    setSource("sample");
    setTournamentFilter(datasetId);
    setAllTeamsSelected(false);
    setSelectedTeam((prev) => (prev.trim() && prev.trim().toLowerCase() !== "vgd" ? prev : DEFAULT_SAMPLE_TEAM));
    setOpponentFilter("ALL");
    setSeriesFilter([]);
    if (sortBy === "contest") setSortBy("games");
  }

  function selectSpecificTeam(teamName: string) {
    setAllTeamsSelected(false);
    setSelectedTeam(teamName);
    setOpponentFilter("ALL");
    setSeriesFilter([]);
    if (sortBy === "contest") setSortBy("games");
  }


  const canShareCard = (allTeamsMode ? displayScopedCount : stats.total) > 0 && !sampleLoading && !sampleError;
  const shareCardData = useMemo<ScrimShareCardData | null>(() => {
    if (!shareOpen || !canShareCard) return null;
    const tournamentLabel = showSampleData
      ? sampleTournamentOptions.find((item) => item.id === activeSampleDataset)?.name ?? "RPL 2026"
      : activeTournament !== ALL_TOURNAMENTS
        ? tournaments.find((item) => item.id === activeTournament)?.name ?? t("ทุกทัวร์นาเมนต์")
        : t("ทุกทัวร์นาเมนต์");

    if (allStats) {
      return {
        mode: "all_teams",
        title: tournamentLabel,
        subtitle: `${allStats.total} ${t("เกม")} · ${formatMatchCount(t, allStats.seriesCount)}`,
        stats,
        allStats,
        heroMap,
        language,
      };
    }

    const subtitleParts = [
      tournamentLabel,
      opponentFilter !== "ALL" ? `vs ${opponentFilter}` : "",
      `${stats.total} ${t("เกม")}`,
      formatMatchCount(t, stats.seriesCount),
    ].filter(Boolean);

    return {
      mode: "team",
      title: focusTeam || t("ทีมของคุณ"),
      subtitle: subtitleParts.join(" · "),
      opponent: opponentFilter === "ALL" ? undefined : opponentFilter,
      stats,
      allStats: null,
      heroMap,
      language,
    };
  }, [
    shareOpen,
    canShareCard,
    showSampleData,
    sampleTournamentOptions,
    activeSampleDataset,
    activeTournament,
    tournaments,
    t,
    allStats,
    stats,
    opponentFilter,
    focusTeam,
    heroMap,
    language,
  ]);

  return {
    t,
    demoPromoActive,
    demoPromoShortDate,
    source,
    setSource,
    enemyTab,
    setEnemyTab,
    activeTab,
    reportOpen,
    setReportOpen,
    shareOpen,
    setShareOpen,
    team,
    teamGames,
    teamStatus,
    setSelectedTeam,
    setAllTeamsSelected,
    opponentFilter,
    setOpponentFilter,
    tournamentFilter,
    setTournamentFilter,
    setSeriesFilter,
    datePreset,
    setDatePreset,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    availableTags,
    tagFilter: effectiveTagFilter,
    setTagFilter,
    noteSearch,
    setNoteSearch,
    setToday,
    laneFilter,
    setLaneFilter,
    heroSearch,
    setHeroSearch,
    sortBy,
    setSortBy,
    showAdvanced,
    setShowAdvanced,
    samplePeriodMode,
    setSamplePeriodMode,
    setSampleReload,
    demoMode,
    showSampleData,
    canLoadTeamHistory,
    showTeamHistory,
    activeSampleDataset,
    sampleData,
    sampleTournamentOptions,
    sampleLoading,
    sampleError,
    reloadTeamHistory,
    activeGames,
    personalTournaments,
    teamTournaments,
    personalHasUnassigned,
    teamHasUnassigned,
    tournaments,
    activeTournament,
    tournamentGames,
    teamNames,
    focusTeam,
    allTeamsMode,
    opponents,
    seriesOptions,
    activeSeries,
    invalidDateRange,
    scopeMatchesTeam,
    scopedGames,
    undatedExcludedCount,
    stats,
    allStats,
    advancedStats,
    displayScopedCount,
    sampleTotalCount,
    modalPeriodDiff,
    effectiveSortBy,
    filteredHeroRows,
    filteredAllHeroRows,
    insights,
    selectTab,
    openInsight,
    hasActiveFilters,
    resetFilters,
    enterSampleSource,
    selectSpecificTeam,
    canShareCard,
    shareCardData,
  };
}
