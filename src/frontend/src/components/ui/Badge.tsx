import type { HTMLAttributes, ReactNode } from "react";

export type BadgeTone = "neutral" | "gold" | "blue" | "red" | "good";
export type BadgeSize = "xs" | "sm";

const TONES: Record<BadgeTone, string> = {
  neutral: "border-transparent bg-panel-2 text-muted",
  gold: "border-gold/35 bg-gold/12 text-gold",
  blue: "border-blue/35 bg-blue/12 text-blue",
  red: "border-red/35 bg-red/12 text-red",
  good: "border-good/35 bg-good/12 text-good",
};

const SIZES: Record<BadgeSize, string> = {
  xs: "px-1.5 py-0.5 text-[10px] leading-none",
  sm: "px-2 py-0.5 text-[11px] leading-tight",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  size?: BadgeSize;
  children: ReactNode;
}

/** Shared status pill/badge: chamfered, tokenized tone, consistent 10px–11px scale. */
export function Badge({ tone = "neutral", size = "xs", className = "", children, ...rest }: BadgeProps) {
  return (
    <span
      className={`clip-chamfer-sm inline-flex shrink-0 items-center gap-1 border font-mono font-bold whitespace-nowrap ${TONES[tone]} ${SIZES[size]} ${className}`}
      {...rest}
    >
      {children}
    </span>
  );
}
