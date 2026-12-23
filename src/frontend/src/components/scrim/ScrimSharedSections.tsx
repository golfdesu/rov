import type { ReactNode } from "react";
import { useLanguage } from "../../i18n/language";
import type { Hero } from "../../types/draft";
import { displayName } from "../../utils/heroNames";
import { HeroPortrait } from "../HeroPortrait";
import { AnimatedMetric } from "../ui/AnimatedMetric";
import { Badge } from "../ui/Badge";
import { wrPct } from "./scrimPresentation";

interface SideWinRateBlockProps {
  blueWins: number;
  blueDecided: number;
  blueCi: [number, number] | null;
  redWins: number;
  redDecided: number;
  redCi: [number, number] | null;
  significant95: boolean;
  sideVerdict: string;
  animate?: boolean;
  footer?: ReactNode;
}

export function SideWinRateBlock({
  blueWins,
  blueDecided,
  blueCi,
  redWins,
  redDecided,
  redCi,
  significant95,
  sideVerdict,
  animate = false,
  footer,
}: SideWinRateBlockProps) {
  const { t } = useLanguage();
  const renderPct = (wins: number, decided: number) =>
    animate && decided > 0 ? (
      <AnimatedMetric value={(wins / decided) * 100} format={(n) => `${n.toFixed(1)}%`} />
    ) : (
      wrPct(wins, decided)
    );

  return (
    <div className="min-w-0 border-t border-line/50 pt-3">
      <p className="text-xs font-semibold text-muted">{t("อัตราชนะแยกฝั่ง")}</p>
      <div className="mt-2 flex items-baseline justify-between gap-3">
        <div>
          <span className="font-mono tabular-nums text-xs font-bold text-blue">BLUE </span>
          <span className="font-mono text-lg font-extrabold tabular-nums text-ink">
            {renderPct(blueWins, blueDecided)}
          </span>
          <p
            className="font-mono text-[11px] tabular-nums text-dim"
            title={
              blueCi
                ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", blueCi[0].toFixed(0), blueCi[1].toFixed(0))
                : undefined
            }
          >
            {blueWins}/{blueDecided}
            {blueCi ? ` · ${blueCi[0].toFixed(0)}–${blueCi[1].toFixed(0)}%` : ""}
          </p>
        </div>
        <div className="text-right">
          <span className="font-mono tabular-nums text-xs font-bold text-red">RED </span>
          <span className="font-mono text-lg font-extrabold tabular-nums text-ink">
            {renderPct(redWins, redDecided)}
          </span>
          <p
            className="font-mono text-[11px] tabular-nums text-dim"
            title={
              redCi
                ? t("ช่วงอัตราชนะที่น่าเชื่อถือ: {0}%–{1}%", redCi[0].toFixed(0), redCi[1].toFixed(0))
                : undefined
            }
          >
            {redWins}/{redDecided}
            {redCi ? ` · ${redCi[0].toFixed(0)}–${redCi[1].toFixed(0)}%` : ""}
          </p>
        </div>
      </div>
      <p
        title={t(significant95 ? "ความต่างชัดเจนตามสถิติ" : "ความต่างยังไม่ชัดเจนตามสถิติ")}
        className={`mt-2 font-mono tabular-nums text-[11px] ${significant95 ? "font-bold text-gold" : "text-dim"}`}
      >
        {t(sideVerdict)}
      </p>
      {footer}
    </div>
  );
}

export interface ScrimBanListItem {
  key: string;
  hero: string;
  primary: string;
  primaryClass: string;
  secondary: string;
}

export function ScrimBanListColumn({
  title,
  titleClass,
  items,
  expanded,
  heroMap,
}: {
  title: string;
  titleClass: string;
  items: ScrimBanListItem[];
  expanded: boolean;
  heroMap: Map<string, Hero>;
}) {
  const visible = expanded ? items : items.slice(0, 6);
  return (
    <div className="border-t-2 border-line pt-2.5">
      <p className={`mb-2 text-xs font-semibold ${titleClass}`}>{title}</p>
      <ul className={expanded ? "max-h-80 overflow-y-auto pr-1" : ""}>
        {visible.map((item) => (
          <li
            key={item.key}
            className="flex items-center justify-between gap-2 border-b border-line/50 px-1 py-1.5 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2">
              <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
                <HeroPortrait name={item.hero} hero={heroMap.get(item.hero)} />
              </div>
              <span className="font-brand truncate font-semibold text-ink">{displayName(item.hero)}</span>
            </div>
            <span className="shrink-0 font-mono tabular-nums text-muted">
              <strong className={item.primaryClass}>{item.primary}</strong>{" "}
              <span className="text-[10px] text-dim">{item.secondary}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HeroNameCell({
  hero,
  flexLaneCount,
  heroMap,
}: {
  hero: string;
  flexLaneCount: number;
  heroMap: Map<string, Hero>;
}) {
  return (
    <td className="px-3 py-2">
      <div className="flex items-center gap-2">
        <div className="clip-chamfer-sm size-6 shrink-0 overflow-hidden">
          <HeroPortrait name={hero} hero={heroMap.get(hero)} />
        </div>
        <span className="font-brand font-semibold text-ink">{displayName(hero)}</span>
        {flexLaneCount >= 2 && (
          <Badge tone="blue" className="px-1 py-0.5">
            FLEX {flexLaneCount}
          </Badge>
        )}
      </div>
    </td>
  );
}

export function WinRateBarCell({ wins, decided }: { wins: number; decided: number }) {
  const wr = decided > 0 ? (wins / decided) * 100 : 0;
  return (
    <td className="px-3 py-2">
      <div className="flex items-center gap-2">
        <div className="h-1.5 w-20 bg-panel-2">
          <div className={wr >= 50 ? "h-full bg-good" : "h-full bg-red"} style={{ width: `${decided > 0 ? wr : 0}%` }} />
        </div>
        <span
          className={`font-mono tabular-nums font-bold ${
            decided === 0 ? "text-dim" : wr >= 50 ? "text-good" : "text-red"
          }`}
        >
          {wrPct(wins, decided)}
        </span>
      </div>
    </td>
  );
}
