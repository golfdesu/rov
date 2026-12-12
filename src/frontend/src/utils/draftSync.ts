import type { RecordedDraftGame } from "../types/draft";
import { getGameSeriesKey } from "./draft";

/** What this browser knows about the account's copy of the draft session. Stored with the local session. */
export interface DraftSyncState {
  /** Server version the local copy is based on. */
  base: number;
  /** Versions this browser sent without hearing back; the server may have stored any of them. */
  sent: number[];
  /** Fingerprint of every saved game in the base version, by game key. */
  games: Record<string, string>;
}

const slotKey = (game: RecordedDraftGame) => `${getGameSeriesKey(game)}::g${game.gameNumber}`;
const gameKey = (game: RecordedDraftGame) => game.id?.trim() || `slot:${slotKey(game)}`;
const heroCount = (draft: Pick<RecordedDraftGame, "bluePicks" | "redPicks" | "blueBans" | "redBans">) =>
  draft.bluePicks.length + draft.redPicks.length + draft.blueBans.length + draft.redBans.length;

/** Ignores key order and unset fields, which change when a game passes through the server. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return Object.entries(value)
    .filter(([, field]) => field !== null && field !== undefined && field !== false)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, field]) => [key, canonical(field)]);
}

function fingerprint(game: RecordedDraftGame): string {
  const text = JSON.stringify(canonical(game));
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

export function fingerprintGames(games: readonly RecordedDraftGame[]): Record<string, string> {
  return Object.fromEntries(games.map((game) => [gameKey(game), fingerprint(game)]));
}

export function isDraftSyncState(value: unknown): value is DraftSyncState {
  const sync = value as Partial<DraftSyncState> | null | undefined;
  return (
    typeof sync === "object" && sync !== null && typeof sync.base === "number" && Array.isArray(sync.sent) &&
    typeof sync.games === "object" && sync.games !== null
  );
}

/** True when the board holds fewer picks and bans than the saved game it belongs to. */
export function isLessComplete(
  draft: Parameters<typeof heroCount>[0],
  saved: Parameters<typeof heroCount>[0] | null | undefined,
): boolean {
  return Boolean(saved) && heroCount(draft) < heroCount(saved!);
}

/**
 * Three-way merge of the saved games. A game missing on one side counts as deleted only if the base version
 * had it and the other side left it unchanged; otherwise it was added or edited there and is kept. Two games
 * saved for the same slot on different devices are both kept.
 * `dropped` counts local games that did not fit under the history limit.
 */
export function mergeSeriesGames(
  base: Readonly<Record<string, string>>,
  local: readonly RecordedDraftGame[],
  remote: readonly RecordedDraftGame[],
  limit: number,
): { games: RecordedDraftGame[]; dropped: number } {
  const localByKey = new Map(local.map((game) => [gameKey(game), game]));
  const remoteKeys = new Set(remote.map(gameKey));
  const changed = (game: RecordedDraftGame) => base[gameKey(game)] !== fingerprint(game);

  const kept = remote.flatMap((game) => {
    const mine = localByKey.get(gameKey(game));
    if (!mine) return changed(game) ? [game] : [];
    if (!changed(mine) || (changed(game) && isLessComplete(mine, game))) return [game];
    return [mine];
  });
  const added = local.filter((game) => !remoteKeys.has(gameKey(game)) && changed(game));
  const room = Math.max(0, limit - kept.length);
  return { games: [...added.slice(0, room), ...kept], dropped: Math.max(0, added.length - room) };
}
