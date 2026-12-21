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

const queuedCounts: Partial<Record<TelemetryMetricKey, number>> = {};
let flushTimer: number | null = null;

function flushTelemetryQueue(): Promise<void> {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
  }
  flushTimer = null;
  const entries = Object.entries(queuedCounts).filter(([, count]) => typeof count === "number" && count > 0);
  if (entries.length === 0) return Promise.resolve();
  const payloadEvents: Record<string, number> = {};
  for (const [key, count] of entries) {
    payloadEvents[key] = Math.min(50, count);
    delete queuedCounts[key as TelemetryMetricKey];
  }
  const clientId = getStoredClientId();
  return fetch("/telemetry/event", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({
      events: payloadEvents,
      ...(clientId ? { client_id: clientId } : {}),
    }),
  }).then(
    () => undefined,
    () => undefined, // Fire-and-forget telemetry never blocks UI
  );
}

/**
 * Send queued events now, under the account that produced them. Call before a sign-in, sign-out or
 * account switch so the server does not credit them to the next session cookie. Waits at most 1.5 s.
 */
export function flushTelemetryNow(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  return Promise.race([
    flushTelemetryQueue(),
    new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
  ]);
}

export function trackTelemetryEvent(metric: TelemetryMetricKey, delta = 1): void {
  if (typeof window === "undefined" || delta <= 0) return;
  captureAnalyticsEvent(metric, { delta });
  queuedCounts[metric] = Math.min(50, (queuedCounts[metric] ?? 0) + delta);
  if (flushTimer === null) {
    flushTimer = window.setTimeout(() => void flushTelemetryQueue(), 2000);
  }
}

// Events queued just before the tab closes or goes to the background would miss the 2 s timer. Phones often
// end a background tab without `pagehide`, so `visibilitychange` covers that case.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushTelemetryQueue());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushTelemetryQueue();
  });
}

export function aiAdoptionMetricForRank(rank: number | undefined): TelemetryMetricKey {
  if (rank === 1) return "ai_adopt_top1";
  if (rank !== undefined && rank >= 2 && rank <= 5) return "ai_adopt_top2_5";
  if (rank !== undefined && rank >= 6 && rank <= 10) return "ai_adopt_top6_10";
  return "ai_adopt_offmeta";
}
