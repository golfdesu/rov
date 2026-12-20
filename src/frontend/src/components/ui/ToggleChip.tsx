import type { ButtonHTMLAttributes } from "react";

export type ToggleChipSize = "sm" | "md" | "lg";
export type ToggleChipTone = "panel" | "line";

interface ToggleChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active: boolean;
  size?: ToggleChipSize;
  inactiveTone?: ToggleChipTone;
  transparentWhenActive?: boolean;
}

const SIZES: Record<ToggleChipSize, string> = {
  sm: "min-h-7 px-2 text-[11px]",
  md: "min-h-8 px-2.5 text-xs",
  lg: "min-h-11 px-2 text-xs font-bold",
};

const INACTIVE_TONES: Record<ToggleChipTone, string> = {
  panel: "bg-panel-2 text-muted hover:bg-line-strong hover:text-ink",
  line: "bg-line/70 text-muted hover:text-ink",
};

export function ToggleChip({
  active,
  size = "md",
  inactiveTone = "panel",
  transparentWhenActive = false,
  type = "button",
  className = "",
  children,
  ...rest
}: ToggleChipProps) {
  const tone = active ? (transparentWhenActive ? "bg-transparent text-gold" : "bg-gold/15 text-gold") : INACTIVE_TONES[inactiveTone];

  return (
    <button
      {...rest}
      type={type === "submit" ? "submit" : type === "reset" ? "reset" : "button"}
      aria-pressed={active}
      className={`inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap clip-chamfer-sm border border-transparent font-display transition-[transform,scale,color,background-color] duration-150 motion-safe:active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:opacity-45 disabled:cursor-not-allowed ${size === "lg" ? "" : "font-semibold"} ${SIZES[size]} ${tone} ${className}`}
    >
      {children}
    </button>
  );
}
