// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as client from "../api/client";
import type { LiveRoomConfig, LiveRoomState, RoomServerMessage } from "../types/rooms";
import { useLiveRoom } from "./useLiveRoom";

class MockWebSocket extends EventTarget {
  static readonly OPEN = 1;
  static instances: MockWebSocket[] = [];
  readonly url: string;
  readyState = 0;
  sent: unknown[] = [];

  constructor(url: string) {
    super();
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  message(message: RoomServerMessage) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

const now = 1_800_000_000_000;
const config: LiveRoomConfig = {
  best_of: 3, global_ban: true, timer_seconds: 45, ai_mode: "off", timeout_mode: "hover_or_pause",
  team_a_name: "Alpha", team_b_name: "Bravo", blue_side_team: "A", league: "GLOBAL", reveal_hover: false,
};
const state: LiveRoomState = {
  status: "drafting", game_number: 1, blue_side_team: "A", step_index: 0,
  blue_picks: [], red_picks: [], blue_bans: [], red_bans: [], pick_lanes: {},
  blue_hover: null, red_hover: null, blue_ready: true, red_ready: true,
  global_bans: { team_a_used: [], team_b_used: [], universal_bans: [] }, games: [], rev: 7,
  turn_deadline_ms: now + 47_000, paused_remaining_ms: null,
  pending_swap: null, next_blue_side_team: null,
};
const options = { roomCode: "ABCD2345", token: "tok123", displayName: " Coach Blue " };
const participants = [{ id: 1, role: "blue" as const, display_name: "Coach Blue", is_owner: false, seat: "team_a" as const }];
const you = { participant_id: 1, is_owner: false, seat: "team_a" as const };
const seats = { team_a: { display_name: "Coach Blue", is_owner: false, connected: true }, team_b: null };

function snapshot(overrides: Partial<LiveRoomState> = {}, hostPaid = false, bothCoachesOnline = true): RoomServerMessage {
  return { type: "snapshot", room_code: "ABCD2345", role: "blue", config, state: { ...state, ...overrides }, participants, you, seats, global_ban_active: true, decider: false, host_paid: hostPaid, both_coaches_online: bothCoachesOnline, server_now_ms: now + 2000 };
}

function connect() {
  const hook = renderHook(() => useLiveRoom(options));
  const socket = MockWebSocket.instances[0];
  act(() => socket.open());
  return { ...hook, socket };
}

beforeEach(() => {
  MockWebSocket.instances = [];
  vi.stubGlobal("WebSocket", MockWebSocket);
  vi.useFakeTimers();
  vi.setSystemTime(now);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useLiveRoom", () => {
  it("authenticates with the first frame and hydrates a clock-synced snapshot", () => {
    const { result, socket } = connect();
    expect(socket.url).toMatch(/\/rooms\/ABCD2345\/ws$/);
    expect(socket.sent).toEqual([{ type: "auth", token: "tok123", display_name: "Coach Blue", client_id: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/) }]);
    expect(result.current.status).toBe("connecting");
    act(() => socket.message(snapshot()));
    expect(result.current).toMatchObject({ status: "connected", role: "blue", config, state, participants, you, seats, globalBanActive: true, decider: false, hostPaid: false, remainingMs: 45_000 });
    act(() => socket.message(snapshot({}, true)));
    expect(result.current.hostPaid).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.remainingMs).toBe(44_000);
  });

  it("sends the Stage 2 actions with exact wire keys", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot()));
    act(() => {
      result.current.sendClaimSeat("team_b");
      result.current.sendClearSeat("team_a");
      result.current.sendUpdateConfig({ timer_seconds: null, best_of: 3 });
      result.current.sendRequestSwap();
      result.current.sendRespondSwap(false);
      result.current.sendSetWinner(null);
      result.current.sendSetWinner("red");
      result.current.sendForceStart();
      result.current.sendForceNextGame();
      result.current.sendRestartSeries();
    });
    expect(socket.sent.slice(1)).toEqual([
      { type: "claim_seat", seat: "team_b" }, { type: "clear_seat", seat: "team_a" },
      { type: "update_config", timer_seconds: null, best_of: 3 }, { type: "request_swap" },
      { type: "respond_swap", accept: false }, { type: "set_winner", winner_side: null },
      { type: "set_winner", winner_side: "red" }, { type: "force_start" }, { type: "force_next_game" },
      { type: "restart_series" },
    ]);
  });

  it("tracks the same participant through broadcast snapshots and presence updates", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot()));
    const broadcast = snapshot({ blue_side_team: "B" });
    if (broadcast.type !== "snapshot") throw new Error("expected snapshot");
    act(() => socket.message({ ...broadcast, you: undefined, role: undefined, participants: [{ ...participants[0], role: "red" }] }));
    expect(result.current.you).toEqual(you);
    expect(result.current.role).toBe("red");
    act(() => socket.message({ type: "presence", participants: [{ ...participants[0], role: "spectator", seat: "spectator" }], server_now_ms: now }));
    expect(result.current.you?.seat).toBe("spectator");
  });

  it("waits for both coaches online before requesting private AI and resumes automatically on presence", () => {
    const post = vi.spyOn(client, "postJson");
    const { result, socket } = connect();
    const message = snapshot({ blue_side_team: "B", game_number: 7 }, false, false);
    if (message.type !== "snapshot") throw new Error("expected snapshot");
    act(() => socket.message({ ...message, config: { ...config, best_of: 7, ai_mode: "private" }, global_ban_active: false, decider: true, participants: [{ ...participants[0], role: "red" }] }));
    expect(result.current).toMatchObject({ decider: true, globalBanActive: false, bothCoachesOnline: false, aiLoading: false });
    expect(socket.sent.slice(1)).toEqual([]);

    // Second coach joins -> presence flips both_coaches_online to true -> triggers ai_request immediately.
    act(() => socket.message({ type: "presence", participants: [{ ...participants[0], role: "red" }], both_coaches_online: true, server_now_ms: now + 2500 }));
    expect(result.current).toMatchObject({ bothCoachesOnline: true, aiLoading: true });
    expect(socket.sent.slice(1)).toEqual([{ type: "ai_request" }]);
    expect(post).not.toHaveBeenCalled();

    const prediction = { recommendations: [{ hero_name: "Krixi", probability_pct: 41 }] } as never;
    act(() => socket.message({ type: "ai", game_number: 7, step_index: 0, rev: 6, prediction }));
    expect(result.current.aiPrediction).toBeNull();
    act(() => socket.message({ type: "ai", game_number: 7, step_index: 0, rev: 7, prediction }));
    expect(result.current).toMatchObject({ aiPrediction: prediction, aiLoading: false });

    // Opponent briefly drops: retain current step's prediction without firing a new request.
    act(() => socket.message({ type: "presence", participants: [{ ...participants[0], role: "red" }], both_coaches_online: false, server_now_ms: now + 3000 }));
    expect(result.current).toMatchObject({ bothCoachesOnline: false, aiPrediction: prediction, aiLoading: false });
  });

  it("debounces hover for 120 ms and applies hover broadcasts without changing revision", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot()));
    act(() => result.current.sendHover("Murad"));
    act(() => vi.advanceTimersByTime(100));
    act(() => result.current.sendHover("Krixi"));
    act(() => vi.advanceTimersByTime(119));
    expect(socket.sent).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(socket.sent.slice(1)).toEqual([{ type: "hover", hero: "Krixi" }]);
    act(() => socket.message({ type: "hover", blue_hover: "Krixi", red_hover: null, server_now_ms: now + 2220 }));
    expect(result.current.state).toMatchObject({ blue_hover: "Krixi", rev: 7, step_index: 0 });
  });

  it("attaches the latest revision to locks and cancels a pending hover on lock", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot()));
    act(() => socket.message(snapshot({ rev: 8, step_index: 2 })));
    act(() => {
      result.current.sendHover("Murad");
      result.current.sendLock("Murad");
      vi.advanceTimersByTime(120);
    });
    expect(socket.sent.slice(1)).toEqual([{ type: "lock", hero: "Murad", rev: 8 }]);
  });

  it("keeps a revision conflict visible while adopting the fresh snapshot", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot()));
    act(() => socket.message({ type: "error", code: "rev_conflict", message: "stale revision" }));
    expect(result.current.lastError?.code).toBe("rev_conflict");
    expect(result.current.state?.rev).toBe(7);
    act(() => socket.message(snapshot({ rev: 8, step_index: 1, blue_bans: ["Murad"] })));
    expect(result.current.state).toMatchObject({ rev: 8, step_index: 1, blue_bans: ["Murad"] });
    expect(result.current.lastError?.code).toBe("rev_conflict");
    act(() => result.current.clearError());
    expect(result.current.lastError).toBeNull();
  });

  it("counts down before the first turn and holds the turn clock at full time", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot({ countdown_until_ms: now + 5_000, turn_deadline_ms: now + 45_000 })));
    expect(result.current.countdownMs).toBe(3_000);
    expect(result.current.remainingMs).toBe(40_000);
    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current.countdownMs).toBe(1_000);
    expect(result.current.remainingMs).toBe(40_000);
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current.countdownMs).toBeNull();
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current.remainingMs).toBe(39_000);
  });

  it("announces a change of upcoming sides but not a new game", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot({ status: "game_complete" })));
    expect(result.current.sideSwapKey).toBe(0);
    act(() => socket.message(snapshot({ status: "game_complete", next_blue_side_team: "B" })));
    expect(result.current.sideSwapKey).toBe(1);
    act(() => socket.message(snapshot({ status: "drafting", game_number: 2, blue_side_team: "B" })));
    expect(result.current.sideSwapKey).toBe(1);
  });

  it("leaves without reconnecting when the owner closes the room", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot()));
    act(() => socket.message({ type: "room_closed", room_code: "ABCD2345" }));
    expect(result.current.status).toBe("closed");
    expect(socket.readyState).toBe(3);
    act(() => vi.advanceTimersByTime(60_000));
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(result.current.status).toBe("closed");
  });

  it("stops reconnecting after invalid_token", () => {
    const { result, socket } = connect();
    act(() => socket.message({ type: "error", code: "invalid_token", message: "invalid token" }));
    expect(result.current.status).toBe("error");
    expect(result.current.lastError?.code).toBe("invalid_token");
    expect(socket.readyState).toBe(3);
    act(() => vi.advanceTimersByTime(60_000));
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("reconnects with exponential backoff and resets the backoff after a snapshot", () => {
    const { result, socket, unmount } = connect();
    act(() => socket.close());
    expect(result.current.status).toBe("reconnecting");
    act(() => vi.advanceTimersByTime(999));
    expect(MockWebSocket.instances).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(MockWebSocket.instances).toHaveLength(2);
    act(() => MockWebSocket.instances[1].close());
    act(() => vi.advanceTimersByTime(1999));
    expect(MockWebSocket.instances).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1));
    const next = MockWebSocket.instances[2];
    act(() => { next.open(); next.message(snapshot()); next.close(); });
    act(() => vi.advanceTimersByTime(1000));
    expect(MockWebSocket.instances).toHaveLength(4);
    unmount();
    act(() => vi.advanceTimersByTime(60_000));
    expect(MockWebSocket.instances).toHaveLength(4);
  });

  it("correlates requestGamePlan by request_id, isolates unrelated errors, and rejects immediately when disconnected", async () => {
    const { result, socket } = connect();

    // Before snapshot authentication, sendRaw returns false -> rejects immediately with room_disconnected.
    await expect(result.current.requestGamePlan(1, "blue", "th")).rejects.toThrow("room_disconnected");

    act(() => socket.message(snapshot({ status: "game_complete" })));

    // Overlapping request for the same slot supersedes the first and assigns monotonic request_ids.
    const first = result.current.requestGamePlan(1, "blue", "en");
    const second = result.current.requestGamePlan(1, "blue", "en");
    await expect(first).rejects.toThrow("superseded");

    const third = result.current.requestGamePlan(1, "red", "en");
    const sentPlans = socket.sent.filter((m) => (m as { type?: string }).type === "game_plan_request") as Array<{
      request_id: string;
      perspective: string;
    }>;
    expect(sentPlans).toHaveLength(3);
    const blueReqId = sentPlans[1].request_id;
    const redReqId = sentPlans[2].request_id;

    // Unrelated private-AI busy error or generic action error without request_id must NOT reject pending Game Plans.
    act(() => {
      socket.message({ type: "error", code: "ai_busy", message: "AI busy" });
      socket.message({ type: "error", code: "invalid_state", message: "Action invalid" });
    });

    // Late response from the superseded first request is ignored.
    act(() =>
      socket.message({
        type: "game_plan",
        request_id: sentPlans[0].request_id,
        game_number: 1,
        perspective: "blue",
        lang: "en",
        plan: { stale: true },
      }),
    );

    // Correlated error rejects only the matching request (redReqId), leaving blueReqId alive.
    act(() =>
      socket.message({
        type: "error",
        request_id: redReqId,
        code: "rate_limited",
        message: "Too many requests",
      }),
    );
    await expect(third).rejects.toThrow("rate_limited");

    // Matching response resolves blueReqId.
    act(() =>
      socket.message({
        type: "game_plan",
        request_id: blueReqId,
        game_number: 1,
        perspective: "blue",
        lang: "en",
        plan: { ok: true },
      }),
    );
    await expect(second).resolves.toEqual({ ok: true });
  });

  it("handles requestGamePlan abort, timeout, and ignores stale socket close events", async () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot({ status: "game_complete" })));

    const controller = new AbortController();
    const abortedPlan = result.current.requestGamePlan(1, "blue", "th", controller.signal);
    act(() => controller.abort());
    await expect(abortedPlan).rejects.toThrow("aborted");

    const timedOut = result.current.requestGamePlan(1, "red", "th");
    act(() => vi.advanceTimersByTime(15_000));
    await expect(timedOut).rejects.toThrow("game_plan_timeout");

    // Reconnect, start a new plan on socket #2, then fire a late close on socket #1 -> must not kill socket #2's plan.
    act(() => socket.close());
    act(() => vi.advanceTimersByTime(1000));
    const socket2 = MockWebSocket.instances[1];
    act(() => {
      socket2.open();
      socket2.message(snapshot({ status: "game_complete" }));
    });
    const activePlan = result.current.requestGamePlan(1, "blue", "th");
    act(() => socket.dispatchEvent(new Event("close")));
    const lastSent = socket2.sent.at(-1) as { request_id: string };
    act(() =>
      socket2.message({
        type: "game_plan",
        request_id: lastSent.request_id,
        game_number: 1,
        perspective: "blue",
        lang: "th",
        plan: { survived: true },
      }),
    );
    await expect(activePlan).resolves.toEqual({ survived: true });
  });

  it("stops the countdown interval once an untimed room finishes its start countdown", () => {
    const { result, socket } = connect();
    act(() =>
      socket.message(
        snapshot({ countdown_until_ms: now + 4_000, turn_deadline_ms: null }),
      ),
    );
    expect(result.current.countdownMs).toBe(2_000);
    expect(result.current.remainingMs).toBeNull();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    act(() => vi.advanceTimersByTime(2_200));
    expect(result.current.countdownMs).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears countdownMs instead of freezing at 1s when pong shifts clockOffsetMs past expiry", () => {
    const { result, socket } = connect();
    // server_now_ms = now + 2000 (offset +2000), countdown_until_ms = now + 3000 -> 1s left.
    act(() =>
      socket.message(
        snapshot({ countdown_until_ms: now + 3_000, turn_deadline_ms: null }),
      ),
    );
    expect(result.current.countdownMs).toBe(1_000);

    // A pong shifts server clock forward by +1.5s while local Date.now() has not ticked yet:
    // countdown_until_ms is now expired in server time.
    act(() =>
      socket.message({
        type: "pong",
        server_now_ms: now + 3_500,
      }),
    );
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.countdownMs).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("updates displayed countdown immediately when pong shifts clockOffsetMs mid-countdown", () => {
    const { result, socket } = connect();
    // offset = +2000, countdown = 4s left, turn deadline = 44s left.
    act(() =>
      socket.message(
        snapshot({ countdown_until_ms: now + 6_000, turn_deadline_ms: now + 46_000 }),
      ),
    );
    expect(result.current.countdownMs).toBe(4_000);

    // Advance clockOffsetMs by +2.5s via pong -> countdown drops to 1.5s immediately.
    act(() =>
      socket.message({
        type: "pong",
        server_now_ms: now + 4_500,
      }),
    );
    act(() => vi.advanceTimersByTime(0));
    expect(result.current.countdownMs).toBe(1_500);
  });

  it("ignores decreasing-rev snapshots on the same socket while accepting equal-rev and fresh-socket snapshots", () => {
    const { result, socket } = connect();
    act(() => socket.message(snapshot({ rev: 5, step_index: 4 })));
    expect(result.current.state?.rev).toBe(5);
    expect(result.current.state?.step_index).toBe(4);

    // Out-of-order older snapshot on the same socket is ignored.
    act(() => socket.message(snapshot({ rev: 3, step_index: 2 })));
    expect(result.current.state?.rev).toBe(5);
    expect(result.current.state?.step_index).toBe(4);

    // Equal-rev snapshot (e.g. pause/ready/metadata update) is still accepted.
    act(() => socket.message(snapshot({ rev: 5, step_index: 4, status: "paused" })));
    expect(result.current.state?.status).toBe("paused");

    // A fresh socket after reconnect adopts the server's authoritative snapshot.
    act(() => socket.close());
    act(() => vi.advanceTimersByTime(1000));
    const socket2 = MockWebSocket.instances[1];
    act(() => {
      socket2.open();
      socket2.message(snapshot({ rev: 2, step_index: 1, status: "drafting" }));
    });
    expect(result.current.state?.rev).toBe(2);
    expect(result.current.state?.step_index).toBe(1);
    expect(result.current.state?.status).toBe("drafting");
  });
});
