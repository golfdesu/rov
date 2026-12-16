import { browserStorage } from "./storage";
import {
  type DraftSessionPayload,
  type GlobalBanLists,
  type GlobalBanState,
  type LaneKey,
  type LeagueCode,
  type RecordedDraftGame,
  type TeamId,
} from "../types/draft";
import {
  DEFAULT_WIN_RATE,
  type DraftMachineState,
  DRAFT_GROUP_ID,
  EMPTY_GLOBAL_BANS,
  EMPTY_PREDICTION,
  getGameSeriesKey,
  getRecordedTeamNames,
  INITIAL_DRAFT_STATE,
  LANE_CYCLE,
  loadedLanesOf,
  MAX_DRAFT_HISTORY,
  normalizeTournament,
  normalizeHistoryName,
  reconstructDraftHistory,
  setRecordedTeamNames,
} from "./draft";
import { type DraftSyncState, isDraftSyncState } from "./draftSync";
import { displayName } from "./heroNames";

export const MAX_SERIES_GAMES = 100;
export const SESSION_STORAGE_KEY = "rov_draft_session_v1";
const VALID_LEAGUES: readonly LeagueCode[] = ["GLOBAL", "RPL", "GCS", "AOG", "INTL"];

export type ParkedDraft = Pick<
  DraftMachineState,
  "stepIndex" | "bluePicks" | "redPicks" | "blueBans" | "redBans" | "history" | "blueWinRate"
> & {
  winHistory: DraftSessionPayload["winHistory"];
  blueSideTeam: TeamId;
  pickLanes: Record<string, LaneKey>;
  globalBans?: GlobalBanLists;
};

// Parked drafts are kept with the local board snapshot, scoped to its guest or account storage key.
export type LocalDraftSession = DraftSessionPayload & {
  parkedDrafts?: Record<string, ParkedDraft>;
  parkedSeriesKeys?: 1;
  sync?: DraftSyncState;
  removedGames?: RemovedGames;
};

/** Which button removed each saved game, by game id. Sent until a save confirms it, so the server can tell a
 * deletion from a lost game. */
export type RemovedGames = Record<string, "game" | "series">;

export function getGameNameSource(games: readonly RecordedDraftGame[], seriesKey: string, gameNumber: number) {
  let currentGame: RecordedDraftGame | undefined;
  for (const game of games) {
    if (getGameSeriesKey(game) !== seriesKey) continue;
    if (game.gameNameShared) return game;
    if (game.gameNumber === gameNumber) currentGame = game;
  }
  return currentGame;
}

export function applySharedTeamNames(
  games: readonly RecordedDraftGame[], snapshot: RecordedDraftGame, seriesKey: string,
): RecordedDraftGame {
  const source = games.find((game) => game.teamNamesShared && getGameSeriesKey(game) === seriesKey);
  return source ? setRecordedTeamNames(snapshot, getRecordedTeamNames(source)) : snapshot;
}

export function upsertSeriesGame(
  list: RecordedDraftGame[],
  snapshot: RecordedDraftGame,
  currentGroup: string,
  limit?: number,
): RecordedDraftGame[] {
  if (list.some((g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === snapshot.gameNumber && g.locked)) {
    return list;
  }
  const nameSource = getGameNameSource(list, currentGroup, snapshot.gameNumber);
  const namedDraft = nameSource
    ? { ...snapshot, gameName: nameSource.gameName, gameNameShared: nameSource.gameNameShared }
    : snapshot;
  const savedDraft = applySharedTeamNames(list, namedDraft, currentGroup);
  const filtered = list.filter(
    (g) => !(getGameSeriesKey(g) === currentGroup && g.gameNumber === snapshot.gameNumber),
  );
  if (limit !== undefined) {
    return filtered.length >= limit && filtered.length === list.length ? list : [savedDraft, ...filtered];
  }
  return [savedDraft, ...filtered].slice(0, MAX_SERIES_GAMES);
}

export function sanitizeLeague(v: unknown): LeagueCode {
  if (v === "APL" || v === "AIC") return "INTL";
  return typeof v === "string" && VALID_LEAGUES.includes(v as LeagueCode) ? (v as LeagueCode) : "GLOBAL";
}

function sanitizeEngine(_v: unknown): "sota" {
  return "sota";
}

export function sanitizeWinHistory(arr: unknown): number[] {
  if (!Array.isArray(arr)) return [];
  const out: number[] = [];
  arr.forEach((v, i) => {
    if (typeof v === "number" && Number.isFinite(v)) {
      out[i] = v;
    }
  });
  return out;
}

export function normalizeHeroList(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of arr) {
    if (typeof h !== "string") continue;
    const canonical = displayName(h);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}

export function normalizePickLanes(raw: unknown): Record<string, LaneKey> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, LaneKey> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k !== "string" || typeof v !== "string") continue;
    if (!LANE_CYCLE.includes(v as LaneKey)) continue;
    const canonical = displayName(k);
    if (canonical) out[canonical] = v as LaneKey;
  }
  return out;
}

export function normalizeGlobalBanLists(lists: GlobalBanLists): GlobalBanLists {
  return {
    teamAUsed: normalizeHeroList(lists.teamAUsed),
    teamBUsed: normalizeHeroList(lists.teamBUsed),
    universalBans: normalizeHeroList(lists.universalBans),
  };
}

export function filterPickLanes(pickLanes: Record<string, LaneKey>, bluePicks: string[], redPicks: string[]) {
  const picked = new Set([...bluePicks, ...redPicks]);
  return Object.fromEntries(Object.entries(pickLanes).filter(([hero]) => picked.has(hero)));
}

/** Lanes saved with a game, or undefined when it has none (kept unset so sync sees older games as unchanged). */
export function normalizeShownLanes(raw: unknown, bluePicks: string[], redPicks: string[]) {
  const lanes = filterPickLanes(normalizePickLanes(raw), bluePicks, redPicks);
  return Object.keys(lanes).length > 0 ? lanes : undefined;
}

export function normalizeSessionPayload(parsed: Partial<DraftSessionPayload>): DraftSessionPayload {
  const rawGb = parsed.globalBans ? { ...EMPTY_GLOBAL_BANS, ...parsed.globalBans } : EMPTY_GLOBAL_BANS;
  const globalBans: GlobalBanState = {
    ...rawGb,
    ...normalizeGlobalBanLists(rawGb),
    seriesId: typeof rawGb.seriesId === "string" && DRAFT_GROUP_ID.test(rawGb.seriesId) ? rawGb.seriesId : null,
    seriesTitle: normalizeHistoryName(rawGb.seriesTitle),
    tournament: normalizeTournament(rawGb.tournament),
  };
  const seriesGames: RecordedDraftGame[] = Array.isArray(parsed.seriesGames)
    ? parsed.seriesGames.map((g) => {
        const bluePicks = normalizeHeroList(g.bluePicks);
        const redPicks = normalizeHeroList(g.redPicks);
        return {
          ...g,
          bluePicks,
          redPicks,
          blueBans: normalizeHeroList(g.blueBans),
          redBans: normalizeHeroList(g.redBans),
          pickLanes: filterPickLanes(normalizePickLanes(g.pickLanes), bluePicks, redPicks),
          shownLanes: normalizeShownLanes(g.shownLanes, bluePicks, redPicks),
          globalBans: g.globalBans ? normalizeGlobalBanLists(g.globalBans) : null,
          seriesId: typeof g.seriesId === "string" && DRAFT_GROUP_ID.test(g.seriesId) ? g.seriesId : null,
          seriesTitle: normalizeHistoryName(g.seriesTitle),
          gameName: normalizeHistoryName(g.gameName),
          gameNameShared: g.gameNameShared === true,
          teamNamesShared: g.teamNamesShared === true,
          locked: g.locked === true,
          tournament: normalizeTournament(g.tournament),
        };
      })
    : [];

  return {
    stepIndex: typeof parsed.stepIndex === "number" ? parsed.stepIndex : 0,
    bluePicks: normalizeHeroList(parsed.bluePicks),
    redPicks: normalizeHeroList(parsed.redPicks),
    blueBans: normalizeHeroList(parsed.blueBans),
    redBans: normalizeHeroList(parsed.redBans),
    pickLanes: normalizePickLanes(parsed.pickLanes),
    history: Array.isArray(parsed.history)
      ? parsed.history.slice(-MAX_DRAFT_HISTORY).map((entry) => {
          const bluePicks = normalizeHeroList(entry.bluePicks);
          const redPicks = normalizeHeroList(entry.redPicks);
          return {
            ...entry,
            bluePicks,
            redPicks,
            blueBans: normalizeHeroList(entry.blueBans),
            redBans: normalizeHeroList(entry.redBans),
            pickLanes: entry.pickLanes == null
              ? undefined
              : filterPickLanes(normalizePickLanes(entry.pickLanes), bluePicks, redPicks),
          };
        })
      : [],
    winHistory: Array.isArray(parsed.winHistory) ? parsed.winHistory : [],
    blueWinRate: typeof parsed.blueWinRate === "number" ? parsed.blueWinRate : DEFAULT_WIN_RATE,
    engine: sanitizeEngine(parsed.engine),
    league: sanitizeLeague(parsed.league),
    globalBans,
    fromTeamHistory: parsed.fromTeamHistory === true,
    shownLanes: normalizeShownLanes(parsed.shownLanes, normalizeHeroList(parsed.bluePicks), normalizeHeroList(parsed.redPicks)),
    seriesGames,
    updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
  };
}

/**
 * Merges a guest draft session into an existing account session without discarding
 * the account's saved series history (`seriesGames`).
 */
export function mergeGuestIntoAccountSession(
  rawGuest: Partial<DraftSessionPayload>,
  rawAccount: Partial<DraftSessionPayload> | null,
  limit?: number,
): DraftSessionPayload {
  const guest = normalizeSessionPayload(rawGuest);
  const account = rawAccount ? normalizeSessionPayload(rawAccount) : normalizeSessionPayload({});

  const guestBoardCount =
    guest.bluePicks.length + guest.redPicks.length + guest.blueBans.length + guest.redBans.length;
  const guestGbCount =
    guest.globalBans.teamAUsed.length + guest.globalBans.teamBUsed.length + guest.globalBans.universalBans.length;
  const useGuestBoard = guestBoardCount > 0 || guestGbCount > 0;
  const boardSource = useGuestBoard ? guest : account;

  const seenIds = new Set<string>();
  const mergedSeriesGames: RecordedDraftGame[] = [];
  const games = limit === undefined ? [...guest.seriesGames, ...account.seriesGames] : [...account.seriesGames, ...guest.seriesGames];
  const capacity = limit === undefined ? MAX_SERIES_GAMES : Math.max(limit, account.seriesGames.length);
  for (const game of games) {
    const gid = typeof game.id === "string" ? game.id.trim() : "";
    if (gid) {
      if (seenIds.has(gid)) continue;
      seenIds.add(gid);
    }
    mergedSeriesGames.push(game);
    if (mergedSeriesGames.length >= capacity) break;
  }

  return {
    ...boardSource,
    seriesGames: mergedSeriesGames,
    updatedAt: Math.max(Date.now(), account.updatedAt + 1),
  };
}

export function loadLocalSession(key = SESSION_STORAGE_KEY): LocalDraftSession | null {
  try {
    const raw = browserStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalDraftSession>;
    if (!parsed || typeof parsed !== "object") return null;
    const parkedDrafts = parsed.parkedSeriesKeys === 1
      ? parsed.parkedDrafts
      : Object.fromEntries(Object.entries(parsed.parkedDrafts ?? {}).map(([key, draft]) => [`name:${key}`, draft]));
    return {
      ...normalizeSessionPayload(parsed), parkedDrafts, sync: isDraftSyncState(parsed.sync) ? parsed.sync : undefined,
      removedGames: parsed.removedGames,
    };
  } catch {
    return null;
  }
}

export function saveLocalSession(payload: LocalDraftSession, key = SESSION_STORAGE_KEY): void {
  try {
    browserStorage.setItem(key, JSON.stringify({ ...payload, parkedSeriesKeys: 1 }));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function initMachineState(session: DraftSessionPayload | null): DraftMachineState {
  if (!session) return INITIAL_DRAFT_STATE;
  const reconstructed =
    session.history.length > 0
      ? {
          stepIndex: session.stepIndex,
          history: session.history,
        }
      : reconstructDraftHistory({
          bluePicks: session.bluePicks,
          redPicks: session.redPicks,
          blueBans: session.blueBans,
          redBans: session.redBans,
        });
  return {
    ...INITIAL_DRAFT_STATE,
    stepIndex: reconstructed.stepIndex,
    bluePicks: session.bluePicks,
    redPicks: session.redPicks,
    blueBans: session.blueBans,
    redBans: session.redBans,
    pickLanes: session.pickLanes ?? {},
    history: reconstructed.history,
    prediction: EMPTY_PREDICTION,
    // An empty board is always even, also in sessions saved before that rule.
    blueWinRate: reconstructed.stepIndex === 0 ? DEFAULT_WIN_RATE : (session.blueWinRate ?? DEFAULT_WIN_RATE),
    winHistory: reconstructed.stepIndex === 0 ? [DEFAULT_WIN_RATE] : sanitizeWinHistory(session.winHistory),
    loadedLanes: loadedLanesOf(session, session.shownLanes),
  };
}
