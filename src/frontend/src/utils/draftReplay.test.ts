import { describe, expect, it } from "vitest";
import type { DraftReplayReviewResponse, ReplayStepReview } from "../api/replayReview";
import type { RecordedDraftGame } from "../types/draft";
import {
  buildReplayFrames,
  classifyReplayMove,
  draftOutcomeComparison,
  recReasonMeta,
  replayWinSeries,
  summarizeReplaySides,
} from "./draftReplay";

function makeGame(overrides: Partial<RecordedDraftGame> = {}): RecordedDraftGame {
  return {
    id: "r1",
    gameNumber: 1,
    timestamp: "2026-12-19T00:00:00Z",
    blueTeamName: "Blue",
    redTeamName: "Red",
    blueSideTeam: "A",
    blueBans: ["B1", "B2", "B3", "B4"],
    redBans: ["R1", "R2", "R3", "R4"],
    bluePicks: ["BP1", "BP2", "BP3", "BP4", "BP5"],
    redPicks: ["RP1", "RP2", "RP3", "RP4", "RP5"],
    blueWinRate: 56.4,
    ...overrides,
  };
}

describe("draftReplay utils", () => {
  it("builds 19 frames following canonical B1 -> R1 -> ... -> R5 order", () => {
    const frames = buildReplayFrames(makeGame());
    expect(frames).toHaveLength(19);
    expect(frames[0].actingHero).toBeNull();
    expect(frames[0].blueWinRate).toBe(50);
    expect(frames[1].actingHero).toBe("B1");
    expect(frames[2].actingHero).toBe("R1");
    expect(frames[5].actingHero).toBe("BP1");
    expect(frames[6].actingHero).toBe("RP1");
    expect(frames[7].actingHero).toBe("RP2");
    expect(frames[18].actingHero).toBe("RP5");
    expect(frames[18].bluePicks).toEqual(["BP1", "BP2", "BP3", "BP4", "BP5"]);
    expect(frames[18].redPicks).toEqual(["RP1", "RP2", "RP3", "RP4", "RP5"]);
    expect(frames[18].blueWinRate).toBe(56.4);
  });

  it("handles missing bans cleanly without shifting later picks", () => {
    const frames = buildReplayFrames(makeGame({ blueBans: ["B1", "", "B3"], redBans: [] }));
    expect(frames[1].actingHero).toBe("B1");
    expect(frames[2].actingHero).toBeNull();
    expect(frames[3].actingHero).toBeNull();
    expect(frames[5].actingHero).toBe("BP1");
  });

  it("prefers AI replay review win series over stored winHistory", () => {
    const frames = buildReplayFrames(makeGame({ winHistory: [50, 52, 48] }));
    expect(replayWinSeries(frames, null).slice(0, 3)).toEqual([50, 52, 48]);

    const review = {
      steps: Array.from({ length: 18 }, (_, i) => ({
        step: i,
        side: i % 2 === 0 ? "blue" : "red",
        action: i < 4 ? "ban" : "pick",
        phase: i < 10 ? 1 : 2,
        actual_hero: "H",
        blue_win_rate_before: 50 + i,
        blue_win_rate_after: 51 + i,
        actor_delta_pct: 1,
        missed_edge_pct: 0,
        best_alternative: null,
        recommendations: [],
      })),
      final_blue_win_rate_pct: 68,
      turning_points: [],
    } as DraftReplayReviewResponse;
    const series = replayWinSeries(frames, review);
    expect(series[0]).toBe(50);
    expect(series[1]).toBe(51);
    expect(series[18]).toBe(68);
  });

  it("grades picks and bans with softer thresholds for bans", () => {
    const baseStep: ReplayStepReview = {
      step: 4,
      side: "blue",
      action: "pick",
      phase: 1,
      actual_hero: "Tulen",
      blue_win_rate_before: 50,
      blue_win_rate_after: 52.5,
      actor_delta_pct: 2.5,
      missed_edge_pct: 0.2,
      best_alternative: null,
      recommendations: [],
    };
    expect(classifyReplayMove(baseStep)).toBe("great");
    expect(classifyReplayMove({ ...baseStep, actor_delta_pct: 0.4, missed_edge_pct: 0.1 })).toBe("best");
    expect(classifyReplayMove({ ...baseStep, actor_delta_pct: 0.2, missed_edge_pct: 1.0 })).toBe("good");
    expect(classifyReplayMove({ ...baseStep, actor_delta_pct: -1.6, missed_edge_pct: 1.0 })).toBe("inaccuracy");
    expect(classifyReplayMove({ ...baseStep, actor_delta_pct: -3.2, missed_edge_pct: 1.0 })).toBe("mistake");
    // Same -1.6 swing on a ban stays "good" instead of scolding like a pick inaccuracy.
    expect(classifyReplayMove({ ...baseStep, action: "ban", actor_delta_pct: -1.6, missed_edge_pct: 1.0 })).toBe("good");
    expect(classifyReplayMove({ ...baseStep, actual_hero: null })).toBeNull();
  });

  it("summarizes side accuracy and compares actual winner against draft favor", () => {
    const review: DraftReplayReviewResponse = {
      steps: [
        {
          step: 0,
          side: "blue",
          action: "pick",
          phase: 1,
          actual_hero: "A",
          blue_win_rate_before: 50,
          blue_win_rate_after: 51,
          actor_delta_pct: 1,
          missed_edge_pct: 0,
          best_alternative: null,
          recommendations: [],
        },
        {
          step: 1,
          side: "red",
          action: "pick",
          phase: 1,
          actual_hero: "B",
          blue_win_rate_before: 51,
          blue_win_rate_after: 55,
          actor_delta_pct: -4,
          missed_edge_pct: 3.5,
          best_alternative: null,
          recommendations: [],
        },
      ],
      final_blue_win_rate_pct: 55,
      turning_points: [],
    };
    const summary = summarizeReplaySides(review);
    expect(summary.blue.best).toBe(1);
    expect(summary.blue.accuracy).toBe(100);
    expect(summary.red.mistake).toBe(1);
    expect(summary.red.accuracy).toBe(49);

    expect(draftOutcomeComparison(makeGame({ winner: "A", blueSideTeam: "A" }), 55)).toEqual({
      actualWinnerSide: "blue",
      draftFavoredSide: "blue",
      status: "matched",
    });
    expect(draftOutcomeComparison(makeGame({ winner: "B", blueSideTeam: "A" }), 55)).toEqual({
      actualWinnerSide: "red",
      draftFavoredSide: "blue",
      status: "upset",
    });
  });

  it("extracts concise reason metadata from recommendation fields", () => {
    expect(
      recReasonMeta({
        hero_name: "Murad",
        probability_pct: 20,
        predicted_win_rate_pct: 55,
        trigger_reason: "counter",
        triggered_by: ["Hayate"],
        counter_edge_pct: 3.2,
      }),
    ).toEqual({ kind: "counter", heroes: ["Hayate"], pct: 3.2 });

    expect(
      recReasonMeta({
        hero_name: "Krixi",
        probability_pct: 15,
        predicted_win_rate_pct: 52,
        synergy_edge_pct: 2.1,
        counter_edge_pct: 0.4,
      }),
    ).toEqual({ kind: "edge", heroes: [], pct: 2.1 });
  });
});
