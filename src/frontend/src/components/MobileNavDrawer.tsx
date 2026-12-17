import { StableButtonLabel } from "./StableButtonLabel";
import { useLanguage } from "../i18n/language";
import { LanguageSwitch } from "../i18n/LanguageProvider";
import {
  BarChart3,
  Bot,
  ChartColumnBig,
  ChevronRight,
  CirclePlay,
  Coffee,
  Crown,
  Download,
  LayoutGrid,
  ListOrdered,
  LogIn,
  LogOut,
  type LucideIcon,
  Mail,
  Share,
  Swords,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AuthUser } from "../types/auth";
import { accountLabel } from "../utils/auth";
import { usePwaInstall } from "../utils/pwa";
import { MiniDraftLogo } from "./MiniDraftLogo";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])';
const DRAWER_TAB_PRIORITY = new Map<string, number>([
  ["draft", 0],
  ["rank", 1],
  ["tier", 2],
  ["practice", 3],
]);
const TAB_ICONS: Record<string, LucideIcon> = {
  draft: LayoutGrid,
  rank: Swords,
  tier: ListOrdered,
  practice: Bot,
  analytics: ChartColumnBig,
};
/** One quiet row style for every menu entry: no box, a tint on hover, the icon carries the colour. */
const ROW =
  "group flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2 text-left font-display text-[13px] font-semibold transition-colors";
const ROW_IDLE = `${ROW} text-ink hover:bg-panel-2`;
const ROW_ICON = "size-[18px] shrink-0 text-muted transition-colors group-hover:text-gold";

export interface MobileDrawerTabItem<T extends string> {
  key: T;
  label: string;
}

interface MobileNavDrawerProps<T extends string> {
  tabs: MobileDrawerTabItem<T>[];
  activeTab: T;
  authUser: AuthUser | null;
  isAdmin?: boolean;
  sandboxBilling?: boolean;
  unreadInbox: number;
  onSelectTab: (tab: T) => void;
  onOpenGuide: () => void;
  onOpenInbox: () => void;
  onOpenDonate: () => void;
  onOpenAdminDashboard?: () => void;
  onOpenHeroPools?: () => void;
  onOpenPlans?: () => void;
  onOpenAuth: () => void;
  onOpenProfile: () => void;
  onLogout: () => void;
  onClose: () => void;
}

/** Accessible right-side slide-out drawer for utility controls and mobile navigation. */
export function MobileNavDrawer<T extends string>({
  tabs,
  activeTab,
  authUser,
  isAdmin = false,
  sandboxBilling = false,
  unreadInbox,
  onSelectTab,
  onOpenGuide,
  onOpenInbox,
  onOpenDonate,
  onOpenAdminDashboard,
  onOpenHeroPools,
  onOpenPlans,
  onOpenAuth,
  onOpenProfile,
  onLogout,
  onClose,
}: MobileNavDrawerProps<T>) {
  const { t } = useLanguage();
  const { canInstall, canInstallIos, promptInstall } = usePwaInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);
  const accountName = authUser ? accountLabel(authUser) : "";
  const plansAction = (authUser ? authUser.stripe_sandbox_enabled : sandboxBilling) ? onOpenPlans : undefined;
  const heroPoolsAction = sandboxBilling ? (authUser ? onOpenHeroPools : onOpenAuth) : undefined;
  const analyticsTab = tabs.find(({ key }) => key === "analytics");
  const mainTabs = tabs.filter(({ key }) => key !== "analytics").sort((a, b) =>
    (DRAWER_TAB_PRIORITY.get(a.key) ?? DRAWER_TAB_PRIORITY.size) -
    (DRAWER_TAB_PRIORITY.get(b.key) ?? DRAWER_TAB_PRIORITY.size)
  );
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const closeTimerRef = useRef<number | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const requestClose = useCallback((afterClose?: () => void) => {
    setIsVisible(false);
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      onCloseRef.current();
      afterClose?.();
      return;
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onCloseRef.current();
      afterClose?.();
    }, 180);
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    (closeButtonRef.current ?? panel)?.focus();
    const rafId = window.requestAnimationFrame(() => {
      setIsVisible(true);
    });

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        requestClose();
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus();
    };
  }, [requestClose]);

  function renderTab(item: MobileDrawerTabItem<T>) {
    const active = activeTab === item.key;
    const Icon = TAB_ICONS[item.key] ?? LayoutGrid;
    return (
      <button
        key={item.key}
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => {
          onSelectTab(item.key);
          requestClose();
        }}
        className={
          active
            ? `${ROW} relative bg-panel-2 text-gold before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:bg-gold`
            : ROW_IDLE
        }
      >
        <Icon className={active ? "size-[18px] shrink-0 text-gold" : ROW_ICON} aria-hidden="true" />
        <span className="min-w-0 truncate">{t(item.label)}</span>
      </button>
    );
  }

  const initial = (accountName.replace(/^@/, "").trim()[0] ?? "?").toUpperCase();

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-[2px] transition-opacity duration-200 ease-out motion-reduce:transition-none ${
        isVisible ? "opacity-100" : "opacity-0"
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex h-full w-[min(84vw,300px)] flex-col border-l border-line-strong bg-panel shadow-2xl outline-none transition-transform duration-200 ease-out motion-reduce:transition-none ${
          isVisible ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <MiniDraftLogo className="h-5 w-5 shrink-0" />
            <h2 id={titleId} className="min-w-0 truncate font-display text-sm font-extrabold tracking-widest text-ink">
              MINI<span className="text-gold">DRAFT</span>
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <LanguageSwitch />
            <button
              ref={closeButtonRef}
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดเมนู")}
              className="inline-flex size-8 items-center justify-center text-dim transition-colors hover:bg-panel-2 hover:text-ink"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-4">
          <div className="flex min-w-0 flex-col gap-2">
            {authUser ? (
              <button
                type="button"
                aria-label={t("เปิดโปรไฟล์ของ {0}", accountName)}
                onClick={() => requestClose(onOpenProfile)}
                className="group flex min-h-14 w-full min-w-0 items-center gap-3 border border-line bg-panel-2 px-3 py-2 text-left transition-colors hover:border-gold/50"
              >
                <span
                  aria-hidden="true"
                  className="flex size-9 shrink-0 items-center justify-center bg-gold font-display text-base font-extrabold text-bg"
                >
                  {initial}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-display text-sm font-bold text-ink">{accountName}</span>
                  <span className="truncate font-display text-[11px] text-muted">{t("โปรไฟล์")}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-dim transition-colors group-hover:text-gold" aria-hidden="true" />
              </button>
            ) : (
              <>
                <span className="truncate px-1 font-mono text-[11px] text-muted">{t("โหมด Guest · บันทึกในเครื่องนี้")}</span>
                <button
                  type="button"
                  onClick={() => requestClose(onOpenAuth)}
                  className="flex min-h-11 w-full min-w-0 items-center justify-center gap-2 bg-gold px-3 py-2 font-display text-[13px] font-bold text-bg transition-[filter] hover:brightness-110"
                >
                  <LogIn className="size-4 shrink-0" aria-hidden="true" />
                  <StableButtonLabel message="เข้าสู่ระบบ / สมัครสมาชิก" />
                </button>
              </>
            )}
            {plansAction && (
              <button
                type="button"
                onClick={() => requestClose(plansAction)}
                className={
                  authUser
                    ? "flex min-h-11 w-full min-w-0 items-center justify-center gap-2 bg-gold px-3 py-2 font-display text-[13px] font-bold text-bg transition-[filter] hover:brightness-110"
                    : "flex min-h-11 w-full min-w-0 items-center justify-center gap-2 border border-gold/50 px-3 py-2 font-display text-[13px] font-semibold text-gold transition-colors hover:bg-gold/10"
                }
              >
                <Crown className="size-4 shrink-0" aria-hidden="true" />
                <StableButtonLabel message="ดูแพ็กเกจ" />
              </button>
            )}
          </div>

          {(mainTabs.length > 0 || analyticsTab || heroPoolsAction) && (
            <nav className="flex min-w-0 flex-col">
              <div className="flex min-w-0 flex-col lg:hidden">
                {mainTabs.map(renderTab)}
                {analyticsTab && renderTab(analyticsTab)}
              </div>
              {heroPoolsAction && (
                <button type="button" onClick={() => requestClose(heroPoolsAction)} className={ROW_IDLE}>
                  <Users className={ROW_ICON} aria-hidden="true" />
                  <StableButtonLabel message="Hero Pools" />
                </button>
              )}
            </nav>
          )}

          <div className="flex min-w-0 flex-col border-t border-line pt-3">
            <button
              type="button"
              aria-label={unreadInbox > 0 ? t("กล่องข้อความ · ยังไม่อ่าน {0}", unreadInbox) : undefined}
              onClick={() => requestClose(onOpenInbox)}
              className={ROW_IDLE}
            >
              <Mail className={ROW_ICON} aria-hidden="true" />
              <StableButtonLabel message="กล่องข้อความ" className="inline-grid min-w-0 flex-1 items-center text-left" />
              {unreadInbox > 0 && (
                <span aria-hidden="true" className="min-w-5 shrink-0 rounded-full bg-red px-1 text-center font-mono text-[11px] leading-5 font-bold text-bg">
                  {unreadInbox}
                </span>
              )}
            </button>
            <button type="button" onClick={() => requestClose(onOpenGuide)} className={ROW_IDLE}>
              <CirclePlay className={ROW_ICON} aria-hidden="true" />
              <StableButtonLabel message="คู่มือการใช้งาน" className="inline-grid text-left" />
            </button>

            {(canInstall || canInstallIos) && (
              <>
                <button
                  type="button"
                  aria-expanded={canInstallIos ? showIosGuide : undefined}
                  onClick={() => {
                    if (canInstall) {
                      void promptInstall();
                      requestClose();
                    } else {
                      setShowIosGuide((v) => !v);
                    }
                  }}
                  className={ROW_IDLE}
                >
                  <Download className="size-[18px] shrink-0 text-good" aria-hidden="true" />
                  <StableButtonLabel message="ติดตั้งแอป" className="inline-grid text-left" />
                </button>
                {canInstallIos && showIosGuide && (
                  <div className="mx-3 mb-1 border-l-2 border-gold/60 bg-bg/60 px-3 py-2 text-[11px] leading-relaxed text-ink">
                    <div className="font-display font-semibold text-gold">
                      {t("วิธีติดตั้งบน iPhone / iPad")}
                    </div>
                    <p className="mt-1">
                      {t("1. แตะปุ่มแชร์บนแถบ Safari")}{" "}
                      <Share className="inline h-3.5 w-3.5 align-text-bottom text-gold" aria-hidden="true" />
                    </p>
                    <p>{t("2. เลือกเพิ่มไปยังหน้าจอโฮม")}</p>
                    <p className="mt-1 text-[10px] text-dim">
                      {t("เปิดผ่าน Safari หากยังไม่เห็นเมนูนี้")}
                    </p>
                  </div>
                )}
              </>
            )}

            <button type="button" onClick={() => requestClose(onOpenDonate)} className={ROW_IDLE}>
              <Coffee className={ROW_ICON} aria-hidden="true" />
              <StableButtonLabel message="สนับสนุนผู้พัฒนา" className="inline-grid text-left" />
            </button>

            {isAdmin && onOpenAdminDashboard && (
              <button type="button" onClick={() => requestClose(onOpenAdminDashboard)} className={ROW_IDLE}>
                <BarChart3 className={ROW_ICON} aria-hidden="true" />
                <StableButtonLabel message="สถิติระบบ" className="inline-grid text-left" />
              </button>
            )}
          </div>
        </div>

        {authUser && (
          <div className="shrink-0 border-t border-line px-3 py-2">
            <button
              type="button"
              onClick={() => requestClose(onLogout)}
              className={`${ROW} text-red hover:bg-red-deep/40`}
            >
              <LogOut className="size-[18px] shrink-0" aria-hidden="true" />
              <StableButtonLabel message="ออกจากระบบ" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
