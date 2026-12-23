import { browserStorage } from "./storage";
import { captureAnalyticsEvent } from "./analytics";

export const TELEMETRY_CLIENT_ID_KEY = "minidraft_pricing_survey_client_id_v1";

export type TelemetryMetricKey =
  | "draft_completed_18"
  | "practice_completed_18"
  | "ai_adopt_top1"
  | "ai_adopt_top2_5"
  | "ai_adopt_top6_10"
  | "ai_adopt_offmeta"
  | "league_GLOBAL"
  | "league_RPL"
  | "league_GCS"
  | "league_AOG"
  | "league_INTL"
  | "mode_bo1"
  | "mode_bo3"
  | "mode_bo5"
  | "mode_bo7"
  | "feat_timer_start"
  | "feat_pick_lane"
  | "feat_replace_hero"
  | "feat_practice_hints_off"
  | "tab_practice"
  | "tab_rank"
  | "tab_room"
  | "tab_tier"
  | "rank_hide_hero"
  | "rank_game_started"
  | "tab_analytics"
  | "tab_plans"
  | "tab_profile"
  | "feat_scouting_pdf"
  | "feat_scouting_report"
  | "feat_opponent_prep"
  | "feat_hero_pools"
  | "feat_global_ban"
  | "feat_tier_custom"
  | "feat_meta_explorer"
  | "feat_replay_open"
  | "feat_history_export"
  | "feat_history_import"
  | "feat_practice_history"
  | "feat_practice_review"
  | "game_plan_vote_up"
  | "game_plan_vote_down"
  | "draft_save_limit_blocked"
  | "plans_cta_shown"
  | "plans_cta_clicked"
  | "rank_upgrade_toast_shown"
  | "rank_upgrade_cta_clicked"
  | "rank_engaged"
  | "rank_inspect_opened"
  | "rank_results_failed"
  | "feat_share_card"
  | "feat_share_scrim_card"
  | "ui_error_boundary"
  | "client_runtime_error"
  | "draft_started"
  | "practice_started"
  | "auth_skip_guest";

export function getStoredClientId(): string | null {
  try {
    const cid = browserStorage.getItem(TELEMETRY_CLIENT_ID_KEY);
    if (cid && /^[a-zA-Z0-9_-]{8,64}$/.test(cid)) return cid;
  } catch {
    // Ignore storage errors
  }
  return null;
}

const MAX_EVENT_KEYS = 20;
const MAX_EVENT_COUNT = 50;
const MAX_QUEUED_PER_KEY = 500;
const queuedCounts: Partial<Record<TelemetryMetricKey, number>> = {};
const activeFlushes = new Set<Promise<void>>();
let flushTimer: number | null = null;

function flushTelemetryQueue(): Promise<void> {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
  }
  flushTimer = null;
  const remaining: [TelemetryMetricKey, number][] = [];
  for (const [key, count] of Object.entries(queuedCounts) as [TelemetryMetricKey, number | undefined][]) {
    delete queuedCounts[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count > 0) {
      remaining.push([key, Math.min(MAX_QUEUED_PER_KEY, count)]);
    }
  }
  if (remaining.length === 0) return Promise.resolve();
  const clientId = getStoredClientId();
  const requests: Promise<Response>[] = [];
  let pending = remaining;
  while (pending.length > 0) {
    const nextPending: [TelemetryMetricKey, number][] = [];
    for (let i = 0; i < pending.length; i += MAX_EVENT_KEYS) {
      const slice = pending.slice(i, i + MAX_EVENT_KEYS);
      const batch: [TelemetryMetricKey, number][] = [];
      for (const [key, count] of slice) {
        const sendCount = Math.min(MAX_EVENT_COUNT, count);
        batch.push([key, sendCount]);
        if (count > sendCount) {
          nextPending.push([key, count - sendCount]);
        }
      }
      try {
        requests.push(fetch("/telemetry/event", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          keepalive: true,
          body: JSON.stringify({
            events: Object.fromEntries(batch),
            ...(clientId ? { client_id: clientId } : {}),
          }),
        }));
      } catch {
        // Best-effort telemetry: ignore synchronous fetch failures (e.g. strict CSP/extension).
      }
    }
    pending = nextPending;
  }
  // Keep the account-switch barrier for every batch, even when one request fails.
  const flush = Promise.allSettled(requests).then(() => undefined);
  activeFlushes.add(flush);
  void flush.finally(() => activeFlushes.delete(flush));
  return flush;
}

/**
 * Send queued events now, under the account that produced them. Call before a sign-in, sign-out or
 * account switch so the server does not credit them to the next session cookie. Waits at most 1.5 s.
 */
export function flushTelemetryNow(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  flushTelemetryQueue();
  if (activeFlushes.size === 0) return Promise.resolve();
  let timeoutId: number | undefined;
  return Promise.race([
    Promise.all(Array.from(activeFlushes)).then(() => undefined),
    new Promise<void>((resolve) => {
      timeoutId = window.setTimeout(resolve, 1500);
    }),
  ]).finally(() => {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  });
}

export function trackTelemetryEvent(metric: TelemetryMetricKey, delta = 1, mirrorToPosthog = true): void {
  if (typeof window === "undefined" || !Number.isSafeInteger(delta) || delta <= 0) return;
  const boundedDelta = Math.min(MAX_QUEUED_PER_KEY, delta);
  if (mirrorToPosthog) captureAnalyticsEvent(metric, { delta: boundedDelta });
  queuedCounts[metric] = Math.min(MAX_QUEUED_PER_KEY, (queuedCounts[metric] ?? 0) + boundedDelta);
  if (flushTimer === null) {
    flushTimer = window.setTimeout(() => void flushTelemetryQueue(), 2000);
  }
}

let reportedClientErrors = 0;
const MAX_REPORTED_CLIENT_ERRORS = 5;

// Events queued just before the tab closes or goes to the background would miss the 2 s timer. Phones often
// end a background tab without `pagehide`, so `visibilitychange` covers that case.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pagehide", () => void flushTelemetryQueue());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushTelemetryQueue();
  });
  const recordClientError = () => {
    if (reportedClientErrors >= MAX_REPORTED_CLIENT_ERRORS) return;
    reportedClientErrors += 1;
    trackTelemetryEvent("client_runtime_error", 1, false);
  };
  window.addEventListener("error", recordClientError);
  window.addEventListener("unhandledrejection", recordClientError);
}

export function aiAdoptionMetricForRank(rank: number | undefined): TelemetryMetricKey {
  if (rank === 1) return "ai_adopt_top1";
  if (rank !== undefined && rank >= 2 && rank <= 5) return "ai_adopt_top2_5";
  if (rank !== undefined && rank >= 6 && rank <= 10) return "ai_adopt_top6_10";
  return "ai_adopt_offmeta";
}
