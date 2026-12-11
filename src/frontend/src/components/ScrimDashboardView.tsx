import { browserStorage } from "../utils/storage";
import { ArrowLeft, BarChart3, ChevronDown, FileText, Gift, RotateCcw, Share2, Trophy } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ApiError, getJson, isAbortError } from "../api/client";
import {
  fetchSampleAnalytics,
  type SampleAnalyticsResponse,
  type SampleDatasetId,
  type SampleTournamentOption,
} from "../api/sampleAnalytics";
import { getTeam, teamPath, type Team, type TeamGame } from "../api/team";
import { formatMatchCount, useLanguage } from "../i18n/language";
import type { Hero, RecordedDraftGame } from "../types/draft";
import { getGameSeriesGroup, getGameSeriesKey, listTournaments } from "../utils/draft";
import { computePeriodDiff, computeScrimAdvancedStats, splitGamesForPeriodDiff } from "../utils/scrimAdvancedStats";
import { buildAllTeamsInsights, buildTeamInsights, type ScrimInsight } from "../utils/scrimInsights";
import type { ScrimShareCardData } from "../utils/scrimShareCard";
import {
  computeAllTeamsAnalytics,
  computeScrimAnalytics,
  localCalendarDate,
  recordedGameTime,
} from "../utils/scrimStats";
import { Alert } from "./Alert";
import { PeriodDiffCard } from "./scrim/ScrimAdvancedCards";
import { SampleSizeNotice } from "./scrim/ScrimDashboardCards";
import { ScrimDashboardResults } from "./scrim/ScrimDashboardResults";
import { LANES, filterAndSortHeroes, type HeroSortKey, type LaneFilterKey, type ScrimDashboardTab } from "./scrim/scrimPresentation";
import { StableButtonLabel } from "./StableButtonLabel";
import { handleSpaLinkClick } from "../utils/navigation";
import { trackTelemetryEvent } from "../utils/telemetry";

const ScoutingReportModal = lazy(() =>
  import("./scrim/ScoutingReportModal").then((m) => ({ default: m.ScoutingReportModal })),
);
const ScrimShareModal = lazy(() =>
  import("./scrim/ScrimShareModal").then((m) => ({ default: m.ScrimShareModal })),
);

interface ScrimDashboardViewProps {
  personalGames: RecordedDraftGame[];
  heroMap: Map<string, Hero>;
  isPaid: boolean;
  isAuthenticated?: boolean;
  teamHistoryEnabled: boolean;
  freePromoUntil?: number | null;
  defaultTeamName?: string;
  onOpenAuthModal?: () => void;
  onBack: () => void;
}

type DatePreset = "all" | "last7" | "last30" | "custom";
type TeamHistory = {
  team: Team | null;
  games: RecordedDraftGame[];
  status: "loading" | "ready" | "error";
};

const SAVED_FILTERS_KEY_PREFIX = "minidraft_scrim_filters_v1:";
const ALL_TOURNAMENTS = "*";
const EMPTY_GAMES: RecordedDraftGame[] = [];
const DEFAULT_SAMPLE_TOURNAMENT_ID: SampleDatasetId = "rpl-2026-winter";
const DEFAULT_SAMPLE_TEAM = "BRU";
const SAMPLE_TOURNAMENT_DEFAULTS: readonly SampleTournamentOption[] = [
  { id: "rpl-2026-winter", name: "RPL 2026 Winter", totalGames: 307 },
  { id: "rpl-2026-summer", name: "RPL 2026 Summer", totalGames: 291 },
];

function resolveSampleDatasetId(value: string): SampleDatasetId {
  if (value === "rpl-2026-summer" || value === "sample-league-2026") return "rpl-2026-summer";
  return "rpl-2026-winter";
}

function isSampleTournamentId(value: string): boolean {
  return value === "rpl-2026-winter" || value === "rpl-2026-summer" || value === "sample-league-2026";
}
const FILTER_CONTROL_CLASS = "min-h-9 min-w-0 w-full border border-line-strong bg-panel px-2.5 font-display text-base font-semibold text-ink focus-visible:outline-2 focus-visible:outline-gold sm:text-xs";

const VALID_DATE_PRESETS: ReadonlySet<DatePreset> = new Set(["all", "last7", "last30", "custom"]);
const VALID_LANE_FILTERS: ReadonlySet<LaneFilterKey> = new Set(["ALL", ...LANES]);
const VALID_SORT_KEYS: ReadonlySet<HeroSortKey> = new Set(["games", "contest", "bayesian", "delta", "winRate", "phase1"]);

interface SavedScrimFilters {
  source: "personal" | "team" | "sample";
  tournamentFilter: string;
  allTeamsSelected: boolean;
  selectedTeam: string;
  opponentFilter: string;
  seriesFilter: string[];
  datePreset: DatePreset;
  dateFrom: string;
  dateTo: string;
  laneFilter: LaneFilterKey;
  sortBy: HeroSortKey;
  showAdvanced: boolean;
}

function defaultScrimFilters(): SavedScrimFilters {
  return {
    source: "sample",
    tournamentFilter: DEFAULT_SAMPLE_TOURNAMENT_ID,
    allTeamsSelected: false,
    selectedTeam: DEFAULT_SAMPLE_TEAM,
    opponentFilter: "ALL",
    seriesFilter: [],
    datePreset: "all",
    dateFrom: "",
    dateTo: "",
    laneFilter: "ALL",
    sortBy: "games",
    showAdvanced: false,
  };
}

function readSavedFilters(isPaid: boolean): SavedScrimFilters {
  const defaults = defaultScrimFilters();
  try {
    const raw: unknown = JSON.parse(browserStorage.getItem(`${SAVED_FILTERS_KEY_PREFIX}${isPaid ? "paid" : "demo"}`) ?? "null");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
    const obj = raw as Record<string, unknown>;
    const datePreset = typeof obj.datePreset === "string" && VALID_DATE_PRESETS.has(obj.datePreset as DatePreset)
      ? (obj.datePreset as DatePreset)
      : defaults.datePreset;
    const laneFilter = typeof obj.laneFilter === "string" && VALID_LANE_FILTERS.has(obj.laneFilter as LaneFilterKey)
      ? (obj.laneFilter as LaneFilterKey)
      : defaults.laneFilter;
    const sortBy = typeof obj.sortBy === "string" && VALID_SORT_KEYS.has(obj.sortBy as HeroSortKey)
      ? (obj.sortBy as HeroSortKey)
      : defaults.sortBy;
    const savedSource = !isPaid
      ? "sample"
      : obj.source === "team"
        ? "team"
        : obj.source === "personal"
          ? "personal"
          : "sample";
    return {
      source: savedSource,
      tournamentFilter: typeof obj.tournamentFilter === "string" ? obj.tournamentFilter : defaults.tournamentFilter,
      allTeamsSelected: typeof obj.allTeamsSelected === "boolean" ? obj.allTeamsSelected : defaults.allTeamsSelected,
      selectedTeam: typeof obj.selectedTeam === "string" ? obj.selectedTeam : defaults.selectedTeam,
      opponentFilter: typeof obj.opponentFilter === "string" && obj.opponentFilter ? obj.opponentFilter : defaults.opponentFilter,
      seriesFilter: Array.isArray(obj.seriesFilter) ? obj.seriesFilter.filter((v): v is string => typeof v === "string") : [],
      datePreset,
      dateFrom: typeof obj.dateFrom === "string" ? obj.dateFrom : "",
      dateTo: typeof obj.dateTo === "string" ? obj.dateTo : "",
      laneFilter,
      sortBy,
      showAdvanced: obj.showAdvanced === true,
    };
  } catch {
    return defaults;
  }
}

function useDetailsDismiss(detailsRef: RefObject<HTMLDetailsElement | null>) {
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const details = detailsRef.current;
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) {
        details.open = false;
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [detailsRef]);
}

function handleDetailsEscape(event: React.KeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.preventDefault();
  event.currentTarget.open = false;
  event.currentTarget.querySelector("summary")?.focus();
}

function SeriesPicker({
  options,
  selected,
  onChange,
}: {
  options: { key: string; name: string }[];
  selected: ReadonlySet<string>;
  onChange: (names: string[]) => void;
}) {
  const { t } = useLanguage();
  const labelId = useId();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const label = selected.size > 1
    ? t("เลือกแล้ว {0}", formatMatchCount(t, selected.size))
    : options.find(({ key }) => selected.has(key))?.name ?? t("ทุกแมตช์");

  useDetailsDismiss(detailsRef);

  return (
    <div className="grid min-w-0 gap-1 text-xs text-muted">
      <span id={labelId} className="truncate font-mono text-[11px]">{t("เลือกแมตช์")}</span>
      <details
        ref={detailsRef}
        className="group relative min-w-0"
        onKeyDown={handleDetailsEscape}
      >
        <summary
          aria-labelledby={`${labelId} ${labelId}-selection`}
          className={`${FILTER_CONTROL_CLASS} flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden`}
        >
          <span id={`${labelId}-selection`} className="min-w-0 truncate" title={label}>{label}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="absolute top-full right-0 z-30 mt-1 w-[min(18rem,calc(100vw-2rem))] border border-line-strong bg-panel shadow-xl sm:right-auto sm:left-0 sm:w-80">
          <button
            type="button"
            aria-pressed={selected.size === 0}
            onClick={() => onChange([])}
            className="min-h-9 w-full border-b border-line px-3 text-left font-semibold text-muted hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold aria-pressed:text-gold"
          >
            {t("ทุกแมตช์")}
          </button>
          <div className="max-h-48 overflow-y-auto overscroll-contain p-1">
            {options.length === 0 ? (
              <p className="px-2 py-2 text-xs text-dim">{t("ไม่พบแมตช์ในขอบเขตนี้")}</p>
            ) : options.map(({ key, name }) => (
              <label key={key} className="flex min-h-9 cursor-pointer items-center gap-2 px-2 py-1.5 text-ink hover:bg-panel-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-gold"
                  checked={selected.has(key)}
                  onChange={(event) => onChange(
                    event.target.checked ? [...selected, key] : [...selected].filter((value) => value !== key),
                  )}
                />
                <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
              </label>
            ))}
          </div>
        </div>
      </details>
    </div>
  );
}

export function ScrimDashboardView({
  personalGames,
  heroMap,
  isPaid,
  isAuthenticated = true,
  teamHistoryEnabled,
  freePromoUntil,
  onOpenAuthModal,
  onBack,
}: ScrimDashboardViewProps) {
  const { language, t } = useLanguage();
  const [nowMs] = useState(Date.now);
  const demoPromoActive = Boolean(!isPaid && freePromoUntil && freePromoUntil * 1000 > nowMs);
  const demoPromoShortDate =
    demoPromoActive && freePromoUntil
      ? new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
          day: "numeric",
          month: "short",
          timeZone: "Asia/Bangkok",
        }).format(freePromoUntil * 1000)
      : "";
  const [initialFilters] = useState(() => readSavedFilters(isPaid));
  const [source, setSource] = useState<"personal" | "team" | "sample">(initialFilters.source);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [enemyTab, setEnemyTab] = useState<"tough" | "favorable">("tough");
  const [activeTab, setActiveTab] = useState<ScrimDashboardTab>("overview");
  const [insightTarget, setInsightTarget] = useState<{ anchor: string; tab: ScrimDashboardTab } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const isCardExpanded = (key: string) => Boolean(expandedCards[key]);
  const toggleCard = (key: string) => setExpandedCards((prev) => ({ ...prev, [key]: !prev[key] }));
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
        activeTeam = fetchedTeam?.tier === "team_pro" ? fetchedTeam : null;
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

  const activeGames = showSampleData ? EMPTY_GAMES : showTeamHistory ? teamGames : personalGames;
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
    if (activeSeries.size === 0 && !from && !to) {
      return { scopedGames: tournamentGames, undatedExcludedCount: 0 };
    }
    let undated = 0;
    const filtered = tournamentGames.filter((game) => {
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
  }, [tournamentGames, activeSeries, dateFrom, datePreset, dateTo, invalidDateRange, scopeMatchesTeam, today]);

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
    if (insightTarget?.tab !== activeTab) return;
    document.getElementById(insightTarget.anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [activeTab, insightTarget]);

  function selectTab(tab: ScrimDashboardTab) {
    setInsightTarget(null);
    setActiveTab(tab);
  }

  function openInsight(insight: ScrimInsight) {
    if (insight.team) {
      setInsightTarget(null);
      selectSpecificTeam(insight.team);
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
    (!showSampleData && (activeTournament !== ALL_TOURNAMENTS || activeSeries.size > 0)) ||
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

  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-bg px-3 py-4 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-[1600px] space-y-5">
        {/* Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              aria-label={t("กลับหน้ากระดานดราฟต์")}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 border border-line-strong bg-panel px-2 font-display text-xs font-semibold text-ink transition-colors hover:border-gold/60 hover:text-gold sm:px-3"
            >
              <ArrowLeft className="size-4" />
              <span className="hidden sm:inline"><StableButtonLabel message="กลับหน้ากระดานดราฟต์" /></span>
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <BarChart3 className="size-5 shrink-0 text-gold" />
                <h1 className="font-display text-base font-extrabold tracking-wider text-ink sm:text-xl">
                  {t("วิเคราะห์ซ้อมทีม")}
                </h1>
                <span className="border border-gold/45 bg-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider text-gold uppercase">
                  Beta
                </span>
              </div>
              <p className="text-xs text-muted">
                {t("สรุป Win Rate ตามฝั่ง, ฟอร์มรายเกม, คอมโบ และคู่แข่ง")}
              </p>
            </div>
          </div>

          {displayScopedCount > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {!__DRAFT_ONLY__ && (
                <button
                  type="button"
                  onClick={() => setShareOpen(true)}
                  title={t("แชร์รูปสถิติ")}
                  disabled={!canShareCard}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1.5 border border-line-strong bg-panel px-3 font-display text-xs font-bold text-ink transition-colors enabled:hover:border-gold/60 enabled:hover:text-gold disabled:opacity-50"
                >
                  <Share2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="แชร์รูป" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  trackTelemetryEvent("feat_scouting_pdf");
                  setReportOpen(true);
                }}
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 border border-gold/50 bg-gold/10 px-3 font-display text-xs font-bold text-gold hover:bg-gold hover:text-bg"
              >
                <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t("Scouting Report")}</span>
              </button>
            </div>
          )}
        </header>

        {demoMode ? (
          <section
            aria-label={t("โหมดตัวอย่าง (Read-only · {0} เกม)", sampleTotalCount)}
            className="flex flex-wrap items-center justify-between gap-3 border border-gold/45 bg-gold/10 px-4 py-3"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="flex items-center gap-1.5 font-display text-xs font-bold tracking-wide text-gold sm:text-sm">
                <Trophy className="size-4 shrink-0" aria-hidden="true" />
                <span>{t("โหมดตัวอย่าง (Read-only · {0} เกม)", sampleTotalCount)}</span>
              </p>
              <p className="text-xs text-ink/90">
                {personalGames.length > 0
                  ? t("คุณมีประวัติบันทึกไว้แล้ว {0} เกม — อัปเกรดเป็น Pro, Duo หรือ Business เพื่อวิเคราะห์ข้อมูลจริงของคุณทันที", personalGames.length)
                  : t("ลองกดกรองทีม คู่แข่ง เลน และช่วงวันที่ได้เต็มที่ · อัปเกรดเพื่อวิเคราะห์ข้อมูลดราฟต์ของคุณเองสูงสุด 500 เกม")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {demoPromoActive &&
                (!isAuthenticated && onOpenAuthModal ? (
                  <button
                    type="button"
                    onClick={onOpenAuthModal}
                    className="inline-flex min-h-9 w-full shrink-0 items-center justify-center gap-1.5 border border-gold bg-gold px-4 text-center font-display text-xs font-bold text-bg hover:bg-gold/90 sm:w-auto"
                  >
                    <Gift className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("รับ Pro ฟรีถึง {0}", demoPromoShortDate)}</span>
                  </button>
                ) : (
                  <a
                    href="/plans"
                    onClick={(e) => handleSpaLinkClick(e, "/plans")}
                    className="inline-flex min-h-9 w-full shrink-0 items-center justify-center gap-1.5 border border-gold bg-gold px-4 text-center font-display text-xs font-bold text-bg hover:bg-gold/90 sm:w-auto"
                  >
                    <Gift className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("รับ Pro ฟรีถึง {0}", demoPromoShortDate)}</span>
                  </a>
                ))}
              {!isAuthenticated && onOpenAuthModal ? (
                <button
                  type="button"
                  onClick={onOpenAuthModal}
                  className={`inline-flex min-h-9 w-full shrink-0 items-center justify-center border px-4 text-center font-display text-xs font-bold sm:w-auto ${
                    demoPromoActive
                      ? "border-gold/60 bg-panel text-gold hover:bg-gold/10"
                      : "border-gold bg-gold text-bg hover:bg-gold/90"
                  }`}
                >
                  <StableButtonLabel message="เข้าสู่ระบบ" className="inline-grid text-center" />
                </button>
              ) : (
                <a
                  href="/plans"
                  onClick={(e) => handleSpaLinkClick(e, "/plans")}
                  className={`inline-flex min-h-9 w-full shrink-0 items-center justify-center border px-4 text-center font-display text-xs font-bold sm:w-auto ${
                    demoPromoActive
                      ? "border-gold/60 bg-panel text-gold hover:bg-gold/10"
                      : "border-gold bg-gold text-bg hover:bg-gold/90"
                  }`}
                >
                  <StableButtonLabel message="ดูแพ็ก" className="inline-grid text-center" />
                </a>
              )}
            </div>
          </section>
        ) : source === "sample" && (
          <section
            aria-label={t("ข้อมูลตัวอย่าง")}
            className="flex flex-wrap items-center gap-2 border border-line-strong bg-panel/80 px-4 py-2.5 text-xs text-muted"
          >
            <Trophy className="size-4 shrink-0 text-gold" aria-hidden="true" />
            <span>
              {t("กำลังดูข้อมูลตัวอย่าง (Read-only · {0} เกม) — เลือกทัวร์นาเมนต์อื่นเพื่อดูข้อมูลจริงของคุณ", sampleTotalCount)}
            </span>
          </section>
        )}

        {(isPaid || demoMode) && (
          <div className="space-y-2.5 border border-line bg-panel/60 p-3">
            <div
              role="group"
              aria-label={t("กรองเกม")}
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:flex lg:flex-wrap lg:items-end"
            >
              {(tournaments.length > 0 || !demoMode) && (
                <label className="col-span-2 grid min-w-0 gap-1 text-xs text-muted sm:col-span-1 lg:min-w-[180px] lg:flex-1">
                  <span className="truncate font-mono text-[11px]">{t("ทัวร์นาเมนต์")}</span>
                  <select
                    className={FILTER_CONTROL_CLASS}
                    value={showSampleData ? activeSampleDataset : `${showTeamHistory ? "team" : "personal"}:${activeTournament}`}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (!demoMode) {
                        if (isSampleTournamentId(value)) {
                          const nextDataset = resolveSampleDatasetId(value);
                          if (source !== "sample") enterSampleSource(nextDataset);
                          else setTournamentFilter(nextDataset);
                          return;
                        }
                        const nextSource: "personal" | "team" = value.startsWith("team:") ? "team" : "personal";
                        const nextTour = value.slice(nextSource.length + 1);
                        const nextSourceGames = nextSource === "team" ? teamGames : personalGames;
                        const nextGames =
                          nextTour === ALL_TOURNAMENTS
                            ? nextSourceGames
                            : nextSourceGames.filter((game) => (game.tournament?.id ?? "") === nextTour);
                        setSource(nextSource);
                        setTournamentFilter(nextTour);
                        const currentLower = focusTeam.trim().toLowerCase();
                        const hasCurrentTeam =
                          Boolean(currentLower) &&
                          nextGames.some(
                            (g) =>
                              g.blueTeamName?.trim().toLowerCase() === currentLower ||
                              g.redTeamName?.trim().toLowerCase() === currentLower,
                          );
                        if (hasCurrentTeam) {
                          setAllTeamsSelected(false);
                          setSelectedTeam(focusTeam);
                        } else {
                          setAllTeamsSelected(true);
                          setSelectedTeam("");
                          if (sortBy === "delta") setSortBy("games");
                        }
                        setSeriesFilter([]);
                        setOpponentFilter("ALL");
                        return;
                      }
                      setTournamentFilter(resolveSampleDatasetId(value));
                    }}
                  >
                    {!demoMode ? (
                      <>
                        <optgroup label={t("ประวัติส่วนตัว ({0})", personalGames.length)}>
                          <option value={`personal:${ALL_TOURNAMENTS}`}>{t("ทุกทัวร์นาเมนต์ (ส่วนตัว)")}</option>
                          {(personalHasUnassigned || (!showTeamHistory && !showSampleData && activeTournament === "")) && (
                            <option value="personal:">{t("ไม่สังกัดทัวร์นาเมนต์")}</option>
                          )}
                          {personalTournaments.map(({ id, name }) => (
                            <option key={`personal:${id}`} value={`personal:${id}`}>
                              {name}
                            </option>
                          ))}
                        </optgroup>
                        {canLoadTeamHistory && team && (
                          <optgroup label={t("ประวัติทีม · {0} ({1})", team.owner_username, teamGames.length)}>
                            <option value={`team:${ALL_TOURNAMENTS}`}>{t("ทุกทัวร์นาเมนต์ (ทีม)")}</option>
                            {(teamHasUnassigned || (showTeamHistory && activeTournament === "")) && (
                              <option value="team:">{t("ไม่สังกัดทัวร์นาเมนต์ (ทีม)")}</option>
                            )}
                            {teamTournaments.map(({ id, name }) => (
                              <option key={`team:${id}`} value={`team:${id}`}>
                                {t("{0} (ทีม)", name)}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label={t("ข้อมูลตัวอย่าง")}>
                          {sampleTournamentOptions.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} ({item.totalGames})
                            </option>
                          ))}
                        </optgroup>
                      </>
                    ) : (
                      sampleTournamentOptions.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} ({item.totalGames})
                        </option>
                      ))
                    )}
                  </select>
                </label>
              )}
              {teamNames.length > 0 && (
                <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[140px] lg:flex-1">
                  <span className="truncate font-mono text-[11px]">{t("ทีม")}</span>
                  <select
                    value={focusTeam}
                    onChange={(e) => {
                      const value = e.target.value;
                      setAllTeamsSelected(value === "");
                      setSelectedTeam(value);
                      setOpponentFilter("ALL");
                      setSeriesFilter([]);
                      if (value === "" && sortBy === "delta") setSortBy("games");
                      if (value !== "" && sortBy === "contest") setSortBy("games");
                    }}
                    className={`${FILTER_CONTROL_CLASS} font-bold text-gold`}
                  >
                    <option value="">{t("ทุกทีม")}</option>
                    {teamNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!allTeamsMode && teamNames.length > 0 && (
                <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[140px] lg:flex-1">
                  <span className="truncate font-mono text-[11px]">{t("เจอคู่แข่ง")}</span>
                  <select
                    value={opponentFilter}
                    onChange={(e) => setOpponentFilter(e.target.value)}
                    className={FILTER_CONTROL_CLASS}
                  >
                    <option value="ALL">{t("ทุกทีม")}</option>
                    {opponents.map((opp) => (
                      <option key={opp} value={opp}>
                        {opp}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!showSampleData && (
                <div className="min-w-0 lg:min-w-[175px] lg:flex-1">
                  <SeriesPicker options={seriesOptions} selected={activeSeries} onChange={setSeriesFilter} />
                </div>
              )}
              <label className="grid min-w-0 gap-1 text-xs text-muted lg:min-w-[145px] lg:flex-1">
                <span className="truncate font-mono text-[11px]">{t("วันที่บันทึก")}</span>
                <select
                  className={FILTER_CONTROL_CLASS}
                  value={showSampleData && datePreset === "custom" ? "all" : datePreset}
                  onChange={(event) => {
                    const nextPreset = event.target.value as DatePreset;
                    const currentToday = localCalendarDate(new Date());
                    setToday(currentToday);
                    if (nextPreset === "custom") {
                      if (!dateFrom && !dateTo) {
                        let minTime = Infinity;
                        let maxTime = -Infinity;
                        for (const game of tournamentGames) {
                          if (activeSeries.size > 0 && !activeSeries.has(getGameSeriesKey(game))) continue;
                          if (!scopeMatchesTeam(game)) continue;
                          const time = recordedGameTime(game);
                          if (time === null) continue;
                          if (time < minTime) minTime = time;
                          if (time > maxTime) maxTime = time;
                        }
                        const fallbackFrom = Number.isFinite(minTime)
                          ? localCalendarDate(new Date(minTime))
                          : currentToday;
                        const maxDatedDay = Number.isFinite(maxTime)
                          ? localCalendarDate(new Date(maxTime))
                          : currentToday;
                        setDateFrom(fallbackFrom);
                        setDateTo(maxDatedDay > currentToday ? maxDatedDay : currentToday);
                      }
                    } else {
                      setDateFrom("");
                      setDateTo("");
                    }
                    setDatePreset(nextPreset);
                  }}
                >
                  <option value="all">{t("ทุกช่วงเวลา")}</option>
                  <option value="last7">{t("7 วันล่าสุด")}</option>
                  <option value="last30">{t("30 วันล่าสุด")}</option>
                  {!showSampleData && <option value="custom">{t("กำหนดวันที่เอง")}</option>}
                </select>
              </label>
              <button
                type="button"
                role="switch"
                aria-checked={showAdvanced}
                onClick={() => setShowAdvanced((value) => !value)}
                title={t("แสดงช่วงความน่าเชื่อถือ กราฟฟอร์ม อัตราชนะถ่วงน้ำหนัก และคำอธิบายค่าสถิติ")}
                className="inline-flex min-h-9 min-w-0 items-center justify-between gap-2 self-end border border-line-strong bg-panel px-2.5 font-display text-xs font-semibold text-ink hover:border-gold/60 focus-visible:outline-2 focus-visible:outline-gold aria-checked:border-gold/60 aria-checked:text-gold lg:flex-none"
              >
                <span className="min-w-0 truncate">{t("สถิติขั้นสูง")}</span>
                <span
                  aria-hidden="true"
                  className={`relative h-4 w-7 shrink-0 border transition-colors ${showAdvanced ? "border-gold bg-gold/30" : "border-line-strong bg-bg"}`}
                >
                  <span
                    className={`absolute top-0.5 size-2.5 transition-all ${showAdvanced ? "left-3.5 bg-gold" : "left-0.5 bg-dim"}`}
                  />
                </span>
              </button>
            </div>

            {!showSampleData && datePreset === "custom" && (
              <div className="grid grid-cols-2 gap-2.5 sm:max-w-md">
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-mono text-[11px]">{t("วันที่บันทึกเริ่มต้น")}</span>
                  <input type="date" className={FILTER_CONTROL_CLASS} value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} />
                </label>
                <label className="grid min-w-0 gap-1 text-xs text-muted">
                  <span className="truncate font-mono text-[11px]">{t("วันที่บันทึกสิ้นสุด")}</span>
                  <input type="date" className={FILTER_CONTROL_CLASS} value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} />
                </label>
              </div>
            )}

            {(hasActiveFilters || undatedExcludedCount > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2 text-[11px]">
                <span className="font-mono text-dim">
                  {!invalidDateRange && (
                    <>
                      {allTeamsMode
                        ? t("กำลังแสดงภาพรวมทุกทีม ({0} เกม)", displayScopedCount)
                        : t("กำลังแสดงข้อมูลทีม {0} ({1} เกม)", focusTeam, stats.total)}
                      {undatedExcludedCount > 0 && (
                        <span className="ml-2 text-gold">
                          · {t("หมายเหตุ: ไม่รวม {0} เกมที่ไม่ได้บันทึกวันที่", undatedExcludedCount)}
                        </span>
                      )}
                    </>
                  )}
                </span>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex min-h-7 items-center gap-1 border border-line-strong bg-panel px-2.5 font-display text-[11px] font-semibold text-gold hover:border-gold"
                  >
                    <RotateCcw className="size-3" />
                    <span><StableButtonLabel message="ล้างตัวกรอง" /></span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {canLoadTeamHistory && teamStatus === "error" && (showTeamHistory || (source === "personal" && !team)) && (
          <Alert className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("โหลดประวัติทีมไม่สำเร็จ")}</span>
            <button type="button" onClick={reloadTeamHistory} className="min-h-8 border border-current px-2.5 font-semibold">
              <StableButtonLabel message="ลองใหม่" />
            </button>
          </Alert>
        )}

        {showSampleData && sampleError ? (
          <Alert className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("โหลดข้อมูลตัวอย่างไม่สำเร็จ")}</span>
            <button type="button" onClick={() => setSampleReload((c) => c + 1)} className="min-h-8 border border-current px-2.5 font-semibold">
              <StableButtonLabel message="ลองใหม่" />
            </button>
          </Alert>
        ) : showSampleData && !sampleData ? (
          <section role="status" className="border border-dashed border-line bg-panel/40 p-8 text-center text-sm text-muted">
            {t("กำลังโหลดข้อมูลตัวอย่าง…")}
          </section>
        ) : !demoMode && showTeamHistory && teamStatus !== "ready" ? (
          teamStatus === "loading" && (
            <section role="status" className="border border-dashed border-line bg-panel/40 p-8 text-center text-sm text-muted">
              {t("กำลังโหลดประวัติทีม")}
            </section>
          )
        ) : !showSampleData && invalidDateRange ? (
          <Alert>{t("วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่มต้น")}</Alert>
        ) : (allTeamsMode ? displayScopedCount : stats.total) === 0 ? (
          <section className="space-y-3 border border-dashed border-line bg-panel/40 p-10 text-center text-sm text-muted">
            <p>
              {showTeamHistory && team && teamGames.length === 0
                ? t("ยังไม่มีเกมในประวัติทีม {0} — เปิด 'ประวัติเกม' บนกระดานดราฟต์เพื่อบันทึกหรือแชร์เกมเข้าทีม", team.owner_username)
                : !showSampleData && activeGames.length === 0
                  ? t("ยังไม่มีเกมที่บันทึกในประวัติสำหรับแสดงสถิติ")
                  : t("ไม่พบเกมตามตัวกรอง")}
            </p>
            {showTeamHistory && team && teamGames.length === 0 ? (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <a
                  href="/"
                  onClick={(e) => handleSpaLinkClick(e, "/")}
                  className="inline-flex min-h-9 items-center border border-gold bg-gold px-4 font-display text-xs font-bold text-bg hover:bg-gold/90"
                >
                  {t("ไปกระดานดราฟต์")}
                </a>
                {team.is_owner && team.members.length === 1 && (
                  <a
                    href="/profile"
                    onClick={(e) => handleSpaLinkClick(e, "/profile")}
                    className="inline-flex min-h-9 items-center border border-blue/50 bg-blue/10 px-4 font-display text-xs font-bold text-blue hover:bg-blue/20"
                  >
                    {t("ชวนเพื่อนเข้าทีม")}
                  </a>
                )}
              </div>
            ) : (
              !showSampleData && activeGames.length === 0 && (
                <p className="text-xs text-dim">
                  {t("แนะนำบันทึกอย่างน้อย 40 เกมที่มีผลแพ้-ชนะ เพื่อให้สถิติทีมและเมต้าวิเคราะห์ได้แม่นยำ")}
                </p>
              )
            )}
            {(showSampleData || activeGames.length > 0) && hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex min-h-9 items-center gap-1.5 border border-gold/60 bg-gold/10 px-4 font-display text-xs font-bold text-gold hover:bg-gold hover:text-bg"
              >
                <RotateCcw className="size-3.5" />
                <span><StableButtonLabel message="ล้างตัวกรอง" /></span>
              </button>
            )}
          </section>
        ) : (
          <div
            aria-busy={showSampleData && sampleLoading}
            className={`space-y-4 transition-opacity ${showSampleData && sampleLoading ? "opacity-75" : ""}`}
          >
            {!showSampleData && (allTeamsMode && allStats ? allStats.decided : stats.decided) < 40 && (
              <SampleSizeNotice decided={allTeamsMode && allStats ? allStats.decided : stats.decided} />
            )}
            <ScrimDashboardResults
              // Remount per scope so card-local View All state does not carry over to another team or dataset.
              key={`${source}|${tournamentFilter}|${focusTeam}|${opponentFilter}`}
              allStats={allStats}
              stats={stats}
              focusTeam={focusTeam}
              opponentFilter={opponentFilter}
              setOpponentFilter={setOpponentFilter}
              insights={insights}
              heroMap={heroMap}
              advancedStats={advancedStats}
              showAdvanced={showAdvanced}
              activeTab={activeTab}
              setActiveTab={selectTab}
              openInsight={openInsight}
              selectSpecificTeam={selectSpecificTeam}
              filteredHeroRows={filteredHeroRows}
              filteredAllHeroRows={filteredAllHeroRows}
              heroControls={{
                laneFilter,
                onLaneChange: setLaneFilter,
                heroSearch,
                onSearchChange: setHeroSearch,
                sortBy: effectiveSortBy,
                onSortChange: setSortBy,
                showAdvanced,
              }}
              enemyTab={enemyTab}
              setEnemyTab={setEnemyTab}
              isCardExpanded={isCardExpanded}
              toggleCard={toggleCard}
              periodDiff={(
                <PeriodDiffCard
                  scopedGames={scopedGames}
                  activeGames={activeGames}
                  tournaments={tournaments}
                  focusTeam={focusTeam}
                  opponentFilter={opponentFilter}
                  heroMap={heroMap}
                  precomputedDiff={showSampleData ? (sampleData?.periodDiff ?? null) : undefined}
                  controlledMode={showSampleData ? samplePeriodMode : undefined}
                  onControlledModeChange={showSampleData ? setSamplePeriodMode : undefined}
                />
              )}
            />
          </div>
        )}
      </div>

      {reportOpen && (
        <Suspense fallback={null}>
          <ScoutingReportModal
            open={reportOpen}
            onClose={() => setReportOpen(false)}
            focusTeam={focusTeam}
            opponentFilter={opponentFilter}
            stats={stats}
            allStats={allStats}
            advanced={advancedStats}
            periodDiff={modalPeriodDiff}
            heroMap={heroMap}
          />
        </Suspense>
      )}
      {!__DRAFT_ONLY__ && shareOpen && shareCardData && (
        <Suspense fallback={null}>
          <ScrimShareModal
            data={shareCardData}
            onClose={() => setShareOpen(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
