import { EyeOff, Lock } from "@keyline-icons/react/sharp";
import { proStarterBaht, proStarterPackage } from "../utils/planCatalog";
import { useId, useRef, useState } from "react";
import type { RankedPoolMode, RankedRecommendation } from "../api/ranked";
import { useLanguage } from "../i18n/language";
import type { Hero } from "../types/draft";
import { displayName } from "../utils/heroNames";
import { formatMatchupReasons } from "../utils/matchupReasons";
import { HeroPortrait } from "./HeroPortrait";
import { Modal } from "./Modal";
import { REASONS } from "./rankedReasons";
import { Button } from "./ui/Button";

export type RankInspection = { hero: RankedRecommendation; rank: number; hasEnemies: boolean; hasAllies: boolean };

/** Joins hero names; Thai gets a space before "และ" and the last name, which Intl.ListFormat omits. */
function formatNameList(items: string[], language: string): string {
  if (language !== "th") return new Intl.ListFormat(language).format(items);
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(" ")} และ ${items[items.length - 1]}`;
}

function stageLabel(verdict: "advantage" | "even" | "disadvantage") {
  if (verdict === "advantage") return { text: "ได้เปรียบ", tone: "border-transparent bg-good/10 text-good" };
  if (verdict === "disadvantage") return { text: "เสียเปรียบ", tone: "border-transparent bg-red/10 text-red" };
  return { text: "สูสี", tone: "border-transparent bg-line text-ink" };
}

const TEAM_FOCUS = "__team__";

export function RankedCardInspect({ inspection, heroData, artPosition, poolMode, isPaid, canHide, onHide, onUpgrade, onClose }: {
  inspection: RankInspection;
  heroData?: Hero;
  artPosition: string;
  poolMode: RankedPoolMode;
  isPaid: boolean;
  canHide: boolean;
  onHide: (name: string) => void;
  onUpgrade: () => void;
  onClose: () => void;
}) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const itemsHeadingId = useId();
  const { hero, rank, hasEnemies, hasAllies } = inspection;
  const name = displayName(hero.hero_name);
  const safety = Math.round(hero.early_safety_pct);
  const matchup = hero.matchup_delta_pct;
  const synergy = hero.synergy_delta_pct;
  const listFmt = { format: (items: string[]) => formatNameList(items, language) };
  const names = listFmt.format(hero.reason_heroes.map(displayName));
  const strongList = (hero.strong_against ?? []).map(displayName);
  const watchList = (hero.watch_out ?? []).map(displayName);
  const synergyList = (hero.synergizes_with ?? []).map(displayName);
  const strongOnBoard = Boolean(hero.strong_against_on_board);
  const enemyMatchups = hero.enemy_matchups ?? [];
  // Trust the server payload: if Pro data arrived (paid, admin, or billing off), show it.
  const unlocked = isPaid || Boolean(hero.power_curve) || (hero.counter_items?.length ?? 0) > 0 || enemyMatchups.length > 0;
  const matchupOptions: { key: string; label: string; sameLane: boolean; hasItem: boolean }[] = [
    ...(hero.team_power_curve
      ? [{ key: TEAM_FOCUS, label: t("ทั้งทีม"), sameLane: false, hasItem: (hero.counter_items?.length ?? 0) > 0 }]
      : []),
    ...enemyMatchups.map((m) => ({
      key: m.opponent, label: displayName(m.opponent), sameLane: Boolean(m.same_lane), hasItem: Boolean(m.counter_item),
    })),
  ];
  const laneFocus = hero.power_curve?.focus_opponent;
  const defaultFocusKey = laneFocus && enemyMatchups.some((m) => m.opponent === laneFocus && m.same_lane)
    ? laneFocus
    : hero.team_power_curve ? TEAM_FOCUS : (enemyMatchups[0]?.opponent ?? TEAM_FOCUS);
  const [focusChoice, setFocusChoice] = useState<{ hero: string; key: string } | null>(null);
  const focusKey = focusChoice && focusChoice.hero === hero.hero_name
    && matchupOptions.some((option) => option.key === focusChoice.key)
    ? focusChoice.key
    : defaultFocusKey;
  const focusedMatchup = enemyMatchups.find((m) => m.opponent === focusKey);
  const focusedReason = focusedMatchup ? formatMatchupReasons(focusedMatchup.reasons, t) : "";
  const activeCurve = focusedMatchup
    ?? (focusKey === TEAM_FOCUS ? (hero.team_power_curve ?? hero.power_curve) : hero.power_curve)
    ?? null;
  const activeItems = focusedMatchup
    ? (focusedMatchup.counter_item ? [focusedMatchup.counter_item] : [])
    : (hero.counter_items ?? []);
  const summaryText = hero.reason_heroes.length === 0 && strongList.length > 0
    ? t(strongOnBoard ? "{0} — ชนะทาง {1}" : "{0} — ชนะทางถ้าศัตรูหยิบ {1}", t(REASONS[hero.reason_code]), listFmt.format(strongList))
    : t(REASONS[hero.reason_code], names);

  return (
    <Modal labelledBy={titleId} className="max-w-sm sm:max-w-xl" initialFocusRef={closeButtonRef} onClose={onClose}>
      {(close) => (
        <>
          <div className="grid min-w-0 items-start gap-4 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
            <header className="flex min-w-0 items-center gap-3 sm:col-span-2">
              <span className="aspect-[3/5] w-12 shrink-0 overflow-hidden border border-gold/45 clip-chamfer-sm">
                <HeroPortrait name={hero.hero_name} hero={heroData} position={artPosition} alt="" />
              </span>
              <div className="min-w-0 flex-1">
                <span className="font-mono text-xs font-bold text-gold">#{rank}</span>
                <h2 id={titleId} className="break-words font-display text-lg leading-tight font-bold text-ink">{name}</h2>
                {(hero.is_flex_pick || (hero.in_pool && poolMode !== "off")) && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {hero.in_pool && poolMode !== "off" && <span className="border border-gold/50 px-1.5 text-xs text-gold">{t("ตัวถนัด")}</span>}
                    {hero.is_flex_pick && <span className="border border-line-strong px-1.5 text-xs text-muted">{t("โยกเลนได้")}</span>}
                  </div>
                )}
              </div>
            </header>
            <div className="grid min-w-0 gap-4">
              <p className="border-y border-line py-2 text-sm text-ink">{summaryText}</p>
              <dl className="grid min-w-0 gap-2.5 text-sm">
                <div className="grid grid-cols-[1fr_auto] gap-1.5">
                  <dt className="text-muted">{t("ความปลอดภัยพิกต้น")}</dt>
                  <dd className="font-mono font-semibold text-gold">{safety}%</dd>
                  <dd className="col-span-2 h-1.5 bg-bg" aria-hidden="true"><div className="h-full bg-gold" style={{ width: `${safety}%` }} /></dd>
                </div>
                {strongList.length > 0 && (
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start justify-between gap-2 border-t border-line pt-2">
                    <dt className="text-muted">{t(strongOnBoard ? "ชนะทางศัตรูที่หยิบแล้ว" : "ชนะทางถ้าศัตรูหยิบ")}</dt>
                    <dd className="min-w-0 wrap-break-word text-right font-semibold text-good">{listFmt.format(strongList)}</dd>
                  </div>
                )}
                {watchList.length > 0 && (
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start justify-between gap-2 border-t border-line pt-2">
                    <dt className="text-muted">{t(hero.watch_out_on_board ? "แพ้ทางศัตรูที่หยิบแล้ว" : "ระวังถ้าศัตรูหยิบ")}</dt>
                    <dd className="min-w-0 wrap-break-word text-right font-semibold text-red">{listFmt.format(watchList)}</dd>
                  </div>
                )}
                {synergyList.length > 0 && (
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start justify-between gap-2 border-t border-line pt-2">
                    <dt className="text-muted">{t(hero.synergizes_with_on_board ? "เข้าขากับเพื่อนที่หยิบแล้ว" : "หยิบคู่ได้ดีกับ")}</dt>
                    <dd className="min-w-0 wrap-break-word text-right font-semibold text-blue">{listFmt.format(synergyList)}</dd>
                  </div>
                )}
                {hasEnemies && (
                  <div className="flex min-w-0 items-center justify-between gap-2 border-t border-line pt-2">
                    <dt className="text-muted">{t("เทียบฝั่งตรงข้าม")}</dt>
                    <dd className={`shrink-0 font-semibold ${matchup >= 3.5 ? "text-good" : matchup <= -3.5 ? "text-red" : "text-ink"}`}>
                      {matchup >= 3.5 ? t("ได้เปรียบ") : matchup <= -3.5 ? t("เสียเปรียบ") : t("สูสี")}
                    </dd>
                  </div>
                )}
                {hasAllies && (
                  <div className="flex min-w-0 items-center justify-between gap-2 border-t border-line pt-2">
                    <dt className="text-muted">{t("เข้าขากับทีมเรา")}</dt>
                    <dd className={`shrink-0 font-semibold ${synergy >= 2.5 ? "text-good" : "text-ink"}`}>
                      {synergy >= 2.5 ? t("เข้ากันดี") : t("ปกติ")}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
            <section className="grid min-w-0 gap-2 border border-gold/30 bg-bg/60 p-3 clip-chamfer-sm">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="font-display text-xs font-bold tracking-wide text-ink">
                  {t("จังหวะเกม Lv.4/10/15")}
                </span>
              </div>
              {!hasEnemies ? (
                <p className="text-[11px] leading-snug text-muted">
                  {t("เลือกฮีโร่ฝั่งตรงข้ามอย่างน้อย 1 ตัวเพื่อดูจังหวะ Lv.4/10/15 และไอเทมแก้ทาง")}
                </p>
              ) : unlocked ? (
                <div className="grid min-w-0 gap-2">
                  {matchupOptions.length > 1 && (
                    <div className="grid min-w-0 gap-1">
                      <span className="text-[11px] text-muted">{t("เทียบกับ")}</span>
                      <div role="group" aria-label={t("เทียบกับ")} className="flex min-w-0 flex-wrap gap-1.5">
                        {matchupOptions.map((option) => {
                          const selected = option.key === focusKey;
                          return (
                            <button
                              key={option.key}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => setFocusChoice({ hero: hero.hero_name, key: option.key })}
                              className={`inline-flex min-h-8 min-w-0 items-center gap-1 whitespace-normal border px-2 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-gold ${selected ? "border-transparent bg-gold/15 text-gold" : "border-transparent bg-line text-ink hover:bg-line-strong"}`}
                            >
                              <span className="min-w-0 break-words">{option.label}</span>
                              {option.hasItem && (
                                <span className="size-1.5 shrink-0 rounded-full bg-gold" title={t("มีไอเทมแก้ทาง")}>
                                  <span className="sr-only">{t("มีไอเทมแก้ทาง")}</span>
                                </span>
                              )}
                              {option.sameLane && <span className="shrink-0 text-[10px] font-normal text-good">{t("เลนเดียวกัน")}</span>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {matchupOptions.length === 1 && focusedMatchup && (
                    <p className="text-[11px] text-muted">{t("เทียบกับ {0}", displayName(focusedMatchup.opponent))}</p>
                  )}
                  {activeCurve && (
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          ["Lv.4", activeCurve.lv4],
                          ["Lv.10", activeCurve.lv10],
                          ["Lv.15", activeCurve.lv15],
                        ] as const
                      ).map(([stage, verdict]) => {
                        const info = stageLabel(verdict);
                        return (
                          <div key={stage} className={`flex flex-col items-center border px-1.5 py-1 text-center ${info.tone}`}>
                            <span className="font-mono text-[10px] font-bold opacity-80">{stage}</span>
                            <span className="text-[11px] font-semibold">{t(info.text)}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {focusedMatchup && focusedReason && (
                    <p className="text-[11px] leading-snug wrap-anywhere text-ink/90">{focusedReason}</p>
                  )}
                  {activeItems.length > 0 && (
                    <div className="grid min-w-0 gap-1.5">
                    <p id={itemsHeadingId} className="text-[11px] font-semibold text-gold">{t("ไอเทมแก้ทาง")}</p>
                    <ul className="grid min-w-0 gap-1.5" aria-labelledby={itemsHeadingId}>
                      {activeItems.map((item) => (
                        <li key={`${item.item_name}-${item.against_hero}`} className="bg-panel px-2.5 py-1.5 text-xs">
                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold text-gold">{item.item_name}</span>
                            <span className="text-[11px] text-muted">{t("แก้ทาง {0}", displayName(item.against_hero))}</span>
                          </div>
                          {item.reason && <p className="mt-0.5 text-[11px] leading-snug text-ink/90">{item.reason}</p>}
                        </li>
                      ))}
                    </ul>
                    </div>
                  )}
                  {focusedMatchup && activeCurve && activeItems.length === 0 && (
                    <p className="text-[11px] leading-snug text-muted">{t("ไม่มีไอเทมที่พลิกผลดวลกับ {0}", displayName(focusedMatchup.opponent))}</p>
                  )}
                  {!activeCurve && activeItems.length === 0 && (
                    <p className="text-[11px] leading-snug text-muted">{t("ยังไม่มีข้อมูลเทียบกับศัตรูที่เลือก")}</p>
                  )}
                </div>
              ) : (
                <div className="relative overflow-hidden border border-line bg-panel/70 p-2.5">
                  <div aria-hidden="true" className="pointer-events-none grid select-none gap-1.5 opacity-45 blur-[3px]">
                    <div className="grid grid-cols-3 gap-1.5 text-center text-[11px]">
                      <span className="border border-good/40 px-1 py-1 text-good">Lv.4</span>
                      <span className="border border-line-strong px-1 py-1 text-ink">Lv.10</span>
                      <span className="border border-red/40 px-1 py-1 text-red">Lv.15</span>
                    </div>
                    <div className="border border-line px-2 py-1 text-[11px] text-gold">Medallion of Troy · Curse of Death</div>
                  </div>
                  <div className="absolute inset-0 flex items-center justify-center bg-bg/40 p-2">
                    <Button
                      type="button"
                      onClick={() => {
                        close();
                        onUpgrade();
                      }}
                      variant="primary" size="sm"
                    >
                      <Lock className="size-3" aria-hidden="true" />
                      {t("ปลดล็อก Pro (เริ่ม {0} บ./{1} วัน)", proStarterBaht(), proStarterPackage().days)}
                    </Button>
                  </div>
                </div>
              )}
            </section>
          </div>
          <footer className="flex min-w-0 flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
            <Button type="button" disabled={!canHide} onClick={() => { onHide(hero.hero_name); close(); }}
>
              <EyeOff className="size-4" aria-hidden="true" />{t("ซ่อนตัวนี้ในเกมนี้")}
            </Button>
            <Button ref={closeButtonRef} type="button" onClick={() => close()} variant="primary">{t("ปิด")}</Button>
          </footer>
        </>
      )}
    </Modal>
  );
}
