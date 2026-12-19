import {
  Bot,
  ChartColumn,
  ChartLine,
  ChevronDown,
  CirclePlay,
  Crown,
  Gift,
  LogIn,
  Mail,
  Menu,
  Radio,
  Swords,
  Trophy,
  User,
  type IconProps,
} from "@keyline-icons/react/sharp";
import {
  Bot as BotFill,
  ChartColumn as ChartColumnFill,
  ChartLine as ChartLineFill,
  Radio as RadioFill,
  Swords as SwordsFill,
  Trophy as TrophyFill,
} from "@keyline-icons/react/sharp/fill";
import { type ComponentType, useLayoutEffect, useRef, useState } from "react";
import { tabPath, type Tab } from "../appTabs";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import { handleSpaLinkClick } from "../utils/navigation";
import { browserStorage } from "../utils/storage";
import { MiniDraftLogo } from "./MiniDraftLogo";

const DOCK_STORAGE_KEY = "minidraft_dock_minimized_v1";

type TabIcon = ComponentType<IconProps>;

const TAB_ICONS: Partial<Record<Tab, { idle: TabIcon; active: TabIcon }>> = {
  draft: { idle: Swords, active: SwordsFill },
  rank: { idle: Trophy, active: TrophyFill },
  tier: { idle: ChartColumn, active: ChartColumnFill },
  practice: { idle: Bot, active: BotFill },
  room: { idle: Radio, active: RadioFill },
  analytics: { idle: ChartLine, active: ChartLineFill },
};

function readInitialMinimized(): boolean {
  try {
    return browserStorage.getItem(DOCK_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export interface AppDockProps {
  tabs: { key: Tab; label: string }[];
  activeTab: Tab;
  authUser: AuthUser | null;
  isAdmin: boolean;
  authLoading: boolean;
  accountName: string;
  profileButtonClass: string;
  unreadInbox: number;
  showFreePromoBadge: boolean;
  showFreePromoExpiryWarning: boolean;
  freePromoShortDate: string;
  onOpenPromo: () => void;
  onSelectPlans: () => void;
  onOpenAuthModal: () => void;
  onOpenGuide: () => void;
  onOpenInbox: () => void;
  onOpenMobileDrawer: () => void;
}

export function AppDock({
  tabs,
  activeTab,
  authUser,
  isAdmin,
  authLoading,
  accountName,
  profileButtonClass,
  unreadInbox,
  showFreePromoBadge,
  showFreePromoExpiryWarning,
  freePromoShortDate,
  onOpenPromo,
  onSelectPlans,
  onOpenAuthModal,
  onOpenGuide,
  onOpenInbox,
  onOpenMobileDrawer,
}: AppDockProps) {
  const { language, t } = useLanguage();
  const [minimized, setMinimized] = useState<boolean>(readInitialMinimized);
  const navRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Partial<Record<Tab, HTMLAnchorElement | null>>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number; visible: boolean; animate: boolean }>({
    left: 0,
    width: 0,
    visible: false,
    animate: false,
  });

  useLayoutEffect(() => {
    const updateIndicator = (animate: boolean) => {
      const el = tabRefs.current[activeTab];
      if (!el || el.offsetWidth === 0) {
        setIndicator((prev) => (prev.visible ? { ...prev, visible: false, animate: true } : prev));
        return;
      }
      const nextLeft = el.offsetLeft;
      const nextWidth = el.offsetWidth;
      setIndicator((prev) => {
        if (prev.left === nextLeft && prev.width === nextWidth && prev.visible) {
          return prev;
        }
        return {
          left: nextLeft,
          width: nextWidth,
          visible: true,
          animate: animate && prev.visible,
        };
      });
    };

    updateIndicator(true);
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => updateIndicator(false));
    ro.observe(nav);
    return () => ro.disconnect();
  }, [activeTab, tabs, language, minimized]);

  const toggleMinimized = () => {
    setMinimized((prev) => {
      const next = !prev;
      try {
        browserStorage.setItem(DOCK_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const isAuthenticated = authUser !== null;

  return (
    <div
      aria-label={t("โหมด")}
      className="pointer-events-none fixed inset-x-0 bottom-3 z-40 hidden justify-center px-3 lg:flex"
    >
      <div className="relative max-w-full">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-1 -bottom-2 -z-10 bg-bg/35 blur-xl shadow-[0_12px_24px_rgba(0,0,0,0.28)]"
        />
        <div
          className={`pointer-events-auto relative flex max-w-full items-center clip-chamfer dock-glass border border-white/[0.18] transition-[padding] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${minimized ? "px-2.5 py-1" : "px-2.5 py-1.5"}`}
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(122deg,rgba(255,255,255,0.14)_0%,rgba(255,255,255,0.03)_23%,transparent_42%,transparent_74%,rgba(255,255,255,0.07)_100%)]"
          />
          {minimized ? (
            <button
              type="button"
              onClick={toggleMinimized}
              aria-label={t("ขยายแถบเมนู")}
              title={t("ขยายแถบเมนู")}
              className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm transition-all hover:-translate-y-0.5 hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-gold"
            >
              <MiniDraftLogo className="size-5.5 shrink-0" />
            </button>
          ) : (
            <a
              href="/"
              onClick={(event) => handleSpaLinkClick(event, "/")}
              aria-label="MiniDraft Home"
              title="MiniDraft"
              className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm transition-all hover:-translate-y-0.5 hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-gold"
            >
              <MiniDraftLogo className="size-5.5 shrink-0" />
            </a>
          )}

          <div
            className={`grid transition-[grid-template-columns,opacity] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${minimized ? "grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0 pointer-events-none"}`}
          >
            <div className="min-w-0 overflow-hidden">
              <button
                type="button"
                tabIndex={minimized ? 0 : -1}
                aria-hidden={!minimized}
                onClick={toggleMinimized}
                className="inline-flex h-8 items-center whitespace-nowrap px-1.5 font-brand text-xs font-bold tracking-widest text-ink"
              >
                MINI<span className="text-gold">DRAFT</span>
              </button>
            </div>
          </div>

          <div
            className={`grid min-w-0 transition-[grid-template-columns,opacity,visibility] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${minimized ? "grid-cols-[0fr] opacity-0 pointer-events-none invisible" : "grid-cols-[1fr] opacity-100 visible"}`}
          >
            <div
              className="flex min-w-0 items-center gap-1 overflow-hidden"
              inert={minimized || undefined}
              aria-hidden={minimized || undefined}
            >
              <span className="mx-1 h-5 w-px shrink-0 bg-white/[0.18]" aria-hidden="true" />

              <nav
                ref={navRef}
                aria-label={t("เมนูหลัก")}
                className="relative flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-0 left-0 z-0 clip-chamfer-sm bg-[linear-gradient(180deg,rgba(255,255,255,0.22)_0%,color-mix(in_oklab,var(--color-gold)_22%,rgba(255,255,255,0.08))_100%)] backdrop-blur-sm shadow-[inset_0_1px_0_rgba(255,255,255,0.5),inset_0_0_0_1px_color-mix(in_oklab,var(--color-gold)_45%,rgba(255,255,255,0.25)),inset_0_-5px_12px_-8px_color-mix(in_oklab,var(--color-gold)_65%,transparent)] motion-reduce:transition-none ${
                    indicator.animate
                      ? "transition-[transform,width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                      : "transition-opacity duration-150"
                  } ${indicator.visible ? "opacity-100" : "opacity-0"}`}
                  style={{
                    transform: `translateX(${indicator.left}px)`,
                    width: `${indicator.width}px`,
                  }}
                />
                {tabs.map((item) => {
                  const pair = TAB_ICONS[item.key] ?? { idle: Swords, active: SwordsFill };
                  const active = activeTab === item.key;
                  const Icon = active ? pair.active : pair.idle;
                  return (
                    <a
                      key={item.key}
                      ref={(node) => {
                        tabRefs.current[item.key] = node;
                      }}
                      href={tabPath(item.key)}
                      onClick={(event) => handleSpaLinkClick(event, tabPath(item.key))}
                      aria-current={active ? "page" : undefined}
                      className={`relative z-10 inline-flex h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm px-3 font-display text-xs whitespace-nowrap transition-[color,background-color,transform] duration-200 focus-visible:outline-2 focus-visible:outline-gold ${
                        active
                          ? "font-bold text-gold [text-shadow:0_1px_3px_rgba(0,0,0,0.85)]"
                          : "font-semibold text-ink/80 hover:-translate-y-0.5 hover:bg-white/[0.08] hover:text-ink"
                      }`}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span>{t(item.label)}</span>
                    </a>
                  );
                })}
              </nav>

              <span className="mx-0.5 h-5 w-px shrink-0 bg-white/[0.18]" aria-hidden="true" />

              <div className="flex shrink-0 items-center gap-1 pr-1">
                {showFreePromoBadge ? (
                  <button
                    type="button"
                    onClick={onOpenPromo}
                    title={t("รับ Pro ฟรีถึง {0}", freePromoShortDate)}
                    aria-label={t("รับ Pro ฟรีถึง {0}", freePromoShortDate)}
                    className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm bg-gold/15 text-gold transition-all hover:-translate-y-0.5 hover:bg-gold/25 focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    <Gift className="size-4 shrink-0" aria-hidden="true" />
                  </button>
                ) : showFreePromoExpiryWarning ? (
                  <button
                    type="button"
                    onClick={onSelectPlans}
                    title={t("Pro ฟรีหมดอายุ {0} · ต่อแพ็ก", freePromoShortDate)}
                    aria-label={t("Pro ฟรีหมดอายุ {0} · ต่อแพ็ก", freePromoShortDate)}
                    className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm bg-gold/20 text-gold transition-all hover:-translate-y-0.5 hover:bg-gold/30 focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    <Gift className="size-4 shrink-0" aria-hidden="true" />
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={onOpenGuide}
                  aria-label={t("คู่มือการใช้งาน")}
                  title={t("คู่มือการใช้งาน")}
                  className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-ink/80 transition-all hover:-translate-y-0.5 hover:bg-white/[0.12] hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <CirclePlay className="size-4 shrink-0" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={onOpenInbox}
                  aria-label={unreadInbox > 0 ? t("กล่องข้อความ · ยังไม่อ่าน {0}", unreadInbox) : t("กล่องข้อความ")}
                  title={t("กล่องข้อความ")}
                  className="relative inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-ink/80 transition-all hover:-translate-y-0.5 hover:bg-white/[0.12] hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <Mail className="size-4 shrink-0" aria-hidden="true" />
                  {unreadInbox > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-red px-1 text-center font-mono text-[10px] leading-4 font-bold text-bg"
                    >
                      {unreadInbox}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={onOpenMobileDrawer}
                  aria-label={unreadInbox > 0 ? t("เปิดเมนูเพิ่มเติม · มีข้อความใหม่") : t("เปิดเมนูเพิ่มเติม")}
                  title={t("เมนูเพิ่มเติม")}
                  className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-ink/80 transition-all hover:-translate-y-0.5 hover:bg-white/[0.12] hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <Menu className="size-4 shrink-0" aria-hidden="true" />
                </button>

                {authLoading ? null : isAuthenticated ? (
                  <a
                    href="/profile"
                    onClick={(e) => handleSpaLinkClick(e, "/profile")}
                    aria-label={t("เปิดโปรไฟล์ของ {0}", accountName)}
                    aria-current={activeTab === "profile" ? "page" : undefined}
                    title={t("เปิดโปรไฟล์ของ {0}", accountName)}
                    className={`inline-flex h-9 shrink-0 items-center gap-1.5 border clip-chamfer-sm bg-[linear-gradient(180deg,rgba(255,255,255,0.07),transparent)] px-2.5 font-mono text-[11px] font-bold whitespace-nowrap shadow-[inset_0_1px_0_rgba(255,255,255,0.18),inset_0_0_0_1px_rgba(255,255,255,0.08)] transition-all hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-gold ${profileButtonClass}`}
                  >
                    {isAdmin ? (
                      <Crown className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <User className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="max-w-[96px] truncate">{accountName}</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenAuthModal}
                    aria-label={t("เข้าสู่ระบบ")}
                    title={t("เข้าสู่ระบบ")}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm bg-gold/15 bg-[linear-gradient(180deg,rgba(255,255,255,0.07),transparent)] px-3 font-display text-xs font-bold whitespace-nowrap text-gold shadow-[inset_0_1px_0_rgba(255,255,255,0.18),inset_0_0_0_1px_rgba(255,255,255,0.08)] transition-all hover:-translate-y-0.5 hover:bg-gold/25 focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    <LogIn className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("เข้าสู่ระบบ")}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={toggleMinimized}
            aria-label={minimized ? t("ขยายแถบเมนู") : t("ย่อแถบเมนู")}
            title={minimized ? t("ขยายแถบเมนู") : t("ย่อแถบเมนู")}
            aria-expanded={!minimized}
            className="inline-flex size-8 shrink-0 items-center justify-center clip-chamfer-sm text-ink/80 transition-colors hover:bg-white/[0.12] hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
          >
            <ChevronDown
              className={`size-4 shrink-0 transition-transform duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${minimized ? "rotate-180" : "rotate-0"}`}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>
    </div>
  );
}
