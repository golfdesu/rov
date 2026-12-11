import { browserStorage } from "./storage";
import type { DraftStep } from "../types/draft";

export type PracticeSide = DraftStep["side"];
export type PracticeGameCount = 1 | 3 | 5 | 7;

export const PRACTICE_GAME_COUNTS: readonly PracticeGameCount[] = [1, 3, 5, 7];

export interface PracticeRoundMeta {
  sessionId: string;
  startingSide: PracticeSide;
  gameCount: PracticeGameCount;
  showHints: boolean;
  previousEstimates: Record<number, number | null>;
  recordedSignatures: string[];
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
    previousEstimates: {},
    recordedSignatures: [],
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
    const parsed = JSON.parse(raw) as Partial<PracticeRoundMeta>;
    const hasSessionId = typeof parsed.sessionId === "string" && parsed.sessionId.length > 0;
    const resolved: PracticeRoundMeta = {
      sessionId: hasSessionId ? parsed.sessionId! : createPracticeSessionId(),
      startingSide: sanitizeSide(parsed.startingSide),
      gameCount: sanitizeGameCount(parsed.gameCount),
      showHints: parsed.showHints === undefined ? true : Boolean(parsed.showHints),
      previousEstimates: sanitizePreviousEstimates(parsed.previousEstimates),
      recordedSignatures: sanitizeRecordedSignatures(parsed.recordedSignatures),
    };
    if (!hasSessionId) savePracticeMeta(scope, resolved);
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
    previousEstimates: {},
    recordedSignatures: [],
  };
  savePracticeMeta(scope, fresh);
  return fresh;
}
