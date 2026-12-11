import { shareTeamSeries, type Team } from "../api/team";
import type { RecordedDraftGame } from "../types/draft";

export async function shareTeamSeriesInChunks(team: Team, gamesList: readonly RecordedDraftGame[]) {
  let totalCopied = 0;
  let totalSkipped = 0;
  for (let i = 0; i < gamesList.length; i += 50) {
    const chunk = gamesList.slice(i, i + 50);
    const res = await shareTeamSeries(
      team,
      chunk.map((item) => item.id),
      chunk,
    );
    totalCopied += res.copied;
    totalSkipped += res.skipped;
  }
  return { copied: totalCopied, skipped: totalSkipped };
}
