import type { LaneKey, RecordedDraftGame } from "../types/draft";
import { postJson } from "./client";

type LaneMap = Record<string, LaneKey>;

/** Server limit per request (`GameLanesRequest`). */
const GAMES_PER_REQUEST = 200;
const laneCache = new Map<string, LaneMap>();

/** Lanes already known for every pick: those saved with the game, with lanes set by hand on top. */
function savedLanes({ bluePicks, redPicks, pickLanes, shownLanes }: RecordedDraftGame): LaneMap | null {
  const lanes = { ...shownLanes, ...pickLanes };
  return [...bluePicks, ...redPicks].every((hero) => lanes[hero]) ? lanes : null;
}

function cacheKey({ bluePicks, redPicks, pickLanes }: RecordedDraftGame): string {
  return JSON.stringify([bluePicks, redPicks, pickLanes ?? {}]);
}

/** Loads the lanes of games saved without them. Resolves to true when new lanes arrived. */
export async function loadGameLanes(games: readonly RecordedDraftGame[], signal: AbortSignal): Promise<boolean> {
  const missing = new Map<string, RecordedDraftGame>();
  for (const game of games) {
    const key = cacheKey(game);
    if (!laneCache.has(key) && !savedLanes(game)) missing.set(key, game);
  }
  const entries = [...missing];
  for (let start = 0; start < entries.length; start += GAMES_PER_REQUEST) {
    const batch = entries.slice(start, start + GAMES_PER_REQUEST);
    const payload = {
      games: batch.map(([, game]) => ({
        blue_picks: game.bluePicks,
        red_picks: game.redPicks,
        pick_lanes: game.pickLanes ?? {},
      })),
    };
    // oxlint-disable-next-line no-await-in-loop -- one request at a time keeps long histories under the rate limit
    const { lanes } = await postJson<{ lanes: LaneMap[] }>("/draft/lanes", payload, signal);
    batch.forEach(([key], index) => laneCache.set(key, lanes[index] ?? {}));
  }
  return entries.length > 0;
}

/** Gives each game the lanes saved with it, or the loaded ones. Lanes set by hand win; games without either stay as they are. */
export function withGameLanes(games: RecordedDraftGame[]): RecordedDraftGame[] {
  return games.map((game) => {
    const lanes = savedLanes(game) ?? laneCache.get(cacheKey(game));
    return lanes ? { ...game, pickLanes: { ...lanes, ...game.pickLanes } } : game;
  });
}
