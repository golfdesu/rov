import { bangkokDate } from "./bangkokTime";
import { browserStorage } from "./storage";
import { getStoredClientId } from "./telemetry";

/** Pages counted in the owner dashboard's unique per-page usage (mirrors `page` in server/rov-server/src/schemas/admin.rs). */
export type TrackedPage = "draft" | "practice" | "rank" | "tier" | "meta" | "counter" | "room" | "analytics" | "plans" | "profile";

const TRACKED_PAGES: ReadonlySet<string> = new Set<TrackedPage>([
  "draft",
  "practice",
  "rank",
  "tier",
  "meta",
  "counter",
  "room",
  "analytics",
  "plans",
  "profile",
]);
const SENT_KEY = "minidraft_page_pings_v1";

let interacted = false;
let pending: { page: TrackedPage; scope: string } | null = null;

function loadSent(today: string): Set<string> {
  try {
    const raw = JSON.parse(browserStorage.getItem(SENT_KEY) ?? "null") as { date?: string; keys?: string[] } | null;
    if (raw?.date === today && Array.isArray(raw.keys)) return new Set(raw.keys);
  } catch {
    // ignore malformed or unavailable storage
  }
  return new Set();
}

function send(page: TrackedPage, scope: string): void {
  if (document.visibilityState !== "visible") return;
  const clientId = getStoredClientId();
  if (!clientId) return;
  const today = bangkokDate();
  const sent = loadSent(today);
  const key = `${scope}:${page}`;
  if (sent.has(key)) return;
  sent.add(key);
  try {
    browserStorage.setItem(SENT_KEY, JSON.stringify({ date: today, keys: [...sent] }));
  } catch {
    // ignore storage errors
  }
  void fetch("/telemetry/page", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({ client_id: clientId, page }),
  }).catch(() => {
    // fire-and-forget telemetry never blocks UI
  });
}

function onFirstInteraction(): void {
  interacted = true;
  window.removeEventListener("pointerdown", onFirstInteraction);
  window.removeEventListener("keydown", onFirstInteraction);
  // Defer so the daily visit ping (which creates the client id) runs first on the same event.
  window.setTimeout(() => {
    if (pending) send(pending.page, pending.scope);
    pending = null;
  }, 0);
}

/**
 * Record that this browser used `page` today (at most once per day, account scope and page).
 * Gated on a real interaction, like the daily visit ping, so background reloads are not counted.
 */
export function notePageView(page: string, scope: string): void {
  if (typeof window === "undefined" || !TRACKED_PAGES.has(page)) return;
  const tracked = page as TrackedPage;
  if (interacted) {
    send(tracked, scope);
    return;
  }
  if (!pending) {
    window.addEventListener("pointerdown", onFirstInteraction, { passive: true });
    window.addEventListener("keydown", onFirstInteraction, { passive: true });
  }
  pending = { page: tracked, scope };
}
