import { setExpectedAuthUser } from "../api/client";
import { normalizeSessionPayload } from "./draftSession";
import type { AuthUser } from "../types/auth";
import type { DraftSessionPayload } from "../types/draft";
import { restorePreviewAccountStorage } from "./auth";
import { browserStorage } from "./storage";

const GUEST_ENTERED_STORAGE_KEY = "minidraft_guest_entered_v1";
export const AUTH_SYNC_STORAGE_KEY = "minidraft_auth_user_sync_v1";
export const ANNOUNCEMENT_VERSION = "2026-11-25";
const ANNOUNCEMENT_STORAGE_KEY = "minidraft_announcement_v2";
const PRICING_SURVEY_CLIENT_ID_KEY = "minidraft_pricing_survey_client_id_v1";
export const DRAFT_STORAGE_PREFIX = "rov_draft_session_v1";
const ACCOUNT_STORAGE_PREFIXES = [DRAFT_STORAGE_PREFIX, ANNOUNCEMENT_STORAGE_KEY];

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
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function createSurveyClientId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback below
  }
  return `cid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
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

export function broadcastAuthChange(username: string | null): void {
  try {
    browserStorage.setItem(
      AUTH_SYNC_STORAGE_KEY,
      JSON.stringify({ username, at: Date.now() }),
    );
  } catch {
    // Ignore storage errors
  }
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

export function readLocalUserDraft(username: string): DraftSessionPayload | null {
  try {
    const raw = browserStorage.getItem(`${DRAFT_STORAGE_PREFIX}:user:${username}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DraftSessionPayload>;
    if (!parsed || typeof parsed !== "object") return null;
    return normalizeSessionPayload(parsed);
  } catch {
    return null;
  }
}

/** Returns whether any guest games still need to be migrated. */
export function commitGuestDraftMigration(username: string, merged: DraftSessionPayload, rawKey: string): boolean {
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
  if (code === "discord_invalid_state") return "เซสชันล็อกอิน Discord หมดอายุ ลองใหม่อีกครั้ง";
  if (code === "discord_failed" || code === "discord_unavailable") {
    return "เข้าสู่ระบบด้วย Discord ไม่สำเร็จ ลองใหม่อีกครั้ง";
  }
  if (code === "invalid_state") return "เซสชันล็อกอินหมดอายุ ลองใหม่อีกครั้ง";
  if (code === "email_unverified") return "อีเมล Google ของคุณยังไม่ได้ยืนยัน";
  if (code === "registration_full") return "ระบบปิดรับสมัครชั่วคราว กรุณาลองใหม่ภายหลัง";
  if (code === "rate_limited") return "ลองเข้าสู่ระบบถี่เกินไป รอสักครู่แล้วลองใหม่";
  return "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่";
}
