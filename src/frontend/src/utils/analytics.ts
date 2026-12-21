import type { PostHog } from "posthog-js";

const POSTHOG_KEY = (import.meta.env.VITE_POSTHOG_KEY ?? "").trim();
const POSTHOG_HOST = (import.meta.env.VITE_POSTHOG_HOST ?? "").trim() || "https://us.i.posthog.com";

let posthogInstance: PostHog | null = null;
let loadScheduled = false;
let errorListenersAttached = false;
let reportedRuntimeErrors = 0;
const MAX_RUNTIME_ERRORS = 5;

function sanitizeErrorMessage(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw ?? "unknown");
  return text.replace(/https?:\/\/\S+/g, "[url]").replace(/\s+/g, " ").trim().slice(0, 200) || "unknown";
}

function attachRuntimeErrorListeners(): void {
  if (errorListenersAttached || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  errorListenersAttached = true;
  const report = (kind: "error" | "unhandledrejection", raw: unknown) => {
    if (reportedRuntimeErrors >= MAX_RUNTIME_ERRORS) return;
    reportedRuntimeErrors += 1;
    captureAnalyticsEvent("client_runtime_error", {
      kind,
      message: sanitizeErrorMessage(raw),
    });
  };
  window.addEventListener("error", (event) => report("error", event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => report("unhandledrejection", event.reason));
}
let initialized = false;
let lastIdentifiedId: string | null = null;
let pendingReset = false;
// Signed out on this page load: an identity posthog kept in storage from an earlier sign-in must be dropped.
let pendingGuestCheck = false;
let pendingIdentify: {
  distinctId: string;
  properties?: Record<string, string | number | boolean | null | undefined>;
} | null = null;
const pendingEvents: Array<{
  eventName: string;
  properties?: Record<string, string | number | boolean | null | undefined>;
}> = [];

export function isAnalyticsEnabled(): boolean {
  return typeof window !== "undefined" && POSTHOG_KEY.length > 0;
}

/** Whether posthog still holds an identified user from storage (a sign-in on an earlier page load). */
function holdsStoredIdentity(ph: PostHog): boolean {
  return ph.get_property("$user_state") === "identified";
}

function flushQueuedAnalytics(ph: PostHog): void {
  const dropStored = pendingGuestCheck && !pendingIdentify && holdsStoredIdentity(ph);
  pendingGuestCheck = false;
  if (pendingReset || dropStored) {
    pendingReset = false;
    ph.reset();
  }
  if (pendingIdentify) {
    const next = pendingIdentify;
    pendingIdentify = null;
    if (holdsStoredIdentity(ph) && ph.get_distinct_id() !== next.distinctId) ph.reset();
    ph.identify(next.distinctId, next.properties);
  }
  while (pendingEvents.length > 0) {
    const item = pendingEvents.shift();
    if (item) ph.capture(item.eventName, item.properties);
  }
}

export function initAnalytics(): void {
  if (!isAnalyticsEnabled() || loadScheduled) return;
  loadScheduled = true;
  attachRuntimeErrorListeners();

  const start = () => {
    void import("posthog-js")
      .then((mod) => {
        const ph = mod.default;
        ph.init(POSTHOG_KEY, {
          api_host: POSTHOG_HOST,
          person_profiles: "identified_only",
          capture_pageview: true,
          capture_pageleave: true,
          // Live Draft Room invite credentials are stored in URL fragments.
          disable_capture_url_hashes: true,
          autocapture: false,
          disable_external_dependency_loading: true,
          disable_surveys: true,
          disable_session_recording: true,
          capture_performance: false,
          capture_dead_clicks: false,
        });
        posthogInstance = ph;
        initialized = true;
        flushQueuedAnalytics(ph);
      })
      .catch(() => {
        loadScheduled = false;
      });
  };

  const ric = (window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  if (typeof ric === "function") {
    ric(start, { timeout: 1500 });
  } else {
    window.setTimeout(start, 1000);
  }
}

export function identifyAnalyticsUser(
  distinctId: string,
  properties?: Record<string, string | number | boolean | null | undefined>,
): void {
  if (!isAnalyticsEnabled() || !distinctId) return;
  if (lastIdentifiedId === distinctId && !properties) return;
  if (lastIdentifiedId !== null && lastIdentifiedId !== distinctId) {
    resetAnalyticsUser();
  }
  lastIdentifiedId = distinctId;
  pendingReset = false;
  pendingGuestCheck = false;
  if (initialized && posthogInstance) {
    if (holdsStoredIdentity(posthogInstance) && posthogInstance.get_distinct_id() !== distinctId) {
      posthogInstance.reset();
    }
    posthogInstance.identify(distinctId, properties);
    return;
  }
  pendingIdentify = { distinctId, properties };
}

export function resetAnalyticsUser(): void {
  if (!isAnalyticsEnabled()) return;
  if (lastIdentifiedId === null) {
    // Nobody was identified on this page load, but posthog may still hold an earlier user from storage.
    if (initialized && posthogInstance) {
      if (holdsStoredIdentity(posthogInstance)) posthogInstance.reset();
    } else if (!pendingIdentify) {
      pendingGuestCheck = true;
    }
    return;
  }
  lastIdentifiedId = null;
  pendingIdentify = null;
  if (initialized && posthogInstance) {
    posthogInstance.reset();
    return;
  }
  pendingReset = true;
}

export function captureAnalyticsEvent(
  eventName: string,
  properties?: Record<string, string | number | boolean | null | undefined>,
): void {
  if (!isAnalyticsEnabled() || !eventName) return;
  if (initialized && posthogInstance) {
    posthogInstance.capture(eventName, properties);
    return;
  }
  if (pendingEvents.length < 50) {
    pendingEvents.push({ eventName, properties });
  }
}

