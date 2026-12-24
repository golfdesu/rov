import { ChevronDown, Menu } from "@keyline-icons/react/sharp";
import { useEffect, useState } from "react";
import { tabPath, type Tab } from "../appTabs";
import { useLanguage } from "../i18n/language";
import { handleSpaLinkClick } from "../utils/navigation";
import { browserStorage } from "../utils/storage";
import { MiniDraftLogo } from "./MiniDraftLogo";
import { FALLBACK_TAB_ICON, TAB_ICONS } from "./tabIcons";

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
  tabs: { key: Tab; label: string }[];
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
      if (top <= SCROLL_THRESHOLD) {
        last.set(el, top);
        setHidden(false);
        return;
      }
      const prev = last.get(el) ?? 0;
      if (Math.abs(top - prev) < SCROLL_THRESHOLD) return;
      last.set(el, top);
      setHidden(top > prev && top > SCROLL_THRESHOLD * 3);
    };
    const onNav = () => setHidden(false);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("popstate", onNav);
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("popstate", onNav);
    };
  }, [enabled]);

  return enabled && hidden;
}

export function AppBottomNav({ tabs, activeTab, unreadInbox, onOpenMore, floating = false }: AppBottomNavProps) {
  const { t } = useLanguage();
  const [minimized, setMinimized] = useState(readMinimized);
  const bottomItems = tabs.slice(0, 4);
  const activeIndex = bottomItems.findIndex((item) => item.key === activeTab);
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

  const ease = "duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

  // Icon-only on every page, so the bar covers little; the labels stay for screen readers. Collapsing animates like
  // the desktop dock: the tab strip folds to zero width while the MiniDraft pill opens, and the chevron turns over.
  return (
    <div
      data-bottom-nav={minimized ? "minimized" : floating ? (hidden ? "hidden" : "shown") : "docked"}
      className={`px-6 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom))] [@media(display-mode:standalone)]:pb-[max(1.5rem,calc(0.5rem+env(safe-area-inset-bottom)))] lg:hidden ${
        overlay
          ? `pointer-events-none fixed inset-x-0 bottom-0 z-30 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out ${
              hidden ? "translate-y-[calc(100%+0.5rem)]" : "translate-y-0"
            }`
          : "shrink-0 bg-gradient-to-t from-bg via-bg/85 to-transparent"
      }`}
    >
      <div
        inert={hidden || undefined}
        className="pointer-events-auto relative mx-auto flex w-fit max-w-[21rem] items-stretch gap-1 clip-chamfer border border-white/[0.16] bg-panel-2/95 p-1 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18),0_12px_30px_rgba(0,0,0,0.85),0_0_0_1px_rgba(5,8,16,0.9)]"
      >
        <div className={`grid transition-[grid-template-columns,opacity] ${ease} ${minimized ? "grid-cols-[1fr] opacity-100" : "pointer-events-none grid-cols-[0fr] opacity-0"}`}>
          <div className="min-w-0 overflow-hidden">
            {/* A wide tap target for the pill; the chevron is the button assistive tech uses. */}
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={toggleMinimized}
              className="flex min-h-10 items-center gap-1.5 whitespace-nowrap px-2"
            >
              <MiniDraftLogo className="size-5 shrink-0" />
              <span className="font-brand text-xs font-bold tracking-widest text-ink">
                MINI<span className="text-gold">DRAFT</span>
              </span>
            </button>
          </div>
        </div>

        <div className={`grid min-w-0 transition-[grid-template-columns,opacity,visibility] ${ease} ${minimized ? "invisible pointer-events-none grid-cols-[0fr] opacity-0" : "visible grid-cols-[1fr] opacity-100"}`}>
          <div className="min-w-0 overflow-hidden" inert={minimized || undefined} aria-hidden={minimized || undefined}>
            {/* A fixed strip width (the screen minus the side padding, frame and chevron) lets the grid fold it smoothly. */}
            <nav aria-label={t("เมนูหลัก")} className="w-[calc(min(100vw-3rem,21rem)-2.5rem-2px)]">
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
                {bottomItems.map(({ key, label }) => {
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
            </nav>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleMinimized}
          aria-label={minimized ? t("ขยายแถบเมนู") : t("ย่อแถบเมนู")}
          aria-expanded={!minimized}
          title={minimized ? t("ขยายแถบเมนู") : t("ย่อแถบเมนู")}
          className="relative z-10 flex min-h-10 w-7 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-colors hover:bg-white/[0.08] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold"
        >
          <ChevronDown className={`size-4 shrink-0 transition-transform ${ease} ${minimized ? "rotate-180" : "rotate-0"}`} aria-hidden="true" />
          {minimized && unreadInbox > 0 && <span aria-hidden="true" className="absolute top-1.5 right-1 size-2 rounded-full bg-red" />}
        </button>
      </div>
    </div>
  );
}
