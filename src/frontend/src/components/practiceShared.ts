import type { DraftStep } from "../types/draft";

export type Side = DraftStep["side"];
export const SIDES = [
  { value: "blue", label: "ฝั่งน้ำเงิน", color: "text-blue" },
  { value: "red", label: "ฝั่งแดง", color: "text-red" },
] as const;

export const BUTTON_CLASS =
  "inline-flex min-h-7 items-center justify-center gap-1.5 border px-2 font-display text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-gold sm:px-2.5";
