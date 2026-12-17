import { ChevronDown, ChevronUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useLanguage } from "../../i18n/language";

export function CollapsibleCard({
  id,
  as = "div",
  className = "",
  title,
  badge,
  headerRight,
  defaultCollapsed = false,
  children,
}: {
  id?: string;
  as?: "div" | "section";
  className?: string;
  title: string;
  badge?: ReactNode;
  headerRight?: ReactNode;
  defaultCollapsed?: boolean;
  children: ReactNode;
}) {
  const { t } = useLanguage();
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const Tag = as;

  return (
    <Tag id={id} className={`bg-panel px-4 py-3.5 sm:px-5 sm:py-4 ${collapsed ? "self-start" : ""} ${className}`.trim()}>
      <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 ${collapsed ? "" : "mb-3"}`}>
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="font-display text-[15px] font-bold text-ink">{title}</h2>
          {badge}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {headerRight}
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={t(collapsed ? "กางกล่องวิเคราะห์" : "พับกล่องวิเคราะห์")}
            title={t(collapsed ? "กางดู" : "พับเก็บ")}
            onClick={() => setCollapsed((v) => !v)}
            className="grid size-8 place-items-center text-dim transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
          >
            {collapsed ? (
              <ChevronDown className="size-4" aria-hidden="true" />
            ) : (
              <ChevronUp className="size-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      {!collapsed && children}
    </Tag>
  );
}

export function CardExpandButton({
  expanded,
  totalCount,
  previewLimit,
  onToggle,
}: {
  expanded: boolean;
  totalCount: number;
  previewLimit: number;
  onToggle: () => void;
}) {
  const { t } = useLanguage();
  if (totalCount <= previewLimit) return null;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="mt-1.5 inline-flex min-h-8 items-center gap-1 text-xs font-semibold text-muted transition-colors hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
    >
      {expanded ? (
        <>
          <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t("ย่อกลับ")}</span>
        </>
      ) : (
        <>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t("ดูทั้งหมด ({0})", totalCount)}</span>
        </>
      )}
    </button>
  );
}
