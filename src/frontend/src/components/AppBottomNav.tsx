import { ChartColumn, Menu, Radio, Swords, Trophy } from "@keyline-icons/react/sharp";
import {
  ChartColumn as ChartColumnFill,
  Radio as RadioFill,
  Swords as SwordsFill,
  Trophy as TrophyFill,
} from "@keyline-icons/react/sharp/fill";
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
}

export function AppBottomNav({ activeTab, unreadInbox, onOpenMore }: AppBottomNavProps) {
  const { t } = useLanguage();
  const activeIndex = BOTTOM_ITEMS.findIndex((item) => item.key === activeTab);

  return (
    <div className="shrink-0 bg-gradient-to-t from-bg via-bg/85 to-transparent px-3 pt-1.5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] lg:hidden">
      <nav
        aria-label={t("เมนูหลัก")}
        className="mx-auto max-w-md clip-chamfer border border-white/[0.16] bg-panel-2/95 p-1 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18),0_12px_30px_rgba(0,0,0,0.85),0_0_0_1px_rgba(5,8,16,0.9)]"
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
                className={`relative z-10 flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 clip-chamfer-sm px-1 py-1.5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                  active
                    ? "text-bg"
                    : "text-ink/80 hover:bg-white/[0.08] hover:text-ink"
                }`}
              >
                <Icon className="size-4.5 shrink-0" aria-hidden="true" />
                <span
                  className={`max-w-full truncate font-display text-[10px] leading-3 ${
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
            className="relative z-10 flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 clip-chamfer-sm px-1 py-1.5 text-ink/80 transition-colors hover:bg-white/[0.08] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold"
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
            <span className="max-w-full truncate font-display text-[10px] font-medium leading-3 text-muted">
              {t("เพิ่มเติม")}
            </span>
          </button>
        </div>
      </nav>
    </div>
  );
}
