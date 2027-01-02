/** Generate a client/entity ID via Web Crypto UUID with a safe fallback for non-secure contexts. */
export function createRandomId(prefix?: string): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      const uuid = globalThis.crypto.randomUUID();
      return prefix ? `${prefix}-${uuid.slice(0, 12)}` : uuid;
    }
  } catch {
    // Fallback below when crypto.randomUUID is unavailable.
  }
  const fallback = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return prefix ? `${prefix}-${fallback}` : fallback;
}
