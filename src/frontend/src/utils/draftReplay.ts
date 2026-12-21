import type { DraftReplayReviewResponse, ReplayRecommendation, ReplayStepReview } from "../api/replayReview";
import { CANONICAL_DRAFT_STEPS, type DraftStep, type RecordedDraftGame } from "../types/draft";

export type ReplayMoveGrade = "great" | "best" | "good" | "inaccuracy" | "mistake";

export interface ReplaySideSummary {
  total: number;
  great: number;
  best: number;
  good: number;
  inaccuracy: number;
  mistake: number;
  accuracy: number;
}

export interface ReplayOutcomeSummary {
  actualWinnerSide: "blue" | "red" | null;
  draftFavoredSide: "blue" | "red" | "even" | null;
  status: "matched" | "upset" | "even" | null;
}

export interface RecReasonMeta {
  kind: "counter" | "combo" | "ban_unlock" | "edge" | null;
  heroes: string[];
  pct: number | null;
}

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

export function classifyReplayMove(step: ReplayStepReview): ReplayMoveGrade | null {
  if (!step.actual_hero) return null;
  const delta = step.actor_delta_pct;
  const missed = step.missed_edge_pct;
  if (step.action === "ban") {
    if (delta >= 1.5 && missed < 1.0) return "great";
    if (missed < 0.8 && delta > -1.2) return "best";
    if (missed >= 4.5 || delta <= -4.0) return "mistake";
    if (missed >= 2.5 || delta <= -2.0) return "inaccuracy";
    return "good";
  }
  if (delta >= 2.0 && missed < 0.8) return "great";
  if (missed < 0.5 && delta > -1.0) return "best";
  if (missed >= 3.5 || delta <= -3.0) return "mistake";
  if (missed >= 1.8 || delta <= -1.5) return "inaccuracy";
  return "good";
}

function summarizeSide(steps: readonly ReplayStepReview[]): ReplaySideSummary {
  const out: ReplaySideSummary = { total: 0, great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, accuracy: 0 };
  let scoreSum = 0;
  for (const s of steps) {
    const grade = classifyReplayMove(s);
    if (!grade) continue;
    out.total += 1;
    out[grade] += 1;
    const penalty = Math.max(0, s.missed_edge_pct) * 10 + Math.max(0, -s.actor_delta_pct) * 4;
    scoreSum += Math.max(0, Math.min(100, 100 - penalty));
  }
  out.accuracy = out.total > 0 ? Math.round(scoreSum / out.total) : 0;
  return out;
}

export function summarizeReplaySides(review: DraftReplayReviewResponse): {
  blue: ReplaySideSummary;
  red: ReplaySideSummary;
} {
  return {
    blue: summarizeSide(review.steps.filter((s) => s.side === "blue")),
    red: summarizeSide(review.steps.filter((s) => s.side === "red")),
  };
}

export function draftOutcomeComparison(
  game: RecordedDraftGame,
  finalBlueWinRate: number | null,
): ReplayOutcomeSummary {
  const actualWinnerSide = game.winner
    ? game.winner === game.blueSideTeam
      ? "blue"
      : "red"
    : null;
  const draftFavoredSide =
    finalBlueWinRate === null || !Number.isFinite(finalBlueWinRate)
      ? null
      : finalBlueWinRate >= 51.5
        ? "blue"
        : finalBlueWinRate <= 48.5
          ? "red"
          : "even";
  const status =
    actualWinnerSide === null || draftFavoredSide === null
      ? null
      : draftFavoredSide === "even"
        ? "even"
        : draftFavoredSide === actualWinnerSide
          ? "matched"
          : "upset";
  return { actualWinnerSide, draftFavoredSide, status };
}

export function recReasonMeta(rec: ReplayRecommendation): RecReasonMeta {
  const heroes = (rec.triggered_by ?? []).filter(Boolean).slice(0, 2);
  if (rec.trigger_reason === "counter" && heroes.length > 0) {
    return { kind: "counter", heroes, pct: rec.counter_edge_pct ?? null };
  }
  if (rec.trigger_reason === "combo" && heroes.length > 0) {
    return { kind: "combo", heroes, pct: rec.synergy_edge_pct ?? null };
  }
  if (rec.trigger_reason === "ban_unlock" && heroes.length > 0) {
    return { kind: "ban_unlock", heroes, pct: null };
  }
  const syn = rec.synergy_edge_pct ?? 0;
  const cnt = rec.counter_edge_pct ?? 0;
  if (cnt >= 1.5 && cnt >= syn) {
    return { kind: "edge", heroes: [], pct: cnt };
  }
  if (syn >= 1.5) {
    return { kind: "edge", heroes: [], pct: syn };
  }
  return { kind: null, heroes: [], pct: null };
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
