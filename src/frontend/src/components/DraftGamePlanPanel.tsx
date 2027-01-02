import { Lock } from "@keyline-icons/react/sharp";
import { useEffect, useId, useRef, useState } from "react";
import { postJson } from "../api/client";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { trackTelemetryEvent } from "../utils/telemetry";
import { EMPTY_GLOBAL_BANS, LANE_SHORT } from "../utils/draft";
import { proStarterBaht, proStarterPackage, usePlanCatalog } from "../utils/planCatalog";
import { displayName } from "../utils/heroNames";
import { formatMatchupReasons } from "../utils/matchupReasons";
import { navigateTo } from "../utils/navigation";
import { HeroPortrait } from "./HeroPortrait";
import { Button } from "./ui/Button";

type Side = "blue" | "red";
type Phase = "early" | "mid" | "late";
type Advantage = "ally" | "enemy" | "even";
type Archetype = "wombo_combo" | "dive_mobility" | "poke_siege" | "hyper_sustain" | "balanced";
type ComboKind = "chain_control" | "follow_up" | "protect_carry" | "coordinate";
type LaneEdge = "strong" | "weak" | "even" | "unassigned";
type AlertKind = "anti_heal" | "cleanse" | "suppress" | "physical_defense" | "magic_defense";
type MacroStatus = "advantage" | "caution" | "even";

interface MacroCall {
  kind:
    | "mid_prio"
    | "river_control"
    | "jungle_invade"
    | "first_objective"
    | "split_push"
    | "objective_setup"
    | "global_pressure";
  status: MacroStatus;
  headline: string;
  detail: string;
  heroes: string[];
}

interface GamePlanItemTip {
  hero: string;
  opponent: string;
  item: string;
  reason: string;
}

export interface GamePlan {
  tempo: { phase: Phase; advantage: Advantage }[];
  timing_advice: string;
  ally_archetype: Archetype;
  enemy_archetype: Archetype;
  teamfight_plan: string;
  combos: { heroes: [string, string]; kind: ComboKind; note?: string | null }[];
  lanes: { lane: LaneKey; ally: string | null; enemy: string | null; edge: LaneEdge; reasons?: string[] }[];
  alerts: { kind: AlertKind; heroes: string[] }[];
  item_tips?: GamePlanItemTip[];
  early_macro?: MacroCall[];
  mid_late_macro?: MacroCall[];
  /** Only the free preview came back: sign in first, or the weekly Free quota is used up. */
  locked?: "sign_in" | "quota" | null;
  quota?: { used: number; limit: number; reset_at: number } | null;
}

interface DraftGamePlanPanelProps {
  bluePicks: string[];
  redPicks: string[];
  blueBans: string[];
  redBans: string[];
  pickLanes: Record<string, LaneKey>;
  heroMap: Map<string, Hero>;
  blueName?: string;
  redName?: string;
  onSignIn?: () => void;
  isPaidUser: boolean;
  /** Optional custom loader (e.g., unmetered Live Room game plan over WebSocket). */
  loadPlan?: (perspective: Side, lang: string, signal: AbortSignal) => Promise<GamePlan>;
}

const PHASE_LABEL: Record<Phase, string> = {
  early: "ต้นเกม",
  mid: "กลางเกม",
  late: "เลทเกม",
};

const ADVANTAGE: Record<Advantage, string> = {
  ally: "เราได้เปรียบ",
  enemy: "อีกฝั่งได้เปรียบ",
  even: "สูสี",
};

const STYLE: Record<Archetype, string> = {
  wombo_combo: "คอมโบไฟต์หมู่",
  dive_mobility: "ล้วงแนวหลัง",
  poke_siege: "โป๊ก / ตอดป้อม",
  hyper_sustain: "ยื้อไฟต์",
  balanced: "สมดุล",
};

const COMBO: Record<ComboKind, string> = {
  chain_control: "ให้ {0} เปิด แล้ว {1} ต่อ CC",
  follow_up: "{0} เปิดไฟต์ แล้ว {1} เข้าตาม",
  protect_carry: "{0} เก็บสกิลไว้ช่วย {1} ตอนโดนเข้าถึง",
  coordinate: "เดินเกมคู่กัน โฟกัสเป้าเดียวกัน",
};

const EDGE: Record<LaneEdge, string> = {
  strong: "ได้เปรียบ · เล่นบุกได้",
  weak: "เสียเปรียบ · เล่นเซฟ",
  even: "สูสี",
  unassigned: "เลนยังไม่ชัด",
};

const THREAT: Record<AlertKind, string> = {
  anti_heal: "ควรออกตัดเลือด (Curse of Death / Soul Scroll)",
  cleanse: "โรมเก็บ Cleanse ไว้ล้าง CC",
  suppress: "ระวังสกิลจับล็อก (Cleanse ล้างไม่ได้) รอให้อีกฝั่งใช้ก่อนค่อยเข้า",
  physical_defense: "ดาเมจกายภาพหนัก แนวหน้าควรเร่งเกราะกายภาพ",
  magic_defense: "ดาเมจเวทหนัก แนวหน้าควรเร่งต้านเวท",
};

const FEEDBACK_REASONS = [
  { id: "lanes", label: "เลนไม่ตรง" },
  { id: "tempo", label: "เทมโปไม่ตรง" },
  { id: "generic", label: "คำแนะนำกว้างไป" },
] as const;

const MACRO_STATUS_LABEL: Record<MacroStatus, string> = {
  advantage: "ได้เปรียบ",
  caution: "ระวัง",
  even: "สูสี",
};
const MACRO_STATUS_DOT: Record<MacroStatus, string> = {
  advantage: "bg-good",
  caution: "bg-red",
  even: "bg-dim",
};
const MACRO_STATUS_TEXT: Record<MacroStatus, string> = {
  advantage: "text-good",
  caution: "text-red",
  even: "text-muted",
};

// Sections are groups on the panel, split by a thin rule: no boxes inside the card (DESIGN.md "Cards").
const SECTION = "grid min-w-0 content-start gap-2 border-t border-line/60 pt-3 first:border-t-0 first:pt-0";
const SECTION_TITLE = "font-display text-[15px] leading-snug font-bold text-ink";

function PlanHero({ name, hero, portraitOnly = false }: { name: string; hero?: Hero; portraitOnly?: boolean }) {
  const label = displayName(name);
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="size-5 shrink-0 overflow-hidden" title={portraitOnly ? label : undefined}>
        <HeroPortrait name={name} hero={hero} alt={portraitOnly ? label : ""} />
      </span>
      {!portraitOnly && <span className="min-w-0 wrap-anywhere">{label}</span>}
    </span>
  );
}

function MacroSection({
  title,
  calls,
  heroMap,
  t,
}: {
  title: string;
  calls?: MacroCall[];
  heroMap: Map<string, Hero>;
  t: ReturnType<typeof useLanguage>["t"];
}) {
  if (!calls?.length) return null;
  return (
    <div className={SECTION}>
      <h3 className={SECTION_TITLE}>{title}</h3>
      <ul className="grid min-w-0">
        {calls.map(({ kind, status, headline, detail, heroes }) => (
          <li key={kind} className="flex min-w-0 gap-2.5 border-b border-line/50 py-2 last:border-b-0">
            <span className={`mt-[7px] size-2 shrink-0 rounded-full ${MACRO_STATUS_DOT[status]}`} aria-hidden="true" />
            <div className="grid min-w-0 flex-1 gap-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <h4 className="min-w-0 wrap-anywhere font-bold">{headline}</h4>
                {status !== "even" && (
                  <span className={`shrink-0 text-xs font-semibold ${MACRO_STATUS_TEXT[status]}`}>
                    {t(MACRO_STATUS_LABEL[status])}
                  </span>
                )}
                {heroes.length > 0 && (
                  <div className="flex min-w-0 flex-wrap gap-1">
                    {heroes.map((hero) => <PlanHero key={hero} name={hero} hero={heroMap.get(hero)} portraitOnly />)}
                  </div>
                )}
              </div>
              <p className="min-w-0 wrap-anywhere text-muted">{detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DraftGamePlanPanel({
  bluePicks, redPicks, blueBans, redBans, pickLanes, heroMap, blueName, redName, onSignIn, isPaidUser, loadPlan,
}: DraftGamePlanPanelProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [side, setSide] = useState<Side>("blue");
  const [results, setResults] = useState(() => new Map<string, GamePlan | null>());
  const catalog = usePlanCatalog();
  const { limits } = catalog;
  const gamePlanLimit = limits.free_weekly_game_plan;
  const [feedback, setFeedback] = useState<{ key: string; rating: "up" | "down"; reason?: string } | null>(null);
  const lanes = Object.entries(pickLanes)
    .filter(([hero]) => bluePicks.includes(hero) || redPicks.includes(hero))
    .sort(([first], [second]) => first.localeCompare(second));
  const request = JSON.stringify({
    blue_picks: bluePicks,
    red_picks: redPicks,
    blue_bans: blueBans.filter((hero) => hero.trim().length > 0),
    red_bans: redBans.filter((hero) => hero.trim().length > 0),
    pick_lanes: Object.fromEntries(lanes),
    perspective: side,
    lang: language,
  });
  const requestKey = `${isPaidUser}:${Boolean(loadPlan)}:${request}`;
  const plan = results.get(requestKey);
  const loading = plan === undefined;
  const activeFeedback = feedback?.key === requestKey ? feedback : null;
  const locked = plan?.locked ?? null;
  const offer = locked === "sign_in" && onSignIn ? "sign_in" : "plans";
  const shownOffer = useRef<string | null>(null);

  useEffect(() => {
    // Loading another perspective is still part of the same lock.
    if (!plan || shownOffer.current === locked) return;
    shownOffer.current = locked;
    if (!locked) return;
    captureAnalyticsEvent("plans_cta_shown", { source: "game_plan", reason: locked, offer });
    trackTelemetryEvent("plans_cta_shown", 1, false);
  }, [locked, offer, plan]);

  const openOffer = () => {
    captureAnalyticsEvent("plans_cta_clicked", { source: "game_plan", reason: locked, offer });
    trackTelemetryEvent("plans_cta_clicked", 1, false);
    if (offer === "sign_in" && onSignIn) onSignIn();
    else navigateTo("/plans");
  };

  const submitFeedback = (rating: "up" | "down", reason?: string) => {
    if (!plan) return;
    if (feedback?.key === requestKey && feedback.rating === rating && feedback.reason === reason) return;
    const isInitialVote = !(feedback?.key === requestKey && feedback.rating === rating);
    setFeedback({ key: requestKey, rating, reason });
    if (isInitialVote) {
      trackTelemetryEvent(rating === "up" ? "game_plan_vote_up" : "game_plan_vote_down");
    }
    captureAnalyticsEvent("game_plan_feedback", {
      rating,
      reason: reason ?? null,
      perspective: side,
      ally_archetype: plan.ally_archetype,
      enemy_archetype: plan.enemy_archetype,
      blue_picks: bluePicks.join(","),
      red_picks: redPicks.join(","),
    });
  };

  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    const storeResult = (value: GamePlan | null) => {
      if (!controller.signal.aborted) setResults((previous) => new Map(previous).set(requestKey, value));
    };
    const fetchPromise = loadPlan
      ? loadPlan(side, language, controller.signal)
      : postJson<GamePlan>("/draft/game-plan", JSON.parse(request), controller.signal);
    void fetchPromise
      .then(storeResult)
      .catch(() => storeResult(null));
    return () => controller.abort();
  }, [language, loadPlan, loading, request, requestKey, side]);

  return (
    <section aria-labelledby={titleId} aria-busy={loading}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
      <header className="flex shrink-0 flex-wrap items-end justify-between gap-x-3 gap-y-1 border-b border-line px-2.5 pt-2 sm:px-3">
        <h2 id={titleId} className="inline-flex items-baseline gap-2 pb-2 font-display text-[15px] font-bold text-ink">
          {t("แผนการเล่น")}
          <span className="text-xs font-semibold text-dim">Beta</span>
        </h2>
        <div role="group" aria-label={t("เลือกฝั่งที่ต้องการดู")} className="inline-flex min-w-0 max-w-full">
          {(["blue", "red"] as const).map((value) => {
            const name = (value === "blue" ? blueName : redName)?.trim();
            const customName = name && name.toUpperCase() !== EMPTY_GLOBAL_BANS.teamAName &&
              name.toUpperCase() !== EMPTY_GLOBAL_BANS.teamBName ? name : undefined;
            const label = customName
              ? t(value === "blue" ? "น้ำเงิน" : "แดง")
              : t(value === "blue" ? "ฝั่งน้ำเงิน" : "ฝั่งแดง");
            return (
              <button key={value} type="button" aria-pressed={side === value} onClick={() => setSide(value)}
                aria-label={customName ? `${label} · ${customName}` : undefined} title={customName}
                className={`relative inline-flex min-h-9 min-w-0 items-center gap-1 px-2.5 font-display text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                  side !== value ? "text-muted hover:text-ink"
                    : `after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 ${value === "blue" ? "text-blue after:bg-blue" : "text-red after:bg-red"}`
                }`}>
                <span className="shrink-0">{label}</span>
                {customName && <span className="min-w-0 max-w-[140px] truncate">· {customName}</span>}
              </button>
            );
          })}
        </div>
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-3">
        {loading ? (
          <p role="status" className="py-5 text-center text-sm text-muted">{t("กำลังเตรียมแผนการเล่น…")}</p>
        ) : !plan ? (
          <div role="status" className="flex flex-col items-center gap-2 py-5 text-sm text-muted">
            <p>{t("โหลดแผนการเล่นไม่สำเร็จ")}</p>
            <Button size="sm" onClick={() => setResults((previous) => {
              const next = new Map(previous);
              next.delete(requestKey);
              return next;
            })}>{t("ลองอีกครั้ง")}</Button>
          </div>
        ) : (
          <div className="grid min-w-0 gap-3 text-sm leading-relaxed wrap-anywhere text-ink">
            <div className={SECTION}>
              <h3 className={SECTION_TITLE}>{t("จังหวะเกม")}</h3>
              <div className="grid grid-cols-3 gap-3">
                {plan.tempo.map(({ phase, advantage }) => (
                  <div key={phase} className={`grid min-w-0 gap-0.5 border-t-2 pt-1 ${
                    advantage === "ally" ? "border-good" : advantage === "enemy" ? "border-red" : "border-line-strong"
                  }`}>
                    <span className="font-semibold text-muted">{t(PHASE_LABEL[phase])}</span>
                    <span className={advantage === "ally" ? "text-good" : advantage === "enemy" ? "text-red" : "text-ink"}>
                      {t(ADVANTAGE[advantage])}
                    </span>
                  </div>
                ))}
              </div>
              <p>{plan.timing_advice}</p>
            </div>
            {locked && (
              <div className={SECTION}>
                <h3 className={`inline-flex items-center gap-1.5 ${SECTION_TITLE}`}>
                  <Lock className="size-4 shrink-0 text-gold" aria-hidden="true" />
                  {locked === "quota" ? t("ใช้แผนการเล่นฟรีครบสัปดาห์นี้แล้ว") : t("เข้าสู่ระบบเพื่อดูแผนเต็ม")}
                </h3>
                <p className="text-muted">
                  {locked === "quota"
                    ? t("ครบ {0} เกม (รีเซ็ตจันทร์) · Pro ไม่จำกัด {1} บ./{2} วัน",
                      plan.quota?.limit ?? gamePlanLimit, proStarterBaht(catalog), proStarterPackage(catalog).days)
                    : t("ฟรีดูได้ {0} เกม/สัปดาห์", gamePlanLimit)}
                </p>
                <p className="text-xs text-dim">{t("แผนเต็มมีมาโคร วิธีเล่นทีมไฟต์ คู่คอมโบ เทียบเลน และไอเทมแก้ทาง")}</p>
                <Button variant="primary" size="sm" className="justify-self-start" onClick={openOffer}>
                  {offer === "sign_in" ? t("เข้าสู่ระบบ") : t("ดูแพ็ก")}
                </Button>
              </div>
            )}
            <MacroSection title={t("มาโครต้นเกม (Lv 1–4)")} calls={plan.early_macro} heroMap={heroMap} t={t} />
            <MacroSection title={t("มาโครกลาง–ท้ายเกม")} calls={plan.mid_late_macro} heroMap={heroMap} t={t} />
            <div className={SECTION}>
              <h3 className={SECTION_TITLE}>{t("วิธีเล่นทีมไฟต์")}</h3>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted">
                <span>{t("ทีมเรา · {0}", t(STYLE[plan.ally_archetype]))}</span>
                <span>{t("อีกฝั่ง · {0}", t(STYLE[plan.enemy_archetype]))}</span>
              </div>
              {plan.teamfight_plan && <p>{plan.teamfight_plan}</p>}
            </div>
            {plan.combos.length > 0 && (
              <div className={SECTION}>
                <h3 className={SECTION_TITLE}>{t("คู่คอมโบ")}</h3>
                <ul className="grid gap-1.5">
                  {plan.combos.map(({ heroes, kind, note }) => (
                    <li key={heroes.join("|")} className="min-w-0 wrap-anywhere border-b border-line/50 pb-1.5 last:border-b-0 last:pb-0">
                      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 font-bold">
                        <PlanHero name={heroes[0]} hero={heroMap.get(heroes[0])} />
                        <span className="text-muted">+</span>
                        <PlanHero name={heroes[1]} hero={heroMap.get(heroes[1])} />
                      </p>
                      <p className="text-muted">{note || t(COMBO[kind], ...heroes.map(displayName))}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {plan.lanes.length > 0 && <div className={SECTION}>
              <h3 className={SECTION_TITLE}>{t("แต่ละเลน")}</h3>
              <ul className="grid gap-1">
                {plan.lanes.map(({ lane, ally, enemy, edge, reasons }) => {
                  const laneReason = edge === "unassigned" ? "" : formatMatchupReasons(reasons, t);
                  return (
                    <li key={lane} className="grid min-w-0 gap-0.5 border-b border-line/50 py-1.5 last:border-b-0">
                      <div className="flex min-w-0 flex-wrap justify-between gap-x-2">
                        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                          <strong className="text-muted">{LANE_SHORT[lane][language]}</strong>
                          {ally ? <PlanHero name={ally} hero={heroMap.get(ally)} /> : "–"}
                          <span className="text-muted">/</span>
                          {enemy ? <PlanHero name={enemy} hero={heroMap.get(enemy)} /> : "–"}
                        </span>
                        <span className={`min-w-0 wrap-anywhere ${edge === "strong" ? "text-good" : edge === "weak" ? "text-red" : "text-muted"}`}>
                          {t(EDGE[edge])}
                        </span>
                      </div>
                      {laneReason && (
                        <p className="text-xs leading-snug wrap-anywhere text-muted">{laneReason}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>}
            {(plan.alerts.length > 0 || (plan.item_tips?.length ?? 0) > 0) && (
              <div className={SECTION}>
                <h3 className={SECTION_TITLE}>{t("สิ่งที่ต้องระวัง")}</h3>
                <ul className="grid gap-1.5">
                  {plan.alerts.map(({ kind, heroes }) => (
                    <li key={kind} className="min-w-0 wrap-anywhere border-b border-line/50 pb-1.5 last:border-b-0 last:pb-0">
                      <p>{t(THREAT[kind])}</p>
                      {heroes.length > 0 && (
                        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted">
                          {heroes.map((hero) => <PlanHero key={hero} name={hero} hero={heroMap.get(hero)} />)}
                        </p>
                      )}
                    </li>
                  ))}
                  {plan.item_tips?.map(({ hero, opponent, item, reason }) => (
                    <li
                      key={`${hero}|${opponent}|${item}`}
                      className="min-w-0 wrap-anywhere border-b border-line/50 pb-1.5 last:border-b-0 last:pb-0"
                    >
                      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 font-semibold">
                        <PlanHero name={hero} hero={heroMap.get(hero)} />
                        <span className="text-gold">{item}</span>
                        <span className="text-muted">vs</span>
                        <PlanHero name={opponent} hero={heroMap.get(opponent)} />
                      </p>
                      {language === "th" && reason && <p className="text-muted">{reason}</p>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {plan.quota && !locked && (
              <p className="text-xs text-dim">
                {t("แผนฟรีสัปดาห์นี้ {0}/{1} · Pro ไม่จำกัด", plan.quota.used, plan.quota.limit)}
              </p>
            )}
            {!locked && <div className="grid min-w-0 gap-2 border-t border-line/60 pt-3 text-xs">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="text-muted">{t("แผนการเล่นนี้ตรงไหม?")}</span>
                {activeFeedback ? (
                  <span role="status" className="font-semibold text-good">{t("ขอบคุณสำหรับฟีดแบ็ก")}</span>
                ) : (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button size="sm" onClick={() => submitFeedback("up")}>{t("ตรง")}</Button>
                    <Button size="sm" onClick={() => submitFeedback("down")}>{t("ยังไม่ตรง")}</Button>
                  </div>
                )}
              </div>
              {activeFeedback?.rating === "down" && !activeFeedback.reason && (
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="text-muted">{t("ติดตรงไหน?")}</span>
                  {FEEDBACK_REASONS.map(({ id, label }) => (
                    <Button key={id} size="sm" onClick={() => submitFeedback("down", id)}>
                      {t(label)}
                    </Button>
                  ))}
                </div>
              )}
            </div>}
          </div>
        )}
      </div>
    </section>
  );
}
