import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ComponentType, ReactNode } from "react";

type IconComponent = ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm" | "toolbar";

const BASE =
  "inline-flex min-w-0 items-center justify-center clip-chamfer-sm font-display transition-[background-color,border-color,color,filter,transform] active:scale-[0.98] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:active:scale-100";

const VARIANTS: Record<ButtonVariant, string> = {
  // The one action a screen wants most: solid gold, dark text. Use at most one per screen.
  // Every variant keeps a 1px border so switching variants never changes the button size.
  primary: "relative overflow-hidden border border-transparent bg-gold text-bg hover:brightness-110 btn-primary-shimmer",
  // A second, still important action next to a primary one: gold text on a gold tint, no frame.
  secondary: "border border-transparent bg-gold/15 text-gold hover:bg-gold/25",
  // Everyday actions: a quiet fill, no frame; ink text on neutral dark surface.
  ghost: "border border-transparent bg-panel-2 text-ink hover:bg-line-strong",
  // Destructive or leaving actions: red text, no fill.
  danger: "border border-transparent bg-red/12 text-red hover:bg-red/20",
};

const SIZES: Record<ButtonSize, { button: string; icon: string }> = {
  md: { button: "min-h-11 gap-2 px-3.5 py-2 text-[13px]", icon: "size-4" },
  sm: { button: "min-h-8 gap-2 px-2.5 py-1 text-xs", icon: "size-3.5" },
  // Dense toolbars such as the Draft Board header: 32px tall on phones, 28px from `sm`.
  toolbar: { button: "h-8 shrink-0 gap-1 px-1.5 text-xs whitespace-nowrap sm:h-7 sm:gap-1.5 sm:px-2.5", icon: "size-3.5" },
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconComponent;
  fullWidth?: boolean;
  /** Bold label in every variant, so a button that switches to or from `primary` keeps its width. */
  bold?: boolean;
  /** A finished action (such as a saved result): disabled but still readable, not faded out. */
  settled?: boolean;
  children: ReactNode;
}

/** Shared button. Pass the label as children, usually a `StableButtonLabel`. See DESIGN.md "Actions and Menus". */
interface ButtonStyle {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  bold?: boolean;
  settled?: boolean;
}

/** The class list of a shared button, for elements that must stay links (`<a href>`). Prefer `Button` or `ButtonLink`. */
export function buttonClassName({ variant = "ghost", size = "md", fullWidth = false, bold = false, settled = false }: ButtonStyle = {}): string {
  const weight = bold || variant === "primary" ? "font-bold" : "font-semibold";
  return `${BASE} ${settled ? "disabled:opacity-75" : "disabled:opacity-50"} ${SIZES[size].button} ${weight} ${VARIANTS[variant]} ${fullWidth ? "w-full" : ""}`;
}

export function Button({
  variant = "ghost",
  size = "md",
  icon: Icon,
  fullWidth = false,
  bold = false,
  settled = false,
  type = "button",
  className = "",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type === "submit" ? "submit" : type === "reset" ? "reset" : "button"}
      className={`${buttonClassName({ variant, size, fullWidth, bold, settled })} ${className}`}
      {...rest}
    >
      {Icon && <Icon className={`${SIZES[size].icon} shrink-0`} aria-hidden="true" />}
      {children}
    </button>
  );
}

interface ButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement>, Omit<ButtonStyle, "settled"> {
  href: string;
  icon?: IconComponent;
  children: ReactNode;
}

/** A link that looks like a shared button: for navigation, such as "See plans". */
export function ButtonLink({
  variant = "ghost",
  size = "md",
  icon: Icon,
  fullWidth = false,
  bold = false,
  className = "",
  children,
  ...rest
}: ButtonLinkProps) {
  return (
    <a className={`${buttonClassName({ variant, size, fullWidth, bold })} ${className}`} {...rest}>
      {Icon && <Icon className={`${SIZES[size].icon} shrink-0`} aria-hidden="true" />}
      {children}
    </a>
  );
}
