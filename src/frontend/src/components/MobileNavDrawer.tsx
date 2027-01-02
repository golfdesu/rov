import { IconButton } from "./ui/IconButton";
import { Button } from "./ui/Button";
import { MenuRow } from "./ui/MenuRow";
import { useLanguage } from "../i18n/language";
import { LanguageSwitch } from "../i18n/LanguageProvider";
import {
  Bell,
  ChartColumn,
  ChevronRight,
  CirclePlay,
  Coffee,
  Crown,
  Download,
  LogIn,
  LogOut,
  Mail,
  Megaphone,
  MessageSquare,
  Share,
  Users,
  X,
} from "@keyline-icons/react/sharp";
import { useId, useRef, useState } from "react";
import { DRAWER_TAB_CLASS, type Tab } from "../appTabs";
import type { AuthUser } from "../types/auth";
import { accountLabel } from "../utils/auth";
import { usePwaInstall } from "../utils/pwa";
import { getNameAccentStyle, getNameFrameStyle } from "../utils/theme";
import { MiniDraftLogo } from "./MiniDraftLogo";
import { Modal } from "./Modal";
import { FALLBACK_TAB_ICON, TAB_ICONS } from "./tabIcons";

const DRAWER_TAB_PRIORITY = new Map<string, number>([
  ["draft", 0],
  ["rank", 1],
  ["practice", 2],
  ["analytics", 3],
  ["room", 4],
  ["tier", 5],
]);


export interface MobileDrawerTabItem<T extends string> {
  key: T;
  label: string;
}

interface MobileNavDrawerProps<T extends string> {
  tabs: MobileDrawerTabItem<T>[];
  activeTab: T;
  authUser: AuthUser | null;
  isAdmin?: boolean;
  billingEnabled?: boolean;
  nameFrameColor?: string | null;
  unreadInbox: number;
  unreadAnnouncements: number;
  unreadAdminNotifications?: number;
  onSelectTab: (tab: T) => void;
  onOpenGuide: () => void;
  onOpenAnnouncements: () => void;
  onOpenInbox: () => void;
  onOpenAdminNotifications?: () => void;
  onOpenFeedback: () => void;
  onOpenDonate: () => void;
  onOpenAdminDashboard?: () => void;
  onOpenHeroPools?: () => void;
  onOpenPlans?: () => void;
  onOpenAuth: () => void;
  onOpenProfile: () => void;
  onLogout: () => void;
  onClose: () => void;
}

/** Accessible centered sheet that rises from the bottom for utility controls and mobile navigation. */
export function MobileNavDrawer<T extends string>({
  tabs,
  activeTab,
  authUser,
  isAdmin = false,
  billingEnabled = false,
  nameFrameColor,
  unreadInbox,
  unreadAnnouncements,
  unreadAdminNotifications = 0,
  onSelectTab,
  onOpenGuide,
  onOpenAnnouncements,
  onOpenInbox,
  onOpenAdminNotifications,
  onOpenFeedback,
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
  const plansAction = billingEnabled ? onOpenPlans : undefined;
  const heroPoolsAction = billingEnabled ? (authUser ? onOpenHeroPools : onOpenAuth) : undefined;
  const orderedTabs = [...tabs].sort((a, b) =>
    (DRAWER_TAB_PRIORITY.get(a.key) ?? DRAWER_TAB_PRIORITY.size) -
    (DRAWER_TAB_PRIORITY.get(b.key) ?? DRAWER_TAB_PRIORITY.size)
  );
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  function renderTab(item: MobileDrawerTabItem<T>, requestClose: (afterClose?: () => void) => void) {
    const visibilityClass = DRAWER_TAB_CLASS[item.key as Tab] ?? "lg:hidden";
    return (
      <MenuRow
        className={`clip-chamfer-sm ${visibilityClass}`}
        key={item.key}
        icon={(TAB_ICONS[item.key as Tab] ?? FALLBACK_TAB_ICON).idle}
        active={activeTab === item.key}
        onClick={() => {
          onSelectTab(item.key);
          requestClose();
        }}
      >
        <span className="min-w-0 truncate">{t(item.label)}</span>
      </MenuRow>
    );
  }

  const initial = (accountName.replace(/^@/, "").trim()[0] ?? "?").toUpperCase();

  return (
    <Modal
      labelledBy={titleId}
      initialFocusRef={closeButtonRef}
      dialogKind="drawer"
      onClose={onClose}
      className="max-h-[82dvh] max-w-md min-w-0 overflow-hidden surface-card border-line-strong bg-panel/98 lg:max-h-[calc(100dvh-5rem)] lg:max-w-sm"
    >
      {(requestClose) => (
        <>
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <MiniDraftLogo className="h-5 w-5 shrink-0" />
            <h2 id={titleId} className="min-w-0 truncate font-brand text-sm font-bold tracking-widest text-ink">
              MINI<span className="text-gold">DRAFT</span>
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <LanguageSwitch />
            <IconButton
              ref={closeButtonRef}
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดเมนู")}
            >
              <X size={18} aria-hidden="true" />
            </IconButton>
          </div>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3.5 sm:px-4">
          <div className="flex min-w-0 flex-col gap-2">
            {authUser ? (
              <button
                type="button"
                aria-label={t("เปิดโปรไฟล์ของ {0}", accountName)}
                onClick={() => requestClose(onOpenProfile)}
                style={getNameFrameStyle(nameFrameColor)}
                className="group flex min-h-14 w-full min-w-0 items-center gap-3 clip-chamfer surface-card border border-line/60 bg-panel-2 px-3 py-2 text-left transition-colors hover:border-gold/50"
              >
                <span
                  aria-hidden="true"
                  style={getNameAccentStyle(nameFrameColor)}
                  className="flex size-9 shrink-0 items-center justify-center clip-chamfer-sm border border-transparent bg-gold font-brand text-base font-bold text-bg"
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
                <span className="truncate px-1 font-display text-[11px] text-muted">{t("โหมด Guest · บันทึกในเครื่องนี้")}</span>
                <Button variant="primary" icon={LogIn} fullWidth onClick={() => requestClose(onOpenAuth)}>
                  {t("เข้าสู่ระบบ / สมัครสมาชิก")}
                </Button>
              </>
            )}
            {plansAction && (
              <Button
                variant={authUser ? "primary" : "secondary"}
                icon={Crown}
                fullWidth
                onClick={() => requestClose(plansAction)}
              >
                {t("ดูแพ็กเกจ")}
              </Button>
            )}
            {(orderedTabs.length > 0 || heroPoolsAction) && (
              <nav className={`mt-1 flex min-w-0 flex-col border-t border-line/60 pt-2 ${heroPoolsAction ? "" : "min-[1680px]:hidden"}`}>
                <div className="flex min-w-0 flex-col">
                  {orderedTabs.map((item) => renderTab(item, requestClose))}
                </div>
                {heroPoolsAction && (
                  <MenuRow className="clip-chamfer-sm" icon={Users} onClick={() => requestClose(heroPoolsAction)}>
                    {t("Hero Pools")}
                  </MenuRow>
                )}
              </nav>
            )}
          </div>

          <div className="flex min-w-0 flex-col border-t border-line pt-2.5">
            <MenuRow
              className="clip-chamfer-sm"
              icon={Megaphone}
              aria-label={unreadAnnouncements > 0 ? t("ประกาศ · ใหม่ {0}", unreadAnnouncements) : undefined}
              onClick={() => requestClose(onOpenAnnouncements)}
              trailing={
                unreadAnnouncements > 0 && (
                  <span aria-hidden="true" className="min-w-5 shrink-0 rounded-full bg-gold px-1 text-center font-mono tabular-nums text-[11px] leading-5 font-bold text-bg">
                    {unreadAnnouncements}
                  </span>
                )
              }
            >
              {t("ประกาศ")}
            </MenuRow>
            {authUser ? (
              <MenuRow
                className="clip-chamfer-sm"
                icon={Mail}
                aria-label={unreadInbox > 0 ? t("กล่องข้อความ · ยังไม่อ่าน {0}", unreadInbox) : undefined}
                onClick={() => requestClose(onOpenInbox)}
                trailing={
                  unreadInbox > 0 && (
                    <span aria-hidden="true" className="min-w-5 shrink-0 rounded-full bg-red px-1 text-center font-mono tabular-nums text-[11px] leading-5 font-bold text-bg">
                      {unreadInbox}
                    </span>
                  )
                }
              >
                {t("กล่องข้อความ")}
              </MenuRow>
            ) : (
              <MenuRow
                className="clip-chamfer-sm"
                icon={MessageSquare}
                onClick={() => requestClose(onOpenFeedback)}
              >
                {t("ส่งความคิดเห็น")}
              </MenuRow>
            )}
            <MenuRow className="clip-chamfer-sm" icon={CirclePlay} onClick={() => requestClose(onOpenGuide)}>
              {t("คู่มือการใช้งาน")}
            </MenuRow>

            {(canInstall || canInstallIos) && (
              <>
                <MenuRow
                  className="clip-chamfer-sm"
                  icon={Download}
                  iconClassName="text-good"
                  aria-expanded={canInstallIos ? showIosGuide : undefined}
                  onClick={() => {
                    if (canInstall) {
                      void promptInstall();
                      requestClose();
                    } else {
                      setShowIosGuide((v) => !v);
                    }
                  }}
                >
                  {t("ติดตั้งแอป")}
                </MenuRow>
                {canInstallIos && showIosGuide && (
                  <div className="mx-3 mb-1 clip-chamfer-sm border-l-2 border-gold/60 bg-bg/60 px-3 py-2 text-[11px] leading-relaxed text-ink">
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

            <MenuRow className="clip-chamfer-sm" icon={Coffee} onClick={() => requestClose(onOpenDonate)}>
              {t("สนับสนุนผู้พัฒนา")}
            </MenuRow>

            {isAdmin && onOpenAdminNotifications && (
              <MenuRow
                className="clip-chamfer-sm"
                icon={Bell}
                aria-label={
                  unreadAdminNotifications > 0
                    ? t("แจ้งเตือนแอดมิน · ใหม่ {0}", unreadAdminNotifications)
                    : undefined
                }
                onClick={() => requestClose(onOpenAdminNotifications)}
                trailing={
                  unreadAdminNotifications > 0 && (
                    <span aria-hidden="true" className="min-w-5 shrink-0 rounded-full bg-red px-1 text-center font-mono tabular-nums text-[11px] leading-5 font-bold text-bg">
                      {unreadAdminNotifications > 99 ? "99+" : unreadAdminNotifications}
                    </span>
                  )
                }
              >
                {t("แจ้งเตือนแอดมิน")}
              </MenuRow>
            )}

            {isAdmin && onOpenAdminDashboard && (
              <MenuRow className="clip-chamfer-sm" icon={ChartColumn} onClick={() => requestClose(onOpenAdminDashboard)}>
                {t("สถิติระบบ")}
              </MenuRow>
            )}
          </div>
        </div>

        {authUser && (
          <div className="shrink-0 border-t border-line px-3 py-2">
            <MenuRow className="clip-chamfer-sm" icon={LogOut} tone="danger" onClick={() => requestClose(onLogout)}>
              {t("ออกจากระบบ")}
            </MenuRow>
          </div>
        )}
        </>
      )}
    </Modal>
  );
}
