export type AnnouncementTone = "update" | "promo" | "warn" | "critical";
export type AnnouncementAudience = "all" | "guest" | "free" | "paid";

export interface SiteAnnouncement {
  id: number;
  tone: AnnouncementTone;
  audience: AnnouncementAudience;
  title: string;
  body: string;
  cta_label?: string | null;
  cta_url?: string | null;
  is_active: boolean;
  starts_at?: number | null;
  ends_at?: number | null;
  created_at: string;
  updated_at: string;
}

export interface AnnouncementsResponse {
  announcements: SiteAnnouncement[];
}

export interface AnnouncementWritePayload {
  tone: AnnouncementTone;
  audience: AnnouncementAudience;
  title: string;
  body: string;
  cta_label?: string | null;
  cta_url?: string | null;
  is_active: boolean;
  starts_at?: number | null;
  ends_at?: number | null;
}

export const ANNOUNCEMENT_TONE_LABEL: Record<AnnouncementTone, string> = {
  update: "อัปเดต",
  promo: "โปรโมชัน",
  warn: "แจ้งเตือน",
  critical: "สำคัญมาก",
};

export const ANNOUNCEMENT_AUDIENCE_LABEL: Record<AnnouncementAudience, string> = {
  all: "ทุกคน",
  guest: "ผู้เล่นแบบ Guest",
  free: "สมาชิก Free",
  paid: "สมาชิก Pro+",
};

export type ClassifiedCtaUrl =
  | { kind: "external"; url: string }
  | { kind: "internal"; url: string; spa: boolean };

const HOST_LABEL_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001F\u007F\\]/;

function isValidHttpsHost(host: string): boolean {
  if (!host || host.length > 253 || !host.includes(".")) return false;
  return host.split(".").every((label) => HOST_LABEL_RE.test(label));
}

function isSpaInternalPath(url: string): boolean {
  const pathname = url.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
  return (
    pathname === "/" ||
    pathname === "/admin" ||
    pathname === "/analytics" ||
    pathname === "/profile" ||
    pathname === "/plans" ||
    pathname === "/practice" ||
    pathname === "/rank" ||
    pathname === "/room" ||
    pathname.startsWith("/room/") ||
    pathname === "/tier" ||
    pathname === "/meta" ||
    pathname.startsWith("/counter/")
  );
}

/** Shared validator matching backend `is_valid_cta_url`: relative `/...` path or strict `https://` URL. */
export function classifyAnnouncementCtaUrl(rawUrl: string | null | undefined): ClassifiedCtaUrl | null {
  const url = rawUrl?.trim() ?? "";
  if (!url || url.length > 300 || CONTROL_OR_SPACE_RE.test(url)) return null;
  if (url.startsWith("/")) {
    if (url.startsWith("//")) return null;
    return { kind: "internal", url, spa: isSpaInternalPath(url) };
  }
  if (!url.startsWith("https://")) return null;
  const authority = url.slice("https://".length).split(/[/?#]/, 1)[0] ?? "";
  if (!authority || authority.includes("@")) return null;
  let host = authority;
  const colonIdx = authority.indexOf(":");
  if (colonIdx !== -1) {
    host = authority.slice(0, colonIdx);
    const portStr = authority.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portStr)) return null;
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }
  if (!isValidHttpsHost(host)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return { kind: "external", url };
  } catch {
    return null;
  }
}
