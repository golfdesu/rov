/** What the rename dialog of the draft history edits: one tournament name, or one series. */
import type { HistorySeriesEdit, SeriesTeamNames, TournamentRef } from "./draft";

export type HistoryNameEditor = {
  target: "tournament";
  currentName: string;
  onSave: (name: string) => void | Promise<void>;
} | {
  target: "series";
  current: SeriesTeamNames & { seriesTitle: string; gameName: string | null };
  tournament: TournamentRef | null;
  tournamentOptions: readonly TournamentRef[];
  onSave: (changes: HistorySeriesEdit) => void | Promise<void>;
};
