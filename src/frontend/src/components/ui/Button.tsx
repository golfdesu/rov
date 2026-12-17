import type { LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm" | "toolbar";

const BASE =
  "inline-flex min-w-0 items-center justify-center font-display transition-[background-color,border-color,color,filter] focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-50";

const VARIANTS: Record<ButtonVariant, string> = {
  // The one action a screen wants most: solid gold, dark text. Use at most one per screen.
  // Every variant keeps a 1px border so switching variants never changes the button size.
  primary: "border border-transparent bg-gold text-bg hover:brightness-110",
  // A second, still important action next to a primary one.
  secondary: "border border-gold/50 text-gold hover:bg-gold/10",
  // Everyday actions: quiet frame, gold on hover.
  ghost: "border border-line-strong text-ink hover:border-gold/50 hover:text-gold",
  // Destructive or leaving actions: red text, no fill.
  danger: "border border-transparent text-red hover:brightness-125",
};

const SIZES: Record<ButtonSize, { button: string; icon: string }> = {
  md: { button: "min-h-11 gap-2 px-3 py-2 text-[13px]", icon: "size-4" },
  sm: { button: "min-h-8 gap-2 px-2.5 py-1 text-xs", icon: "size-3.5" },
  // Dense toolbars such as the Draft Board header: 32px tall on phones, 28px from `sm`.
  toolbar: { button: "h-8 shrink-0 gap-1 px-1.5 text-xs whitespace-nowrap sm:h-7 sm:gap-1.5 sm:px-2", icon: "size-3.5" },
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  fullWidth?: boolean;
  /** Bold label in every variant, so a button that switches to or from `primary` keeps its width. */
  bold?: boolean;
  children: ReactNode;
}

/** Shared button. Pass the label as children, usually a `StableButtonLabel`. See DESIGN.md "Actions and Menus". */
export function Button({
  variant = "ghost",
  size = "md",
  icon: Icon,
  fullWidth = false,
  bold = false,
  type = "button",
  className = "",
  children,
  ...rest
}: ButtonProps) {
  const sizing = SIZES[size];
  const weight = bold || variant === "primary" ? "font-bold" : "font-semibold";
  return (
    <button
      type={type === "submit" ? "submit" : type === "reset" ? "reset" : "button"}
      className={`${BASE} ${sizing.button} ${weight} ${VARIANTS[variant]} ${fullWidth ? "w-full" : ""} ${className}`}
      {...rest}
    >
      {Icon && <Icon className={`${sizing.icon} shrink-0`} aria-hidden="true" />}
      {children}
    </button>
  );
}
