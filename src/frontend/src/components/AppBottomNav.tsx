import { ChartColumn, Menu, Radio, Swords, Trophy } from "@keyline-icons/react/sharp";
import {
  ChartColumn as ChartColumnFill,
  Radio as RadioFill,
  Swords as SwordsFill,
  Trophy as TrophyFill,
} from "@keyline-icons/react/sharp/fill";
import { useEffect, useState } from "react";
import { tabPath, type Tab } from "../appTabs";
import { useLanguage } from "../i18n/language";
import { handleSpaLinkClick } from "../utils/navigation";

const BOTTOM_ITEMS: { key: Tab; label: string; idle: typeof Swords; active: typeof Swords }[] = [
  { key: "draft", label: "ดราฟต์", idle: Swords, active: SwordsFill },
  { key: "rank", label: "แร้งก์", idle: Trophy, active: TrophyFill },
  { key: "tier", label: "Tier", idle: ChartColumn, active: ChartColumnFill },
  { key: "room", label: "ห้องสด", idle: Radio, active: RadioFill },
];

export interface AppBottomNavProps {
  activeTab: Tab;
  unreadInbox: number;
  onOpenMore: () => void;
  /** Float over the page and slide away while content scrolls down (draft boards). */
  floating?: boolean;
}

// Scroll distance that toggles the floating bar, so small finger jitter does not flicker it.
const SCROLL_THRESHOLD = 8;

function useHideOnScrollDown(enabled: boolean, resetKey: string): boolean {
  const [hidden, setHidden] = useState(false);
  const [prevKey, setPrevKey] = useState(resetKey);
  if (prevKey !== resetKey) {
    setPrevKey(resetKey);
    setHidden(false);
  }

  useEffect(() => {
    if (!enabled) return;
    const last = new WeakMap<EventTarget, number>();
    const onScroll = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLElement)) return;
      const top = el.scrollTop;
      const prev = last.get(el) ?? 0;
      if (Math.abs(top - prev) < SCROLL_THRESHOLD) return;
      last.set(el, top);
      setHidden(top > prev && top > SCROLL_THRESHOLD * 3);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [enabled]);

  return enabled && hidden;
}

export function AppBottomNav({ activeTab, unreadInbox, onOpenMore, floating = false }: AppBottomNavProps) {
  const { t } = useLanguage();
  const activeIndex = BOTTOM_ITEMS.findIndex((item) => item.key === activeTab);
  const hidden = useHideOnScrollDown(floating, `${activeTab}:${floating}`);
  // The floating bar on draft boards is icon-only so it covers less of the hero grid; labels stay for screen readers.
  const itemSize = floating ? "min-h-10 py-1" : "min-h-12 py-1.5";
  const labelClass = floating ? "sr-only" : "max-w-full truncate font-display text-[10px] leading-3";

  return (
    <div
      data-bottom-nav={floating ? (hidden ? "hidden" : "shown") : "docked"}
      className={`px-3 pt-1.5 lg:hidden ${floating ? "pb-[calc(0.5rem+env(safe-area-inset-bottom))]" : "pb-[calc(0.75rem+env(safe-area-inset-bottom))]"} ${
        floating
          ? `pointer-events-none fixed inset-x-0 bottom-0 z-30 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out ${
              hidden ? "translate-y-[calc(100%+0.5rem)]" : "translate-y-0"
            }`
          : "shrink-0 bg-gradient-to-t from-bg via-bg/85 to-transparent"
      }`}
    >
      <nav
        aria-label={t("เมนูหลัก")}
        inert={hidden || undefined}
        className="pointer-events-auto mx-auto max-w-md clip-chamfer border border-white/[0.16] bg-panel-2/95 p-1 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18),0_12px_30px_rgba(0,0,0,0.85),0_0_0_1px_rgba(5,8,16,0.9)]"
      >
        <div className="relative grid grid-cols-5 gap-1">
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-0 left-0 z-0 clip-chamfer-sm bg-gold shadow-[0_0_16px_-4px_rgba(245,196,81,0.55)] motion-safe:transition-[transform,opacity] motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] ${
              activeIndex >= 0 ? "opacity-100" : "opacity-0"
            }`}
            style={{
              width: "calc((100% - 1rem) / 5)",
              transform: `translate3d(calc(${Math.max(0, activeIndex) * 100}% + ${Math.max(0, activeIndex) * 0.25}rem), 0, 0)`,
            }}
          />
          {BOTTOM_ITEMS.map(({ key, label, idle: IdleIcon, active: ActiveIcon }) => {
            const active = activeTab === key;
            const Icon = active ? ActiveIcon : IdleIcon;
            return (
              <a
                key={key}
                href={tabPath(key)}
                onClick={(event) => handleSpaLinkClick(event, tabPath(key))}
                aria-current={active ? "page" : undefined}
                className={`relative z-10 flex ${itemSize} min-w-0 flex-col items-center justify-center gap-0.5 clip-chamfer-sm px-1 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                  active
                    ? "text-bg"
                    : "text-ink/80 hover:bg-white/[0.08] hover:text-ink"
                }`}
              >
                <Icon className="size-4.5 shrink-0" aria-hidden="true" />
                <span
                  className={`${labelClass} ${
                    active ? "font-bold text-bg" : "font-medium text-muted"
                  }`}
                >
                  {t(label)}
                </span>
              </a>
            );
          })}
          <button
            type="button"
            onClick={onOpenMore}
            aria-label={unreadInbox > 0 ? t("เปิดเมนูเพิ่มเติม · มีข้อความใหม่") : t("เปิดเมนูเพิ่มเติม")}
            className={`relative z-10 flex ${itemSize} min-w-0 flex-col items-center justify-center gap-0.5 clip-chamfer-sm px-1 text-ink/80 transition-colors hover:bg-white/[0.08] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold`}
          >
            <span className="relative inline-flex items-center justify-center">
              <Menu className="size-4.5 shrink-0" aria-hidden="true" />
              {unreadInbox > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute -top-0.5 -right-1 size-2 rounded-full bg-red"
                />
              )}
            </span>
            <span className={`${labelClass} font-medium text-muted`}>
              {t("เพิ่มเติม")}
            </span>
          </button>
        </div>
      </nav>
    </div>
  );
}
