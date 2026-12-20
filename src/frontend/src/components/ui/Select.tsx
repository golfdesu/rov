import { forwardRef, type SelectHTMLAttributes } from "react";

export type FieldSize = "sm" | "md" | "lg";

const SIZES: Record<FieldSize, string> = {
  sm: "min-h-8 px-2 text-base sm:text-xs",
  md: "min-h-9 px-2.5 text-base sm:text-xs",
  lg: "min-h-10 px-3 text-base sm:text-sm",
};

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  size?: FieldSize;
  invalid?: boolean;
}

/** Shared native select: >=16px on phones (prevents iOS auto-zoom), chamfered chrome, inset gold focus ring. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { size = "md", invalid = false, className = "", ...rest },
  ref,
) {
  return (
    <select
      ref={ref}
      aria-invalid={invalid || undefined}
      className={`clip-chamfer-sm min-w-0 border bg-panel-2 font-display font-semibold text-ink transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-50 ${
        invalid ? "border-red/60" : "border-line/70 hover:border-line-strong"
      } ${SIZES[size]} ${className}`}
      {...rest}
    />
  );
});
