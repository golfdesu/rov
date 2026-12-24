import { useSyncExternalStore } from "react";
import type { components } from "../api/generated";

export type PlanCatalog = components["schemas"]["PlanCatalog"];
export type PlanLimits = components["schemas"]["PlanLimits"];
export type PlanPackage = components["schemas"]["BillingPackage"];

/** Fallback until `/auth/me` responds; matches `server/rov-db/src/lib.rs` and `rov-server` constants. */
export const DEFAULT_PLAN_CATALOG: PlanCatalog = {
  packages: [
    { tier: "pro", days: 7, amount: 1900, currency: "thb", payment_method: "promptpay" },
    { tier: "pro", days: 30, amount: 5900, currency: "thb", payment_method: "promptpay" },
    { tier: "pro", days: 90, amount: 13900, currency: "thb", payment_method: "promptpay" },
    { tier: "duo", days: 30, amount: 10900, currency: "thb", payment_method: "promptpay" },
    { tier: "duo", days: 90, amount: 25900, currency: "thb", payment_method: "promptpay" },
    { tier: "business", days: 30, amount: 23900, currency: "thb", payment_method: "promptpay" },
    { tier: "business", days: 90, amount: 56900, currency: "thb", payment_method: "promptpay" },
    { tier: "pro", days: 30, amount: 249, currency: "usd", payment_method: "card" },
    { tier: "pro", days: 90, amount: 499, currency: "usd", payment_method: "card" },
    { tier: "duo", days: 30, amount: 399, currency: "usd", payment_method: "card" },
    { tier: "duo", days: 90, amount: 899, currency: "usd", payment_method: "card" },
    { tier: "business", days: 30, amount: 799, currency: "usd", payment_method: "card" },
    { tier: "business", days: 90, amount: 1899, currency: "usd", payment_method: "card" },
  ],
  limits: {
    free_weekly_predict: 360,
    guest_daily_predict: 36,
    free_weekly_practice: 35,
    guest_weekly_practice: 3,
    free_weekly_game_plan: 20,
    guest_history: 3,
    free_history: 7,
    paid_history: 500,
    free_hero_pools: 2,
    paid_hero_pools: 50,
    team_history: 500,
    team_hero_pools: 50,
    group_seats: { duo: 2, business: 5 },
    free_rooms: 5,
    paid_rooms: 5,
    free_room_hours: 24,
    paid_room_hours: 24,
    free_room_best_of: 7,
    room_best_of: 7,
    free_ranked_pool_per_lane: 5,
    ranked_pool_per_lane: 10,
    free_rank_hide: 2,
    trash_retention_days: 30,
  },
};

let currentCatalog: PlanCatalog = DEFAULT_PLAN_CATALOG;
const listeners = new Set<() => void>();

export function setPlanCatalog(catalog?: PlanCatalog | null): void {
  if (!catalog) return;
  currentCatalog = catalog;
  for (const listener of listeners) listener();
}

export function resetPlanCatalog(): void {
  currentCatalog = DEFAULT_PLAN_CATALOG;
  for (const listener of listeners) listener();
}

export function getPlanCatalog(): PlanCatalog {
  return currentCatalog;
}

export function getPlanLimits(): PlanLimits {
  return currentCatalog.limits;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePlanCatalog(): PlanCatalog {
  return useSyncExternalStore(subscribe, getPlanCatalog, () => DEFAULT_PLAN_CATALOG);
}

/** The shortest THB Pro package: the "from" price in upgrade copy. */
export function proStarterPackage(catalog: PlanCatalog = currentCatalog): PlanPackage {
  const pro = catalog.packages.filter((pkg) => pkg.tier === "pro" && (pkg.currency ?? "thb") === "thb");
  const fallback = DEFAULT_PLAN_CATALOG.packages[0];
  return pro.reduce((best, pkg) => (pkg.days < best.days ? pkg : best), pro[0] ?? fallback);
}

export function proStarterBaht(catalog: PlanCatalog = currentCatalog): number {
  return Math.round(proStarterPackage(catalog).amount / 100);
}
