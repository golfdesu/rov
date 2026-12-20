import type { DraftStep } from "../types/draft";

export type Side = DraftStep["side"];
export const SIDES = [
  { value: "blue", label: "ฝั่งน้ำเงิน", color: "text-blue" },
  { value: "red", label: "ฝั่งแดง", color: "text-red" },
] as const;
