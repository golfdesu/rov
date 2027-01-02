import { setExpectedAuthUser } from "../api/client";
import { loadLocalSession, SESSION_STORAGE_KEY as DRAFT_STORAGE_PREFIX, type LocalDraftSession } from "./draftSession";
import { TELEMETRY_CLIENT_ID_KEY as PRICING_SURVEY_CLIENT_ID_KEY } from "./telemetry";
import type { AuthUser } from "../types/auth";
import type { DraftSessionPayload } from "../types/draft";
import { restorePreviewAccountStorage } from "./auth";
import { localCalendarDate } from "./draft";
import { createRandomId } from "./id";
import { browserSessionStorage, browserStorage } from "./storage";

const GUEST_ENTERED_STORAGE_KEY = "minidraft_guest_entered_v1";
export const AUTH_SYNC_STORAGE_KEY = "minidraft_auth_user_sync_v1";
export const ANNOUNCEMENT_VERSION = "2026-11-25";
const ANNOUNCEMENT_STORAGE_KEY = "minidraft_announcement_v2";
export { DRAFT_STORAGE_PREFIX };
export const CUSTOM_TIER_LIST_STORAGE_KEY = "minidraft_custom_tier_list_v1";
const CUSTOM_TIER_LIST_COLLECTION_STORAGE_KEY = "minidraft_custom_tier_lists_v2";
const RANK_STATE_STORAGE_KEY = "minidraft_rank_state_v1";
const RANK_SYNC_STORAGE_KEY = "minidraft_rank_sync_v1";
const RANK_BOARD_SESSION_KEY = "minidraft_rank_board_v1";
const PRACTICE_STORAGE_PREFIXES = [
  "rov_practice_draft:v1",
  "rov_practice_meta:v1",
  "rov_practice_comfort:v1",
] as const;
const ACCOUNT_STORAGE_PREFIXES = [DRAFT_STORAGE_PREFIX, ANNOUNCEMENT_STORAGE_KEY];

function copyScopedKey(
  storage: Pick<Storage, "getItem" | "setItem">,
  prefix: string,
  prevUsername: string,
  nextUsername: string,
): boolean {
  try {
    const oldKey = `${prefix}:user:${prevUsername}`;
    const newKey = `${prefix}:user:${nextUsername}`;
    const value = storage.getItem(oldKey);
    if (value !== null && storage.getItem(newKey) === null) {
      storage.setItem(newKey, value);
      return true;
    }
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return false;
}

/**
 * Copies user-scoped client storage entries from `prevUsername` to `nextUsername` after a username
 * change without overwriting existing destination data. Keeps ranked preferences and their sync
 * marker paired so an orphaned `unsynced: true` marker can never push an empty pool to the server.
 */
export function migrateUserScopedStorage(prevUsername: string, nextUsername: string): void {
  if (!prevUsername || !nextUsername || prevUsername === nextUsername) return;
  for (const prefix of [
    DRAFT_STORAGE_PREFIX,
    CUSTOM_TIER_LIST_STORAGE_KEY,
    CUSTOM_TIER_LIST_COLLECTION_STORAGE_KEY,
    ...PRACTICE_STORAGE_PREFIXES,
  ]) {
    copyScopedKey(browserStorage, prefix, prevUsername, nextUsername);
  }
  if (copyScopedKey(browserStorage, RANK_STATE_STORAGE_KEY, prevUsername, nextUsername)) {
    copyScopedKey(browserStorage, RANK_SYNC_STORAGE_KEY, prevUsername, nextUsername);
  }
  copyScopedKey(browserSessionStorage, RANK_BOARD_SESSION_KEY, prevUsername, nextUsername);
}

export function prepareAuthenticatedUser(user: AuthUser): void {
  restorePreviewAccountStorage(user, ACCOUNT_STORAGE_PREFIXES);
  setExpectedAuthUser(user.username);
}

export interface AnnouncementStorage {
  clientId: string;
  status: "pending" | "seen";
  version?: string;
  feedbackSent?: boolean;
  snoozedDate?: string;
  updatedAt?: number;
}

export function getLocalDateKey(now = new Date()): string {
  return localCalendarDate(now);
}

function createSurveyClientId(): string {
  return createRandomId("cid");
}

export function getOrCreateSurveyClientId(): string {
  try {
    const existing = browserStorage.getItem(PRICING_SURVEY_CLIENT_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const generated = createSurveyClientId();
    browserStorage.setItem(PRICING_SURVEY_CLIENT_ID_KEY, generated);
    return generated;
  } catch {
    return createSurveyClientId();
  }
}

export function loadAnnouncementState(scope: string): AnnouncementStorage {
  const clientId = getOrCreateSurveyClientId();
  try {
    const scopedKey = `${ANNOUNCEMENT_STORAGE_KEY}:${scope}`;
    const raw = browserStorage.getItem(scopedKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AnnouncementStorage>;
      if (parsed && typeof parsed === "object") {
        const versionMatches = parsed.version === ANNOUNCEMENT_VERSION;
        return {
          clientId,
          status: versionMatches && parsed.status === "seen" ? "seen" : "pending",
          version: versionMatches ? parsed.version : undefined,
          feedbackSent: Boolean(parsed.feedbackSent),
          snoozedDate: typeof parsed.snoozedDate === "string" ? parsed.snoozedDate : undefined,
          updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : undefined,
        };
      }
    }
  } catch {
    // Ignore storage errors
  }
  return { clientId, status: "pending" };
}

export function saveAnnouncementState(scope: string, next: AnnouncementStorage): void {
  try {
    browserStorage.setItem(`${ANNOUNCEMENT_STORAGE_KEY}:${scope}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota/privacy restrictions
  }
}

const ANNOUNCEMENT_POPPED_KEY_PREFIX = "minidraft_announcement_popped_v1:";

export function readPoppedAnnouncementId(scopeKey: string): number {
  try {
    const raw = browserStorage.getItem(`${ANNOUNCEMENT_POPPED_KEY_PREFIX}${scopeKey}`);
    const parsed = raw ? Number(raw) : 0;
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writePoppedAnnouncementId(scopeKey: string, id: number): void {
  try {
    browserStorage.setItem(`${ANNOUNCEMENT_POPPED_KEY_PREFIX}${scopeKey}`, String(id));
  } catch {
    // Ignore storage quota/privacy restrictions
  }
}

export function loadGuestEntered(): boolean {
  try {
    return browserStorage.getItem(GUEST_ENTERED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveGuestEntered(enabled: boolean): void {
  try {
    if (enabled) {
      browserStorage.setItem(GUEST_ENTERED_STORAGE_KEY, "1");
    } else {
      browserStorage.removeItem(GUEST_ENTERED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota/privacy restrictions
  }
}

const AUTH_BROADCAST_CHANNEL = "minidraft-auth";

export function broadcastAuthChange(username: string | null): void {
  const payload = { username, at: Date.now() };
  try {
    if (typeof BroadcastChannel === "function") {
      const ch = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel errors (e.g. opaque origins)
  }
  try {
    browserStorage.setItem(AUTH_SYNC_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

export function subscribeAuthChange(onChange: () => void): () => void {
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel === "function") {
      channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
      channel.onmessage = () => onChange();
    }
  } catch {
    channel = null;
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === AUTH_SYNC_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("storage", onStorage);
    channel?.close();
  };
}

export interface PendingGuestDraft {
  rawKey: string;
  parsed: Partial<DraftSessionPayload>;
  actionsCount: number;
  seriesCount: number;
  globalBanCount: number;
}

export function readPendingGuestDraft(): PendingGuestDraft | null {
  try {
    const guestKey = `${DRAFT_STORAGE_PREFIX}:guest`;
    const raw = browserStorage.getItem(guestKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      bluePicks?: unknown[];
      redPicks?: unknown[];
      blueBans?: unknown[];
      redBans?: unknown[];
      seriesGames?: unknown[];
      globalBans?: { teamAUsed?: unknown[]; teamBUsed?: unknown[]; universalBans?: unknown[] };
    } & Partial<DraftSessionPayload>;
    const actionsCount =
      (parsed.bluePicks?.length ?? 0) +
      (parsed.redPicks?.length ?? 0) +
      (parsed.blueBans?.length ?? 0) +
      (parsed.redBans?.length ?? 0);
    const seriesCount = parsed.seriesGames?.length ?? 0;
    const globalBanCount =
      (parsed.globalBans?.teamAUsed?.length ?? 0) +
      (parsed.globalBans?.teamBUsed?.length ?? 0) +
      (parsed.globalBans?.universalBans?.length ?? 0);
    if (actionsCount + seriesCount + globalBanCount <= 0) return null;
    return { rawKey: guestKey, parsed, actionsCount, seriesCount, globalBanCount };
  } catch {
    return null;
  }
}

export function readLocalUserDraft(username: string): LocalDraftSession | null {
  return loadLocalSession(`${DRAFT_STORAGE_PREFIX}:user:${username}`);
}

/** Returns whether any guest games still need to be migrated. */
export function commitGuestDraftMigration(
  username: string,
  merged: DraftSessionPayload | LocalDraftSession,
  rawKey: string,
): boolean {
  try {
    browserStorage.setItem(`${DRAFT_STORAGE_PREFIX}:user:${username}`, JSON.stringify(merged));
    const guestRaw = browserStorage.getItem(rawKey);
    const guestGames = guestRaw ? (JSON.parse(guestRaw) as Partial<DraftSessionPayload>).seriesGames : [];
    const savedIds = new Set(merged.seriesGames.map((game) => game.id.trim()).filter(Boolean));
    if (guestGames?.some((game) => !savedIds.has(game.id?.trim()))) return true;
    browserStorage.removeItem(rawKey);
  } catch {
    // Ignore storage quota or serialization errors
  }
  return false;
}

export function formatOAuthError(code: string | null): string | null {
  if (!code) return null;
  if (code === "google_cancelled") return "ยกเลิกการเข้าสู่ระบบด้วย Google";
  if (code === "discord_cancelled") return "ยกเลิกการเข้าสู่ระบบด้วย Discord";
  if (code === "discord_invalid_state") return "เซสชัน Discord หมดอายุ";
  if (code === "discord_failed" || code === "discord_unavailable") {
    return "เข้าด้วย Discord ไม่สำเร็จ";
  }
  if (code === "invalid_state") return "เซสชันหมดอายุ ลองใหม่";
  if (code === "email_unverified") return "อีเมล Google ยังไม่ยืนยัน";
  if (code === "registration_full") return "ปิดรับสมัครชั่วคราว";
  if (code === "rate_limited") return "ลองบ่อยเกินไป รอสักครู่";
  return "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";
}
