import { useEffect, useMemo, useState } from "react";
import { loadGameLanes, withGameLanes } from "../api/gameLanes";
import type { RecordedDraftGame } from "../types/draft";

/**
 * Games with a lane for every pick, worked out by the server with the same rule as the draft board.
 * Nothing is saved. Until the lanes load, or if they cannot, the games are returned with their saved lanes.
 */
export function useGameLanes(games: RecordedDraftGame[]): RecordedDraftGame[] {
  const [loadCount, setLoadCount] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    loadGameLanes(games, ctrl.signal).then(
      (loaded) => {
        if (loaded && !ctrl.signal.aborted) setLoadCount((count) => count + 1);
      },
      () => {
        // Analytics still work with the saved lanes.
      },
    );
    return () => ctrl.abort();
  }, [games]);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- loadCount changes when the lane cache has new games
  return useMemo(() => withGameLanes(games), [games, loadCount]);
}
