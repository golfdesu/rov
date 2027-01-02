import { lastRoomPath } from "./utils/lastLiveRoom";

export type Tab = "draft" | "practice" | "rank" | "tier" | "room" | "profile" | "plans" | "analytics" | "admin";
export type DraftToolModal = "pools";

export const TABS: { key: Tab; label: string }[] = [
  { key: "draft", label: "แข่งขัน" },
  { key: "practice", label: "บอท" },
  { key: "rank", label: "แร้งก์" },
];

const ANALYTICS_TAB: { key: Tab; label: string } = { key: "analytics", label: "วิเคราะห์" };
const TIER_LIST_TAB: { key: Tab; label: string } = { key: "tier", label: "Tier" };
const LIVE_ROOM_TAB: { key: Tab; label: string } = { key: "room", label: "ดวล" };

// Keep full-size dock buttons inside the gap between Global Ban columns; drawer shows the exact complement.
export const DOCK_TAB_CLASS: Partial<Record<Tab, string>> = {
  room: "hidden xl:inline-flex",
  tier: "hidden min-[1680px]:inline-flex",
};

export const DRAWER_TAB_CLASS: Partial<Record<Tab, string>> = {
  room: "xl:hidden",
  tier: "min-[1680px]:hidden",
};

// Declarative route table: first match wins.
const ROUTES: ReadonlyArray<{ tab: Tab; match: (path: string) => boolean }> = [
  { tab: "admin", match: (p) => p === "/admin" },
  { tab: "analytics", match: (p) => p === "/analytics" },
  { tab: "profile", match: (p) => p === "/profile" },
  { tab: "plans", match: (p) => p === "/plans" },
  { tab: "practice", match: (p) => p === "/practice" },
  { tab: "rank", match: (p) => p === "/rank" },
  { tab: "room", match: (p) => p === "/room" || p.startsWith("/room/") },
  {
    tab: "tier",
    match: (p) => p === "/tier" || p === "/meta" || p === "/pro-pools" || p.startsWith("/counter/"),
  },
];

// Same order as the mobile menu: board, ranked, practice, analytics, live room, then Tier List.
export function visibleTabs(billingEnabled: boolean): { key: Tab; label: string }[] {
  const [draft, practice, rank] = TABS;
  return billingEnabled
    ? [draft, rank, practice, ANALYTICS_TAB, LIVE_ROOM_TAB, TIER_LIST_TAB]
    : [draft, rank, practice, LIVE_ROOM_TAB, TIER_LIST_TAB];
}

export function tabPath(tab: Tab): string {
  // The Live tab returns to the room this browser tab is still in, so leaving a draft never drops the seat.
  if (tab === "room") return lastRoomPath() ?? "/room";
  return tab === "draft" ? "/" : `/${tab}`;
}

export function tabFromPathname(pathname: string): Tab {
  const path = pathname.replace(/\/+$/, "") || "/";
  return ROUTES.find((route) => route.match(path))?.tab ?? "draft";
}

export function initialTab(): Tab {
  return tabFromPathname(window.location.pathname);
}
