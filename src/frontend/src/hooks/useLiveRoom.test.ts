// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  team_a_name: "Alpha", team_b_name: "Bravo", blue_side_team: "A", league: "GLOBAL",
};
const state: LiveRoomState = {
  status: "drafting", game_number: 1, blue_side_team: "A", step_index: 0,
  blue_picks: [], red_picks: [], blue_bans: [], red_bans: [], pick_lanes: {},
  blue_hover: null, red_hover: null, blue_ready: true, red_ready: true,
  global_bans: { team_a_used: [], team_b_used: [], universal_bans: [] }, games: [], rev: 7,
  turn_deadline_ms: now + 47_000, paused_remaining_ms: null,
};
const options = { roomCode: "ABCD2345", token: "tok123", displayName: " Coach Blue " };
const participants = [{ id: 1, role: "blue" as const, display_name: "Coach Blue" }];

function snapshot(overrides: Partial<LiveRoomState> = {}): RoomServerMessage {
  return { type: "snapshot", room_code: "ABCD2345", role: "blue", config, state: { ...state, ...overrides }, participants, server_now_ms: now + 2000 };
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
  vi.unstubAllGlobals();
});

describe("useLiveRoom", () => {
  it("authenticates with the first frame and hydrates a clock-synced snapshot", () => {
    const { result, socket } = connect();
    expect(socket.url).toMatch(/\/rooms\/ABCD2345\/ws$/);
    expect(socket.sent).toEqual([{ type: "auth", token: "tok123", display_name: "Coach Blue" }]);
    expect(result.current.status).toBe("connecting");
    act(() => socket.message(snapshot()));
    expect(result.current).toMatchObject({ status: "connected", role: "blue", config, state, participants, remainingMs: 45_000 });
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.remainingMs).toBe(44_000);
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
});
