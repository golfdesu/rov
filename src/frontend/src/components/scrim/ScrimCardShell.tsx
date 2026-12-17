import { ChevronDown, ChevronUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useLanguage } from "../../i18n/language";

export function CollapsibleCard({
  id,
  as = "div",
  className = "",
  title,
  icon,
  badge,
  headerRight,
  defaultCollapsed = false,
  children,
}: {
  id?: string;
  as?: "div" | "section";
  className?: string;
  title: string;
  icon?: ReactNode;
  badge?: ReactNode;
  headerRight?: ReactNode;
  defaultCollapsed?: boolean;
  children: ReactNode;
}) {
  const { t } = useLanguage();
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const Tag = as;

  return (
    <Tag id={id} className={`bg-panel p-4 surface-raised ${collapsed ? "self-start" : ""} ${className}`.trim()}>
      <div className={`flex flex-wrap items-center justify-between gap-2 ${collapsed ? "" : "mb-3"}`}>
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <h2 className="font-display text-sm font-bold tracking-wider text-ink">{title}</h2>
          {badge}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {headerRight}
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={t(collapsed ? "กางกล่องวิเคราะห์" : "พับกล่องวิเคราะห์")}
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex min-h-8 items-center gap-1 border border-transparent bg-line px-2.5 font-mono text-[11px] font-semibold text-muted transition-colors hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
          >
            {collapsed ? (
              <>
                <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t("กางดู")}</span>
              </>
            ) : (
              <>
                <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t("พับเก็บ")}</span>
              </>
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
      className="mt-2.5 flex min-h-8 w-full items-center justify-center gap-1.5 border border-transparent bg-line px-2.5 py-1 font-mono text-[11px] font-semibold text-muted transition-colors hover:bg-line-strong hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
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
