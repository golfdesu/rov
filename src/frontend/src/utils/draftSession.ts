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
  formatRecordedTimestamp,
  getGameSeriesKey,
  getRecordedTeamNames,
  INITIAL_DRAFT_STATE,
  LANE_CYCLE,
  MAX_DRAFT_HISTORY,
  MAX_SERIES_ANCHOR_LENGTH,
  normalizeTournament,
  normalizeHistoryName,
  reconstructDraftHistory,
  setRecordedTeamNames,
} from "./draft";
import { displayName } from "./heroNames";

export const MAX_SERIES_GAMES = 100;
const MAX_IMPORT_GAMES = 500;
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
};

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

function normalizeHeroList(arr: unknown): string[] {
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

function normalizePickLanes(raw: unknown): Record<string, LaneKey> {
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ImportParseError =
  | "invalid_format"
  | "too_many_games"
  | "out_of_bounds"
  | "invalid_hero"
  | "duplicate_hero";

export type ImportParseResult =
  | { ok: true; games: RecordedDraftGame[] }
  | { ok: false; error: ImportParseError };

function resolveValidHeroList(
  rawList: unknown,
  validLookup: Map<string, string> | null,
): { heroes: string[] } | { error: "invalid_format" | "invalid_hero" } {
  if (!Array.isArray(rawList)) return { error: "invalid_format" };
  const heroes: string[] = [];
  for (const entry of rawList) {
    if (typeof entry !== "string") return { error: "invalid_hero" };
    const trimmed = entry.trim();
    if (!trimmed) return { error: "invalid_hero" };
    const canonical = displayName(trimmed);
    if (canonical.length > 64) return { error: "invalid_hero" };
    if (validLookup) {
      const matched = validLookup.get(canonical.toLowerCase()) ?? validLookup.get(trimmed.toLowerCase());
      if (!matched) return { error: "invalid_hero" };
      heroes.push(matched);
    } else {
      heroes.push(canonical);
    }
  }
  return { heroes };
}

export function parseImportedDraftGames(
  raw: unknown,
  validHeroNames?: ReadonlySet<string>,
): ImportParseResult {
  const items = Array.isArray(raw)
    ? raw
    : isPlainRecord(raw) && Array.isArray(raw.seriesGames)
      ? raw.seriesGames
      : null;
  if (!items || items.length === 0) return { ok: false, error: "invalid_format" };
  if (items.length > MAX_IMPORT_GAMES) return { ok: false, error: "too_many_games" };

  let validLookup: Map<string, string> | null = null;
  if (validHeroNames && validHeroNames.size > 0) {
    validLookup = new Map();
    for (const hero of validHeroNames) {
      const canonical = displayName(hero.trim());
      validLookup.set(hero.trim().toLowerCase(), canonical);
      validLookup.set(canonical.toLowerCase(), canonical);
    }
  }

  const stamp = Date.now();
  const parsed: RecordedDraftGame[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isPlainRecord(item)) return { ok: false, error: "invalid_format" };
    const blueTeamName = typeof item.blueTeamName === "string" ? item.blueTeamName.trim() : "";
    const redTeamName = typeof item.redTeamName === "string" ? item.redTeamName.trim() : "";
    if (!blueTeamName || !redTeamName) return { ok: false, error: "invalid_format" };
    if (blueTeamName.length > 64 || redTeamName.length > 64) {
      return { ok: false, error: "out_of_bounds" };
    }

    const bpRes = resolveValidHeroList(item.bluePicks, validLookup);
    const rpRes = resolveValidHeroList(item.redPicks, validLookup);
    const bbRes = resolveValidHeroList(item.blueBans, validLookup);
    const rbRes = resolveValidHeroList(item.redBans, validLookup);
    for (const res of [bpRes, rpRes, bbRes, rbRes]) {
      if ("error" in res) return { ok: false, error: res.error };
    }
    if ("error" in bpRes || "error" in rpRes || "error" in bbRes || "error" in rbRes) {
      return { ok: false, error: "invalid_format" };
    }
    const bluePicks = bpRes.heroes;
    const redPicks = rpRes.heroes;
    const blueBans = bbRes.heroes;
    const redBans = rbRes.heroes;

    if (bluePicks.length > 5 || redPicks.length > 5 || blueBans.length > 4 || redBans.length > 4) {
      return { ok: false, error: "out_of_bounds" };
    }
    if (bluePicks.length + redPicks.length + blueBans.length + redBans.length === 0) {
      return { ok: false, error: "invalid_format" };
    }

    const inGameSeen = new Set<string>();
    for (const hero of [...blueBans, ...redBans, ...bluePicks, ...redPicks]) {
      const key = hero.toLowerCase();
      if (inGameSeen.has(key)) return { ok: false, error: "duplicate_hero" };
      inGameSeen.add(key);
    }

    let gameNumber = 1;
    if (item.gameNumber !== undefined) {
      if (
        typeof item.gameNumber !== "number" ||
        !Number.isInteger(item.gameNumber) ||
        item.gameNumber < 1 ||
        item.gameNumber > 7
      ) {
        return { ok: false, error: "out_of_bounds" };
      }
      gameNumber = item.gameNumber;
    }

    let blueSideTeam: TeamId = "A";
    if (item.blueSideTeam !== undefined) {
      if (item.blueSideTeam !== "A" && item.blueSideTeam !== "B") {
        return { ok: false, error: "invalid_format" };
      }
      blueSideTeam = item.blueSideTeam;
    }

    let winner: TeamId | undefined;
    if (item.winner !== undefined && item.winner !== null) {
      if (item.winner !== "A" && item.winner !== "B") {
        return { ok: false, error: "invalid_format" };
      }
      winner = item.winner;
    }

    const id =
      item.id === undefined
        ? `import-${stamp}-${i}-g${gameNumber}`
        : typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : "";
    if (!id || id.length > 64) return { ok: false, error: "out_of_bounds" };

    let seriesName: string | undefined;
    if (item.seriesName !== undefined && item.seriesName !== null) {
      if (typeof item.seriesName !== "string") return { ok: false, error: "invalid_format" };
      const trimmedSeries = item.seriesName.trim();
      if (trimmedSeries.length > MAX_SERIES_ANCHOR_LENGTH) return { ok: false, error: "out_of_bounds" };
      seriesName = trimmedSeries || undefined;
    }
    const seriesId = item.seriesId;
    if (seriesId != null && (typeof seriesId !== "string" || !DRAFT_GROUP_ID.test(seriesId))) {
      return { ok: false, error: "invalid_format" };
    }
    const tournament = normalizeTournament(item.tournament);
    if (item.tournament != null && !tournament) return { ok: false, error: "invalid_format" };
    const seriesTitle = normalizeHistoryName(item.seriesTitle);
    const gameName = normalizeHistoryName(item.gameName);
    if ((item.seriesTitle != null && !seriesTitle) || (item.gameName != null && !gameName)) {
      return { ok: false, error: "invalid_format" };
    }
    if (item.gameNameShared != null && typeof item.gameNameShared !== "boolean") {
      return { ok: false, error: "invalid_format" };
    }
    if (item.teamNamesShared != null && typeof item.teamNamesShared !== "boolean") {
      return { ok: false, error: "invalid_format" };
    }
    if (item.locked != null && typeof item.locked !== "boolean") {
      return { ok: false, error: "invalid_format" };
    }

    let timestamp = formatRecordedTimestamp(new Date(stamp), false);
    if (item.timestamp !== undefined && item.timestamp !== null) {
      if (typeof item.timestamp !== "string") return { ok: false, error: "invalid_format" };
      const trimmedTs = item.timestamp.trim();
      if (trimmedTs.length > 32) return { ok: false, error: "out_of_bounds" };
      if (trimmedTs) timestamp = trimmedTs;
    }

    let blueWinRate = DEFAULT_WIN_RATE;
    if (item.blueWinRate !== undefined && item.blueWinRate !== null) {
      if (
        typeof item.blueWinRate !== "number" ||
        !Number.isFinite(item.blueWinRate) ||
        item.blueWinRate < 0 ||
        item.blueWinRate > 100
      ) {
        return { ok: false, error: "out_of_bounds" };
      }
      blueWinRate = item.blueWinRate;
    }

    let validatedPickLanes: Record<string, LaneKey> = {};
    if (item.pickLanes !== undefined && item.pickLanes !== null) {
      if (!isPlainRecord(item.pickLanes)) return { ok: false, error: "invalid_format" };
      const rawEntries = Object.entries(item.pickLanes);
      if (rawEntries.length > 10) return { ok: false, error: "out_of_bounds" };
      for (const [rawHero, rawLane] of rawEntries) {
        if (typeof rawLane !== "string" || !LANE_CYCLE.includes(rawLane as LaneKey)) {
          return { ok: false, error: "invalid_format" };
        }
        const canonical = displayName(rawHero.trim());
        const resolved = validLookup
          ? (validLookup.get(canonical.toLowerCase()) ?? validLookup.get(rawHero.trim().toLowerCase()))
          : canonical;
        if (!resolved) return { ok: false, error: "invalid_hero" };
        validatedPickLanes[resolved] = rawLane as LaneKey;
      }
      validatedPickLanes = filterPickLanes(validatedPickLanes, bluePicks, redPicks);
    }

    let validatedGlobalBans: GlobalBanLists | null = null;
    if (item.globalBans !== undefined && item.globalBans !== null) {
      if (!isPlainRecord(item.globalBans)) return { ok: false, error: "invalid_format" };
      const gbA = resolveValidHeroList(item.globalBans.teamAUsed ?? [], validLookup);
      const gbB = resolveValidHeroList(item.globalBans.teamBUsed ?? [], validLookup);
      const gbU = resolveValidHeroList(item.globalBans.universalBans ?? [], validLookup);
      if ("error" in gbA || "error" in gbB || "error" in gbU) {
        const firstErr = "error" in gbA ? gbA.error : "error" in gbB ? gbB.error : "error" in gbU ? gbU.error : "invalid_format";
        return { ok: false, error: firstErr };
      }
      if (gbA.heroes.length > 60 || gbB.heroes.length > 60 || gbU.heroes.length > 60) {
        return { ok: false, error: "out_of_bounds" };
      }
      validatedGlobalBans = {
        teamAUsed: Array.from(new Set(gbA.heroes)),
        teamBUsed: Array.from(new Set(gbB.heroes)),
        universalBans: Array.from(new Set(gbU.heroes)),
      };
    }

    parsed.push({
      id,
      gameNumber,
      timestamp,
      seriesName,
      seriesTitle,
      gameName,
      gameNameShared: item.gameNameShared === true,
      teamNamesShared: item.teamNamesShared === true,
      seriesId,
      tournament,
      blueSideTeam,
      blueTeamName,
      redTeamName,
      winner,
      locked: item.locked === true,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      pickLanes: validatedPickLanes,
      blueWinRate,
      globalBans: validatedGlobalBans,
    });
  }
  return parsed.length > 0 ? { ok: true, games: parsed } : { ok: false, error: "invalid_format" };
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
    useLookahead: Boolean(parsed.useLookahead),
    engine: sanitizeEngine(parsed.engine),
    league: sanitizeLeague(parsed.league),
    globalBans,
    fromTeamHistory: parsed.fromTeamHistory === true,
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
    return { ...normalizeSessionPayload(parsed), parkedDrafts };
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
    blueWinRate: session.blueWinRate ?? DEFAULT_WIN_RATE,
    winHistory: sanitizeWinHistory(session.winHistory),
  };
}
