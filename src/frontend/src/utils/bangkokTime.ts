/** Bangkok (UTC+7, no daylight saving) calendar helpers; the server counts days and quota weeks in this zone. */

export const BANGKOK_TIME_ZONE = "Asia/Bangkok";
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** Bangkok calendar date (YYYY-MM-DD) `daysAgo` days before the day of `nowMs`. */
export function bangkokDate(daysAgo = 0, nowMs = Date.now()): string {
  return new Date(nowMs + BANGKOK_OFFSET_MS - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

/** Monday (YYYY-MM-DD) of the Bangkok week containing `nowMs`. */
export function currentBangkokWeekKey(nowMs = Date.now()): string {
  const th = new Date(nowMs + BANGKOK_OFFSET_MS);
  const daysSinceMonday = (th.getUTCDay() + 6) % 7;
  th.setUTCDate(th.getUTCDate() - daysSinceMonday);
  return th.toISOString().slice(0, 10);
}

/** Unix seconds of the next Bangkok Monday midnight after `nowMs`. */
export function nextBangkokMondayTs(nowMs = Date.now()): number {
  const th = new Date(nowMs + BANGKOK_OFFSET_MS);
  const daysSinceMonday = (th.getUTCDay() + 6) % 7;
  th.setUTCDate(th.getUTCDate() - daysSinceMonday + 7);
  th.setUTCHours(0, 0, 0, 0);
  return Math.floor((th.getTime() - BANGKOK_OFFSET_MS) / 1000);
}

/** Max Unix-seconds timestamp accepted by backend schedule bounds (year 3000 UTC). */
export const MAX_SCHEDULE_EPOCH_S = 32_503_680_000;

const BANGKOK_DATETIME_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** Format a Unix-seconds epoch into a `YYYY-MM-DDTHH:mm` string in Bangkok (UTC+7) time. */
export function epochToBangkokInput(epoch?: number | null): string {
  if (typeof epoch !== "number" || !Number.isFinite(epoch) || epoch <= 0) return "";
  return new Date(epoch * 1000 + BANGKOK_OFFSET_MS).toISOString().slice(0, 16);
}

/**
 * Parse a `YYYY-MM-DDTHH:mm` (or `YYYY-MM-DDTHH:mm:ss`) string in Bangkok (UTC+7) into Unix seconds.
 * Returns `{ ok: true, epoch: null }` for empty input, or `{ ok: false }` for malformed / out-of-range dates.
 * When `preservedEpoch` is supplied and formats to the exact same minute string, its original seconds are kept.
 */
export function bangkokInputToEpoch(
  value: string,
  preservedEpoch?: number | null,
): { ok: true; epoch: number | null } | { ok: false } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, epoch: null };
  if (
    typeof preservedEpoch === "number" &&
    Number.isFinite(preservedEpoch) &&
    preservedEpoch > 0 &&
    epochToBangkokInput(preservedEpoch) === trimmed
  ) {
    return { ok: true, epoch: preservedEpoch };
  }
  const match = BANGKOK_DATETIME_LOCAL_RE.exec(trimmed);
  if (!match) return { ok: false };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return { ok: false };
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - BANGKOK_OFFSET_MS;
  const check = new Date(utcMs + BANGKOK_OFFSET_MS);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return { ok: false };
  }
  const epoch = Math.floor(utcMs / 1000);
  if (!Number.isSafeInteger(epoch) || epoch <= 0 || epoch > MAX_SCHEDULE_EPOCH_S) {
    return { ok: false };
  }
  return { ok: true, epoch };
}
