import { useRef, type KeyboardEvent, type ReactNode } from "react";

export type TabTone = "gold" | "blue" | "red" | "good";

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
  ariaLabel?: string;
  id?: string;
  controls?: string;
  /** Color of the selected tab's text and underline; gold by default. In-card tabs use it for data colors. */
  tone?: TabTone;
}

const TONE: Record<TabTone, string> = {
  gold: "text-gold after:bg-gold",
  blue: "text-blue after:bg-blue",
  red: "text-red after:bg-red",
  good: "text-good after:bg-good",
};

const SIZE = {
  // Page-level tabs, like the top navigation.
  md: "min-h-11 px-3 text-xs sm:px-4 sm:text-[13px]",
  // Tabs that switch a view inside one card.
  sm: "min-h-9 gap-1.5 px-2.5 text-xs",
} as const;

interface TabsProps<K extends string> {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Accessible name of the tab list. */
  label: string;
  size?: keyof typeof SIZE;
  className?: string;
  tabClassName?: string;
}

/**
 * Underlined tabs that switch views inside one page or one card: the selected tab has
 * colored text and a 2px underline (gold unless the item sets a tone). Arrow keys, Home
 * and End move between tabs. Scrolls sideways when the labels do not fit. See DESIGN.md "Page Layout".
 */
export function Tabs<K extends string>({ items, value, onChange, label, size = "md", className = "", tabClassName = "" }: TabsProps<K>) {
  const listRef = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex((item) => item.key === value);
    const last = items.length - 1;
    const next =
      event.key === "ArrowRight" ? (index >= last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index <= 0 ? last : index - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : -1;
    if (next < 0 || !items.length) return;
    event.preventDefault();
    onChange(items[next].key);
    listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`flex min-w-0 overflow-x-auto border-b border-line [scrollbar-width:none] ${className}`}
    >
      {items.map((item) => {
        const selected = item.key === value;
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            id={item.id}
            aria-controls={item.controls}
            aria-label={item.ariaLabel}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.key)}
            className={`relative inline-flex shrink-0 items-center justify-center font-display font-bold tracking-wide whitespace-nowrap transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${SIZE[size]} ${
              selected
                ? `after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 ${TONE[item.tone ?? "gold"]}`
                : "text-muted hover:text-ink"
            } ${tabClassName}`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
