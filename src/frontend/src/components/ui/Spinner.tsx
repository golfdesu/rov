import { LoaderCircle as Loader2 } from "@keyline-icons/react/sharp";

export type SpinnerSize = "xs" | "sm" | "md";

const SIZES: Record<SpinnerSize, string> = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4",
};

interface SpinnerProps {
  size?: SpinnerSize;
  className?: string;
}

/** Shared decorative loading spinner (always aria-hidden; pair with visible or sr-only status text). */
export function Spinner({ size = "md", className = "" }: SpinnerProps) {
  return <Loader2 className={`shrink-0 animate-spin ${SIZES[size]} ${className}`} aria-hidden="true" />;
}
