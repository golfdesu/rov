import { X } from "@keyline-icons/react/sharp";
import type { ReactNode } from "react";
import { useLanguage } from "../../i18n/language";
import { IconButton } from "./IconButton";

interface ModalHeaderProps {
  id: string;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
  className?: string;
}

export function ModalHeader({
  id,
  title,
  subtitle,
  icon,
  actions,
  onClose,
  closeLabel,
  closeDisabled = false,
  className = "",
}: ModalHeaderProps) {
  const { t } = useLanguage();
  return (
    <header className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 ${className}`}>
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        <div className="min-w-0">
          <h2 id={id} className="truncate font-brand text-sm font-bold tracking-wide text-ink sm:text-base">
            {title}
          </h2>
          {subtitle != null && <div className="text-xs text-muted">{subtitle}</div>}
        </div>
      </div>
      {(actions != null || onClose) && (
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {onClose && (
            <IconButton aria-label={closeLabel ?? t("ปิด")} onClick={onClose} disabled={closeDisabled}>
              <X className="size-4" aria-hidden="true" />
            </IconButton>
          )}
        </div>
      )}
    </header>
  );
}
