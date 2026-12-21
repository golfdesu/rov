import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateLiveRoomResponse, LiveRoomConfig, LiveRoomState } from "../types/rooms";
import { browserStorage } from "../utils/storage";
import { buildRoomPath, buildRoomShareUrl, buildRoomWsUrl, formatRoomCode, getOrCreateRoomClientId, normalizeRoomCode, loadRoomTokens, parseRoomLocation, roomErrorMessageFromCode, saveRoomTokens, toRecordedDraftGames } from "./rooms";

const config: LiveRoomConfig = {
  best_of: 3, global_ban: true, timer_seconds: 45, ai_mode: "off", timeout_mode: "hover_or_pause",
  team_a_name: "Alpha", team_b_name: "Bravo", blue_side_team: "A", league: "GLOBAL", reveal_hover: false,
};
const now = 1_800_000_000_000;
const storageKey = "minidraft_live_room_tokens_v1";

function room(code = "ABCD2345", expiresAt = now / 1000 + 60): CreateLiveRoomResponse {
  return { room_code: code, expires_at: expiresAt, host_token: "host", blue_token: "blue", red_token: "red", spectator_token: "spectator", config };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    location: new URL("https://example.test:8443/room"),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  vi.useFakeTimers();
  vi.setSystemTime(now);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("room links", () => {
  it("parses normalized codes and fragment-only tokens", () => {
    expect(parseRoomLocation("/room/ABCD2345", "#t=tok123")).toEqual({ code: "ABCD2345", token: "tok123" });
    expect(parseRoomLocation("/room/abcd2345/", "#t=a%2Bb")).toEqual({ code: "ABCD2345", token: "a+b" });
    const queryUrl = new URL("https://example.test/room/ABCD2345?t=secret");
    expect(parseRoomLocation(queryUrl.pathname, queryUrl.hash)).toEqual({ code: "ABCD2345", token: null });
    expect(parseRoomLocation("/room/ABCD2345", `#t=${"x".repeat(129)}`)).toEqual({ code: "ABCD2345", token: null });
  });

  it.each(["/room", "/room/ABC", "/room/ABCD-345", "/room/%zz", "/room/ABCD2345/extra", "/other/ABCD2345"])("rejects invalid path %s", (path) => {
    expect(parseRoomLocation(path, "#t=tok123")).toEqual({ code: null, token: null });
  });

  it("builds escaped fragment links and token-free WebSocket URLs", () => {
    expect(buildRoomPath(" abcd2345 ")).toBe("/room/ABCD2345");
    expect(buildRoomPath("abcd2345", "a+b&c")).toBe("/room/ABCD2345#t=a%2Bb%26c");
    expect(buildRoomShareUrl("ABCD2345", "tok123")).toBe("https://example.test:8443/room/ABCD2345#t=tok123");
    expect(buildRoomWsUrl("ABCD2345")).toBe("wss://example.test:8443/rooms/ABCD2345/ws");
    vi.stubGlobal("window", { location: new URL("http://localhost:3000/") });
    expect(buildRoomWsUrl("ABCD2345")).toBe("ws://localhost:3000/rooms/ABCD2345/ws");
  });
});

describe("room codes", () => {
  it.each(["k7mr-2wqh", "K7MR 2WQH", " K7MR2WQH ", "k7mr - 2wqh"])("normalizes %j", (raw) => {
    expect(normalizeRoomCode(raw)).toBe("K7MR2WQH");
  });

  it.each(["K7MR-2WQ", "K7MR_2WQH", "K7MR2WQH9", ""])("rejects %j", (raw) => {
    expect(normalizeRoomCode(raw)).toBeNull();
  });

  it("formats codes as XXXX-XXXX and keeps paths canonical", () => {
    expect(formatRoomCode("K7MR2WQH")).toBe("K7MR-2WQH");
    expect(formatRoomCode("k7mr-2wqh")).toBe("K7MR-2WQH");
    expect(formatRoomCode(" abc ")).toBe("ABC");
    expect(parseRoomLocation("/room/k7mr-2wqh", "")).toEqual({ code: "K7MR2WQH", token: null });
    expect(buildRoomPath("K7MR2WQH")).toBe("/room/K7MR2WQH");
  });
});

describe("room tokens", () => {
  it("creates a valid room identity and reuses it from storage", () => {
    const first = getOrCreateRoomClientId();
    expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(browserStorage.getItem("minidraft_room_client_id_v1")).toBe(first);
    expect(getOrCreateRoomClientId()).toBe(first);
    browserStorage.setItem("minidraft_room_client_id_v1", "previous-client");
    expect(getOrCreateRoomClientId()).toBe("previous-client");
  });

  it.each([
    ["seat_taken", "ที่นั่งนี้มีคนนั่งแล้ว"],
    ["swap_pending", "มีคำขอสลับฝั่งค้างอยู่"],
    ["no_pending_swap", "ไม่มีคำขอสลับฝั่งค้างอยู่"],
    ["config_locked", "แก้กติกาได้เฉพาะก่อนเริ่มเกมแรก"],
    ["paid_required_private_ai", "โหมด AI ส่วนตัวใช้ได้สำหรับแพ็กเกจ Pro, Duo และ Business"],
  ])("localizes %s", (code, message) => expect(roomErrorMessageFromCode(code)).toBe(message));
  it("names the Free series limit from the plan catalog", () => {
    expect(roomErrorMessageFromCode("paid_required_best_of")).toEqual([
      "ซีรีส์ยาวกว่า Bo{0} ใช้ได้สำหรับแพ็กเกจ Pro, Duo และ Business",
      3,
    ]);
  });
  it("persists all role tokens, replaces matching rooms, and drops expired entries on save", () => {
    saveRoomTokens(room("abcd2345"));
    expect(loadRoomTokens(" ABCD2345 ")).toEqual({ roomCode: "ABCD2345", expiresAt: now / 1000 + 60, hostToken: "host", blueToken: "blue", redToken: "red", spectatorToken: "spectator" });
    expect(JSON.parse(browserStorage.getItem(storageKey) ?? "[]")).toHaveLength(1);
    saveRoomTokens({ ...room(), host_token: "new-host" });
    expect(loadRoomTokens("ABCD2345")?.hostToken).toBe("new-host");
    vi.setSystemTime(now + 60_000);
    expect(loadRoomTokens("ABCD2345")).toBeNull();
    saveRoomTokens(room("BCDE2345", now / 1000 + 120));
    expect(JSON.parse(browserStorage.getItem(storageKey) ?? "[]")).toHaveLength(1);
  });

  it("retains only the ten most recently saved rooms and tolerates corrupt storage", () => {
    browserStorage.setItem(storageKey, "invalid json");
    expect(loadRoomTokens("ABCD2345")).toBeNull();
    for (let i = 0; i < 11; i += 1) saveRoomTokens(room(`ABCD${String(i).padStart(4, "0")}`));
    expect(loadRoomTokens("ABCD0000")).toBeNull();
    expect(loadRoomTokens("ABCD0001")).not.toBeNull();
    expect(loadRoomTokens("ABCD0010")).not.toBeNull();
    expect(JSON.parse(browserStorage.getItem(storageKey) ?? "[]")).toHaveLength(10);
  });
});

it("converts recorded games with their own side, lane assignments, winners and prior global bans", () => {
  const state: LiveRoomState = {
    status: "series_complete", game_number: 2, blue_side_team: "B", step_index: 18,
    blue_picks: ["Krixi"], red_picks: ["Aoi"], blue_bans: [], red_bans: [], pick_lanes: {},
    blue_hover: null, red_hover: null, blue_ready: true, red_ready: true, rev: 40,
    turn_deadline_ms: null, paused_remaining_ms: null,
    pending_swap: null, next_blue_side_team: null,
    global_bans: { team_a_used: ["Murad", "Aoi"], team_b_used: ["Iggy", "Krixi"], universal_bans: ["Marja"] },
    games: [
      { game_number: 1, blue_side_team: "A", blue_picks: ["Murad"], red_picks: ["Iggy"], blue_bans: ["Maloch"], red_bans: ["Omen"], pick_lanes: { Murad: "Jungle", Iggy: "Mid" }, winner_side: "blue", completed_at_ms: now },
      { game_number: 2, blue_side_team: "B", blue_picks: ["Krixi"], red_picks: ["Aoi"], blue_bans: [], red_bans: [], pick_lanes: { Krixi: "Mid" }, winner_side: "red", completed_at_ms: now + 1000 },
    ],
  };
  const games = toRecordedDraftGames("abcd2345", config, state);
  expect(games[0]).toMatchObject({ id: "room-ABCD2345-g1", seriesId: "room-ABCD2345", seriesName: "Alpha vs Bravo", gameNumber: 1, timestamp: new Date(now).toISOString(), blueSideTeam: "A", blueTeamName: "Alpha", redTeamName: "Bravo", winner: "A", blueBans: ["Maloch"], redBans: ["Omen"], pickLanes: { Murad: "Jungle", Iggy: "Mid" }, shownLanes: { Murad: "Jungle", Iggy: "Mid" }, globalBans: { teamAUsed: [], teamBUsed: [], universalBans: ["Marja"] } });
  expect(games[1]).toMatchObject({ blueSideTeam: "B", blueTeamName: "Bravo", redTeamName: "Alpha", winner: "A", pickLanes: { Krixi: "Mid" }, globalBans: { teamAUsed: ["Murad"], teamBUsed: ["Iggy"], universalBans: ["Marja"] } });
  expect(toRecordedDraftGames("ABCD2345", { ...config, global_ban: false }, state)[1].globalBans).toMatchObject({ teamAUsed: [], teamBUsed: [] });
});
