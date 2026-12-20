import type { SampleDatasetId } from "../../api/sampleAnalytics";
import { browserStorage } from "../../utils/storage";
import { LANES, type HeroSortKey, type LaneFilterKey } from "./scrimPresentation";

export type DatePreset = "all" | "last7" | "last30" | "custom";

export const SAVED_FILTERS_KEY_PREFIX = "minidraft_scrim_filters_v1:";
export const DEFAULT_SAMPLE_TOURNAMENT_ID: SampleDatasetId = "rpl-2026-winter";
export const DEFAULT_SAMPLE_TEAM = "BRU";

export const FILTER_CONTROL_CLASS = "min-h-9 min-w-0 w-full border border-transparent bg-panel-2 px-2.5 font-display text-base font-semibold text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold sm:text-xs";

export const VALID_DATE_PRESETS: ReadonlySet<DatePreset> = new Set(["all", "last7", "last30", "custom"]);
export const VALID_LANE_FILTERS: ReadonlySet<LaneFilterKey> = new Set(["ALL", ...LANES]);
export const VALID_SORT_KEYS: ReadonlySet<HeroSortKey> = new Set(["games", "contest", "bayesian", "delta", "winRate", "phase1"]);

export interface SavedScrimFilters {
  source: "personal" | "team" | "sample";
  tournamentFilter: string;
  allTeamsSelected: boolean;
  selectedTeam: string;
  opponentFilter: string;
  seriesFilter: string[];
  datePreset: DatePreset;
  dateFrom: string;
  dateTo: string;
  tagFilter: string;
  noteSearch: string;
  laneFilter: LaneFilterKey;
  sortBy: HeroSortKey;
  showAdvanced: boolean;
}

export function defaultScrimFilters(): SavedScrimFilters {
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
    tagFilter: "ALL",
    noteSearch: "",
    laneFilter: "ALL",
    sortBy: "games",
    showAdvanced: false,
  };
}

export function readSavedFilters(isPaid: boolean): SavedScrimFilters {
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
      tagFilter: typeof obj.tagFilter === "string" && obj.tagFilter ? obj.tagFilter : "ALL",
      noteSearch: typeof obj.noteSearch === "string" ? obj.noteSearch : "",
      laneFilter,
      sortBy,
      showAdvanced: obj.showAdvanced === true,
    };
  } catch {
    return defaults;
  }
}
