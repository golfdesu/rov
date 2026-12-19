import type { DraftReplayReviewResponse } from "../api/replayReview";
import { CANONICAL_DRAFT_STEPS, type DraftStep, type RecordedDraftGame } from "../types/draft";

export interface ReplayFrame {
  stepIndex: number;
  step: DraftStep | null;
  actingHero: string | null;
  blueBans: string[];
  redBans: string[];
  bluePicks: string[];
  redPicks: string[];
  blueWinRate: number | null;
}

export function buildReplayFrames(game: RecordedDraftGame): ReplayFrame[] {
  const blueBans: string[] = [];
  const redBans: string[] = [];
  const bluePicks: string[] = [];
  const redPicks: string[] = [];
  const cursor = { bb: 0, rb: 0, bp: 0, rp: 0 };

  const storedHistory = game.winHistory ?? null;
  const pickWin = (idx: number): number | null => {
    const v = storedHistory?.[idx];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (idx === 0) return 50;
    if (idx === CANONICAL_DRAFT_STEPS.length && Number.isFinite(game.blueWinRate)) {
      return game.blueWinRate;
    }
    return null;
  };

  const frames: ReplayFrame[] = [
    {
      stepIndex: 0,
      step: null,
      actingHero: null,
      blueBans: [],
      redBans: [],
      bluePicks: [],
      redPicks: [],
      blueWinRate: pickWin(0),
    },
  ];

  for (const ds of CANONICAL_DRAFT_STEPS) {
    let actingHero: string | null = null;
    if (ds.side === "blue" && ds.action === "ban") {
      const raw = game.blueBans[cursor.bb++]?.trim();
      if (raw) {
        actingHero = raw;
        blueBans.push(raw);
      }
    } else if (ds.side === "red" && ds.action === "ban") {
      const raw = game.redBans[cursor.rb++]?.trim();
      if (raw) {
        actingHero = raw;
        redBans.push(raw);
      }
    } else if (ds.side === "blue" && ds.action === "pick") {
      const raw = game.bluePicks[cursor.bp++]?.trim();
      if (raw) {
        actingHero = raw;
        bluePicks.push(raw);
      }
    } else {
      const raw = game.redPicks[cursor.rp++]?.trim();
      if (raw) {
        actingHero = raw;
        redPicks.push(raw);
      }
    }

    frames.push({
      stepIndex: ds.step + 1,
      step: ds,
      actingHero,
      blueBans: [...blueBans],
      redBans: [...redBans],
      bluePicks: [...bluePicks],
      redPicks: [...redPicks],
      blueWinRate: pickWin(ds.step + 1),
    });
  }

  return frames;
}

export function replayWinSeries(
  frames: readonly ReplayFrame[],
  review: DraftReplayReviewResponse | null,
): (number | null)[] {
  if (!review) {
    return frames.map((f) => f.blueWinRate);
  }
  return frames.map((_, idx) => {
    if (idx === 0) return review.steps[0]?.blue_win_rate_before ?? 50;
    const step = review.steps[idx - 1];
    if (step) return step.blue_win_rate_after;
    return review.final_blue_win_rate_pct;
  });
}
