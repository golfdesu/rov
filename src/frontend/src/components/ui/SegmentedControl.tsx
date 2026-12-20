import { useRef, type KeyboardEvent, type ReactNode } from "react";

interface SegmentOption<T> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
  title?: string;
  testId?: string;
}

interface SegmentedControlProps<T> {
  options: ReadonlyArray<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  tone?: "gold" | "blue";
  fullWidth?: boolean;
  wrap?: boolean;
  ariaLabel?: string;
  className?: string;
  optionClassName?: string;
}

const SIZES = {
  sm: "min-h-7 px-2 text-[11px]",
  md: "min-h-8 px-2.5 text-xs",
};

const TONES = {
  gold: {
    pill: "border-gold/35 bg-gold/15",
    activeText: "text-gold",
  },
  blue: {
    pill: "border-blue/40 bg-blue/20",
    activeText: "text-blue",
  },
};

export function SegmentedControl<T extends string | number | boolean>({
  options,
  value,
  onChange,
  size = "md",
  tone = "gold",
  fullWidth = false,
  wrap = false,
  ariaLabel,
  className = "",
  optionClassName = "",
}: SegmentedControlProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null);
  const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
  const activeIndex = options.findIndex((option) => option.value === value);
  const tabIndex = selectedIndex === -1 ? options.findIndex((option) => !option.disabled) : selectedIndex;
  const toneStyle = TONES[tone];

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const enabled = options.map((option, i) => option.disabled ? -1 : i).filter((i) => i !== -1);
    const current = enabled.indexOf(index);
    const last = enabled.length - 1;
    if (last < 0) return;

    let next: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = enabled[(current + 1) % enabled.length];
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = enabled[current <= 0 ? last : current - 1];
        break;
      case "Home":
        next = enabled[0];
        break;
      case "End":
        next = enabled[last];
        break;
      default:
        return;
    }
    event.preventDefault();
    groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
    onChange(options[next].value);
  }

  if (wrap) {
    return (
      <div
        ref={groupRef}
        role="radiogroup"
        aria-label={ariaLabel}
        className={`${fullWidth ? "flex w-full" : "inline-flex"} min-w-0 flex-wrap gap-0.5 clip-chamfer-sm border border-line/70 bg-panel-2 p-0.5 ${className}`}
      >
        {options.map((option, index) => {
          const active = option.value === value;
          return (
            <button
              key={String(option.value)}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={option.ariaLabel}
              title={option.title}
              data-testid={option.testId}
              disabled={option.disabled}
              tabIndex={index === tabIndex ? 0 : -1}
              onClick={() => onChange(option.value)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={`inline-flex min-w-0 items-center justify-center gap-1.5 clip-chamfer-sm border font-display font-semibold transition-[transform,scale,color,background-color] duration-150 motion-safe:active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:opacity-45 disabled:cursor-not-allowed ${SIZES[size]} ${active ? `${toneStyle.pill} ${toneStyle.activeText}` : "border-transparent text-muted hover:text-ink"} ${optionClassName}`}
            >
              {option.icon}
              {option.label}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={ariaLabel}
      className={`${fullWidth ? "flex w-full" : "inline-flex"} min-w-0 clip-chamfer-sm border border-line/70 bg-panel-2 p-0.5 ${className}`}
    >
      <div className="relative grid min-w-0 flex-1 auto-cols-fr grid-flow-col">
        {options.length > 0 && activeIndex >= 0 && (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-0 left-0 z-0 clip-chamfer-sm border motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] ${toneStyle.pill}`}
            style={{
              width: `calc(100% / ${options.length})`,
              transform: `translate3d(${activeIndex * 100}%, 0, 0)`,
            }}
          />
        )}
        {options.map((option, index) => {
          const active = option.value === value;
          return (
            <button
              key={String(option.value)}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={option.ariaLabel}
              title={option.title}
              data-testid={option.testId}
              disabled={option.disabled}
              tabIndex={index === tabIndex ? 0 : -1}
              onClick={() => onChange(option.value)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={`relative z-10 inline-flex min-w-0 items-center justify-center gap-1.5 clip-chamfer-sm border border-transparent font-display font-semibold transition-[transform,scale,color] duration-150 motion-safe:active:scale-[0.97] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold disabled:opacity-45 disabled:cursor-not-allowed ${SIZES[size]} ${active ? toneStyle.activeText : "text-muted hover:text-ink"} ${optionClassName}`}
            >
              {option.icon}
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
