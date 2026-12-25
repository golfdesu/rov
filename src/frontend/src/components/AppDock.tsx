import { ChevronDown, CirclePlay, Crown, Gift, LogIn, Mail, Menu, User } from "@keyline-icons/react/sharp";
import { Bell, Megaphone } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { DOCK_TAB_CLASS, tabPath, type Tab } from "../appTabs";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import { handleSpaLinkClick } from "../utils/navigation";
import { browserStorage } from "../utils/storage";
import { getNameFrameStyle, normalizeFrameColor } from "../utils/theme";
import { MiniDraftLogo } from "./MiniDraftLogo";
import { FALLBACK_TAB_ICON, TAB_ICONS } from "./tabIcons";

const DOCK_STORAGE_KEY = "minidraft_dock_minimized_v1";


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
  nameFrameColor?: string | null;
  unreadInbox: number;
  unreadAnnouncements: number;
  unreadAdminNotifications?: number;
  showFreePromoBadge: boolean;
  showFreePromoExpiryWarning: boolean;
  freePromoShortDate: string;
  onOpenPromo: () => void;
  onSelectPlans: () => void;
  onOpenAuthModal: () => void;
  onOpenGuide: () => void;
  onOpenInbox: () => void;
  onOpenAnnouncements: () => void;
  onOpenAdminNotifications?: () => void;
  onOpenMobileDrawer: () => void;
  onPreloadTab?: (tab: Tab) => void;
}

export function AppDock({
  tabs,
  activeTab,
  authUser,
  isAdmin,
  authLoading,
  accountName,
  profileButtonClass,
  nameFrameColor,
  unreadInbox,
  unreadAnnouncements,
  unreadAdminNotifications = 0,
  showFreePromoBadge,
  showFreePromoExpiryWarning,
  freePromoShortDate,
  onOpenPromo,
  onSelectPlans,
  onOpenAuthModal,
  onOpenGuide,
  onOpenInbox,
  onOpenAnnouncements,
  onOpenAdminNotifications,
  onOpenMobileDrawer,
  onPreloadTab,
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
  const frameHex = normalizeFrameColor(nameFrameColor);

  return (
    <div
      aria-label={t("โหมด")}
      className="pointer-events-none fixed inset-x-0 bottom-3 z-40 hidden justify-center px-3 lg:flex"
    >
      <div className="relative max-w-full drop-shadow-[0_8px_16px_rgba(0,0,0,0.7)]">
        <div
          className={`pointer-events-auto flex max-w-full items-center clip-chamfer border border-white/[0.24] bg-panel-2/95 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.26)] transition-[padding] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${minimized ? "px-2.5 py-1" : "px-2.5 py-1.5"}`}
        >
          {minimized ? (
            <button
              type="button"
              onClick={toggleMinimized}
              aria-label={t("ขยายแถบเมนู")}
              title={t("ขยายแถบเมนู")}
              className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm transition-all hover:-translate-y-0.5 hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-gold"
            >
              <MiniDraftLogo className="size-5.5 shrink-0" />
            </button>
          ) : (
            <a
              href="/"
              onClick={(event) => handleSpaLinkClick(event, "/")}
              aria-label="MiniDraft Home"
              title="MiniDraft"
              className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm transition-all hover:-translate-y-0.5 hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-gold"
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
              <span className="mx-1 h-5 w-px shrink-0 bg-white/[0.14]" aria-hidden="true" />

              <nav
                ref={navRef}
                aria-label={t("เมนูหลัก")}
                className="relative flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-0 left-0 z-0 clip-chamfer-sm bg-gold shadow-[0_0_18px_-4px_rgba(245,196,81,0.55)] motion-reduce:transition-none ${
                    indicator.animate
                      ? "transition-[transform,width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
                      : "transition-opacity duration-150"
                  } ${indicator.visible ? "opacity-100" : "opacity-0"}`}
                  style={{
                    transform: `translateX(${indicator.left}px)`,
                    width: `${indicator.width}px`,
                  }}
                />
                {tabs.map((item) => {
                  const pair = TAB_ICONS[item.key] ?? FALLBACK_TAB_ICON;
                  const active = activeTab === item.key;
                  const Icon = active ? pair.active : pair.idle;
                  return (
                    <a
                      key={item.key}
                      ref={(node) => {
                        tabRefs.current[item.key] = node;
                      }}
                      href={tabPath(item.key)}
                      onPointerEnter={() => onPreloadTab?.(item.key)}
                      onFocus={() => onPreloadTab?.(item.key)}
                      onClick={(event) => handleSpaLinkClick(event, tabPath(item.key))}
                      aria-current={active ? "page" : undefined}
                      className={`relative z-10 h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm px-3 font-display text-xs whitespace-nowrap transition-[color,background-color,transform] duration-200 focus-visible:outline-2 focus-visible:outline-gold ${
                        DOCK_TAB_CLASS[item.key] ?? "inline-flex"
                      } ${
                        active
                          ? "font-bold text-bg"
                          : "font-semibold text-ink/80 hover:-translate-y-0.5 hover:bg-white/[0.08] hover:text-ink"
                      }`}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span>{t(item.label)}</span>
                    </a>
                  );
                })}
              </nav>

              <span className="mx-0.5 h-5 w-px shrink-0 bg-white/[0.14]" aria-hidden="true" />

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
                  className="hidden size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold min-[1680px]:inline-flex"
                >
                  <CirclePlay className="size-4 shrink-0" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={onOpenAnnouncements}
                  aria-label={unreadAnnouncements > 0 ? t("ประกาศ · ใหม่ {0}", unreadAnnouncements) : t("ประกาศ")}
                  title={t("ประกาศ")}
                  className="relative hidden size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold min-[1680px]:inline-flex"
                >
                  <Megaphone className="size-4 shrink-0" aria-hidden="true" />
                  {unreadAnnouncements > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-gold px-1 text-center font-mono text-[10px] leading-4 font-bold text-bg"
                    >
                      {unreadAnnouncements}
                    </span>
                  )}
                </button>

                {isAdmin && onOpenAdminNotifications && (
                  <button
                    type="button"
                    onClick={onOpenAdminNotifications}
                    aria-label={
                      unreadAdminNotifications > 0
                        ? t("แจ้งเตือนแอดมิน · ใหม่ {0}", unreadAdminNotifications)
                        : t("แจ้งเตือนแอดมิน")
                    }
                    title={t("แจ้งเตือนแอดมิน")}
                    className="relative inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    <Bell className="size-4 shrink-0" aria-hidden="true" />
                    {unreadAdminNotifications > 0 && (
                      <span
                        aria-hidden="true"
                        className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-red px-1 text-center font-mono text-[10px] leading-4 font-bold text-bg"
                      >
                        {unreadAdminNotifications > 99 ? "99+" : unreadAdminNotifications}
                      </span>
                    )}
                  </button>
                )}

                {isAuthenticated && (
                  <button
                    type="button"
                    onClick={onOpenInbox}
                    aria-label={unreadInbox > 0 ? t("กล่องข้อความ · ยังไม่อ่าน {0}", unreadInbox) : t("กล่องข้อความ")}
                    title={t("กล่องข้อความ")}
                    className="relative hidden size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold min-[1680px]:inline-flex"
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
                )}

                <button
                  type="button"
                  onClick={onOpenMobileDrawer}
                  aria-label={(isAuthenticated ? unreadInbox : 0) + unreadAnnouncements > 0 ? t("เปิดเมนูเพิ่มเติม · มีข้อความใหม่") : t("เปิดเมนูเพิ่มเติม")}
                  title={t("เมนูเพิ่มเติม")}
                  className="relative inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <Menu className="size-4 shrink-0" aria-hidden="true" />
                  {(isAuthenticated ? unreadInbox : 0) + unreadAnnouncements > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-red px-1 text-center font-mono text-[10px] leading-4 font-bold text-bg min-[1680px]:hidden"
                    >
                      {(isAuthenticated ? unreadInbox : 0) + unreadAnnouncements}
                    </span>
                  )}
                </button>

                {authLoading ? null : isAuthenticated ? (
                  <a
                    href="/profile"
                    onClick={(e) => handleSpaLinkClick(e, "/profile")}
                    aria-label={t("เปิดโปรไฟล์ของ {0}", accountName)}
                    aria-current={activeTab === "profile" ? "page" : undefined}
                    title={t("เปิดโปรไฟล์ของ {0}", accountName)}
                    style={getNameFrameStyle(frameHex)}
                    className={`hidden h-9 shrink-0 items-center gap-1.5 border clip-chamfer-sm px-2.5 font-mono text-[11px] font-bold whitespace-nowrap transition-all hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-gold 2xl:inline-flex ${frameHex ? "text-ink" : profileButtonClass}`}
                  >
                    {isAdmin ? (
                      <Crown className="size-3.5 shrink-0" style={frameHex ? { color: frameHex } : undefined} aria-hidden="true" />
                    ) : (
                      <User className="size-3.5 shrink-0" style={frameHex ? { color: frameHex } : undefined} aria-hidden="true" />
                    )}
                    <span className="max-w-[96px] truncate text-ink">{accountName}</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenAuthModal}
                    aria-label={t("เข้าสู่ระบบ")}
                    title={t("เข้าสู่ระบบ")}
                    className="hidden h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm bg-gold/15 px-3 font-display text-xs font-bold whitespace-nowrap text-gold transition-all hover:-translate-y-0.5 hover:bg-gold/25 focus-visible:outline-2 focus-visible:outline-gold 2xl:inline-flex"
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
            className="inline-flex size-8 shrink-0 items-center justify-center clip-chamfer-sm text-dim transition-colors hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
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
