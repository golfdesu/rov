import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecordedDraftGame } from "../types/draft";

vi.mock("./client", () => ({
  postJson: vi.fn(async (_url: string, body: unknown) => ({
    steps: [],
    final_blue_win_rate_pct: 50,
    turning_points: [],
    _echo: body,
  })),
}));

import { postJson } from "./client";
import { clearReplayReviewCache, fetchDraftReplayReview, inferReplayLeague } from "./replayReview";

function makeGame(overrides: Partial<RecordedDraftGame> = {}): RecordedDraftGame {
  return {
    id: "g1",
    gameNumber: 2,
    timestamp: "2026-12-19T00:00:00Z",
    blueTeamName: "Blue",
    redTeamName: "Red",
    blueSideTeam: "A",
    blueBans: ["Airi"],
    redBans: ["Krixi"],
    bluePicks: ["Tulen"],
    redPicks: ["Violet"],
    blueWinRate: 50,
    globalBans: {
      teamAUsed: ["Nakroth"],
      teamBUsed: ["Murad"],
      universalBans: ["Zata"],
    },
    ...overrides,
  };
}

describe("replayReview api", () => {
  afterEach(() => {
    clearReplayReviewCache();
    vi.clearAllMocks();
  });

  it("clears side global bans for Game 7 (Ultimate Battle)", async () => {
    const g7 = makeGame({ gameNumber: 7 });
    await fetchDraftReplayReview(g7, "GLOBAL", undefined, "u1");
    expect(postJson).toHaveBeenCalledTimes(1);
    expect(postJson).toHaveBeenCalledWith(
      "/draft/replay-review",
      expect.objectContaining({
        global_bans: ["Zata"],
        blue_global_bans: [],
        red_global_bans: [],
      }),
      undefined,
    );
  });

  it("scopes cache key by blueSideTeam, gameNumber and accountScope", async () => {
    await fetchDraftReplayReview(makeGame({ blueSideTeam: "A" }), "GLOBAL", undefined, "u1");
    await fetchDraftReplayReview(makeGame({ blueSideTeam: "A" }), "GLOBAL", undefined, "u1");
    expect(postJson).toHaveBeenCalledTimes(1);

    await fetchDraftReplayReview(makeGame({ blueSideTeam: "B" }), "GLOBAL", undefined, "u1");
    expect(postJson).toHaveBeenCalledTimes(2);

    await fetchDraftReplayReview(makeGame({ blueSideTeam: "B" }), "GLOBAL", undefined, "u2");
    expect(postJson).toHaveBeenCalledTimes(3);

    await fetchDraftReplayReview(makeGame({ blueSideTeam: "B", gameNumber: 7 }), "GLOBAL", undefined, "u2");
    expect(postJson).toHaveBeenCalledTimes(4);
  });

  it("infers league from tournament or series name", () => {
    expect(inferReplayLeague(makeGame({ tournament: { id: "1", name: "RPL Winter 2026" } }))).toBe("RPL");
    expect(inferReplayLeague(makeGame({ seriesTitle: "APL Playoffs" }))).toBe("INTL");
    expect(inferReplayLeague(makeGame({ seriesName: "Scrim Bo3" }))).toBe("GLOBAL");
  });
});
