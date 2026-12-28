import { currentBangkokWeekKey, nextBangkokMondayTs } from "./bangkokTime";
import { browserStorage } from "./storage";
import { getPlanLimits } from "./planCatalog";
import type { DraftStep } from "../types/draft";
import {
  sanitizePracticeDifficulty,
  sanitizePracticePersona,
  sanitizePracticeStyle,
  type PracticeBotDifficulty,
  type PracticeBotPersona,
  type PracticeBotStyle,
} from "./practicePersona";

export type PracticeSide = DraftStep["side"];
export type PracticeGameCount = 1 | 3 | 5 | 7;

export const PRACTICE_GAME_COUNTS: readonly PracticeGameCount[] = [1, 3, 5, 7];
export const PRACTICE_QUOTA_CONSUME_STEP = 10;
const GUEST_WEEKLY_STORAGE_KEY = "rov_practice_weekly_guest:v1";
const USER_WEEKLY_STORAGE_PREFIX = "rov_practice_weekly_user:v1:";
export { currentBangkokWeekKey, nextBangkokMondayTs };

export function getResetCountdownParts(
  resetAtSec: number,
  nowMs = Date.now(),
): { days: number; hours: number; minutes: number } {
  const remainingSec = Math.max(0, resetAtSec - Math.floor(nowMs / 1000));
  const days = Math.floor(remainingSec / 86400);
  const hours = Math.floor((remainingSec % 86400) / 3600);
  const minutes = Math.floor((remainingSec % 3600) / 60);
  return { days, hours, minutes };
}

export function loadGuestWeeklyPracticeCount(nowMs = Date.now()): number {
  if (typeof window === "undefined") return 0;
  const week = currentBangkokWeekKey(nowMs);
  try {
    const raw = browserStorage.getItem(GUEST_WEEKLY_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { week?: unknown; count?: unknown };
    if (parsed.week !== week) return 0;
    return typeof parsed.count === "number" && Number.isFinite(parsed.count) && parsed.count >= 0
      ? Math.floor(parsed.count)
      : 0;
  } catch {
    return 0;
  }
}

/** This browser's copy of the guest count; the server's `/practice/start` answer is the real one. */
export function saveGuestWeeklyPracticeCount(count: number, nowMs = Date.now()): void {
  if (typeof window === "undefined") return;
  const week = currentBangkokWeekKey(nowMs);
  try {
    browserStorage.setItem(GUEST_WEEKLY_STORAGE_KEY, JSON.stringify({ week, count: Math.max(0, Math.floor(count)) }));
  } catch {
    // Ignore storage write failures in private mode.
  }
}

export function loadUserWeeklyPracticeCache(userId: number, nowMs = Date.now()): number {
  if (typeof window === "undefined") return 0;
  const week = currentBangkokWeekKey(nowMs);
  try {
    const raw = browserStorage.getItem(`${USER_WEEKLY_STORAGE_PREFIX}${userId}`);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { week?: unknown; count?: unknown };
    if (parsed.week !== week) return 0;
    return typeof parsed.count === "number" && Number.isFinite(parsed.count) && parsed.count >= 0
      ? Math.floor(parsed.count)
      : 0;
  } catch {
    return 0;
  }
}

export function saveUserWeeklyPracticeCache(userId: number, count: number, nowMs = Date.now()): void {
  if (typeof window === "undefined") return;
  const week = currentBangkokWeekKey(nowMs);
  try {
    browserStorage.setItem(
      `${USER_WEEKLY_STORAGE_PREFIX}${userId}`,
      JSON.stringify({ week, count: Math.max(0, Math.floor(count)) }),
    );
  } catch {
    // Ignore storage write failures in private mode.
  }
}

export interface PracticeQuotaState {
  limit: number | null;
  used: number;
  remaining: number | null;
  exhausted: boolean;
  blockedNewGame: boolean;
  showBanner: boolean;
}

export function computePracticeQuota({
  billingEnabled,
  isPaid,
  isAuthenticated,
  serverLimit,
  used,
  displayedUsed,
  hasAnyAction,
}: {
  billingEnabled: boolean;
  isPaid: boolean;
  isAuthenticated: boolean;
  serverLimit: number | null | undefined;
  used: number;
  displayedUsed: number;
  hasAnyAction: boolean;
}): PracticeQuotaState {
  if (!billingEnabled || isPaid) {
    return { limit: null, used: 0, remaining: null, exhausted: false, blockedNewGame: false, showBanner: false };
  }
  const limit = isAuthenticated ? (serverLimit ?? getPlanLimits().free_weekly_practice) : getPlanLimits().guest_weekly_practice;
  const remaining = Math.max(0, limit - displayedUsed);
  const exhausted = used >= limit;
  const blockedNewGame = exhausted && !hasAnyAction;
  const showBanner = blockedNewGame || displayedUsed >= limit;
  return { limit, used, remaining, exhausted, blockedNewGame, showBanner };
}

export interface PracticeRoundMeta {
  sessionId: string;
  startingSide: PracticeSide;
  gameCount: PracticeGameCount;
  showHints: boolean;
  persona?: PracticeBotPersona;
  style?: PracticeBotStyle;
  difficulty?: PracticeBotDifficulty;
  previousEstimates: Record<number, number | null>;
  recordedSignatures: string[];
  consumedSignatures: string[];
}

export function practiceDraftStorageKey(scope: string): string {
  return `rov_practice_draft:v1:${scope}`;
}

function practiceMetaStorageKey(scope: string): string {
  return `rov_practice_meta:v1:${scope}`;
}

export function createPracticeSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeSide(value: unknown): PracticeSide {
  return value === "red" ? "red" : "blue";
}

function sanitizeGameCount(value: unknown): PracticeGameCount {
  return value === 3 || value === 5 || value === 7 ? value : 1;
}

function sanitizePreviousEstimates(raw: unknown): Record<number, number | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<number, number | null> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const gameNum = Number(k);
    if (!Number.isInteger(gameNum) || gameNum < 1 || gameNum > 7) continue;
    if (typeof v === "number" && Number.isFinite(v)) {
      out[gameNum] = v;
    } else if (v === null) {
      out[gameNum] = null;
    }
  }
  return out;
}

export function defaultPracticeMeta(): PracticeRoundMeta {
  return {
    sessionId: createPracticeSessionId(),
    startingSide: "blue",
    gameCount: 1,
    showHints: true,
    persona: "global",
    style: "balanced",
    difficulty: "standard",
    previousEstimates: {},
    recordedSignatures: [],
    consumedSignatures: [],
  };
}

function sanitizeRecordedSignatures(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.length > 0).slice(-20);
}

export function loadPracticeMeta(scope: string): PracticeRoundMeta {
  if (typeof window === "undefined") return defaultPracticeMeta();
  try {
    const raw = browserStorage.getItem(practiceMetaStorageKey(scope));
    if (!raw) {
      const fresh = defaultPracticeMeta();
      savePracticeMeta(scope, fresh);
      return fresh;
    }
    const parsed = JSON.parse(raw) as Omit<Partial<PracticeRoundMeta>, "persona" | "style" | "difficulty"> & {
      persona?: unknown;
      style?: unknown;
      difficulty?: unknown;
    };
    const hasSessionId = typeof parsed.sessionId === "string" && parsed.sessionId.length > 0;
    const isLegacyComfortBan = parsed.persona === "comfort_ban";
    const isLegacyCombo = parsed.persona === "combo";
    const isLegacyCounter = parsed.persona === "counter" || parsed.persona === "aggressive";
    const resolved: PracticeRoundMeta = {
      sessionId: hasSessionId ? parsed.sessionId! : createPracticeSessionId(),
      startingSide: sanitizeSide(parsed.startingSide),
      gameCount: sanitizeGameCount(parsed.gameCount),
      showHints: parsed.showHints === undefined ? true : Boolean(parsed.showHints),
      persona: sanitizePracticePersona(parsed.persona),
      style: isLegacyCombo ? "combo" : isLegacyCounter ? "counter" : sanitizePracticeStyle(parsed.style),
      difficulty: isLegacyComfortBan ? "conqueror" : sanitizePracticeDifficulty(parsed.difficulty),
      previousEstimates: sanitizePreviousEstimates(parsed.previousEstimates),
      recordedSignatures: sanitizeRecordedSignatures(parsed.recordedSignatures),
      consumedSignatures: sanitizeRecordedSignatures(parsed.consumedSignatures),
    };
    if (!hasSessionId || isLegacyComfortBan || isLegacyCombo || isLegacyCounter) savePracticeMeta(scope, resolved);
    return resolved;
  } catch {
    const fresh = defaultPracticeMeta();
    savePracticeMeta(scope, fresh);
    return fresh;
  }
}

export function savePracticeMeta(scope: string, meta: PracticeRoundMeta): void {
  if (typeof window === "undefined") return;
  try {
    browserStorage.setItem(practiceMetaStorageKey(scope), JSON.stringify(meta));
  } catch {
    // Ignore storage quota or private browsing write errors.
  }
}

export function clearPracticeActiveRound(
  scope: string,
  startingSide: PracticeSide,
  gameCount: PracticeGameCount,
  showHints: boolean,
  persona: PracticeBotPersona = "global",
  difficulty: PracticeBotDifficulty = "standard",
  style: PracticeBotStyle = "balanced",
): PracticeRoundMeta {
  if (typeof window !== "undefined") {
    try {
      browserStorage.removeItem(practiceDraftStorageKey(scope));
    } catch {
      // Ignore storage access errors.
    }
  }
  const fresh: PracticeRoundMeta = {
    sessionId: createPracticeSessionId(),
    startingSide,
    gameCount,
    showHints,
    persona,
    style,
    difficulty,
    previousEstimates: {},
    recordedSignatures: [],
    consumedSignatures: [],
  };
  savePracticeMeta(scope, fresh);
  return fresh;
}
