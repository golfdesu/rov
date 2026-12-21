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
