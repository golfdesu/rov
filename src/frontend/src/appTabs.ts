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
  practice: "hidden xl:inline-flex",
  room: "hidden xl:inline-flex",
  analytics: "hidden min-[1680px]:inline-flex",
};

export const DRAWER_TAB_CLASS: Partial<Record<Tab, string>> = {
  practice: "xl:hidden",
  room: "xl:hidden",
  analytics: "min-[1680px]:hidden",
};

// Same order as the mobile menu: board, ranked, Tier List, practice, live room, then team analytics.
export function visibleTabs(billingEnabled: boolean): { key: Tab; label: string }[] {
  const [draft, practice, rank] = TABS;
  const tabs = [draft, rank, TIER_LIST_TAB, practice, LIVE_ROOM_TAB];
  return billingEnabled ? [...tabs, ANALYTICS_TAB] : tabs;
}

export function tabPath(tab: Tab): string {
  // The Live tab returns to the room this browser tab is still in, so leaving a draft never drops the seat.
  if (tab === "room") return lastRoomPath() ?? "/room";
  return tab === "draft" ? "/" : `/${tab}`;
}

export function initialTab(): Tab {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/admin") return "admin";
  if (path === "/analytics") return "analytics";
  if (path === "/profile") return "profile";
  if (path === "/plans") return "plans";
  if (path === "/practice") return "practice";
  if (path === "/rank") return "rank";
  if (path === "/room" || path.startsWith("/room/")) return "room";
  if (path === "/tier" || path === "/meta" || path.startsWith("/counter/")) return "tier";
  return "draft";
}
