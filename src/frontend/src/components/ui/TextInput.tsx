import { forwardRef, type InputHTMLAttributes } from "react";
import type { FieldSize } from "./Select";

const SIZES: Record<FieldSize, string> = {
  sm: "min-h-8 px-2.5 text-base sm:text-xs",
  md: "min-h-9 px-2.5 text-base sm:text-xs",
  lg: "min-h-10 px-3 text-base sm:text-sm",
};

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: FieldSize;
  invalid?: boolean;
}

/** Shared text input: >=16px on phones (prevents iOS auto-zoom), chamfered chrome, inset gold focus ring. */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { size = "md", invalid = false, className = "", ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={`clip-chamfer-sm min-w-0 border bg-bg font-sans text-ink placeholder:text-dim transition-colors focus-visible:border-gold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-50 ${
        invalid ? "border-red/60" : "border-line-strong"
      } ${SIZES[size]} ${className}`}
      {...rest}
    />
  );
});
