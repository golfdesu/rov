import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { Hero } from "../../types/draft";
import { HeroPortrait } from "../HeroPortrait";

type HeroTileVariant = "overlay" | "stacked" | "compact";
type HeroTileTone = "blue" | "red" | "gold" | "neutral";

interface HeroTileProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  hero: string;
  heroData?: Hero;
  label?: string;
  variant?: HeroTileVariant;
  hoverTone?: HeroTileTone;
  selected?: boolean;
  portraitAlt?: string;
  portraitClassName?: string;
  labelClassName?: string;
  /** Extra content beside the name in an overlay tile. */
  labelEnd?: ReactNode;
  /** Override the default border, fill and text colors for picker-specific states. */
  stateClassName?: string;
  children?: ReactNode;
}

const BASE =
  "group relative min-w-0 clip-chamfer-sm border focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold transition-[transform,scale,border-color,background-color,opacity] duration-150 motion-safe:active:scale-[0.96] disabled:cursor-not-allowed disabled:active:scale-100";

const LAYOUTS: Record<HeroTileVariant, string> = {
  overlay: "aspect-square overflow-hidden text-left",
  stacked: "flex flex-col items-center",
  compact: "flex flex-col items-center gap-1 p-1.5 text-center",
};

const PORTRAIT_LAYOUTS: Record<HeroTileVariant, string> = {
  overlay: "absolute inset-0",
  stacked: "aspect-square w-full clip-chamfer-sm",
  compact: "relative size-9 border border-line",
};

const LABELS: Record<HeroTileVariant, string> = {
  overlay: "truncate font-brand text-[11px] font-bold leading-tight tracking-wide",
  stacked: "mt-1 w-full truncate text-center text-[11px]",
  compact: "w-full truncate text-[10px] font-semibold",
};

const HOVER_TONES: Record<HeroTileTone, string> = {
  blue: "hover:border-blue/70",
  red: "hover:border-red/70",
  gold: "hover:border-gold/70",
  neutral: "hover:border-line-strong",
};

/** Shared picker tile. An empty label hides the name; compact badges sit on the portrait. */
export function HeroTile({
  hero,
  heroData,
  label = hero,
  variant = "overlay",
  hoverTone = "gold",
  selected,
  disabled,
  portraitAlt,
  portraitClassName = "",
  labelClassName = LABELS[variant],
  labelEnd,
  stateClassName = selected
    ? "border-gold bg-gold/15 text-gold"
    : variant === "compact"
      ? "border-line bg-bg text-muted enabled:hover:text-ink"
      : "border-line bg-bg text-ink",
  type = "button",
  className = "",
  children,
  ...rest
}: HeroTileProps) {
  return (
    <button
      type={type === "submit" ? "submit" : type === "reset" ? "reset" : "button"}
      disabled={disabled}
      aria-pressed={selected}
      className={`${BASE} ${LAYOUTS[variant]} ${disabled ? "" : HOVER_TONES[hoverTone]} ${stateClassName} ${className}`}
      {...rest}
    >
      <span className={`block overflow-hidden ${PORTRAIT_LAYOUTS[variant]}`}>
        <HeroPortrait
          name={hero}
          hero={heroData}
          alt={portraitAlt}
          className={`motion-safe:transition-transform motion-safe:duration-150 ease-out ${disabled ? "" : "motion-safe:group-hover:scale-[1.06]"} ${portraitClassName}`}
        />
        {variant === "compact" && children}
      </span>
      {variant === "overlay" ? (
        <>
          <span className="absolute inset-0 bg-gradient-to-t from-bg/95 via-bg/45 to-transparent" />
          {(label || labelEnd) && (
            <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 px-1.5 pb-1">
              {label && <span className={labelClassName}>{label}</span>}
              {labelEnd}
            </span>
          )}
        </>
      ) : (
        label && <span className={labelClassName} title={label}>{label}</span>
      )}
      {variant !== "compact" && children}
    </button>
  );
}
