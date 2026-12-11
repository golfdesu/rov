import { browserStorage } from "../utils/storage";
import type { Message } from "../i18n/language";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApiError, deleteJson, getJson, isAbortError, postJson, putJson } from "../api/client";
import {
  CANONICAL_DRAFT_STEPS,
  type DraftPredictionResponse,
  type DraftSessionPayload,
  type GlobalBanLists,
  type GlobalBanState,
  type Hero,
  type HistorySeriesEdit,
  type LaneKey,
  type LeagueCode,
  type RecordedDraftGame,
  type TeamId,
  type TournamentRef,
} from "../types/draft";
import {
  activeGlobalBansForStep,
  blueTeamName,
  buildPoolHeroLaneMap,
  buildPredictPayload,
  createDraftGroupId,
  DEFAULT_WIN_RATE,
  type DraftMachineState,
  type DraftSlot,
  type DraftState,
  draftReducer,
  draftSlotKey,
  DRAFT_GROUP_ID,
  EMPTY_GLOBAL_BANS,
  EMPTY_PREDICTION,
  formatRecordedTimestamp,
  getCurrentDraftStep,
  getDraftSlotStep,
  getGameSeriesBaseName,
  getGameSeriesKey,
  getGameUnlockStatus,
  getRecordedTeamNames,
  getMaxUnlockedGame,
  getSeriesWinningHeroes,
  INITIAL_DRAFT_STATE,
  isSameRecordedDraft,
  LANE_CYCLE,
  MAX_DRAFT_HISTORY,
  MAX_SERIES_ANCHOR_LENGTH,
  normalizeTournament,
  normalizeHistoryName,
  type PredictionState,
  type PredictPoolContext,
  prioritizeMissingLanes,
  reconstructDraftHistory,
  redTeamName,
  resolveSeriesBaseName,
  resolveSeriesKey,
  setRecordedTeamNames,
  syncSeriesGlobalBans,
  unavailableSet,
} from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { captureAnalyticsEvent } from "../utils/analytics";

// Fetch a wider candidate pool so lane-filling and per-lane filtered heroes always have 5+ candidates
const CANDIDATE_POOL = 50;
export const MAX_SERIES_GAMES = 100;
const MAX_IMPORT_GAMES = 500;
const SESSION_STORAGE_KEY = "rov_draft_session_v1";
type DraftSaveSource = "finish_modal" | "snapshot" | "auto_switch";
const VALID_LEAGUES: readonly LeagueCode[] = ["GLOBAL", "RPL", "GCS", "AOG", "INTL"];

type ParkedDraft = Pick<
  DraftMachineState,
  "stepIndex" | "bluePicks" | "redPicks" | "blueBans" | "redBans" | "history" | "blueWinRate"
> & {
  winHistory: DraftSessionPayload["winHistory"];
  blueSideTeam: TeamId;
  pickLanes: Record<string, LaneKey>;
  globalBans?: GlobalBanLists;
};

// Parked drafts are kept with the local board snapshot, scoped to its guest or account storage key.
type LocalDraftSession = DraftSessionPayload & {
  parkedDrafts?: Record<string, ParkedDraft>;
  parkedSeriesKeys?: 1;
};

function findGlobalBanConflicts(draft: DraftState, globalBans: GlobalBanState) {
  const conflicts: { hero: string; slot: DraftSlot }[] = [];
  const next = { bluePicks: 0, redPicks: 0, blueBans: 0, redBans: 0 };
  for (const step of CANONICAL_DRAFT_STEPS) {
    const key = draftSlotKey(step);
    const index = next[key]++;
    const hero = draft[key][index];
    if (hero && activeGlobalBansForStep(globalBans, step.step).includes(hero)) {
      conflicts.push({ hero, slot: { side: step.side, action: step.action, index } });
    }
  }
  return conflicts;
}

function getGameNameSource(games: readonly RecordedDraftGame[], seriesKey: string, gameNumber: number) {
  let currentGame: RecordedDraftGame | undefined;
  for (const game of games) {
    if (getGameSeriesKey(game) !== seriesKey) continue;
    if (game.gameNameShared) return game;
    if (game.gameNumber === gameNumber) currentGame = game;
  }
  return currentGame;
}

function applySharedTeamNames(
  games: readonly RecordedDraftGame[], snapshot: RecordedDraftGame, seriesKey: string,
): RecordedDraftGame {
  const source = games.find((game) => game.teamNamesShared && getGameSeriesKey(game) === seriesKey);
  return source ? setRecordedTeamNames(snapshot, getRecordedTeamNames(source)) : snapshot;
}

function upsertSeriesGame(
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

function sanitizeLeague(v: unknown): LeagueCode {
  if (v === "APL" || v === "AIC") return "INTL";
  return typeof v === "string" && VALID_LEAGUES.includes(v as LeagueCode) ? (v as LeagueCode) : "GLOBAL";
}

function sanitizeEngine(_v: unknown): "sota" {
  return "sota";
}

function sanitizeWinHistory(arr: unknown): number[] {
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

function normalizeGlobalBanLists(lists: GlobalBanLists): GlobalBanLists {
  return {
    teamAUsed: normalizeHeroList(lists.teamAUsed),
    teamBUsed: normalizeHeroList(lists.teamBUsed),
    universalBans: normalizeHeroList(lists.universalBans),
  };
}

function filterPickLanes(pickLanes: Record<string, LaneKey>, bluePicks: string[], redPicks: string[]) {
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

function loadLocalSession(key = SESSION_STORAGE_KEY): LocalDraftSession | null {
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

function saveLocalSession(payload: LocalDraftSession, key = SESSION_STORAGE_KEY): void {
  try {
    browserStorage.setItem(key, JSON.stringify({ ...payload, parkedSeriesKeys: 1 }));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function initMachineState(session: DraftSessionPayload | null): DraftMachineState {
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

let cachedHeroesCatalog: { heroes: Hero[]; isFallback: boolean } | null = null;
let inflightHeroesPromise: Promise<{ heroes: Hero[]; isFallback: boolean }> | null = null;

export async function fetchHeroCatalogOnce(): Promise<{ heroes: Hero[]; isFallback: boolean }> {
  if (cachedHeroesCatalog) return cachedHeroesCatalog;
  if (inflightHeroesPromise) return inflightHeroesPromise;

  inflightHeroesPromise = (async () => {
    try {
      const data = await getJson<{ hero_details?: Hero[] }>("/heroes");
      if (data.hero_details && data.hero_details.length > 0) {
        const res = { heroes: data.hero_details, isFallback: false };
        cachedHeroesCatalog = res;
        return res;
      }
    } catch (err) {
      console.warn("Could not fetch /heroes from FastAPI, falling back to local images:", err);
    }

    const images = await getJson<Record<string, string>>("/hero_images.json");
    const heroes = Object.entries(images).map(([name, image_url], idx) => ({
      id: idx,
      name,
      role: "Fighter" as const,
      lane: "DS_Lane (ออฟเลน)",
      tier: "A" as const,
      image_url,
    }));
    const res = { heroes, isFallback: true };
    cachedHeroesCatalog = res;
    return res;
  })().finally(() => {
    inflightHeroesPromise = null;
  });

  return inflightHeroesPromise;
}

function useHeroCatalog() {
  const [heroes, setHeroes] = useState<Hero[]>(() => cachedHeroesCatalog?.heroes ?? []);
  const [isLoading, setIsLoading] = useState<boolean>(() => cachedHeroesCatalog === null);
  const [isFallback, setIsFallback] = useState<boolean>(() => cachedHeroesCatalog?.isFallback ?? false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchHeroCatalogOnce()
      .then((res) => {
        if (!cancelled) {
          setHeroes(res.heroes);
          setIsFallback(res.isFallback);
        }
      })
      .catch(() => {
        if (!cancelled) setError("โหลดข้อมูลฮีโร่ไม่สำเร็จ");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { heroes, isLoading, isFallback, error };
}

export interface UseDraftOptions {
  persistSession?: boolean;
  storageKey?: string | null;
  enabled?: boolean;
  predictionTeam?: TeamId;
  personalHistoryLimit?: number;
  trackHistorySaves?: boolean;
}

export function useDraft(options: UseDraftOptions = {}) {
  const {
    persistSession = true,
    storageKey = SESSION_STORAGE_KEY,
    enabled = true,
    predictionTeam,
    personalHistoryLimit,
    trackHistorySaves = true,
  } = options;

  const catalog = useHeroCatalog();
  const [initialSession] = useState(() => storageKey === null ? null : loadLocalSession(storageKey));
  const engine = "sota" as const;
  const [state, dispatch] = useReducer(draftReducer, initialSession, initMachineState);
  const [globalBans, setGlobalBans] = useState<GlobalBanState>(
    () => initialSession?.globalBans ?? EMPTY_GLOBAL_BANS,
  );
  const [useLookahead, setUseLookahead] = useState<boolean>(() => initialSession?.useLookahead ?? false);
  const [league, setLeague] = useState<LeagueCode>(() => sanitizeLeague(initialSession?.league));
  const [fromTeamHistory, setFromTeamHistory] = useState(initialSession?.fromTeamHistory === true);
  const [seriesGames, setSeriesGames] = useState<RecordedDraftGame[]>(
    () => initialSession?.seriesGames ?? [],
  );
  const [isLoading, setIsLoading] = useState(false);
  const [predictError, setPredictError] = useState<Message | null>(null);
  const [syncError, setSyncError] = useState<Message | null>(null);
  const [predictRetryKey, setPredictRetryKey] = useState(0);
  const [pausePredict, setPausePredict] = useState(false);
  const [poolContext, setPoolContextState] = useState<PredictPoolContext>({
    allyPool: [],
    enemyPool: [],
    poolMode: "off",
    allyPoolLanes: {},
  });
  const poolContextKeyRef = useRef<string>("[]|[]|off|{}");
  const setPoolContext = useCallback((next: PredictPoolContext) => {
    const allySorted = next.poolMode === "off" ? [] : [...new Set(next.allyPool)].sort();
    const enemySorted = next.poolMode === "off" ? [] : [...new Set(next.enemyPool)].sort();
    const normLanes: Partial<Record<LaneKey, string[]>> = {};
    if (next.poolMode !== "off" && next.allyPoolLanes) {
      for (const lane of LANE_CYCLE) {
        const list = next.allyPoolLanes[lane];
        if (list && list.length > 0) normLanes[lane] = [...new Set(list)].sort();
      }
    }
    const key = `${JSON.stringify(allySorted)}|${JSON.stringify(enemySorted)}|${next.poolMode}|${JSON.stringify(normLanes)}`;
    if (key === poolContextKeyRef.current) return;
    poolContextKeyRef.current = key;
    setPoolContextState({
      allyPool: allySorted,
      enemyPool: enemySorted,
      poolMode: next.poolMode,
      allyPoolLanes: normLanes,
    });
  }, []);
  const predictCacheRef = useRef<Map<string, DraftPredictionResponse>>(new Map());
  const activePredictRequestRef = useRef<AbortController | null>(null);
  const lastPredictedKeyRef = useRef<string | null>(null);
  const handledRetryKeyRef = useRef<number>(0);
  const unsavedDraftsRef = useRef(initialSession?.parkedDrafts ?? {});

  const lastSavedAtRef = useRef<number>(initialSession?.updatedAt ?? 0);
  const isHydratingRemoteRef = useRef<boolean>(false);
  const initialSnapshotKeyRef = useRef<string | null>(null);
  const lastLocalSnapshotKeyRef = useRef<string | null>(null);
  const lastProcessedSyncStateRef = useRef<unknown>(null);
  const lastSyncedSnapshotKeyRef = useRef<string | null>(null);
  const hasCompletedInitialSyncRef = useRef<boolean>(!persistSession);
  const hasDirtyLocalChangesRef = useRef<boolean>(false);
  // A clear must reach the server after any session save already sent, and no debounced save may start
  // while it runs, or the older save could land after the server's tombstone and bring the draft back.
  const inflightSessionSaveRef = useRef<Promise<void> | null>(null);
  const clearingSessionRef = useRef<boolean>(false);
  const [initialSyncTick, setInitialSyncTick] = useState(0);

  const { stepIndex, bluePicks, redPicks, blueBans, redBans, pickLanes } = state;
  const currentStep = getCurrentDraftStep(stepIndex);
  const predictionSide = predictionTeam === undefined ? undefined : predictionTeam === globalBans.blueSideTeam ? "blue" : "red";
  const canPredict = enabled && (!predictionSide || !currentStep || currentStep.side === predictionSide);
  const globalBanConflicts = useMemo(
    () => findGlobalBanConflicts({ bluePicks, redPicks, blueBans, redBans }, globalBans),
    [bluePicks, redPicks, blueBans, redBans, globalBans],
  );
  const conflictingHero = globalBanConflicts[0]?.hero;
  const currentSeriesGroupKey = resolveSeriesKey(globalBans);
  const currentSavedGame = useMemo(
    () =>
      fromTeamHistory
        ? null
        : (seriesGames.find(
            (g) => getGameSeriesKey(g) === currentSeriesGroupKey && g.gameNumber === globalBans.gameNumber,
          ) ?? null),
    [fromTeamHistory, seriesGames, currentSeriesGroupKey, globalBans.gameNumber],
  );
  const isCurrentGameLocked = Boolean(currentSavedGame?.locked);

  const applyRemoteSession = useCallback(
    (rawRemote: DraftSessionPayload) => {
      const remote = normalizeSessionPayload(rawRemote);
      isHydratingRemoteRef.current = true;
      lastSavedAtRef.current = remote.updatedAt;
      const hydrated = initMachineState(remote);
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex: hydrated.stepIndex,
          bluePicks: hydrated.bluePicks,
          redPicks: hydrated.redPicks,
          blueBans: hydrated.blueBans,
          redBans: hydrated.redBans,
          pickLanes: hydrated.pickLanes,
          history: hydrated.history,
          blueWinRate: hydrated.blueWinRate,
          winHistory: hydrated.winHistory,
        },
      });
      setGlobalBans(remote.globalBans);
      setUseLookahead(Boolean(remote.useLookahead));
      setLeague(sanitizeLeague(remote.league));
      setFromTeamHistory(remote.fromTeamHistory === true);
      setSeriesGames(remote.seriesGames);
      if (storageKey !== null) saveLocalSession({ ...remote, parkedDrafts: unsavedDraftsRef.current }, storageKey);
    },
    [storageKey],
  );

  // On mount: synchronize with backend /draft/session so state survives browser cache clears or new windows
  useEffect(() => {
    if (!persistSession) {
      hasCompletedInitialSyncRef.current = true;
      return;
    }
    const ctrl = new AbortController();
    hasCompletedInitialSyncRef.current = false;
    async function syncFromServer() {
      try {
        const rawRemote = await getJson<DraftSessionPayload>("/draft/session", ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (rawRemote && rawRemote.updatedAt > lastSavedAtRef.current && !hasDirtyLocalChangesRef.current) {
          applyRemoteSession(rawRemote);
        } else if (rawRemote && rawRemote.updatedAt < lastSavedAtRef.current) {
          // The browser can hold a newer draft from a previous failed sync.
          lastSyncedSnapshotKeyRef.current = null;
          hasDirtyLocalChangesRef.current = true;
        }
      } catch (err) {
        if (!isAbortError(err)) {
          console.warn("Could not fetch /draft/session from server, using local storage:", err);
        }
      } finally {
        if (!ctrl.signal.aborted) {
          hasCompletedInitialSyncRef.current = true;
          if (hasDirtyLocalChangesRef.current) {
            setInitialSyncTick((t) => t + 1);
          }
        }
      }
    }
    syncFromServer();
    return () => ctrl.abort();
  }, [applyRemoteSession, persistSession]);

  const activePickLanes = useMemo(
    () => filterPickLanes(pickLanes, bluePicks, redPicks),
    [pickLanes, bluePicks, redPicks],
  );
  const draftToRecord = useMemo(
    () => ({ bluePicks, redPicks, blueBans, redBans, blueSideTeam: globalBans.blueSideTeam, pickLanes: activePickLanes }),
    [bluePicks, redPicks, blueBans, redBans, globalBans.blueSideTeam, activePickLanes],
  );

  const heroMap = useMemo(() => new Map(catalog.heroes.map((h) => [h.name, h])), [catalog.heroes]);

  const unavailableHeroes = useMemo(
    () => unavailableSet({ bluePicks, redPicks, blueBans, redBans }, globalBans, stepIndex),
    [bluePicks, redPicks, blueBans, redBans, globalBans, stepIndex],
  );

  const activeSeriesKey = resolveSeriesKey(globalBans);
  const seriesWinningHeroes = useMemo(
    () => getSeriesWinningHeroes(seriesGames, activeSeriesKey, globalBans.gameNumber),
    [seriesGames, activeSeriesKey, globalBans.gameNumber],
  );

  // Isolate inference dependencies from team/series name edits so typing names never fires /predict
  const predictGlobalBans = useMemo<GlobalBanState>(
    () => ({
      seriesName: "",
      teamAName: "TEAM A",
      teamBName: "TEAM B",
      teamAUsed: globalBans.teamAUsed,
      teamBUsed: globalBans.teamBUsed,
      universalBans: globalBans.universalBans,
      blueSideTeam: globalBans.blueSideTeam,
      gameNumber: globalBans.gameNumber,
    }),
    [
      globalBans.teamAUsed,
      globalBans.teamBUsed,
      globalBans.universalBans,
      globalBans.blueSideTeam,
      globalBans.gameNumber,
    ],
  );

  const predictPayload = useMemo(
    () =>
      buildPredictPayload(
        stepIndex,
        { bluePicks, redPicks, blueBans, redBans },
        predictGlobalBans,
        false,
        CANDIDATE_POOL,
        league,
        seriesWinningHeroes,
        activePickLanes,
        poolContext,
      ),
    [
      stepIndex,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      predictGlobalBans,
      league,
      seriesWinningHeroes,
      activePickLanes,
      poolContext,
    ],
  );
  const predictPayloadKey = useMemo(() => JSON.stringify(predictPayload), [predictPayload]);

  const serializedSyncIdentity = useMemo(() => {
    const syncIdentity = {
      stepIndex,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      pickLanes: activePickLanes,
      history: state.history,
      useLookahead,
      engine,
      league,
      globalBans: { ...globalBans, seriesTitle: normalizeHistoryName(globalBans.seriesTitle) },
      fromTeamHistory,
      seriesGames,
    };
    return { syncIdentity, syncIdentityKey: JSON.stringify(syncIdentity) };
  }, [
    stepIndex,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    activePickLanes,
    state.history,
    useLookahead,
    engine,
    league,
    globalBans,
    fromTeamHistory,
    seriesGames,
  ]);

  const serializedSyncState = useMemo(() => {
    const bodyWithoutTimestamp = {
      ...serializedSyncIdentity.syncIdentity,
      winHistory: state.winHistory.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)),
      blueWinRate: state.blueWinRate,
    };
    return { syncIdentityKey: serializedSyncIdentity.syncIdentityKey, bodyWithoutTimestamp };
  }, [serializedSyncIdentity, state.winHistory, state.blueWinRate]);

  // Persist every draft/series change to both localStorage (instant F5 reload) and backend disk (/draft/session)
  useEffect(() => {
    if (storageKey === null && !persistSession) return;
    const { syncIdentityKey, bodyWithoutTimestamp } = serializedSyncState;
    const shouldRecomputeLocalSnapshot =
      serializedSyncState !== lastProcessedSyncStateRef.current || lastLocalSnapshotKeyRef.current === null;
    const localSnapshot = shouldRecomputeLocalSnapshot
      ? { ...bodyWithoutTimestamp, parkedDrafts: unsavedDraftsRef.current }
      : null;
    const fullSnapshotKey = localSnapshot ? JSON.stringify(localSnapshot) : lastLocalSnapshotKeyRef.current!;

    if (isHydratingRemoteRef.current) {
      isHydratingRemoteRef.current = false;
      lastProcessedSyncStateRef.current = serializedSyncState;
      initialSnapshotKeyRef.current = syncIdentityKey;
      lastLocalSnapshotKeyRef.current = fullSnapshotKey;
      lastSyncedSnapshotKeyRef.current = syncIdentityKey;
      return;
    }

    if (initialSnapshotKeyRef.current === null) {
      initialSnapshotKeyRef.current = syncIdentityKey;
      lastLocalSnapshotKeyRef.current = fullSnapshotKey;
      lastSyncedSnapshotKeyRef.current = syncIdentityKey;
    }

    // In StrictMode or before initial GET /draft/session settles, ignore unchanged mount state
    if (persistSession && !hasCompletedInitialSyncRef.current && syncIdentityKey === initialSnapshotKeyRef.current) {
      lastProcessedSyncStateRef.current = serializedSyncState;
      return;
    }

    lastProcessedSyncStateRef.current = serializedSyncState;
    if (localSnapshot && fullSnapshotKey !== lastLocalSnapshotKeyRef.current) {
      lastLocalSnapshotKeyRef.current = fullSnapshotKey;
      const now = Math.max(Date.now(), lastSavedAtRef.current + 1);
      lastSavedAtRef.current = now;
      if (storageKey !== null) saveLocalSession({ ...localSnapshot, updatedAt: now }, storageKey);
    }

    if (!persistSession) return;

    // Wait for initial GET /draft/session before uploading to avoid overwriting newer remote state
    if (!hasCompletedInitialSyncRef.current) {
      hasDirtyLocalChangesRef.current = true;
      return;
    }

    // Skip redundant server PUT when the effective user draft state matches the last synced snapshot
    if (syncIdentityKey === lastSyncedSnapshotKeyRef.current) {
      hasDirtyLocalChangesRef.current = false;
      return;
    }

    // Defer remote PUT while GlobalBanModal is open or an uncached /predict call is in-flight
    // so the pick/ban and the resulting blueWinRate/winHistory coalesce into a single PUT.
    const isPredictNetworkPending =
      canPredict &&
      !pausePredict &&
      !conflictingHero &&
      !predictError &&
      (isLoading ||
        (lastPredictedKeyRef.current !== predictPayloadKey && !predictCacheRef.current.has(predictPayloadKey)));
    if (pausePredict || isPredictNetworkPending) {
      return;
    }
    hasDirtyLocalChangesRef.current = false;

    const payload: DraftSessionPayload = {
      ...bodyWithoutTimestamp,
      updatedAt: lastSavedAtRef.current || Date.now(),
    };

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      if (clearingSessionRef.current) return;
      const save = putJson<DraftSessionPayload>("/draft/session", payload, ctrl.signal);
      const settled: Promise<void> = save.then(
        () => undefined,
        () => undefined,
      ).finally(() => {
        if (inflightSessionSaveRef.current === settled) inflightSessionSaveRef.current = null;
      });
      inflightSessionSaveRef.current = settled;
      save
        .then((res) => {
          if (!ctrl.signal.aborted) {
            if (res && typeof res.updatedAt === "number" && res.updatedAt > payload.updatedAt) {
              applyRemoteSession(res);
            } else {
              lastSyncedSnapshotKeyRef.current = syncIdentityKey;
            }
            setSyncError(null);
          }
        })
        .catch((err) => {
          if (!isAbortError(err)) {
            console.warn("Could not persist /draft/session to server:", err);
            setSyncError(err instanceof ApiError && err.status === 422 && Array.isArray(err.detail)
              ? "ข้อมูลดราฟต์บางส่วนซิงก์ไม่ได้ — ข้อมูลยังอยู่ในเบราว์เซอร์นี้"
              : ["ซิงก์ข้อมูลขึ้นเซิร์ฟเวอร์ไม่สำเร็จ ({0}) — ข้อมูลถูกเก็บไว้ในเครื่องชั่วคราวแล้ว", err instanceof Error ? err.message : "Network error"]);
          }
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [
    canPredict,
    pausePredict,
    isLoading,
    predictError,
    conflictingHero,
    persistSession,
    storageKey,
    initialSyncTick,
    serializedSyncState,
    predictPayloadKey,
    applyRemoteSession,
  ]);

  // Fetch AI recommendations whenever the draft or lookahead setting changes.
  // Reuses exact payload cache (0 requests on no-op swaps/undo) and debounces rapid bursts.
  const hasPrediction = state.prediction !== EMPTY_PREDICTION;
  useEffect(() => {
    if (pausePredict || !canPredict || conflictingHero) return;
    const step = getCurrentDraftStep(stepIndex);
    const payloadKey = predictPayloadKey;

    function applyPrediction(data: DraftPredictionResponse) {
      lastPredictedKeyRef.current = payloadKey;
      if (!step) {
        // Draft is complete: only the final matchup win rate matters
        const finalWin = data.recommendations[0]?.predicted_win_rate_pct ?? null;
        if (finalWin === null) setPredictError("ยังประเมินดราฟต์ไม่ได้");
        dispatch({ type: "predicted", stepIndex, prediction: EMPTY_PREDICTION, blueWinRate: finalWin });
        return;
      }

      const missing = data.missing_ally_lanes ?? [];
      const poolLaneMap = poolContext.poolMode === "off" ? undefined : buildPoolHeroLaneMap(poolContext.allyPoolLanes);
      const prediction: PredictionState = {
        recommendations:
          step.action === "pick" ? prioritizeMissingLanes(data.recommendations, missing, poolLaneMap) : data.recommendations,
        blueNextPicks: data.blue_next_picks ?? [],
        redNextPicks: data.red_next_picks ?? [],
        blueNextBans: data.blue_next_bans ?? [],
        redNextBans: data.red_next_bans ?? [],
        banUnlockedHeroes: data.ban_unlocked_heroes ?? [],
        missingAllyLanes: missing,
      };

      // Win estimate uses the model's own top choice, not the lane-adjusted one
      const top = data.recommendations[0];
      let blueWin: number | null = null;
      if (top) {
        const recWin = top.lookahead_win_rate_pct ?? top.predicted_win_rate_pct;
        blueWin = Number((step.side === "blue" ? recWin : 100.0 - recWin).toFixed(1));
      }
      dispatch({ type: "predicted", stepIndex, prediction, blueWinRate: blueWin });
    }

    const ctrl = new AbortController();
    const isRetry = predictRetryKey !== handledRetryKeyRef.current;
    handledRetryKeyRef.current = predictRetryKey;

    if (!isRetry) {
      if (lastPredictedKeyRef.current === payloadKey && (hasPrediction || !step)) {
        return;
      }
      const cached = predictCacheRef.current.get(payloadKey);
      if (cached) {
        const microTimer = window.setTimeout(() => {
          if (ctrl.signal.aborted) return;
          setPredictError(null);
          setIsLoading(false);
          applyPrediction(cached);
        }, 0);
        return () => {
          window.clearTimeout(microTimer);
          ctrl.abort();
        };
      }
    }

    const delayMs = isRetry ? 0 : 100;
    activePredictRequestRef.current = ctrl;

    const timer = window.setTimeout(async () => {
      if (ctrl.signal.aborted) return;
      setIsLoading(true);
      setPredictError(null);
      try {
        const data = await postJson<DraftPredictionResponse>("/predict", predictPayload, ctrl.signal);
        if (ctrl.signal.aborted) return;
        const cache = predictCacheRef.current;
        if (cache.size >= 64) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(payloadKey, data);
        applyPrediction(data);
      } catch (err) {
        if (isAbortError(err)) return;
        console.error("Predict error:", err);
        lastPredictedKeyRef.current = null;
        const msg =
          err instanceof ApiError && err.status === 429
            ? "คำขอแนะนำ AI ถี่เกินไปชั่วคราว กรุณารอสักครู่แล้วกดลองใหม่"
            : err instanceof Error
              ? err.message
              : "เชื่อมต่อระบบแนะนำ AI ไม่สำเร็จ";
        setPredictError(msg);
        if (!step) {
          dispatch({ type: "predicted", stepIndex, prediction: EMPTY_PREDICTION, blueWinRate: null });
        }
      } finally {
        if (!ctrl.signal.aborted) setIsLoading(false);
      }
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [
    canPredict,
    pausePredict,
    conflictingHero,
    stepIndex,
    predictPayload,
    predictPayloadKey,
    poolContext,
    predictRetryKey,
    hasPrediction,
  ]);

  const retryPredict = useCallback(() => {
    setPredictError(null);
    setPredictRetryKey((k) => k + 1);
  }, []);

  const lockHero = useCallback(
    (hero: string, expectedStepIndex?: number) => {
      if (conflictingHero || unavailableHeroes.has(hero)) return;
      dispatch({ type: "lock", hero, expectedStepIndex });
    },
    [conflictingHero, unavailableHeroes],
  );

  const getUnavailableHeroesForSlot = useCallback(
    (slot: DraftSlot) => unavailableSet({ bluePicks, redPicks, blueBans, redBans }, globalBans, getDraftSlotStep(slot)?.step),
    [bluePicks, redPicks, blueBans, redBans, globalBans],
  );

  const replaceHero = useCallback(
    (slot: DraftSlot, hero: string): boolean => {
      const slotList =
        slot.action === "pick"
          ? slot.side === "blue"
            ? bluePicks
            : redPicks
          : slot.side === "blue"
            ? blueBans
            : redBans;
      const oldHero = slotList[slot.index];
      if (!oldHero || !heroMap.has(hero) || getUnavailableHeroesForSlot(slot).has(hero)) return false;

      activePredictRequestRef.current?.abort();
      dispatch({ type: "replace", slot, hero, globalBans });
      lastPredictedKeyRef.current = null;
      setPredictError(null);
      return true;
    },
    [bluePicks, redPicks, blueBans, redBans, heroMap, getUnavailableHeroesForSlot, globalBans],
  );
  const undo = useCallback(() => {
    if (!state.history.length) return;
    activePredictRequestRef.current?.abort();
    lastPredictedKeyRef.current = null;
    setPredictError(null);
    dispatch({ type: "undo" });
  }, [state.history.length]);
  const redo = useCallback(() => {
    const next = state.future?.at(-1);
    if (!next || (conflictingHero && next.stepIndex !== state.stepIndex)) return;
    const blocked = findGlobalBanConflicts(next, globalBans).find(
      ({ slot, hero }) => state[draftSlotKey(slot)][slot.index] !== hero,
    );
    if (blocked) {
      setPredictError(["ไม่สามารถ Redo {0} ได้ เนื่องจากถูกเพิ่มเข้า Global Ban แล้ว", displayName(blocked.hero)]);
      return;
    }

    activePredictRequestRef.current?.abort();
    lastPredictedKeyRef.current = null;
    setPredictError(null);
    dispatch({ type: "redo" });
  }, [conflictingHero, globalBans, state]);
  const setPickLane = useCallback(
    (heroName: string, lane?: LaneKey) => {
      dispatch({ type: "set_pick_lane", hero: heroName, lane });
    },
    [],
  );

  const reset = useCallback(() => {
    const draftKey = `${resolveSeriesKey(globalBans)}::g${globalBans.gameNumber}`;
    if (!fromTeamHistory) delete unsavedDraftsRef.current[draftKey];
    lastPredictedKeyRef.current = "";
    dispatch({ type: "reset" });
    setPredictError(null);
  }, [globalBans, fromTeamHistory]);

  const swapTeamSides = useCallback(() => {
    setGlobalBans((prev) => ({
      ...prev,
      blueSideTeam: prev.blueSideTeam === "A" ? "B" : "A",
    }));
  }, []);

  const swapTeamAndBoardSides = useCallback(() => {
    if (
      state.stepIndex < CANONICAL_DRAFT_STEPS.length ||
      state.bluePicks.length !== 5 ||
      state.redPicks.length !== 5 ||
      state.blueBans.length !== 4 ||
      state.redBans.length !== 4
    ) {
      return;
    }
    dispatch({ type: "swap_board_sides" });
    setGlobalBans((prev) => ({
      ...prev,
      blueSideTeam: prev.blueSideTeam === "A" ? "B" : "A",
    }));
  }, [state.stepIndex, state.bluePicks.length, state.redPicks.length, state.blueBans.length, state.redBans.length]);

  const parkCurrentDraft = useCallback(
    (blueSideTeam = globalBans.blueSideTeam, savedGlobalBans?: GlobalBanLists) => {
      // A team preview can share a series/game key with a parked personal draft.
      if (fromTeamHistory) return;
      const draftKey = `${resolveSeriesKey(globalBans)}::g${globalBans.gameNumber}`;
      const { stepIndex, bluePicks, redPicks, blueBans, redBans, history, winHistory, blueWinRate } = state;
      unsavedDraftsRef.current[draftKey] = {
        stepIndex,
        bluePicks,
        redPicks,
        blueBans,
        redBans,
        history,
        winHistory,
        blueWinRate,
        blueSideTeam,
        pickLanes,
        globalBans: savedGlobalBans,
      };
    },
    [globalBans, state, pickLanes, fromTeamHistory],
  );

  const restoreParkedDraft = useCallback((draftKey: string) => {
    setFromTeamHistory(false);
    const draft = unsavedDraftsRef.current[draftKey];
    if (draft) {
      delete unsavedDraftsRef.current[draftKey];
      const { stepIndex, bluePicks, redPicks, blueBans, redBans, history, blueWinRate, winHistory } = draft;
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex, bluePicks, redPicks, blueBans, redBans, history, blueWinRate,
          pickLanes: draft.pickLanes ?? {},
          winHistory: sanitizeWinHistory(winHistory),
        },
      });
    } else {
      dispatch({ type: "reset" });
    }
    setPredictError(null);
  }, []);

  const createRecordedGame = useCallback(
    (winner?: TeamId): RecordedDraftGame => {
      const seriesKey = resolveSeriesKey(globalBans);
      const nameSource = fromTeamHistory
        ? undefined
        : getGameNameSource(seriesGames, seriesKey, globalBans.gameNumber);
      const snapshot: RecordedDraftGame = {
        ...draftToRecord,
        id: `${Date.now()}-g${globalBans.gameNumber}`,
        gameNumber: globalBans.gameNumber,
        timestamp: formatRecordedTimestamp(),
        seriesName: resolveSeriesBaseName(globalBans),
        seriesTitle: normalizeHistoryName(globalBans.seriesTitle),
        seriesId: globalBans.seriesId,
        gameName: nameSource?.gameName ?? null,
        gameNameShared: nameSource?.gameNameShared ?? false,
        tournament: globalBans.tournament,
        blueTeamName: blueTeamName(globalBans),
        redTeamName: redTeamName(globalBans),
        globalBans: normalizeGlobalBanLists(globalBans),
        blueWinRate: state.blueWinRate,
        winner,
      };
      return fromTeamHistory ? snapshot : applySharedTeamNames(seriesGames, snapshot, seriesKey);
    },
    [draftToRecord, fromTeamHistory, globalBans, seriesGames, state.blueWinRate],
  );

  const currentDraftSnapshot = useCallback(() => createRecordedGame(), [createRecordedGame]);

  const reportHistoryLimitBlocked = useCallback(() => {
    if (trackHistorySaves && personalHistoryLimit !== undefined) {
      captureAnalyticsEvent("draft_save_limit_blocked", {
        limit: personalHistoryLimit,
        is_authenticated: persistSession,
      });
    }
  }, [trackHistorySaves, personalHistoryLimit, persistSession]);

  const commitSeriesGame = useCallback(
    (snapshot: RecordedDraftGame, seriesKey: string, source: DraftSaveSource, isUpdate: boolean) => {
      const next = upsertSeriesGame(seriesGames, snapshot, seriesKey, personalHistoryLimit);
      if (next === seriesGames) {
        if (!isUpdate && personalHistoryLimit !== undefined && seriesGames.length >= personalHistoryLimit) {
          reportHistoryLimitBlocked();
        }
        return next;
      }
      setSeriesGames(next);
      if (trackHistorySaves) {
        captureAnalyticsEvent("draft_game_saved", {
          source,
          game_number: snapshot.gameNumber,
          is_update: isUpdate,
          total_saved: next.length,
          ...(source === "finish_modal" && { has_winner: Boolean(snapshot.winner) }),
        });
      }
      return next;
    },
    [seriesGames, personalHistoryLimit, reportHistoryLimitBlocked, trackHistorySaves],
  );

  const loadRecordedGame = useCallback(
    (
      game: RecordedDraftGame,
      {
        gamesListOverride,
        globalBansOverride,
        fromTeamHistory: loadFromTeamHistory = false,
      }: {
        gamesListOverride?: RecordedDraftGame[];
        globalBansOverride?: GlobalBanState;
        fromTeamHistory?: boolean;
      } = {},
    ) => {
      let activeSeriesGames = gamesListOverride ?? seriesGames;
      const isDirectHistoryLoad = gamesListOverride === undefined && globalBansOverride === undefined;
      const hasUnsavedActions =
        isDirectHistoryLoad && !fromTeamHistory && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
      if (loadFromTeamHistory && !fromTeamHistory) {
        const savedGlobalBans = normalizeGlobalBanLists(globalBans);
        if (hasUnsavedActions || Object.values(savedGlobalBans).some((heroes) => heroes.length > 0)) {
          parkCurrentDraft(globalBans.blueSideTeam, savedGlobalBans);
        }
      } else if (hasUnsavedActions) {
        const currentGroup = resolveSeriesKey(globalBans);
        const isSameGame = currentGroup === getGameSeriesKey(game) && globalBans.gameNumber === game.gameNumber;
        if (!isSameGame) {
          const previous = activeSeriesGames.find(
            (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
          );
          if (previous?.locked || conflictingHero) {
            if (!previous?.locked) parkCurrentDraft();
          } else if (!isSameRecordedDraft(previous, draftToRecord)) {
            const snapshot = createRecordedGame(previous?.winner);
            const next = commitSeriesGame(snapshot, currentGroup, "auto_switch", Boolean(previous));
            if (next === activeSeriesGames) parkCurrentDraft();
            else activeSeriesGames = next;
          }
        }
      }
      setFromTeamHistory(loadFromTeamHistory);
      const reconstructed = reconstructDraftHistory({
        bluePicks: game.bluePicks,
        redPicks: game.redPicks,
        blueBans: game.blueBans,
        redBans: game.redBans,
      });
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex: reconstructed.stepIndex,
          bluePicks: [...game.bluePicks],
          redPicks: [...game.redPicks],
          blueBans: [...game.blueBans],
          redBans: [...game.redBans],
          pickLanes: game.pickLanes ?? {},
          history: reconstructed.history,
          blueWinRate: game.blueWinRate,
          winHistory: [],
        },
      });
      const targetGroup = getGameSeriesKey(game);
      const identity = {
        seriesName: getGameSeriesBaseName(game),
        seriesTitle: game.seriesTitle,
        seriesId: game.seriesId ?? null,
        tournament: game.tournament ?? null,
      };
      const { teamAName, teamBName } = getRecordedTeamNames(game);
      setGlobalBans((prev) => {
        const effectivePrev = globalBansOverride ?? prev;
        if (loadFromTeamHistory) {
          return {
            ...identity,
            teamAName,
            teamBName,
            ...normalizeGlobalBanLists(game.globalBans ?? EMPTY_GLOBAL_BANS),
            gameNumber: game.gameNumber,
            blueSideTeam: game.blueSideTeam,
          };
        }
        const sameSeries = (!fromTeamHistory || globalBansOverride !== undefined) && resolveSeriesKey(effectivePrev) === targetGroup;
        const baseState: GlobalBanState = sameSeries
          ? effectivePrev
          : {
              ...effectivePrev,
              teamAName: teamAName || effectivePrev.teamAName,
              teamBName: teamBName || effectivePrev.teamBName,
              teamAUsed: [],
              teamBUsed: [],
              universalBans: [],
            };
        const synced = syncSeriesGlobalBans(baseState, activeSeriesGames, game.gameNumber, [], targetGroup);
        return {
          ...baseState,
          ...identity,
          ...synced,
          gameNumber: game.gameNumber,
          blueSideTeam: game.blueSideTeam,
        };
      });
      setPredictError(null);
    },
    [seriesGames, bluePicks, redPicks, blueBans, redBans, globalBans, draftToRecord, conflictingHero, parkCurrentDraft, createRecordedGame, commitSeriesGame, fromTeamHistory],
  );

  const recordGameToSeries = useCallback(
    ({ advance = true, swapAfter = false, winner }: { advance?: boolean; swapAfter?: boolean; winner?: TeamId } = {}) => {
      if (conflictingHero || bluePicks.length < 5 || redPicks.length < 5) return false;

      const currentGroup = resolveSeriesKey(globalBans);
      const overwrittenGames = seriesGames.filter(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
      );
      if (overwrittenGames.some((g) => g.locked)) return false;
      const effectiveWinner = winner ?? overwrittenGames[0]?.winner;

      const snapshot = createRecordedGame(effectiveWinner);
      const nextSeriesGames = commitSeriesGame(snapshot, currentGroup, "finish_modal", overwrittenGames.length > 0);
      if (nextSeriesGames === seriesGames) {
        setSyncError("ประวัติส่วนตัวเต็มแล้ว ลบเกมเดิมก่อนบันทึก");
        return false;
      }
      delete unsavedDraftsRef.current[`${currentGroup}::g${globalBans.gameNumber}`];
      setFromTeamHistory(false);

      if (!advance || globalBans.gameNumber >= 7) {
        setGlobalBans((prev) => {
          const synced = syncSeriesGlobalBans(prev, nextSeriesGames, prev.gameNumber, overwrittenGames);
          return {
            ...prev,
            ...synced,
            blueSideTeam: advance && swapAfter ? (prev.blueSideTeam === "A" ? "B" : "A") : prev.blueSideTeam,
          };
        });
        return true;
      }

      const nextGame = globalBans.gameNumber + 1;
      const nextDraftKey = `${currentGroup}::g${nextGame}`;
      const nextDraft = unsavedDraftsRef.current[nextDraftKey];
      const existingNextGame = nextSeriesGames.find(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === nextGame,
      );
      const synced = syncSeriesGlobalBans(globalBans, nextSeriesGames, nextGame, overwrittenGames);
      const nextGlobalBans = { ...globalBans, ...synced, gameNumber: nextGame };
      if (!nextDraft && existingNextGame) {
        loadRecordedGame(existingNextGame, { gamesListOverride: nextSeriesGames, globalBansOverride: nextGlobalBans });
        return true;
      }

      const nextBlueSide = swapAfter
        ? globalBans.blueSideTeam === "A" ? "B" : "A"
        : globalBans.blueSideTeam;
      setGlobalBans({
        ...nextGlobalBans,
        blueSideTeam: nextDraft?.blueSideTeam ?? nextBlueSide,
      });
      restoreParkedDraft(nextDraftKey);
      return true;
    },
    [
      bluePicks,
      redPicks,
      globalBans,
      seriesGames,
      createRecordedGame,
      loadRecordedGame,
      conflictingHero,
      restoreParkedDraft,
      commitSeriesGame,
    ],
  );

  const setRecordedGameWinner = useCallback((id: string, winner?: TeamId) => {
    setSeriesGames((prev) => prev.map((g) => (g.id === id && !g.locked ? { ...g, winner } : g)));
  }, []);

  const toggleRecordedGameLock = useCallback((id: string) => {
    setSeriesGames((prev) => prev.map((g) => (g.id === id ? { ...g, locked: !g.locked } : g)));
  }, []);

  const importSeriesGames = useCallback(
    (
      incoming: RecordedDraftGame[],
    ): { imported: number; skipped: number; remaining?: number; error?: "history_full" } => {
      const existingIds = new Set(seriesGames.map((g) => g.id));
      const existingSlots = new Set(seriesGames.map((g) => `${getGameSeriesKey(g)}::${g.gameNumber}`));
      const existingSeries = new Map(seriesGames.map((game) => [getGameSeriesKey(game), game]));
      const existingTournaments = new Map(seriesGames.flatMap(({ tournament }) =>
        tournament ? [[tournament.id, tournament] as const] : [],
      ));
      const seenIds = new Set<string>();
      const seenSlots = new Set<string>();
      const toAdd: RecordedDraftGame[] = [];
      for (const game of incoming) {
        const key = getGameSeriesKey(game);
        const slotKey = `${key}::${game.gameNumber}`;
        if (
          existingIds.has(game.id) ||
          existingSlots.has(slotKey) ||
          seenIds.has(game.id) ||
          seenSlots.has(slotKey)
        ) {
          continue;
        }
        seenIds.add(game.id);
        seenSlots.add(slotKey);
        const existingGame = existingSeries.get(key);
        const tournament = existingGame ? existingGame.tournament : game.tournament;
        const imported = {
          ...game,
          seriesTitle: existingGame?.seriesTitle ?? game.seriesTitle,
          gameName: existingGame?.gameNameShared ? existingGame.gameName : game.gameName,
          gameNameShared: existingGame ? existingGame.gameNameShared : game.gameNameShared,
          teamNamesShared: existingGame ? existingGame.teamNamesShared : game.teamNamesShared,
          tournament: tournament ? existingTournaments.get(tournament.id) ?? tournament : tournament,
        };
        toAdd.push(existingGame?.teamNamesShared ? setRecordedTeamNames(imported, getRecordedTeamNames(existingGame)) : imported);
      }
      const skipped = incoming.length - toAdd.length;
      if (toAdd.length === 0) {
        return { imported: 0, skipped };
      }
      const limit = personalHistoryLimit ?? MAX_SERIES_GAMES;
      const remaining = Math.max(0, limit - seriesGames.length);
      if (toAdd.length > remaining) {
        return { imported: 0, skipped, remaining, error: "history_full" };
      }
      setSeriesGames([...toAdd, ...seriesGames]);
      return { imported: toAdd.length, skipped };
    },
    [seriesGames, personalHistoryLimit],
  );

  const saveCurrentDraftSnapshot = useCallback((source: "snapshot" | "auto_switch" = "snapshot") => {
    const hasAnyAction = bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
    if (!hasAnyAction || conflictingHero) return false;
    const currentGroup = resolveSeriesKey(globalBans);
    const previous = seriesGames.find(
      (game) => getGameSeriesKey(game) === currentGroup && game.gameNumber === globalBans.gameNumber,
    );
    if (previous?.locked || isSameRecordedDraft(previous, draftToRecord)) return true;
    const next = commitSeriesGame(
      createRecordedGame(previous?.winner), currentGroup, source, Boolean(previous),
    );
    if (next === seriesGames) {
      setSyncError("ประวัติส่วนตัวเต็มแล้ว ลบเกมเดิมก่อนบันทึก");
      return false;
    }
    delete unsavedDraftsRef.current[`${currentGroup}::g${globalBans.gameNumber}`];
    setFromTeamHistory(false);
    return true;
  }, [bluePicks, redPicks, blueBans, redBans, globalBans, draftToRecord, conflictingHero, createRecordedGame, seriesGames, commitSeriesGame]);

  const selectGameNumber = useCallback(
    (nextGameNumber: number, globalBansOverride?: GlobalBanState, skipAutoSave = false) => {
      if (nextGameNumber === globalBans.gameNumber) {
        if (globalBansOverride) {
          setGlobalBans(globalBansOverride);
        }
        return;
      }

      const chosenGlobalBans = globalBansOverride ?? globalBans;
      const effectiveGlobalBans = fromTeamHistory
        ? { ...chosenGlobalBans, teamAUsed: [], teamBUsed: [], universalBans: [] }
        : chosenGlobalBans;
      const currentGroup = resolveSeriesKey(effectiveGlobalBans);
      const unlockStatus = getGameUnlockStatus(nextGameNumber, effectiveGlobalBans, seriesGames);
      if (!unlockStatus.isUnlocked) {
        return;
      }

      const hasCurrentActions =
        !skipAutoSave && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
      const currentDraftKey = `${currentGroup}::g${globalBans.gameNumber}`;
      const existingCurrentGame = seriesGames.find(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
      );

      // Preserve in-progress unsaved drafts in an isolated scratchpad instead of auto-saving them into seriesGames
      if (
        hasCurrentActions &&
        !existingCurrentGame?.locked &&
        !isSameRecordedDraft(existingCurrentGame, { ...draftToRecord, blueSideTeam: effectiveGlobalBans.blueSideTeam })
      ) {
        parkCurrentDraft(effectiveGlobalBans.blueSideTeam);
      } else if (!hasCurrentActions && !fromTeamHistory) {
        delete unsavedDraftsRef.current[currentDraftKey];
      }

      const targetDraftKey = `${currentGroup}::g${nextGameNumber}`;
      const unsavedTarget = unsavedDraftsRef.current[targetDraftKey];
      const targetGame = seriesGames.find(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === nextGameNumber,
      );

      if (!unsavedTarget && targetGame) {
        loadRecordedGame(targetGame, { gamesListOverride: seriesGames, globalBansOverride: effectiveGlobalBans });
        return;
      }

      restoreParkedDraft(targetDraftKey);
      const restoredGlobalBans = { ...effectiveGlobalBans, ...unsavedTarget?.globalBans };
      const synced = syncSeriesGlobalBans(restoredGlobalBans, seriesGames, nextGameNumber);
      setGlobalBans({
        ...restoredGlobalBans,
        ...synced,
        blueSideTeam: unsavedTarget?.blueSideTeam ?? effectiveGlobalBans.blueSideTeam,
        gameNumber: nextGameNumber,
      });
    },
    [
      globalBans,
      seriesGames,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      draftToRecord,
      loadRecordedGame,
      parkCurrentDraft,
      restoreParkedDraft,
      fromTeamHistory,
    ],
  );

  const deleteRecordedGame = useCallback(
    (id: string) => {
      const deleted = seriesGames.find((g) => g.id === id);
      if (deleted?.locked) return;
      const nextSeriesGames = seriesGames.filter((g) => g.id !== id);
      setSeriesGames(nextSeriesGames);
      if (deleted) {
        const deletedGroup = getGameSeriesKey(deleted);
        delete unsavedDraftsRef.current[`${deletedGroup}::g${deleted.gameNumber}`];
        if (fromTeamHistory) return;
        const currentGroup = resolveSeriesKey(globalBans);
        if (deletedGroup !== currentGroup) return;

        const isDeletedActiveGame = deleted.gameNumber === globalBans.gameNumber;
        const synced = syncSeriesGlobalBans(globalBans, nextSeriesGames, globalBans.gameNumber, [deleted]);
        const candidate: GlobalBanState = {
          ...globalBans,
          ...synced,
        };
        const maxUnlocked = getMaxUnlockedGame(candidate, nextSeriesGames);
        const clampedGame = Math.min(globalBans.gameNumber, maxUnlocked);
        const finalSynced =
          clampedGame !== globalBans.gameNumber
            ? syncSeriesGlobalBans(candidate, nextSeriesGames, clampedGame)
            : synced;
        const finalState: GlobalBanState = {
          ...globalBans,
          ...finalSynced,
          gameNumber: clampedGame,
        };

        if (clampedGame !== globalBans.gameNumber) {
          if (!isDeletedActiveGame && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0) {
            parkCurrentDraft();
          }
          const targetDraftKey = `${currentGroup}::g${clampedGame}`;
          const parked = unsavedDraftsRef.current[targetDraftKey];
          const targetGame = nextSeriesGames.find(
            (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === clampedGame,
          );
          if (targetGame && !parked) {
            loadRecordedGame(targetGame, { gamesListOverride: nextSeriesGames, globalBansOverride: finalState });
          } else {
            const nextBlueSide: TeamId =
              deleted.gameNumber === clampedGame ? deleted.blueSideTeam : globalBans.blueSideTeam;
            restoreParkedDraft(targetDraftKey);
            setGlobalBans({
              ...finalState,
              blueSideTeam: parked?.blueSideTeam ?? nextBlueSide,
            });
          }
          return;
        }

        if (isDeletedActiveGame) {
          setFromTeamHistory(false);
          dispatch({ type: "reset" });
          setPredictError(null);
          setGlobalBans({
            ...finalState,
            blueSideTeam: deleted.blueSideTeam,
          });
          return;
        }

        setGlobalBans(finalState);
      }
    },
    [seriesGames, globalBans, bluePicks, redPicks, blueBans, redBans, parkCurrentDraft, loadRecordedGame, restoreParkedDraft, fromTeamHistory],
  );

  const deleteSeriesGroup = useCallback(
    (groupName: string) => {
      if (seriesGames.some((g) => getGameSeriesKey(g) === groupName && g.locked)) return;
      for (let gameNumber = 1; gameNumber <= 7; gameNumber++) {
        delete unsavedDraftsRef.current[`${groupName}::g${gameNumber}`];
      }
      setSeriesGames((prev) => prev.filter((g) => getGameSeriesKey(g) !== groupName));
      if (!fromTeamHistory && resolveSeriesKey(globalBans) === groupName) {
        setFromTeamHistory(false);
        dispatch({ type: "reset" });
        setPredictError(null);
        setGlobalBans((prev) => ({
          ...prev,
          teamAUsed: [],
          teamBUsed: [],
          gameNumber: 1,
        }));
      }
    },
    [seriesGames, globalBans, fromTeamHistory],
  );

  const assignSeriesTournament = useCallback((seriesKeys: ReadonlySet<string>, tournament: TournamentRef | null) => {
    setSeriesGames((games) => games.map((game) =>
      seriesKeys.has(getGameSeriesKey(game)) ? { ...game, tournament } : game,
    ));
    if (!fromTeamHistory) {
      setGlobalBans((state) => seriesKeys.has(resolveSeriesKey(state)) ? { ...state, tournament } : state);
    }
  }, [fromTeamHistory]);

  const renameHistoryTournament = useCallback((key: string, name: string) => {
    const tournament = { id: key, name };
    setSeriesGames((games) => games.map((game) => game.tournament?.id === key ? { ...game, tournament } : game));
    if (!fromTeamHistory) {
      setGlobalBans((state) => state.tournament?.id === key ? { ...state, tournament } : state);
    }
  }, [fromTeamHistory]);

  const editHistorySeries = useCallback((key: string, edit: HistorySeriesEdit) => {
    const { seriesTitle, gameName, teams, tournament } = edit;
    const seriesChange = {
      ...(seriesTitle !== undefined ? { seriesTitle } : {}),
      ...(tournament !== undefined ? { tournament } : {}),
    };
    const gameChange = gameName !== undefined ? { gameName, gameNameShared: true } : {};
    setSeriesGames((games) => games.map((game) => {
      if (getGameSeriesKey(game) !== key) return game;
      const updated = { ...game, ...seriesChange, ...gameChange };
      return teams ? setRecordedTeamNames(updated, teams) : updated;
    }));
    const namesChanged = teams !== undefined || seriesTitle !== undefined;
    if (!fromTeamHistory && (namesChanged || tournament !== undefined)) {
      setGlobalBans((state) => resolveSeriesKey(state) === key
        ? { ...state, ...(namesChanged ? { seriesName: resolveSeriesBaseName(state) } : {}), ...seriesChange, ...teams }
        : state);
    }
  }, [fromTeamHistory]);

  const startNewSeries = useCallback(
    (
      teamAName: string,
      teamBName: string,
      customSeriesName?: string,
      tournament: TournamentRef | null = null,
      { discardCurrentDraft = false }: { discardCurrentDraft?: boolean } = {},
    ) => {
      const hasAnyAction = bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
      if (discardCurrentDraft) {
        if (!fromTeamHistory) {
          delete unsavedDraftsRef.current[`${resolveSeriesKey(globalBans)}::g${globalBans.gameNumber}`];
        }
      } else if (conflictingHero) {
        parkCurrentDraft();
      } else if (hasAnyAction && !fromTeamHistory && !saveCurrentDraftSnapshot("auto_switch")) {
        parkCurrentDraft();
      }

      const tA = teamAName.trim() || "TEAM A";
      const tB = teamBName.trim() || "TEAM B";
      const sName = customSeriesName?.trim() || `${tA} vs ${tB}`;

      setFromTeamHistory(false);
      dispatch({ type: "reset" });
      setPredictError(null);

      setGlobalBans({
        seriesName: sName,
        seriesId: createDraftGroupId(),
        tournament,
        teamAName: tA,
        teamBName: tB,
        teamAUsed: [],
        teamBUsed: [],
        universalBans: [],
        blueSideTeam: "A",
        gameNumber: 1,
      });
    },
    [bluePicks, redPicks, blueBans, redBans, conflictingHero, parkCurrentDraft, saveCurrentDraftSnapshot, fromTeamHistory, globalBans],
  );

  const switchSeries = useCallback(
    (groupName: string) => {
      const currentGroup = resolveSeriesKey(globalBans);
      const hasCurrentActions =
        !fromTeamHistory && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;

      let nextSeriesGames = seriesGames;
      if (conflictingHero) {
        parkCurrentDraft();
      } else if (hasCurrentActions) {
        const previous = seriesGames.find(
          (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
        );
        if (!previous?.locked && !isSameRecordedDraft(previous, draftToRecord)) {
          const snapshot = createRecordedGame(previous?.winner);
          nextSeriesGames = commitSeriesGame(snapshot, currentGroup, "auto_switch", Boolean(previous));
          if (nextSeriesGames === seriesGames) parkCurrentDraft();
          else {
            delete unsavedDraftsRef.current[`${currentGroup}::g${globalBans.gameNumber}`];
          }
        }
      }

      const groupGames = nextSeriesGames.filter((g) => getGameSeriesKey(g) === groupName);
      if (groupGames.length === 0) return;

      const sorted = [...groupGames].sort((a, b) => a.gameNumber - b.gameNumber);
      const latest = sorted[sorted.length - 1];

      const latestIncomplete = latest.bluePicks.length < 5 || latest.redPicks.length < 5;
      const latestParked = unsavedDraftsRef.current[`${groupName}::g${latest.gameNumber}`];
      if (latestIncomplete && !latestParked) {
        loadRecordedGame(latest, { gamesListOverride: nextSeriesGames });
        return;
      }

      const { teamAName, teamBName } = getRecordedTeamNames(latest);
      const targetGameNumber = latestIncomplete ? latest.gameNumber : Math.min(latest.gameNumber + 1, 7);
      const nextBlueSide: TeamId = latest.blueSideTeam;

      const baseBans: GlobalBanState = {
        seriesName: getGameSeriesBaseName(latest),
        seriesTitle: latest.seriesTitle,
        seriesId: latest.seriesId,
        tournament: latest.tournament,
        teamAName,
        teamBName,
        teamAUsed: [],
        teamBUsed: [],
        universalBans: [],
        blueSideTeam: nextBlueSide,
        gameNumber: targetGameNumber,
      };
      const targetBans = { ...baseBans, ...unsavedDraftsRef.current[`${groupName}::g${targetGameNumber}`]?.globalBans };
      const synced = syncSeriesGlobalBans(targetBans, nextSeriesGames, targetGameNumber, [], groupName);
      const candidate: GlobalBanState = { ...baseBans, ...synced };
      const maxUnlocked = getMaxUnlockedGame(candidate, nextSeriesGames, groupName);
      const finalGameNumber = Math.min(targetGameNumber, maxUnlocked);
      const targetDraftKey = `${groupName}::g${finalGameNumber}`;
      const parked = unsavedDraftsRef.current[targetDraftKey];
      const recordedTarget = groupGames.find((g) => g.gameNumber === finalGameNumber);
      if (!parked && recordedTarget) {
        loadRecordedGame(recordedTarget, { gamesListOverride: nextSeriesGames, globalBansOverride: baseBans });
        return;
      }

      const restoredGlobalBans = { ...baseBans, ...parked?.globalBans };
      const finalSynced = finalGameNumber === targetGameNumber
        ? synced
        : syncSeriesGlobalBans(restoredGlobalBans, nextSeriesGames, finalGameNumber, [], groupName);

      restoreParkedDraft(targetDraftKey);
      setGlobalBans({
        ...restoredGlobalBans,
        ...finalSynced,
        gameNumber: finalGameNumber,
        blueSideTeam: parked?.blueSideTeam ?? nextBlueSide,
      });
    },
    [
      seriesGames,
      globalBans,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      createRecordedGame,
      draftToRecord,
      conflictingHero,
      loadRecordedGame,
      parkCurrentDraft,
      restoreParkedDraft,
      commitSeriesGame,
      fromTeamHistory,
    ],
  );

  const clearAllHistory = useCallback(async (): Promise<boolean> => {
    if (seriesGames.some((g) => g.locked)) return false;

    if (persistSession) {
      clearingSessionRef.current = true;
      try {
        await inflightSessionSaveRef.current;
        const cleared = await deleteJson<DraftSessionPayload>("/draft/session");
        unsavedDraftsRef.current = {};
        lastPredictedKeyRef.current = "";
        applyRemoteSession({ ...cleared, league, useLookahead });
        setPredictError(null);
        setSyncError(null);
        return true;
      } catch {
        return false;
      } finally {
        clearingSessionRef.current = false;
      }
    }

    isHydratingRemoteRef.current = true;
    unsavedDraftsRef.current = {};
    lastPredictedKeyRef.current = "";
    setFromTeamHistory(false);
    dispatch({ type: "reset" });
    setGlobalBans(EMPTY_GLOBAL_BANS);
    setSeriesGames([]);
    setPredictError(null);
    lastSavedAtRef.current = Date.now();
    try {
      if (storageKey !== null) browserStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
    return true;
  }, [seriesGames, persistSession, storageKey, applyRemoteSession, league, useLookahead]);

  const importDraft = useCallback(
    (draft: {
      bluePicks: string[];
      redPicks: string[];
      blueBans: string[];
      redBans: string[];
      globalBans?: GlobalBanState;
      seriesGames?: RecordedDraftGame[];
    }) => {
      const reconstructed = reconstructDraftHistory({
        bluePicks: draft.bluePicks,
        redPicks: draft.redPicks,
        blueBans: draft.blueBans,
        redBans: draft.redBans,
      });
      setFromTeamHistory(false);
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex: reconstructed.stepIndex,
          bluePicks: [...draft.bluePicks],
          redPicks: [...draft.redPicks],
          blueBans: [...draft.blueBans],
          redBans: [...draft.redBans],
          pickLanes: {},
          history: reconstructed.history,
          blueWinRate: DEFAULT_WIN_RATE,
          winHistory: [],
        },
      });
      if (draft.seriesGames) {
        setSeriesGames(draft.seriesGames);
      }
      if (draft.globalBans) {
        setGlobalBans(draft.globalBans);
      }
      setPredictError(null);
    },
    [],
  );

  const conflictError: Message | null = conflictingHero
    ? ["{0} ติด Global Ban แล้ว กดย้อนกลับไปก่อนเลือกหรือแบนฮีโร่ตัวนี้ แล้วดราฟต์ต่อ", displayName(conflictingHero)]
    : null;

  return {
    heroes: catalog.heroes,
    heroMap,
    currentStepIndex: stepIndex,
    currentStep,
    totalSteps: 18,
    bluePicks,
    redPicks,
    blueBans,
    redBans,
    pickLanes: activePickLanes,
    setPickLane,
    globalBans,
    setGlobalBans,
    selectGameNumber,
    seriesGames,
    fromTeamHistory,
    currentSavedGameId: currentSavedGame?.id ?? null,
    isCurrentGameLocked,
    globalBanConflicts,
    saveCurrentDraftSnapshot,
    reportHistoryLimitBlocked,
    currentDraftSnapshot,
    personalHistoryLimit,
    startNewSeries,
    assignSeriesTournament,
    renameHistoryTournament,
    editHistorySeries,
    switchSeries,
    loadRecordedGame,
    deleteRecordedGame,
    deleteSeriesGroup,
    clearAllHistory,
    swapTeamSides,
    swapTeamAndBoardSides,
    recordGameToSeries,
    setRecordedGameWinner,
    toggleRecordedGameLock,
    importSeriesGames,
    importDraft,
    unavailableHeroes,
    useLookahead,
    setUseLookahead,
    engine,
    league,
    setLeague,
    ...state.prediction,
    hasPrediction: state.prediction !== EMPTY_PREDICTION,
    blueWinRate: state.blueWinRate,
    winHistory: state.winHistory,
    isLoading: canPredict && !conflictingHero && isLoading,
    isHeroesLoading: catalog.isLoading,
    error: conflictError ?? (canPredict ? predictError : null) ?? catalog.error,
    syncError,
    retryPredict,
    setPausePredict,
    setPoolContext,
    heroesFallback: catalog.isFallback,
    lockHero,
    replaceHero,
    getUnavailableHeroesForSlot,
    undo,
    redo,
    reset,
    canUndo: state.history.length > 0,
    canRedo: (state.future?.length ?? 0) > 0,
  };
}
