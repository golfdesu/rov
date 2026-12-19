import {
  Bot,
  ChartColumn,
  ChartLine,
  ChevronDown,
  ChevronUp,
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
import { type ComponentType, useState } from "react";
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
  const { t } = useLanguage();
  const [minimized, setMinimized] = useState<boolean>(readInitialMinimized);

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
      className="pointer-events-none fixed bottom-3 left-1/2 z-40 hidden max-w-[calc(100vw-1.5rem)] -translate-x-1/2 lg:flex"
    >
      <div className="relative max-w-full drop-shadow-[0_14px_28px_rgba(0,0,0,0.92)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-1 -bottom-2 -z-10 bg-bg/85 blur-xl"
        />
        {minimized ? (
          <button
            type="button"
            onClick={toggleMinimized}
            aria-label={t("ขยายแถบเมนู")}
            title={t("ขยายแถบเมนู")}
            className="pointer-events-auto inline-flex h-9 items-center gap-2 clip-chamfer border border-white/[0.24] bg-[color-mix(in_oklab,var(--color-panel-2)_88%,white_8%)] px-3.5 text-ink backdrop-blur-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.26)] transition-all hover:-translate-y-0.5 hover:border-gold/70 focus-visible:outline-2 focus-visible:outline-gold"
          >
            <MiniDraftLogo className="size-4.5 shrink-0" />
            <span className="font-brand text-xs font-bold tracking-widest">
              MINI<span className="text-gold">DRAFT</span>
            </span>
            <ChevronUp className="size-4 text-muted" aria-hidden="true" />
          </button>
        ) : (
          <div className="pointer-events-auto flex max-w-full items-center gap-1 clip-chamfer border border-white/[0.24] bg-[color-mix(in_oklab,var(--color-panel-2)_88%,white_8%)] px-2.5 py-1.5 backdrop-blur-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.26)]">
            <a
              href="/"
              onClick={(event) => handleSpaLinkClick(event, "/")}
              aria-label="MiniDraft Home"
              title="MiniDraft"
              className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm transition-all hover:-translate-y-0.5 hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-gold"
            >
              <MiniDraftLogo className="size-5.5 shrink-0" />
            </a>

            <span className="mx-0.5 h-5 w-px shrink-0 bg-white/[0.14]" aria-hidden="true" />

            <nav aria-label={t("เมนูหลัก")} className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
              {tabs.map((item) => {
                const pair = TAB_ICONS[item.key] ?? { idle: Swords, active: SwordsFill };
                const active = activeTab === item.key;
                const Icon = active ? pair.active : pair.idle;
                return (
                  <a
                    key={item.key}
                    href={tabPath(item.key)}
                    onClick={(event) => handleSpaLinkClick(event, tabPath(item.key))}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm px-3 font-display text-xs whitespace-nowrap transition-all hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-gold ${
                      active
                        ? "bg-gold font-bold text-bg shadow-[0_0_18px_-4px_rgba(245,196,81,0.55)]"
                        : "font-semibold text-ink/80 hover:bg-white/[0.08] hover:text-ink"
                    }`}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    <span>{t(item.label)}</span>
                  </a>
                );
              })}
            </nav>

            <span className="mx-0.5 h-5 w-px shrink-0 bg-white/[0.14]" aria-hidden="true" />

            <div className="flex shrink-0 items-center gap-1">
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
              className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
            >
              <CirclePlay className="size-4 shrink-0" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onOpenInbox}
              aria-label={unreadInbox > 0 ? t("กล่องข้อความ · ยังไม่อ่าน {0}", unreadInbox) : t("กล่องข้อความ")}
              title={t("กล่องข้อความ")}
              className="relative inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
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
              className="inline-flex size-9 shrink-0 items-center justify-center clip-chamfer-sm text-muted transition-all hover:-translate-y-0.5 hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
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
                className={`inline-flex h-9 shrink-0 items-center gap-1.5 border clip-chamfer-sm px-2.5 font-mono text-[11px] font-bold whitespace-nowrap transition-all hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-gold ${profileButtonClass}`}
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
                className="inline-flex h-9 shrink-0 items-center gap-1.5 clip-chamfer-sm bg-gold/15 px-3 font-display text-xs font-bold whitespace-nowrap text-gold transition-all hover:-translate-y-0.5 hover:bg-gold/25 focus-visible:outline-2 focus-visible:outline-gold"
              >
                <LogIn className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t("เข้าสู่ระบบ")}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleMinimized}
              aria-label={t("ย่อแถบเมนู")}
              title={t("ย่อแถบเมนู")}
              className="inline-flex size-8 shrink-0 items-center justify-center clip-chamfer-sm text-dim transition-colors hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
            >
              <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
