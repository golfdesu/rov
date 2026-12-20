import type { ButtonHTMLAttributes, Ref } from "react";

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & {
  "aria-label": string;
  size?: "sm" | "md";
  variant?: "ghost" | "subtle" | "danger";
  ref?: Ref<HTMLButtonElement>;
};

const SIZES = { sm: "size-8", md: "size-9" };
const VARIANTS = {
  ghost: "text-dim hover:bg-panel-2 hover:text-ink",
  subtle: "bg-panel-2 text-muted hover:bg-line-strong hover:text-ink",
  danger: "text-red hover:bg-red/15",
};

export function IconButton({ size = "sm", variant = "ghost", type = "button", className = "", ...rest }: IconButtonProps) {
  return (
    <button
      type={type === "submit" ? "submit" : type === "reset" ? "reset" : "button"}
      className={`clip-chamfer-sm inline-flex shrink-0 items-center justify-center transition-[background-color,color,transform] motion-safe:active:scale-[0.96] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-45 ${SIZES[size]} ${VARIANTS[variant]} ${className}`}
      {...rest}
    />
  );
}
