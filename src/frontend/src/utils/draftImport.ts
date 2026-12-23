import type { GlobalBanLists, LaneKey, RecordedDraftGame, TeamId } from "../types/draft";
import {
  DEFAULT_WIN_RATE,
  DRAFT_GROUP_ID,
  formatRecordedTimestamp,
  LANE_CYCLE,
  MAX_SERIES_ANCHOR_LENGTH,
  MAX_TEAM_GLOBAL_BANS,
  MAX_UNIVERSAL_GLOBAL_BANS,
  normalizeTournament,
  normalizeHistoryName,
} from "./draft";
import { filterPickLanes, normalizeShownLanes } from "./draftSession";
import { normalizeGameNote, normalizeGameTags } from "./gameNotes";
import { displayName } from "./heroNames";
import { getPlanLimits } from "./planCatalog";

export function maxImportGames(): number {
  const limits = getPlanLimits();
  return Math.max(limits.paid_history, limits.team_history);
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
  if (items.length > maxImportGames()) return { ok: false, error: "too_many_games" };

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
      if (
        gbA.heroes.length > MAX_TEAM_GLOBAL_BANS ||
        gbB.heroes.length > MAX_TEAM_GLOBAL_BANS ||
        gbU.heroes.length > MAX_UNIVERSAL_GLOBAL_BANS
      ) {
        return { ok: false, error: "out_of_bounds" };
      }
      validatedGlobalBans = {
        teamAUsed: Array.from(new Set(gbA.heroes)),
        teamBUsed: Array.from(new Set(gbB.heroes)),
        universalBans: Array.from(new Set(gbU.heroes)),
      };
    }

    const notes = normalizeGameNote(item.notes as string | null | undefined);
    const tags = normalizeGameTags(item.tags as readonly string[] | null | undefined);
    const winHistory = Array.isArray(item.winHistory)
      ? item.winHistory
          .slice(0, 19)
          .map((v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null))
      : null;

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
      shownLanes: normalizeShownLanes(item.shownLanes, bluePicks, redPicks),
      blueWinRate,
      winHistory: winHistory && winHistory.length > 0 ? winHistory : null,
      globalBans: validatedGlobalBans,
      ...(notes !== null ? { notes } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    });
  }
  return parsed.length > 0 ? { ok: true, games: parsed } : { ok: false, error: "invalid_format" };
}
