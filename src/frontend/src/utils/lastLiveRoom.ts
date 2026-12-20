/**
 * The live room this browser tab last joined, so the Live tab brings a coach back into the draft
 * after a visit to another page instead of dropping them in the lobby. Session storage keeps it per tab.
 */
const LAST_ROOM_KEY = "minidraft_last_live_room_v1";
const ROOM_PATH_PATTERN = /^\/room\/[A-Z0-9]{8}(#t=[A-Za-z0-9_%-]+)?$/;

export function rememberLastRoom(path: string): void {
  if (!ROOM_PATH_PATTERN.test(path)) return;
  try {
    window.sessionStorage.setItem(LAST_ROOM_KEY, path);
  } catch {
    // Without storage the Live tab falls back to the lobby.
  }
}

export function lastRoomPath(): string | null {
  try {
    const path = window.sessionStorage.getItem(LAST_ROOM_KEY);
    return path && ROOM_PATH_PATTERN.test(path) ? path : null;
  } catch {
    return null;
  }
}

/** Forget the remembered room; with a code, only when it is that room. */
export function forgetLastRoom(code?: string): void {
  try {
    const path = window.sessionStorage.getItem(LAST_ROOM_KEY);
    if (!path) return;
    if (code && !path.startsWith(`/room/${code.trim().toUpperCase()}`)) return;
    window.sessionStorage.removeItem(LAST_ROOM_KEY);
  } catch {
    // Nothing stored to forget.
  }
}
