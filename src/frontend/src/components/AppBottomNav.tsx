import { ChevronDown, Menu } from "@keyline-icons/react/sharp";
import { useEffect, useState } from "react";
import { tabPath, type Tab } from "../appTabs";
import { useLanguage } from "../i18n/language";
import { handleSpaLinkClick } from "../utils/navigation";
import { browserStorage } from "../utils/storage";
import { MiniDraftLogo } from "./MiniDraftLogo";
import { FALLBACK_TAB_ICON, TAB_ICONS } from "./tabIcons";

const BOTTOM_ITEMS: { key: Tab; label: string }[] = [
  { key: "draft", label: "ดราฟต์" },
  { key: "rank", label: "แร้งก์" },
  { key: "tier", label: "Tier" },
  { key: "room", label: "ห้องสด" },
];

// Kept apart from the desktop dock's key: a phone and a desktop window often want different choices.
const MINIMIZED_STORAGE_KEY = "minidraft_bottom_nav_minimized_v1";

function readMinimized(): boolean {
  try {
    return browserStorage.getItem(MINIMIZED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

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
  const [minimized, setMinimized] = useState(readMinimized);
  const activeIndex = BOTTOM_ITEMS.findIndex((item) => item.key === activeTab);
  // The collapsed pill is small enough to stay put, so only the full bar slides away on scroll.
  const hidden = useHideOnScrollDown(floating && !minimized, `${activeTab}:${floating}`);
  const overlay = floating || minimized;

  const toggleMinimized = () => {
    setMinimized((prev) => {
      const next = !prev;
      try {
        browserStorage.setItem(MINIMIZED_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // The choice still holds until reload.
      }
      return next;
    });
  };

  // Icon-only on every page, so the bar covers little; the labels stay for screen readers.
  return (
    <div
      data-bottom-nav={minimized ? "minimized" : floating ? (hidden ? "hidden" : "shown") : "docked"}
      className={`px-3 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom))] lg:hidden ${
        overlay
          ? `pointer-events-none fixed inset-x-0 bottom-0 z-30 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out ${
              hidden ? "translate-y-[calc(100%+0.5rem)]" : "translate-y-0"
            }`
          : "shrink-0 bg-gradient-to-t from-bg via-bg/85 to-transparent"
      }`}
    >
      {minimized ? (
        <button
          type="button"
          onClick={toggleMinimized}
          aria-label={t("ขยายแถบเมนู")}
          aria-expanded={false}
          title={t("ขยายแถบเมนู")}
          className="pointer-events-auto relative mx-auto flex min-h-10 items-center gap-1.5 clip-chamfer border border-white/[0.16] bg-panel-2/95 px-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18),0_12px_30px_rgba(0,0,0,0.85),0_0_0_1px_rgba(5,8,16,0.9)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold"
        >
          <MiniDraftLogo className="size-5 shrink-0" />
          <span aria-hidden="true" className="font-brand text-xs font-bold tracking-widest text-ink">
            MINI<span className="text-gold">DRAFT</span>
          </span>
          {unreadInbox > 0 && <span aria-hidden="true" className="absolute top-1.5 right-1.5 size-2 rounded-full bg-red" />}
        </button>
      ) : (
      <nav
        aria-label={t("เมนูหลัก")}
        inert={hidden || undefined}
        className="pointer-events-auto mx-auto flex max-w-md items-stretch gap-1 clip-chamfer border border-white/[0.16] bg-panel-2/95 p-1 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18),0_12px_30px_rgba(0,0,0,0.85),0_0_0_1px_rgba(5,8,16,0.9)]"
      >
        <div className="relative grid min-w-0 flex-1 grid-cols-5 gap-1">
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
          {BOTTOM_ITEMS.map(({ key, label }) => {
            const active = activeTab === key;
            const icons = TAB_ICONS[key] ?? FALLBACK_TAB_ICON;
            const Icon = active ? icons.active : icons.idle;
            return (
              <a
                key={key}
                href={tabPath(key)}
                onClick={(event) => handleSpaLinkClick(event, tabPath(key))}
                aria-current={active ? "page" : undefined}
                className={`relative z-10 flex min-h-10 min-w-0 items-center justify-center clip-chamfer-sm px-1 py-1 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                  active ? "text-bg" : "text-ink/80 hover:bg-white/[0.08] hover:text-ink"
                }`}
              >
                <Icon className="size-4.5 shrink-0" aria-hidden="true" />
                <span className="sr-only">{t(label)}</span>
              </a>
            );
          })}
          <button
            type="button"
            onClick={onOpenMore}
            aria-label={unreadInbox > 0 ? t("เปิดเมนูเพิ่มเติม · มีข้อความใหม่") : t("เปิดเมนูเพิ่มเติม")}
            className="relative z-10 flex min-h-10 min-w-0 items-center justify-center clip-chamfer-sm px-1 py-1 text-ink/80 transition-colors hover:bg-white/[0.08] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold"
          >
            <span className="relative inline-flex items-center justify-center">
              <Menu className="size-4.5 shrink-0" aria-hidden="true" />
              {unreadInbox > 0 && (
                <span aria-hidden="true" className="absolute -top-0.5 -right-1 size-2 rounded-full bg-red" />
              )}
            </span>
            <span className="sr-only">{t("เพิ่มเติม")}</span>
          </button>
        </div>
        <button
          type="button"
          onClick={toggleMinimized}
          aria-label={t("ย่อแถบเมนู")}
          aria-expanded={true}
          title={t("ย่อแถบเมนู")}
          className="relative z-10 flex min-h-10 w-7 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-colors hover:bg-white/[0.08] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold"
        >
          <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
        </button>
      </nav>
      )}
    </div>
  );
}
