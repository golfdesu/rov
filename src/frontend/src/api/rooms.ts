import type { RecordedDraftGame } from "../types/draft";
import type {
  CreateLiveRoomPayload,
  CreateLiveRoomResponse,
  LiveRoomConfig,
  LiveRoomPublicInfo,
  LiveRoomState,
  StoredRoomTokens,
} from "../types/rooms";
import type { Message } from "../i18n/language";
import { getPlanLimits } from "../utils/planCatalog";
import { browserStorage } from "../utils/storage";
import { globalBanActive } from "../utils/liveRoomPermissions";
import { ApiError, getJson, postJson } from "./client";

const ROOM_TOKENS_STORAGE_KEY = "minidraft_live_room_tokens_v1";
const MAX_STORED_ROOMS = 10;
const ROOM_CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const LOOSE_CODE_PATTERN = /^[A-Z0-9]{8}$/;
const ROOM_CLIENT_ID_KEY = "minidraft_room_client_id_v1";
const ROOM_CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
let fallbackClientId: string | undefined;

export function getOrCreateRoomClientId(): string {
  try {
    const stored = browserStorage.getItem(ROOM_CLIENT_ID_KEY);
    if (stored && ROOM_CLIENT_ID_PATTERN.test(stored)) return stored;
  } catch {
    // Keep the same identity through reconnects when storage is unavailable.
  }
  const id = fallbackClientId ??= globalThis.crypto?.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  try {
    browserStorage.setItem(ROOM_CLIENT_ID_KEY, id);
  } catch {
    // The in-memory ID still works until reload.
  }
  return id;
}

export function createLiveRoom(payload: CreateLiveRoomPayload): Promise<CreateLiveRoomResponse> {
  return postJson<CreateLiveRoomResponse>("/rooms", payload);
}

export function getLiveRoom(code: string, signal?: AbortSignal): Promise<LiveRoomPublicInfo> {
  return getJson<LiveRoomPublicInfo>(`/rooms/${encodeURIComponent(code)}`, signal);
}

export async function deleteLiveRoom(code: string, hostToken?: string | null): Promise<void> {
  const headers: Record<string, string> = {};
  if (hostToken) headers["X-Room-Token"] = hostToken;
  const res = await fetch(`/rooms/${encodeURIComponent(code)}`, {
    method: "DELETE",
    headers,
  });
  if (!res.ok && res.status !== 404) {
    throw new ApiError(res.status, `Server returned ${res.status}`);
  }
}

const ROOM_ERROR_MESSAGES: Record<string, string> = {
  paid_required_private_ai: "โหมด AI ส่วนตัวใช้ได้สำหรับแพ็กเกจ Pro, Duo และ Business",
  room_limit_reached: "คุณสร้างห้องที่เปิดอยู่ครบจำนวนสูงสุดแล้ว",
  room_capacity_full: "ระบบห้องสดเต็มชั่วคราว ลองอีกครั้งภายหลัง",
  invalid_token: "ลิงก์ห้องไม่ถูกต้องหรือหมดสิทธิ์แล้ว",
  room_expired: "ห้องนี้หมดอายุแล้ว",
  rev_conflict: "สถานะดราฟต์เปลี่ยนไปก่อนหน้านี้ ระบบซิงก์ข้อมูลล่าสุดให้แล้ว",
  forbidden: "บทบาทของคุณไม่มีสิทธิ์ทำคำสั่งนี้",
  hero_unavailable: "ฮีโร่นี้ถูกเลือก แบน หรือติด Global Ban ไปแล้ว",
  invalid_hero: "ไม่พบฮีโร่นี้ในระบบ",
  invalid_lane: "เลนที่เลือกไม่ถูกต้อง",
  rate_limited: "ส่งคำสั่งเร็วเกินไป ลองอีกครั้งในอีกครู่",
  seat_taken: "ที่นั่งนี้มีคนนั่งแล้ว",
  swap_pending: "มีคำขอสลับฝั่งค้างอยู่",
  no_pending_swap: "ไม่มีคำขอสลับฝั่งค้างอยู่",
  config_locked: "แก้กติกาได้เฉพาะก่อนเริ่มเกมแรก",
};

/** Error copy for a room error code; the Free series limit comes from the plan catalog. */
export function roomErrorMessageFromCode(code: string): Message {
  if (code === "paid_required_best_of") {
    return ["ซีรีส์ยาวกว่า Bo{0} ใช้ได้สำหรับแพ็กเกจ Pro, Duo และ Business", getPlanLimits().free_room_best_of];
  }
  return ROOM_ERROR_MESSAGES[code] ?? "ทำรายการห้องไม่สำเร็จ ลองอีกครั้ง";
}

export function roomErrorMessage(error: unknown): Message {
  const detail = error instanceof ApiError && typeof error.detail === "string" ? error.detail : "";
  if (detail === "paid_required_best_of" || (detail && detail in ROOM_ERROR_MESSAGES)) {
    return roomErrorMessageFromCode(detail);
  }
  if (error instanceof ApiError && error.status === 404) {
    return "ไม่พบห้องนี้ หรือห้องหมดอายุแล้ว";
  }
  if (error instanceof ApiError && error.status === 429) {
    return ROOM_ERROR_MESSAGES.room_limit_reached;
  }
  return "ทำรายการห้องไม่สำเร็จ ลองอีกครั้ง";
}

export function normalizeRoomCode(raw: string): string | null {
  const code = raw.trim().replace(/[\s-]+/g, "").toUpperCase();
  if (ROOM_CODE_PATTERN.test(code) || LOOSE_CODE_PATTERN.test(code)) {
    return code;
  }
  return null;
}

/** Display form `XXXX-XXXX` for an 8-character code; other input is only trimmed and uppercased. */
export function formatRoomCode(code: string): string {
  const normalized = normalizeRoomCode(code);
  if (!normalized) return code.trim().toUpperCase();
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

/**
 * Parse `/room/<CODE>#t=<token>` strictly from pathname + hash fragment.
 * Query string tokens (`?t=...`) are intentionally ignored so secrets never enter access logs.
 */
export function parseRoomLocation(pathname: string, hash: string): { code: string | null; token: string | null } {
  const match = pathname.replace(/\/+$/, "").match(/^\/room\/([^/]+)$/i);
  if (!match) {
    return { code: null, token: null };
  }
  let rawCode = match[1];
  try {
    rawCode = decodeURIComponent(rawCode);
  } catch {
    return { code: null, token: null };
  }
  const code = normalizeRoomCode(rawCode);
  if (!code) {
    return { code: null, token: null };
  }
  const cleanHash = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(cleanHash);
  const rawToken = params.get("t")?.trim() ?? "";
  const token = rawToken.length > 0 && rawToken.length <= 128 ? rawToken : null;
  return { code, token };
}

export function buildRoomPath(code: string, token?: string | null): string {
  const safeCode = encodeURIComponent(code.trim().toUpperCase());
  if (!token) return `/room/${safeCode}`;
  return `/room/${safeCode}#t=${encodeURIComponent(token)}`;
}

export function buildRoomShareUrl(code: string, token?: string | null): string {
  return `${window.location.origin}${buildRoomPath(code, token)}`;
}

export function buildRoomWsUrl(code: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/rooms/${encodeURIComponent(code)}/ws`;
}

function readTokenList(): StoredRoomTokens[] {
  try {
    const raw = browserStorage.getItem(ROOM_TOKENS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const nowSecs = Math.floor(Date.now() / 1000);
    return parsed.filter(
      (item): item is StoredRoomTokens =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as StoredRoomTokens).roomCode === "string" &&
        typeof (item as StoredRoomTokens).expiresAt === "number" &&
        (item as StoredRoomTokens).expiresAt > nowSecs &&
        typeof (item as StoredRoomTokens).hostToken === "string" &&
        typeof (item as StoredRoomTokens).blueToken === "string" &&
        typeof (item as StoredRoomTokens).redToken === "string" &&
        typeof (item as StoredRoomTokens).spectatorToken === "string",
    );
  } catch {
    return [];
  }
}

export function saveRoomTokens(resp: CreateLiveRoomResponse): void {
  try {
    const next: StoredRoomTokens = {
      roomCode: resp.room_code.toUpperCase(),
      expiresAt: resp.expires_at,
      hostToken: resp.host_token,
      blueToken: resp.blue_token,
      redToken: resp.red_token,
      spectatorToken: resp.spectator_token,
    };
    const filtered = readTokenList().filter((item) => item.roomCode !== next.roomCode);
    const trimmed = [next, ...filtered].slice(0, MAX_STORED_ROOMS);
    browserStorage.setItem(ROOM_TOKENS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors; active tab still holds tokens in URL/memory.
  }
}

export function loadRoomTokens(code: string): StoredRoomTokens | null {
  const norm = code.trim().toUpperCase();
  return readTokenList().find((item) => item.roomCode === norm) ?? null;
}

export function listStoredRooms(): StoredRoomTokens[] {
  return readTokenList();
}

export function removeStoredRoom(code: string): void {
  try {
    const norm = code.trim().toUpperCase();
    const filtered = readTokenList().filter((item) => item.roomCode !== norm);
    browserStorage.setItem(ROOM_TOKENS_STORAGE_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore storage errors.
  }
}

export function toRecordedDraftGames(
  roomCode: string,
  config: LiveRoomConfig,
  state: LiveRoomState,
): RecordedDraftGame[] {
  const seriesId = `room-${roomCode.toUpperCase()}`;
  const seriesName = `${config.team_a_name} vs ${config.team_b_name}`;
  const teamAUsed = new Set<string>();
  const teamBUsed = new Set<string>();
  return state.games.map((game) => {
    const blueTeamName = game.blue_side_team === "A" ? config.team_a_name : config.team_b_name;
    const redTeamName = game.blue_side_team === "A" ? config.team_b_name : config.team_a_name;
    const winner =
      game.winner_side === "blue"
        ? game.blue_side_team
        : game.winner_side === "red"
          ? game.blue_side_team === "A"
            ? "B"
            : "A"
          : undefined;
    const recorded: RecordedDraftGame = {
      id: `${seriesId}-g${game.game_number}`,
      gameNumber: game.game_number,
      timestamp: new Date(game.completed_at_ms).toISOString(),
      seriesName,
      seriesTitle: seriesName,
      seriesId,
      blueTeamName,
      redTeamName,
      blueSideTeam: game.blue_side_team,
      blueBans: game.blue_bans,
      redBans: game.red_bans,
      bluePicks: game.blue_picks,
      redPicks: game.red_picks,
      pickLanes: { ...game.pick_lanes },
      shownLanes: Object.keys(game.pick_lanes).length > 0 ? { ...game.pick_lanes } : null,
      globalBans: {
        teamAUsed: [...teamAUsed],
        teamBUsed: [...teamBUsed],
        universalBans: [...state.global_bans.universal_bans],
      },
      blueWinRate: 50,
      winner,
    };
    if (globalBanActive(config, game.game_number)) {
      const blueUsed = game.blue_side_team === "A" ? teamAUsed : teamBUsed;
      const redUsed = game.blue_side_team === "A" ? teamBUsed : teamAUsed;
      game.blue_picks.forEach((hero) => blueUsed.add(hero));
      game.red_picks.forEach((hero) => redUsed.add(hero));
    }
    return recorded;
  });
}
