import { Search, X } from "@keyline-icons/react/sharp";
import { forwardRef, useImperativeHandle, useRef, type InputHTMLAttributes, type ReactNode } from "react";
import { useLanguage } from "../../i18n/language";

export interface SearchFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "size" | "type" | "className"> {
  value: string;
  onChange: (value: string) => void;
  onClear?: () => void;
  size?: "sm" | "md";
  ariaLabel?: string;
  clearLabel?: string;
  className?: string;
  inputClassName?: string;
  rightSlot?: ReactNode;
}

const SIZES = { sm: "min-h-8", md: "min-h-9" };
const FONT_SIZE = /^text-(?:xs|sm|base|lg|\d*xl|\[(?:length:|\d)[^\]]+\])(?:\/\S+)?!?$/;

export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField({
  value,
  onChange,
  onClear,
  size = "md",
  placeholder,
  ariaLabel,
  clearLabel,
  className = "",
  inputClassName = "",
  rightSlot,
  onKeyDown,
  disabled,
  readOnly,
  ...rest
}, ref) {
  const { t } = useLanguage();
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inputRef.current!, []);
  const clear = onClear ?? (() => onChange(""));
  const inputClasses = inputClassName.split(/\s+/);
  const baseTextSize = inputClasses.some((name) => FONT_SIZE.test(name)) ? "" : "text-base";
  const desktopTextSize = inputClasses.some((name) => name.startsWith("sm:") && FONT_SIZE.test(name.slice(3))) ? "" : "sm:text-xs";

  return (
    <div className={`clip-chamfer-sm flex min-w-0 items-center gap-2 border border-line/70 bg-panel px-2.5 text-xs focus-within:border-gold ${SIZES[size]} ${className}`}>
      <Search className="pointer-events-none size-3.5 shrink-0 text-dim" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        inputMode="search"
        aria-label={ariaLabel ?? placeholder}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value.length > 0 && !disabled && !readOnly) {
            e.preventDefault();
            e.stopPropagation();
            clear();
          }
          onKeyDown?.(e);
        }}
        className={`w-full min-w-0 flex-1 self-stretch bg-transparent text-ink placeholder:text-dim focus:outline-none ${baseTextSize} ${desktopTextSize} ${inputClassName}`}
        {...rest}
      />
      {value.length > 0 && (
        <button
          type="button"
          aria-label={clearLabel ?? t("ล้างคำค้นหา")}
          disabled={disabled || readOnly}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            clear();
            inputRef.current?.focus();
          }}
          className="clip-chamfer-sm -mr-1 grid size-6 shrink-0 place-items-center text-dim hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      )}
      {rightSlot}
    </div>
  );
});
