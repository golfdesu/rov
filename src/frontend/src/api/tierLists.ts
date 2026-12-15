import type { CustomTierListCollection } from "../utils/customTierList";
import { getJson, putJson } from "./client";

export interface TierListsPayload {
  lists: CustomTierListCollection["lists"];
  activeId: string;
  updatedAt: number;
  baseUpdatedAt?: number;
}

export function getTierLists(signal?: AbortSignal) {
  return getJson<TierListsPayload>("/tier-lists", signal);
}

export function saveTierLists(payload: TierListsPayload) {
  return putJson<TierListsPayload>("/tier-lists", payload);
}
