import type { ButtonHTMLAttributes } from "react";
import { useLanguage } from "../../i18n/language";
import type { LaneKey } from "../../types/draft";
import { LANE_CYCLE, LANE_SHORT } from "../../utils/draft";
import { LaneIcon } from "../LaneIcon";
import { ToggleChip, type ToggleChipSize, type ToggleChipTone } from "./ToggleChip";

interface LaneBarOptions {
  value: string;
  allLabel?: string;
  size?: ToggleChipSize;
  inactiveTone?: ToggleChipTone;
  layout?: "wrap" | "grid";
  showIcons?: boolean;
  hideTextOnMobile?: boolean;
  counts?: Partial<Record<LaneKey, number>>;
  missingLanes?: ReadonlySet<string>;
  slidingIndicator?: boolean;
  ariaLabel?: string;
  className?: string;
  buttonClassName?: string;
  getButtonProps?: (lane: LaneKey | string) => Partial<ButtonHTMLAttributes<HTMLButtonElement>> & Record<string, unknown>;
}

type LaneBarProps<AllValue extends string> = LaneBarOptions & { allValue?: AllValue } & (
  | { includeAll?: false; onChange: (lane: LaneKey) => void }
  | { includeAll: true; onChange: (lane: LaneKey | AllValue) => void }
);

export function LaneBar<AllValue extends string = "All">(props: LaneBarProps<AllValue>) {
  const { t } = useLanguage();
  const {
    value, includeAll = false, allValue = "All" as AllValue, allLabel = t("ทั้งหมด"), size = "md", inactiveTone = "panel",
    layout = "wrap", showIcons = true, hideTextOnMobile = false, counts, missingLanes, slidingIndicator = false,
    ariaLabel, className = "", buttonClassName = "", getButtonProps,
  } = props;

  const lanes = includeAll ? [allValue, ...LANE_CYCLE] : LANE_CYCLE;
  const activeIndex = lanes.findIndex((lane) => lane === value);
  const slide = slidingIndicator && layout === "grid" && activeIndex >= 0;
  const layoutClass = layout === "grid" ? (includeAll ? "grid grid-cols-6" : "grid grid-cols-5") : "flex flex-wrap items-center";

  function renderChip(key: string, onClick: () => void, lane?: LaneKey) {
    const active = value === key;
    const label = lane ? t(LANE_SHORT[lane].th) : allLabel;
    const missingHint = lane && missingLanes?.has(lane) ? t(" (เลนที่ทีมยังขาด)") : undefined;
    const count = lane ? counts?.[lane] : undefined;
    const { className: extraClassName = "", ...extraProps } = getButtonProps?.(key) ?? {};

    return (
      <ToggleChip
        key={key}
        active={active}
        size={size}
        inactiveTone={inactiveTone}
        transparentWhenActive={slide}
        aria-label={label}
        title={`${label}${missingHint ?? ""}`}
        aria-description={missingHint?.trim()}
        onClick={onClick}
        {...extraProps}
        className={`${slide ? "relative z-10" : ""} ${buttonClassName} ${extraClassName}`}
      >
        {lane && showIcons && (
          <span aria-hidden="true" className="contents">
            <LaneIcon lane={lane} className={size === "sm" ? "size-3" : "size-3.5"} />
          </span>
        )}
        <span className={lane && hideTextOnMobile && showIcons ? "hidden sm:inline" : undefined}>{lane ? LANE_SHORT[lane].en : allLabel}</span>
        {count !== undefined && <span className={active ? "text-gold/90" : "text-muted"}>({count})</span>}
        {missingHint && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-lane-missing" />}
      </ToggleChip>
    );
  }

  return (
    <div role="group" aria-label={ariaLabel} className={`min-w-0 ${layoutClass} ${slide ? "relative gap-1.5" : "gap-1"} ${className}`}>
      {slide && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-0 clip-chamfer-sm border border-gold/35 bg-gold/15 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ width: includeAll ? "calc((100% - 1.875rem) / 6)" : "calc((100% - 1.5rem) / 5)", transform: `translateX(calc(${activeIndex} * (100% + 0.375rem)))` }}
        />
      )}
      {props.includeAll && renderChip(allValue, () => props.onChange(allValue))}
      {LANE_CYCLE.map((lane) => renderChip(lane, () => props.onChange(lane), lane))}
    </div>
  );
}
