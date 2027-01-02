import type { IconProps } from "@keyline-icons/react/sharp";
import type { ButtonHTMLAttributes, ComponentType, ReactNode } from "react";

const ROW =
  "group flex w-full min-w-0 items-center text-left font-display font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-50";

const SIZES = {
  // Menus and drawers: 44px rows.
  md: { row: "min-h-11 gap-3 px-3 py-2 text-[13px]", icon: "size-[18px]" },
  // Dense menus inside a dialog, such as the match history Manage menu: 36px rows.
  compact: { row: "min-h-9 gap-2.5 px-2.5 py-1.5 text-xs", icon: "size-4" },
} as const;

interface MenuRowProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: ComponentType<IconProps>;
  /** Optional secondary line under the primary label (e.g., team swap options). */
  description?: ReactNode;
  /** The page this row leads to is open: gold bar, gold text, `aria-current="page"`. */
  active?: boolean;
  tone?: "default" | "danger";
  size?: keyof typeof SIZES;
  /** Overrides the icon colour, for an icon that carries meaning (such as green for install). */
  iconClassName?: string;
  /** Shown at the right end, such as an unread count. */
  trailing?: ReactNode;
  children: ReactNode;
}

/** A borderless menu row: optional icon, label, optional description and trailing badge. See DESIGN.md "Actions and Menus". */
export function MenuRow({
  icon: Icon,
  description,
  active = false,
  tone = "default",
  size = "md",
  iconClassName,
  trailing,
  type = "button",
  className = "",
  children,
  ...rest
}: MenuRowProps) {
  const look = active
    ? "relative bg-panel-2 text-gold before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:bg-gold"
    : tone === "danger"
      ? "text-red hover:bg-red-deep/40"
      : "text-ink hover:bg-panel-2";
  const iconColor =
    iconClassName ??
    (active ? "text-gold" : tone === "danger" ? "" : "text-muted transition-colors group-hover:text-gold");
  return (
    <button
      type={type === "submit" ? "submit" : type === "reset" ? "reset" : "button"}
      aria-current={active ? "page" : undefined}
      className={`${ROW} ${SIZES[size].row} ${look} focus-visible:-outline-offset-2 ${className}`}
      {...rest}
    >
      {Icon && <Icon className={`${SIZES[size].icon} shrink-0 ${iconColor}`} aria-hidden="true" />}
      <span className={`flex min-w-0 flex-1 ${description ? "flex-col items-start gap-0.5" : "items-center"}`}>
        {children}
        {description && <span className="max-w-full text-[11px] font-normal leading-snug break-words text-muted">{description}</span>}
      </span>
      {trailing}
    </button>
  );
}
