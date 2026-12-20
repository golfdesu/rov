import type { HTMLAttributes, ReactNode } from "react";

export type EmptyStateVariant = "plain" | "dashed" | "card";

const VARIANTS: Record<EmptyStateVariant, string> = {
  plain: "px-4 py-8 text-center text-xs text-muted",
  dashed: "clip-chamfer-sm flex flex-col items-center justify-center gap-2 border border-dashed border-line bg-bg/40 p-6 text-center text-xs text-muted",
  card: "clip-chamfer surface-card border border-dashed border-line bg-panel/40 p-8 text-center text-sm text-muted",
};

export interface EmptyStateProps extends HTMLAttributes<HTMLOutputElement> {
  variant?: EmptyStateVariant;
  children: ReactNode;
}

/** Shared empty-result message using semantic `<output>` (live polite status announcement). */
export function EmptyState({ variant = "plain", className = "", children, ...rest }: EmptyStateProps) {
  return (
    <output className={`block min-w-0 ${VARIANTS[variant]} ${className}`} {...rest}>
      {children}
    </output>
  );
}
