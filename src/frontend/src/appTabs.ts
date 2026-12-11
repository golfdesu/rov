export type Tab = "draft" | "practice" | "rank" | "profile" | "plans" | "analytics" | "admin";
export type DraftToolModal = "pools";

export const TABS: { key: Tab; label: string }[] = [
  { key: "draft", label: "กระดานดราฟต์" },
  { key: "practice", label: "ซ้อมดราฟต์บอท" },
  { key: "rank", label: "ตัวช่วยลงแร้งก์" },
];

const ANALYTICS_TAB: { key: Tab; label: string } = { key: "analytics", label: "วิเคราะห์ซ้อมทีม" };

export function visibleTabs(sandboxBilling: boolean): { key: Tab; label: string }[] {
  return sandboxBilling ? [...TABS, ANALYTICS_TAB] : TABS;
}

export function initialTab(): Tab {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/admin") return "admin";
  if (path === "/analytics") return "analytics";
  if (path === "/profile") return "profile";
  if (path === "/plans") return "plans";
  if (path === "/practice") return "practice";
  if (path === "/rank") return "rank";
  return "draft";
}
