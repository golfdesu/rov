import type { ReactNode } from "react";

const TONE_STYLE = {
  error: "bg-red/10 text-red",
  warning: "bg-yellow-500/10 text-yellow-400",
} as const;

interface AlertProps {
  tone?: keyof typeof TONE_STYLE;
  className?: string;
  children: ReactNode;
}

export function Alert({ tone = "error", className = "", children }: AlertProps) {
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`px-3 py-2 text-xs ${TONE_STYLE[tone]} ${className}`}>
      {children}
    </div>
  );
}
