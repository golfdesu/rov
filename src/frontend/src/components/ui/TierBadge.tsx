import { TIER_STYLE } from "../../utils/draft";

interface TierBadgeProps {
  tier: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}

const SIZES = {
  xs: "block clip-chamfer-sm px-1.5 font-mono text-[9px]",
  sm: "inline-flex min-w-8 items-center justify-center px-1.5 py-0.5 font-display text-xs",
  md: "inline-flex min-w-10 items-center justify-center px-2 py-1 font-display text-sm",
};

export function TierBadge({ tier, size = "sm", className = "" }: TierBadgeProps) {
  const tone = Object.hasOwn(TIER_STYLE, tier) ? TIER_STYLE[tier] : TIER_STYLE.B;
  return (
    <span className={`border font-bold ${SIZES[size]} ${tone} ${className}`}>
      {tier}
    </span>
  );
}
