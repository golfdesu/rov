import { getStoredClientId } from "../utils/telemetry";

/** Error thrown for non-2xx responses, carrying the server's `detail` message when present. */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;
  readonly body: unknown;

  constructor(status: number, message: string, detail?: unknown, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.body = body;
  }
}

/** Name of the running bundle, so the server log shows which version a save came from. */
const clientBuild = /index-([\w-]+)\.js/.exec(import.meta.url)?.[1] ?? "dev";

let expectedAuthUser: string | null = null;
let sessionMismatchHandler: ((status: 401 | 409) => void) | null = null;

export function setExpectedAuthUser(username: string | null): void {
  expectedAuthUser = username;
}

export function getExpectedAuthUser(): string | null {
  return expectedAuthUser;
}

export function setSessionMismatchHandler(handler: ((status: 401 | 409) => void) | null): void {
  sessionMismatchHandler = handler;
}

function buildSyncHeaders(url: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (
    expectedAuthUser &&
    (url.startsWith("/draft/session") ||
      url === "/draft/ranked-pool" ||
      url.startsWith("/draft/practice-history") ||
      url === "/draft/game-plan" ||
      url === "/tier-lists" ||
      url === "/inbox" ||
      url.startsWith("/inbox/") ||
      url.startsWith("/admin/inbox/") ||
      url === "/announcements" ||
      url.startsWith("/admin/announcements") ||
      url === "/billing" ||
      url.startsWith("/billing/"))
  ) {
    headers["X-Expected-User"] = expectedAuthUser;
    headers["X-Client-Build"] = clientBuild;
  }
  return headers;
}

async function parseResponse<T>(res: Response, checkedSyncAuth: boolean): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON body, keep raw text for the error message
  }
  if (!res.ok) {
    const detail = (body as { detail?: unknown } | null)?.detail;
    if (checkedSyncAuth && (res.status === 401 || (res.status === 409 && detail === "Active account changed in another session"))) {
      sessionMismatchHandler?.(res.status);
    }
    const message = typeof detail === "string" ? detail : detail ? JSON.stringify(detail) : text || res.statusText;
    throw new ApiError(res.status, `Server returned ${res.status}: ${message}`, detail, body);
  }
  return body as T;
}

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const headers = buildSyncHeaders(url);
  return parseResponse<T>(await fetch(url, { headers, signal }), Boolean(headers["X-Expected-User"]));
}

export async function postJson<T>(url: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  const checkedSession = url === "/inbox/read" || url.startsWith("/admin/inbox/") || url === "/admin/announcements" ||
    url === "/billing/gift/claim" || url === "/draft/game-plan";
  const headers = url.startsWith("/billing/team") || checkedSession
    ? buildSyncHeaders(url, { "Content-Type": "application/json" })
    : { "Content-Type": "application/json" };
  if (url.startsWith("/predict") || url === "/practice/predict" || url === "/practice/start") {
    const cid = getStoredClientId();
    if (cid) headers["X-Client-Id"] = cid;
  }
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  return parseResponse<T>(res, Boolean(headers["X-Expected-User"]));
}

export async function putJson<T>(url: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  const headers = buildSyncHeaders(url, { "Content-Type": "application/json" });
  const res = await fetch(url, {
    method: "PUT",
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  return parseResponse<T>(res, Boolean(headers["X-Expected-User"]));
}

export async function deleteJson<T>(url: string, signal?: AbortSignal, extraHeaders?: Record<string, string>): Promise<T> {
  const headers = buildSyncHeaders(url, extraHeaders);
  const res = await fetch(url, {
    method: "DELETE",
    headers,
    signal,
  });
  return parseResponse<T>(res, Boolean(headers["X-Expected-User"]));
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

/** Network drops, rate limits and server errors may succeed later; a rejected request will not. */
export function isRetryableApiError(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 429 || error.status >= 500;
}
