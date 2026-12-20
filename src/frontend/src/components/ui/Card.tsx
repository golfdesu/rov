import type { HTMLAttributes, ReactNode } from "react";

export type CardPadding = "none" | "sm" | "md" | "lg";

const PADDING: Record<CardPadding, string> = {
  none: "",
  sm: "p-3",
  md: "px-4 py-3.5 sm:px-5 sm:py-4",
  lg: "p-5 sm:p-6",
};

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: "div" | "section" | "article";
  padding?: CardPadding;
  children: ReactNode;
}

/** Shared chamfered card surface shell. */
export function Card({ as: Tag = "div", padding = "md", className = "", children, ...rest }: CardProps) {
  return (
    <Tag
      className={`min-w-0 clip-chamfer surface-card border border-line/60 bg-panel ${PADDING[padding]} ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
}
