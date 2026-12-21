import { lastRoomPath } from "./utils/lastLiveRoom";

export type Tab = "draft" | "practice" | "rank" | "tier" | "room" | "profile" | "plans" | "analytics" | "admin";
export type DraftToolModal = "pools";

export const TABS: { key: Tab; label: string }[] = [
  { key: "draft", label: "กระดานดราฟต์" },
  { key: "practice", label: "ซ้อมดราฟต์บอท" },
  { key: "rank", label: "ตัวช่วยลงแร้งก์" },
];

const ANALYTICS_TAB: { key: Tab; label: string } = { key: "analytics", label: "วิเคราะห์ซ้อมทีม" };
const TIER_LIST_TAB: { key: Tab; label: string } = { key: "tier", label: "Tier List" };
const LIVE_ROOM_TAB: { key: Tab; label: string } = { key: "room", label: "ห้องดราฟต์สด" };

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
