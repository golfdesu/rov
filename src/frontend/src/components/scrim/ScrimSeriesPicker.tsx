import { ChevronDown } from "@keyline-icons/react/sharp";
import { useEffect, useId, useRef, type RefObject } from "react";
import { formatMatchCount, useLanguage } from "../../i18n/language";
import { FILTER_CONTROL_CLASS } from "./scrimFilters";

function useDetailsDismiss(detailsRef: RefObject<HTMLDetailsElement | null>) {
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const details = detailsRef.current;
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) {
        details.open = false;
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [detailsRef]);
}

function handleDetailsEscape(event: React.KeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.preventDefault();
  event.currentTarget.open = false;
  event.currentTarget.querySelector("summary")?.focus();
}

export function SeriesPicker({
  options,
  selected,
  onChange,
}: {
  options: { key: string; name: string }[];
  selected: ReadonlySet<string>;
  onChange: (names: string[]) => void;
}) {
  const { t } = useLanguage();
  const labelId = useId();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const label = selected.size > 1
    ? t("เลือกแล้ว {0}", formatMatchCount(t, selected.size))
    : options.find(({ key }) => selected.has(key))?.name ?? t("ทุกแมตช์");

  useDetailsDismiss(detailsRef);

  return (
    <div className="grid min-w-0 gap-1 text-xs text-muted">
      <span id={labelId} className="truncate font-display text-[11px] font-semibold">{t("เลือกแมตช์")}</span>
      <details
        ref={detailsRef}
        className="group relative min-w-0"
        onKeyDown={handleDetailsEscape}
      >
        <summary
          aria-labelledby={`${labelId} ${labelId}-selection`}
          className={`${FILTER_CONTROL_CLASS} clip-chamfer-sm flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden`}
        >
          <span id={`${labelId}-selection`} className="min-w-0 truncate" title={label}>{label}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="absolute inset-x-0 top-full z-30 mt-1 w-full clip-chamfer-sm border border-line-strong bg-panel surface-overlay whitespace-normal">
          <button
            type="button"
            aria-pressed={selected.size === 0}
            onClick={() => onChange([])}
            className="clip-chamfer-sm min-h-9 w-full border-b border-line px-3 text-left font-display font-semibold text-muted hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold aria-pressed:text-gold"
          >
            {t("ทุกแมตช์")}
          </button>
          <div className="max-h-48 overflow-y-auto overscroll-contain p-1">
            {options.length === 0 ? (
              <p className="px-2 py-2 text-xs text-dim">{t("ไม่พบแมตช์ในขอบเขตนี้")}</p>
            ) : options.map(({ key, name }) => (
              <label key={key} className="clip-chamfer-sm flex min-h-9 cursor-pointer items-center gap-2 px-2 py-1.5 font-display text-ink hover:bg-panel-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-gold"
                  checked={selected.has(key)}
                  onChange={(event) => onChange(
                    event.target.checked ? [...selected, key] : [...selected].filter((value) => value !== key),
                  )}
                />
                <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
              </label>
            ))}
          </div>
        </div>
      </details>
    </div>
  );
}
