export type Tab = "draft" | "practice" | "rank" | "tier" | "profile" | "plans" | "analytics" | "admin";
export type DraftToolModal = "pools";

export const TABS: { key: Tab; label: string }[] = [
  { key: "draft", label: "กระดานดราฟต์" },
  { key: "practice", label: "ซ้อมดราฟต์บอท" },
  { key: "rank", label: "ตัวช่วยลงแร้งก์" },
];

const ANALYTICS_TAB: { key: Tab; label: string } = { key: "analytics", label: "วิเคราะห์ซ้อมทีม" };
const TIER_LIST_TAB: { key: Tab; label: string } = { key: "tier", label: "Tier List" };

export function visibleTabs(sandboxBilling: boolean): { key: Tab; label: string }[] {
  return sandboxBilling ? [...TABS, ANALYTICS_TAB, TIER_LIST_TAB] : [...TABS, TIER_LIST_TAB];
}

export function tabPath(tab: Tab): string {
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
  if (path === "/tier" || path.startsWith("/counter/")) return "tier";
  return "draft";
}
