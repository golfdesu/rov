import { ClipboardList, Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, postJson } from "../api/client";
import { useLanguage } from "../i18n/language";
import type { Hero, LaneKey } from "../types/draft";
import { EMPTY_GLOBAL_BANS, LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { handleSpaLinkClick } from "../utils/navigation";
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
  kind: "mid_prio" | "river_control" | "jungle_invade" | "first_objective";
  status: MacroStatus;
  headline: string;
  detail: string;
  heroes: string[];
}

interface CoachQuota {
  daily_limit: number;
  remaining_today: number;
  reset_at: number;
}

interface CoachResponse extends CoachQuota {
  brief: {
    headline: string;
    win_condition: string;
    early_game: string;
    mid_late_game: string;
    teamfight_plan: string;
    counter_items: string;
  };
  cached: boolean;
}

const COACH_BRIEF_FIELDS = [
  ["win_condition", "ทางชนะ"],
  ["early_game", "ต้นเกม"],
  ["mid_late_game", "กลางถึงเลทเกม"],
  ["teamfight_plan", "วิธีเล่นทีมไฟต์"],
  ["counter_items", "ไอเทมรับมือ"],
] as const;

type CoachBrief = CoachResponse["brief"];
type StoredBrief = [draftKey: string, brief: CoachBrief];
const COACH_STORAGE_LIMIT = 8;
const COACH_BRIEF_VERSION = 4;

function readCoachBriefs(storageKey: string): StoredBrief[] {
  try {
    const entries: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(entries)) return [];
    return entries.filter((entry): entry is StoredBrief => (
      Array.isArray(entry) &&
      typeof entry[0] === "string" &&
      typeof entry[1]?.headline === "string" &&
      COACH_BRIEF_FIELDS.every(([field]) => typeof entry[1][field] === "string")
    ));
  } catch {
    return [];
  }
}

function saveCoachBrief(storageKey: string, draftKey: string, brief: CoachBrief): void {
  try {
    const previous = readCoachBriefs(storageKey).filter(([key]) => key !== draftKey);
    sessionStorage.setItem(storageKey, JSON.stringify([[draftKey, brief], ...previous].slice(0, COACH_STORAGE_LIMIT)));
  } catch {
    // The loaded brief remains readable when browser storage is unavailable.
  }
}

interface GamePlan {
  tempo: { phase: Phase; advantage: Advantage }[];
  timing_advice: string;
  ally_archetype: Archetype;
  enemy_archetype: Archetype;
  teamfight_plan: string;
  combos: { heroes: [string, string]; kind: ComboKind }[];
  lanes: { lane: LaneKey; ally: string | null; enemy: string | null; edge: LaneEdge }[];
  alerts: { kind: AlertKind; heroes: string[] }[];
  early_macro?: MacroCall[];
  coach_brief?: CoachQuota | null;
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
  coachAccountId?: number;
  onOpenAuthModal?: () => void;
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
  anti_heal: "ควรออกตัดเลือด (Curse of Death / Tome of the Reaper)",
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

function CoachBriefCard({
  request, draftKey, quota, accountId, onOpenAuthModal,
}: {
  request: string;
  draftKey: string;
  quota: CoachQuota;
  accountId?: number;
  onOpenAuthModal?: () => void;
}) {
  const { language, t } = useLanguage();
  const storageKey = accountId === undefined ? null : `minidraft_coach_brief_v1:${accountId}`;
  const [brief, setBrief] = useState<CoachBrief | null>(() => (
    storageKey && quota.daily_limit > 0 ? readCoachBriefs(storageKey).find(([key]) => key === draftKey)?.[1] ?? null : null
  ));
  const [remaining, setRemaining] = useState(quota.remaining_today);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ code: string; seconds?: number; resetAt?: number } | null>(null);
  const pendingRequest = useRef<AbortController | null>(null);

  useEffect(() => () => pendingRequest.current?.abort(), []);

  const generate = async () => {
    if (pendingRequest.current) return;
    const controller = new AbortController();
    pendingRequest.current = controller;
    setPending(true);
    setError(null);
    try {
      const data = await postJson<CoachResponse>("/draft/coach-brief", JSON.parse(request), controller.signal);
      if (!controller.signal.aborted) {
        setRemaining(data.remaining_today);
        setBrief(data.brief);
        if (storageKey) saveCoachBrief(storageKey, draftKey, data.brief);
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      const detail = failure instanceof ApiError && typeof failure.detail === "object" && failure.detail !== null
        ? failure.detail as { code?: string; remaining_today?: number; retry_after_seconds?: number; reset_at?: number } : null;
      if (typeof detail?.remaining_today === "number") setRemaining(detail.remaining_today);
      setError({
        code: detail?.code ?? "provider_unavailable",
        seconds: detail?.retry_after_seconds,
        resetAt: detail?.reset_at,
      });
    } finally {
      pendingRequest.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  const errorText = () => {
    if (error?.code === "user_limit") {
      const resetAt = new Intl.DateTimeFormat(language === "th" ? "th-TH" : "en-GB", {
        timeStyle: "short",
        timeZone: "Asia/Bangkok",
      }).format((error.resetAt ?? quota.reset_at) * 1000);
      return t("ใช้ครบแล้ว โควต้ารอบใหม่เวลา {0}", resetAt);
    }
    if (error?.code === "cooldown") return t("ลองอีกครั้งใน {0} วินาที", error.seconds ?? 20);
    if (error?.code === "in_progress") return t("กำลังสร้างสรุปนี้ ลองอีกครั้งสักครู่");
    if (error?.code === "global_limit") return t("วันนี้ใช้โควต้ารวมครบแล้ว");
    if (error?.code === "pro_required") return t("ฟีเจอร์นี้สำหรับสมาชิก Pro");
    return t("โหลดสรุปจากโค้ชไม่ได้ ใช้แผนการเล่นด้านล่างได้เลย");
  };

  return (
    <section className={`${SECTION} border-gold/35`}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {brief ? (
          <h3 aria-live="polite" className={`flex min-w-0 items-center gap-1.5 ${SECTION_TITLE}`}>
            <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">{brief.headline}</span>
          </h3>
        ) : quota.daily_limit > 0 ? (
          <button type="button" onClick={() => void generate()} disabled={pending}
            className="inline-flex min-h-8 min-w-0 items-center gap-1.5 border border-gold/60 bg-gold/10 px-2.5 py-1 text-left font-bold text-gold hover:bg-gold/20 focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-60">
            <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
            {t(pending ? "กำลังสรุปแผนการเล่น…" : "ให้โค้ช AI สรุปสั้น")}
          </button>
        ) : (
          <a href="/plans" onClick={(event) => {
            handleSpaLinkClick(event, "/plans");
            if (event.defaultPrevented) onOpenAuthModal?.();
          }} className="inline-flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-bold text-gold focus-visible:outline-2 focus-visible:outline-gold">
            {t("ให้โค้ช AI สรุปสั้น")}
            <span className="border border-gold/50 bg-gold/10 px-1.5 py-0.5 text-xs">Pro</span>
          </a>
        )}
        {quota.daily_limit > 0 && <span className="text-muted">{t("เหลือ {0}/{1} ครั้งวันนี้", remaining, quota.daily_limit)}</span>}
      </div>
      {error && <p role="status" className="text-warn">{errorText()}</p>}
      {brief && (
        <dl className="grid min-w-0 gap-2">
          {COACH_BRIEF_FIELDS.map(([field, label]) => (
            <div key={field} className="min-w-0 wrap-anywhere">
              <dt className="font-bold text-muted">{t(label)}</dt>
              <dd>{brief[field]}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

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

export function DraftGamePlanPanel({
  bluePicks, redPicks, blueBans, redBans, pickLanes, heroMap, blueName, redName, coachAccountId, onOpenAuthModal,
}: DraftGamePlanPanelProps) {
  const { language, t } = useLanguage();
  const titleId = useId();
  const [side, setSide] = useState<Side>("blue");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; plan: GamePlan | null } | null>(null);
  const lanes = Object.entries(pickLanes)
    .filter(([hero]) => bluePicks.includes(hero) || redPicks.includes(hero))
    .sort(([first], [second]) => first.localeCompare(second));
  const briefDraftKey = JSON.stringify([COACH_BRIEF_VERSION, [...bluePicks].sort(), [...redPicks].sort(), lanes, side, language]);
  const request = JSON.stringify({
    blue_picks: bluePicks,
    red_picks: redPicks,
    blue_bans: blueBans,
    red_bans: redBans,
    pick_lanes: Object.fromEntries(lanes),
    perspective: side,
    lang: language,
  });
  const requestKey = `${attempt}:${request}`;
  const active = result?.key === requestKey ? result : null;
  const plan = active?.plan;

  useEffect(() => {
    const controller = new AbortController();
    void postJson<GamePlan>("/draft/game-plan", JSON.parse(request), controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, plan: value });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key: requestKey, plan: null });
      });
    return () => controller.abort();
  }, [request, requestKey]);

  return (
    <section aria-labelledby={titleId} aria-busy={active === null}
      className="flex min-h-0 min-w-0 flex-1 flex-col border border-line bg-panel">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line px-2.5 py-2 sm:px-3">
        <h2 id={titleId} className="inline-flex items-center gap-1.5 font-display text-base font-bold text-ink">
          <ClipboardList className="size-4 shrink-0 text-gold" aria-hidden="true" />
          {t("แผนการเล่น")}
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
        {active === null ? (
          <p role="status" className="py-5 text-center text-sm text-muted">{t("กำลังเตรียมแผนการเล่น…")}</p>
        ) : !plan ? (
          <div role="status" className="flex flex-col items-center gap-2 py-5 text-sm text-muted">
            <p>{t("โหลดแผนการเล่นไม่สำเร็จ")}</p>
            <button type="button" onClick={() => setAttempt((value) => value + 1)}
              className="min-h-8 border border-line-strong px-3 text-ink">{t("ลองอีกครั้ง")}</button>
          </div>
        ) : (
          <div className="grid min-w-0 gap-2 text-sm leading-relaxed wrap-anywhere text-ink">
            {plan.coach_brief && (
              <CoachBriefCard
                key={`${coachAccountId}:${plan.coach_brief.daily_limit > 0}:${briefDraftKey}`}
                request={request}
                draftKey={briefDraftKey}
                quota={plan.coach_brief}
                accountId={coachAccountId}
                onOpenAuthModal={onOpenAuthModal}
              />
            )}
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
            {!!plan.early_macro?.length && (
              <div className={SECTION}>
                <h3 className={SECTION_TITLE}>{t("มาโครต้นเกม (Lv 1–4)")}</h3>
                <ul className="grid min-w-0 gap-1.5">
                  {plan.early_macro.map(({ kind, status, headline, detail, heroes }) => (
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
            )}
            <div className={SECTION}>
              <h3 className={SECTION_TITLE}>{t("วิธีเล่นทีมไฟต์")}</h3>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted">
                <span>{t("ทีมเรา · {0}", t(STYLE[plan.ally_archetype]))}</span>
                <span>{t("อีกฝั่ง · {0}", t(STYLE[plan.enemy_archetype]))}</span>
              </div>
              <p>{plan.teamfight_plan}</p>
            </div>
            {plan.combos.length > 0 && (
              <div className={SECTION}>
                <h3 className={SECTION_TITLE}>{t("คู่คอมโบ")}</h3>
                <ul className="grid gap-1.5">
                  {plan.combos.map(({ heroes, kind }) => (
                    <li key={heroes.join("|")} className="min-w-0 wrap-anywhere">
                      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 font-bold">
                        <PlanHero name={heroes[0]} hero={heroMap.get(heroes[0])} />
                        <span className="text-muted">+</span>
                        <PlanHero name={heroes[1]} hero={heroMap.get(heroes[1])} />
                      </p>
                      <p className="text-muted">{t(COMBO[kind], ...heroes.map(displayName))}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className={SECTION}>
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
            </div>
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
          </div>
        )}
      </div>
    </section>
  );
}
