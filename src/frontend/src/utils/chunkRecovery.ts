import { tryRecoverUpdate } from "./pwa";

const STALE_CHUNK_PATTERNS = [
  "failed to fetch dynamically imported module",
  "importing a module script failed",
  "error loading dynamically imported module",
  "loading chunk",
  "loading css chunk",
];

export function isStaleChunkError(error: unknown): boolean {
  if (!error) return false;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : typeof (error as { message?: unknown }).message === "string"
          ? String((error as { message: string }).message)
          : "";
  const lower = message.toLowerCase();
  return STALE_CHUNK_PATTERNS.some((pattern) => lower.includes(pattern));
}

export function tryRecoverFromStaleChunk(): boolean {
  return tryRecoverUpdate();
}

export function initChunkErrorRecovery(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("vite:preloadError", (event) => {
    if (tryRecoverFromStaleChunk()) {
      event.preventDefault();
    }
  });
}
