import { EyeOff, Lock } from "@keyline-icons/react/sharp";
import { useEffect, useRef } from "react";
import type { RankedPoolMode, RankedReason, RankedRecommendation } from "../../api/ranked";
import { useLanguage } from "../../i18n/language";
import type { Hero, LaneKey } from "../../types/draft";
import { displayName } from "../../utils/heroNames";
import { HeroPortrait } from "../HeroPortrait";
import { LaneIcon } from "../LaneIcon";
import { REASONS } from "../rankedReasons";

const HAND_CARD_SIZE = "aspect-[3/5] h-[min(100cqh,calc((100cqw_-_2.5rem)*5/9))] shrink-0";
const CARD_MATCHUP_REASONS: Partial<Record<RankedReason, string>> = {
  safe_first: "พิกต้นได้ · ชนะ {0}",
  comfort_pool: "ฮีโร่ถนัด · ชนะ {0}",
  fits_position: "เข้าตำแหน่ง · ชนะ {0}",
  comp_magic: "ดาเมจเวท · ชนะ {0}",
  comp_physical: "ดาเมจกายภาพ · ชนะ {0}",
  comp_frontline: "เปิดไฟต์ · ชนะ {0}",
  anti_threat: "กันล้วง · ชนะ {0}",
};
const CARD_CROSS_LANE_REASONS: Partial<Record<RankedReason, string>> = {
  safe_first: "พิกต้นได้ · รับมือ {0} ดี",
  comfort_pool: "ฮีโร่ถนัด · รับมือ {0} ดี",
  fits_position: "เข้าตำแหน่ง · รับมือ {0} ดี",
  comp_magic: "ดาเมจเวท · รับมือ {0} ดี",
  comp_physical: "ดาเมจกายภาพ · รับมือ {0} ดี",
  comp_frontline: "เปิดไฟต์ · รับมือ {0} ดี",
  anti_threat: "กันล้วง · รับมือ {0} ดี",
};

function cardDetailLines(
  hero: RankedRecommendation,
  t: (key: string, ...args: (string | number)[]) => string,
): { text: string; tone: string }[] {
  const used = new Set(hero.reason_heroes);
  const laneStrong = new Set(hero.lane_strong_against ?? []);
  const strongOnBoard = Boolean(hero.strong_against_on_board);
  // Forward-looking (not yet picked) counters never headline the card as if they were on the board.
  const firstStrong = strongOnBoard ? hero.strong_against?.[0] : undefined;
  let primary: string;
  if (hero.reason_heroes.length > 0) {
    primary = t(REASONS[hero.reason_code], displayName(hero.reason_heroes[0]));
  } else if (firstStrong && (laneStrong.has(firstStrong) ? CARD_MATCHUP_REASONS[hero.reason_code] : CARD_CROSS_LANE_REASONS[hero.reason_code])) {
    used.add(firstStrong);
    const tpl = laneStrong.has(firstStrong)
      ? CARD_MATCHUP_REASONS[hero.reason_code]!
      : CARD_CROSS_LANE_REASONS[hero.reason_code]!;
    primary = t(tpl, displayName(firstStrong));
  } else {
    primary = t(REASONS[hero.reason_code]);
  }
  const lines: { text: string; tone: string }[] = [{ text: primary, tone: "text-ink" }];
  const extraCounter = (hero.strong_against ?? []).find((name) => !used.has(name));
  if (extraCounter) {
    used.add(extraCounter);
    const counterTpl = !strongOnBoard ? "ถ้าเจอ {0} ได้เปรียบ" : laneStrong.has(extraCounter) ? "ชนะทาง {0}" : "รับมือ {0} ได้ดี";
    lines.push({ text: t(counterTpl, displayName(extraCounter)), tone: "text-good" });
  }
  const extraSynergy = (hero.synergizes_with ?? []).find((name) => !used.has(name));
  if (extraSynergy && lines.length < 3) {
    used.add(extraSynergy);
    lines.push({
      text: t(hero.synergizes_with_on_board ? "เข้าขา {0}" : "หยิบคู่ {0} ได้ดี", displayName(extraSynergy)),
      tone: "text-blue",
    });
  }
  const extraWatch = (hero.watch_out ?? []).find((name) => !used.has(name));
  if (extraWatch && lines.length < 3) {
    lines.push({
      text: t(hero.watch_out_on_board ? "แพ้ทาง {0}" : "ระวังถ้าเจอ {0}", displayName(extraWatch)),
      tone: "text-red/90",
    });
  }
  return lines;
}

const REASON_DIVIDERS: Partial<Record<RankedReason, string>> = {
  safe_first: "border-gold/45",
  comfort_pool: "border-gold/45",
  counter_enemy: "border-good/45",
  survives_lane: "border-good/45",
  anti_phys_burst: "border-good/45",
  anti_cc: "border-good/45",
  combo_ally: "border-blue/50",
};

interface RankedSuggestionStripProps {
  visible: RankedRecommendation[];
  pending: boolean;
  position: LaneKey;
  mode: RankedPoolMode;
  opponentCount: number;
  hiddenCount: number;
  maxHidden: number;
  cardArtwork: (name: string) => { hero: Hero | undefined; position: string };
  onHide: (name: string) => void;
  onLockedTap: (rank: number) => void;
  onInspect: (hero: RankedRecommendation, rank: number) => void;
}

/** Horizontal hand of up to five ranked suggestion cards. */
export function RankedSuggestionStrip({
  visible,
  pending,
  position,
  mode,
  opponentCount,
  hiddenCount,
  maxHidden,
  cardArtwork,
  onHide,
  onLockedTap,
  onInspect,
}: RankedSuggestionStripProps) {
  const { t } = useLanguage();
  const prevCardKeysRef = useRef<Set<string> | null>(null);
  const currentCardKeys = new Set(
    visible.map((hero, index) =>
      hero.hero_name.startsWith("__PRO_LOCKED_") ? `${position}-${index}-${hero.hero_name}` : `${position}-${hero.hero_name}`,
    ),
  );
  const hasPrevCards = prevCardKeysRef.current !== null;
  const shouldAnimateCard = (key: string) => hasPrevCards && !prevCardKeysRef.current!.has(key);
  useEffect(() => {
    if (visible.length > 0) prevCardKeysRef.current = currentCardKeys;
  });
  return (
    <div className="relative min-h-0 min-w-0 flex-1 [container-type:size]">
    <div className="flex h-full w-full items-end gap-1.5 overflow-x-auto overflow-y-hidden overscroll-x-contain snap-x snap-mandatory lg:items-center lg:gap-3 [scrollbar-width:thin]">
    {visible.length === 0 && pending && (
      <>
        <span role="status" className="sr-only">{t("กำลังเลือกฮีโร่…")}</span>
        {Array.from({ length: 3 }, (_, card) => (
          <div key={card} aria-hidden="true" className={`${HAND_CARD_SIZE} snap-start`}>
            <div className="relative grid h-full w-full place-items-center border border-gold/40 bg-linear-to-br from-panel-2 to-bg text-gold/55 clip-chamfer-sm">
              <span className="pointer-events-none absolute inset-1 border border-gold/20 clip-chamfer-sm" />
              <LaneIcon lane={position} className="size-8 motion-safe:animate-pulse" />
            </div>
          </div>
        ))}
      </>
    )}
    {visible.map((hero, index) => {
      // The server already redacts Pro-only picks (admins and billing-off get them all).
      const locked = hero.hero_name.startsWith("__PRO_LOCKED_");
      const name = displayName(hero.hero_name);
      const featured = index === 0;
      const comfortPick = hero.in_pool && mode !== "off";
      const signal = comfortPick ? t("ตัวถนัด") : hero.is_flex_pick ? t("โยกเลนได้")
        : opponentCount === 0 ? t("พิกต้น {0}%", Math.round(hero.early_safety_pct)) : null;
      const detailLines = cardDetailLines(hero, t);
      const cardKey = locked ? `${position}-${index}-${hero.hero_name}` : `${position}-${hero.hero_name}`;
      const animateCard = shouldAnimateCard(cardKey);
      return (
        <div key={cardKey}
          className={`${HAND_CARD_SIZE} snap-start ${animateCard ? "motion-safe:animate-ai-card-enter" : ""} motion-safe:transition-transform motion-safe:duration-150 motion-safe:lg:hover:-translate-y-0.5 motion-safe:active:scale-[0.97] ${featured ? "drop-shadow-[0_5px_7px_rgba(245,196,81,0.26)]" : ""}`}
          style={animateCard ? { animationDelay: `${index * 35}ms` } : undefined}>
        <article className={`relative flex h-full w-full flex-col justify-between overflow-hidden border bg-panel clip-chamfer-sm surface-card ${featured ? "border-gold/90" : locked ? "border-gold/45" : "border-line-strong"}`}>
          {locked ? (
            <div aria-hidden="true" className="absolute inset-0 bg-linear-to-b from-panel-2 via-panel to-bg">
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_38%,rgba(245,196,81,0.16),transparent_65%)]" />
              <div className="absolute inset-0 opacity-20 [background-image:linear-gradient(to_right,rgba(148,163,196,0.14)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,196,0.14)_1px,transparent_1px)] [background-size:18px_18px]" />
            </div>
          ) : (
            <>
              <div key={hero.hero_name} className="absolute inset-0">
                <HeroPortrait name={hero.hero_name} {...cardArtwork(hero.hero_name)} alt="" />
              </div>
              <span aria-hidden="true" className={`pointer-events-none absolute inset-0 z-10 ring-1 ring-inset ${featured ? "bg-linear-to-b from-gold/20 via-transparent to-transparent ring-gold/40" : "ring-white/10"}`} />
              <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[68%] bg-linear-to-t from-bg via-bg/90 to-transparent" />
            </>
          )}
          <button type="button" aria-label={locked ? t("อันดับ #{0} สำหรับแพ็ก Pro", index + 1) : t("ดูรายละเอียด {0}", name)}
            onClick={() => (locked ? onLockedTap(index + 1) : onInspect(hero, index + 1))}
            className="absolute inset-0 z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold" />
          <div className="pointer-events-none relative z-20 flex min-w-0 items-start justify-between gap-0.5 p-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-0.5">
              <span className={`shrink-0 clip-chamfer-sm px-1 py-0.5 font-mono text-[10px] tabular-nums font-extrabold leading-none ${featured ? "bg-gold text-bg" : "bg-bg/90 text-ink"}`}>#{index + 1}</span>
              {locked ? (
                <span className="inline-flex items-center gap-0.5 whitespace-nowrap clip-chamfer-sm bg-bg/95 px-1 py-0.5 font-display text-[9px] font-bold leading-none text-gold">
                  <Lock className="size-2.5" aria-hidden="true" />Pro
                </span>
              ) : (
                signal && <span title={signal} className={`max-w-14 truncate clip-chamfer-sm bg-bg/95 px-0.5 font-display text-[9px] font-bold leading-tight ${hero.is_flex_pick && !comfortPick ? "text-blue" : "text-gold"}`}>{signal}</span>
              )}
            </div>
            {!locked && (
              <button type="button" disabled={hiddenCount >= maxHidden} onClick={() => onHide(hero.hero_name)}
                aria-label={t("ซ่อน {0} ในเกมนี้", name)} title={t("ซ่อน {0} ในเกมนี้", name)}
                className="pointer-events-auto grid size-8 shrink-0 place-items-center clip-chamfer-sm bg-bg/85 text-ink hover:text-gold focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-45">
                <EyeOff className="size-4" aria-hidden="true" />
              </button>
            )}
          </div>
          {locked ? (
            <div className="pointer-events-none relative z-10 flex flex-1 flex-col items-center justify-center gap-1.5 px-2 pb-3 text-center">
              <span className="grid size-8 place-items-center bg-gold/15 text-gold shadow-[0_0_16px_rgba(245,196,81,0.18)] clip-chamfer-sm">
                <Lock className="size-4" aria-hidden="true" />
              </span>
              <span className="font-display text-xs font-bold text-gold sm:text-sm">{t("สำหรับ Pro")}</span>
              <div aria-hidden="true" className="mt-0.5 flex w-4/5 flex-col gap-1 opacity-35">
                <span className="h-1.5 w-full clip-chamfer-sm bg-muted/50" />
                <span className="mx-auto h-1.5 w-2/3 clip-chamfer-sm bg-muted/40" />
              </div>
            </div>
          ) : (
            <div className="pointer-events-none relative z-10 min-w-0 bg-linear-to-t from-bg via-bg/95 to-transparent px-1.5 pb-1.5 pt-4 sm:px-2 lg:px-3 lg:pb-2.5">
              <h2 title={name} className="truncate font-brand text-sm font-bold leading-tight text-ink sm:text-base lg:text-lg">{name}</h2>
              <p className={`mt-0.5 grid min-h-7 gap-0.5 wrap-break-word border-t pb-0.5 pt-1 text-[10px] leading-snug lg:min-h-8 lg:text-xs ${REASON_DIVIDERS[hero.reason_code] ?? "border-line-strong"}`}>
                {detailLines.map((line, lineIndex) => (
                  <span key={lineIndex} className={line.tone}>{line.text}</span>
                ))}
              </p>
            </div>
          )}
        </article>
        </div>
      );
    })}
    </div>
      {visible.length > 2 && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-linear-to-l from-bg to-transparent lg:hidden" />
      )}
    </div>
  );
}
