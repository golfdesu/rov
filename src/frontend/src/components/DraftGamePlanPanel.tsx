import { ClipboardList, Lock } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { postJson } from "../api/client";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { EMPTY_GLOBAL_BANS, LANE_SHORT } from "../utils/draft";
import { FREE_WEEKLY_GAME_PLAN_LIMIT } from "../utils/gamePlanQuota";
import { displayName } from "../utils/heroNames";
import { navigateTo } from "../utils/navigation";
import { HeroPortrait } from "./HeroPortrait";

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

interface GamePlan {
  tempo: { phase: Phase; advantage: Advantage }[];
  timing_advice: string;
  ally_archetype: Archetype;
  enemy_archetype: Archetype;
  teamfight_plan: string;
  combos: { heroes: [string, string]; kind: ComboKind; note?: string | null }[];
  lanes: { lane: LaneKey; ally: string | null; enemy: string | null; edge: LaneEdge }[];
  alerts: { kind: AlertKind; heroes: string[] }[];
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

const MACRO_STATUS_LABEL: Record<MacroStatus, string> = {
  advantage: "ได้เปรียบ",
  caution: "ระวัง",
  even: "สูสี",
};
const MACRO_STATUS_STYLE: Record<MacroStatus, string> = {
  advantage: "border-good/45 bg-good/10 text-good",
  caution: "border-red/45 bg-red/10 text-red",
  even: "border-line text-muted",
};

const SECTION = "grid min-w-0 content-start gap-2 border border-line bg-bg px-3 py-2.5";
const SECTION_TITLE = "font-display text-base leading-snug font-bold text-gold";

function PlanHero({ name, hero, portraitOnly = false }: { name: string; hero?: Hero; portraitOnly?: boolean }) {
  const label = displayName(name);
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="size-5 shrink-0 overflow-hidden" title={portraitOnly ? label : undefined}>
        <HeroPortrait name={name} hero={hero} alt={portraitOnly ? label : ""} className="border border-line" />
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
      <ul className="grid min-w-0 gap-1.5">
        {calls.map(({ kind, status, headline, detail, heroes }) => (
          <li key={kind} className="grid min-w-0 gap-1 border border-line px-2 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className={`shrink-0 rounded-full border px-1.5 py-0.5 text-xs leading-none font-bold ${MACRO_STATUS_STYLE[status]}`}>
                {t(MACRO_STATUS_LABEL[status])}
              </span>
              <h4 className="min-w-0 wrap-anywhere font-bold">{headline}</h4>
              {heroes.length > 0 && (
                <div className="flex min-w-0 flex-wrap gap-1">
                  {heroes.map((hero) => <PlanHero key={hero} name={hero} hero={heroMap.get(hero)} portraitOnly />)}
                </div>
              )}
            </div>
            <p className="min-w-0 wrap-anywhere text-muted">{detail}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DraftGamePlanPanel({
  bluePicks, redPicks, blueBans, redBans, pickLanes, heroMap, blueName, redName, onSignIn, isPaidUser,
}: DraftGamePlanPanelProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [side, setSide] = useState<Side>("blue");
  const [results, setResults] = useState(() => new Map<string, GamePlan | null>());
  const [feedback, setFeedback] = useState<{ key: string; rating: "up" | "down" } | null>(null);
  const lanes = Object.entries(pickLanes)
    .filter(([hero]) => bluePicks.includes(hero) || redPicks.includes(hero))
    .sort(([first], [second]) => first.localeCompare(second));
  const request = JSON.stringify({
    blue_picks: bluePicks,
    red_picks: redPicks,
    blue_bans: blueBans,
    red_bans: redBans,
    pick_lanes: Object.fromEntries(lanes),
    perspective: side,
    lang: language,
  });
  const requestKey = `${isPaidUser}:${request}`;
  const plan = results.get(requestKey);
  const loading = plan === undefined;
  const activeFeedback = feedback?.key === requestKey ? feedback.rating : null;
  const locked = plan?.locked ?? null;
  const offer = locked === "sign_in" && onSignIn ? "sign_in" : "plans";
  const shownOffer = useRef<string | null>(null);

  useEffect(() => {
    // Loading another perspective is still part of the same lock.
    if (!plan || shownOffer.current === locked) return;
    shownOffer.current = locked;
    if (!locked) return;
    captureAnalyticsEvent("plans_cta_shown", { source: "game_plan", reason: locked, offer });
  }, [locked, offer, plan]);

  const openOffer = () => {
    captureAnalyticsEvent("plans_cta_clicked", { source: "game_plan", reason: locked, offer });
    if (offer === "sign_in" && onSignIn) onSignIn();
    else navigateTo("/plans");
  };

  const submitFeedback = (rating: "up" | "down") => {
    if (!plan) return;
    setFeedback({ key: requestKey, rating });
    captureAnalyticsEvent("game_plan_feedback", {
      rating,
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
    void postJson<GamePlan>("/draft/game-plan", JSON.parse(request), controller.signal)
      .then(storeResult)
      .catch(() => storeResult(null));
    return () => controller.abort();
  }, [loading, request, requestKey]);

  return (
    <section aria-labelledby={titleId} aria-busy={loading}
      className="flex min-h-0 min-w-0 flex-1 flex-col border border-line bg-panel">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line px-2.5 py-2 sm:px-3">
        <h2 id={titleId} className="inline-flex items-center gap-1.5 font-display text-base font-bold text-ink">
          <ClipboardList className="size-4 shrink-0 text-gold" aria-hidden="true" />
          {t("แผนการเล่น")}
          <span className="border border-gold/45 bg-gold/10 px-1.5 py-0.5 font-mono text-[10px] leading-none font-bold tracking-wider text-gold">
            BETA
          </span>
        </h2>
        <div role="group" aria-label={t("เลือกฝั่งที่ต้องการดู")} className="inline-flex min-w-0 max-w-full gap-1">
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
                className={`inline-flex min-h-8 min-w-0 items-center gap-1 border px-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-gold ${
                  side !== value ? "border-line text-muted hover:text-ink"
                    : value === "blue" ? "border-blue/65 bg-blue/15 text-blue" : "border-red/65 bg-red/15 text-red"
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
            <button type="button" onClick={() => setResults((previous) => {
              const next = new Map(previous);
              next.delete(requestKey);
              return next;
            })}
              className="min-h-8 border border-line-strong px-3 text-ink">{t("ลองอีกครั้ง")}</button>
          </div>
        ) : (
          <div className="grid min-w-0 gap-2 text-sm leading-relaxed wrap-anywhere text-ink">
            <div className={SECTION}>
              <h3 className={SECTION_TITLE}>{t("จังหวะเกม")}</h3>
              <div className="grid grid-cols-3 gap-1.5">
                {plan.tempo.map(({ phase, advantage }) => (
                  <div key={phase} className="grid min-w-0 gap-0.5 border border-line px-1.5 py-1">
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
              <div className="grid min-w-0 content-start gap-2 border border-gold/50 bg-gold/5 px-3 py-2.5">
                <h3 className="inline-flex items-center gap-1.5 font-display text-base leading-snug font-bold text-gold">
                  <Lock className="size-4 shrink-0" aria-hidden="true" />
                  {locked === "quota" ? t("ใช้แผนการเล่นฟรีครบสัปดาห์นี้แล้ว") : t("เข้าสู่ระบบเพื่อดูแผนเต็ม")}
                </h3>
                <p className="text-muted">
                  {locked === "quota"
                    ? t("ครบ {0} เกมแล้ว รีเซ็ตวันจันทร์ · Pro ดูแผนเต็มได้ไม่จำกัด เริ่ม 19 บ./7 วัน",
                      plan.quota?.limit ?? FREE_WEEKLY_GAME_PLAN_LIMIT)
                    : t("บัญชีฟรีดูแผนเต็มได้สัปดาห์ละ {0} เกม", FREE_WEEKLY_GAME_PLAN_LIMIT)}
                </p>
                <p className="text-xs text-dim">{t("แผนเต็มมีมาโคร วิธีเล่นทีมไฟต์ คู่คอมโบ เทียบเลน และไอเทมแก้ทาง")}</p>
                <button type="button" onClick={openOffer}
                  className="min-h-9 justify-self-start border border-gold bg-gold px-3 text-sm font-bold text-bg hover:bg-gold/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold">
                  {offer === "sign_in" ? t("เข้าสู่ระบบ") : t("ดูแพ็ก")}
                </button>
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
                    <li key={heroes.join("|")} className="min-w-0 wrap-anywhere">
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
              <h3 className={SECTION_TITLE}>{t("เทียบความได้เปรียบรายเลน")}</h3>
              <ul className="grid gap-1">
                {plan.lanes.map(({ lane, ally, enemy, edge }) => (
                  <li key={lane} className="flex min-w-0 flex-wrap justify-between gap-x-2 border-b border-line py-0.5 last:border-b-0">
                    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                      <strong className="text-muted">{LANE_SHORT[lane][language]}</strong>
                      {ally ? <PlanHero name={ally} hero={heroMap.get(ally)} /> : "–"}
                      <span className="text-muted">/</span>
                      {enemy ? <PlanHero name={enemy} hero={heroMap.get(enemy)} /> : "–"}
                    </span>
                    <span className={`min-w-0 wrap-anywhere ${edge === "strong" ? "text-good" : edge === "weak" ? "text-red" : "text-muted"}`}>
                      {t(EDGE[edge])}
                    </span>
                  </li>
                ))}
              </ul>
            </div>}
            {plan.alerts.length > 0 && (
              <div className={SECTION}>
                <h3 className={SECTION_TITLE}>{t("ไอเทมแก้ทาง & จุดระวัง")}</h3>
                <ul className="grid gap-1.5">
                  {plan.alerts.map(({ kind, heroes }) => (
                    <li key={kind} className="min-w-0 wrap-anywhere">
                      <p>{t(THREAT[kind])}</p>
                      {heroes.length > 0 && (
                        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted">
                          {heroes.map((hero) => <PlanHero key={hero} name={hero} hero={heroMap.get(hero)} />)}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {plan.quota && !locked && (
              <p className="text-xs text-dim">
                {t("แผนการเล่นฟรีสัปดาห์นี้ {0}/{1} เกม · Pro ไม่จำกัด", plan.quota.used, plan.quota.limit)}
              </p>
            )}
            {!locked && <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border border-line bg-bg px-3 py-2 text-xs">
              <span className="text-muted">{t("แผนการเล่นนี้ตรงไหม?")}</span>
              {activeFeedback ? (
                <span role="status" className="font-semibold text-good">{t("ขอบคุณสำหรับฟีดแบ็ก")}</span>
              ) : (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => submitFeedback("up")}
                    className="min-h-7 border border-line-strong px-2.5 font-semibold text-ink transition-colors hover:border-good/60 hover:text-good focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    {t("ตรง")}
                  </button>
                  <button
                    type="button"
                    onClick={() => submitFeedback("down")}
                    className="min-h-7 border border-line-strong px-2.5 font-semibold text-muted transition-colors hover:border-red/60 hover:text-red focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    {t("ยังไม่ตรง")}
                  </button>
                </div>
              )}
            </div>}
          </div>
        )}
      </div>
    </section>
  );
}
