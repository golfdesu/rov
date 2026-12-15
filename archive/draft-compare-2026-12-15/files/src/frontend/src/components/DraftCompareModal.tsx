import { ArrowLeftRight, Loader2, Lock, Plus, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { ApiError, isAbortError } from "../api/client";
import {
  compareDraftPicks,
  opponentUnavailableHeroes,
  type DraftBoardPayload,
  type DraftCompareBranch,
  type DraftCompareLine,
  type DraftCompareRequest,
  type DraftCompareStep,
  type DraftComparison,
} from "../api/draftCompare";
import { useLanguage } from "../i18n/language";
import type { Hero } from "../types/draft";
import { LANE_SHORT } from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { handleSpaLinkClick } from "../utils/navigation";
import { Alert } from "./Alert";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { HeroPickerModal } from "./lab/HeroPickerModal";
import { Modal } from "./Modal";
import { StableButtonLabel } from "./StableButtonLabel";

interface DraftCompareModalProps {
  board: DraftBoardPayload;
  /** The two picks to start with: the chosen cards, or the best suggestions. */
  initialPicks: readonly string[];
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  unavailableHeroes: ReadonlySet<string>;
  canCompare: boolean;
  isAuthenticated: boolean;
  onOpenAuthModal?: () => void;
  onLockHero: (name: string) => void;
  onClose: () => void;
}

type PickerTarget = { kind: "candidate" | "opponent"; index: number };
type Outcome = { key: string; data?: DraftComparison; error?: string };

const PRIMARY = "inline-flex min-h-10 items-center justify-center gap-1.5 border border-gold bg-gold px-4 font-display text-xs font-bold text-bg hover:bg-gold/90";
const LABEL = "text-[11px] font-semibold text-muted";

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "pro_required";
    if (error.status === 422) return "เทียบสองตัวนี้ไม่ได้ ลองเปลี่ยนตัว";
    if (error.status === 429) return "เทียบถี่เกินไป รอสักครู่แล้วลองใหม่";
  }
  return "เทียบไม่สำเร็จ ลองอีกครั้ง";
}

function HeroRow({ step, heroMap }: { step: DraftCompareStep; heroMap: Map<string, Hero> }) {
  return (
    <li className="flex min-w-0 items-center gap-1.5">
      <span className="size-7 shrink-0 overflow-hidden border border-line">
        <HeroPortrait name={step.hero_name} hero={heroMap.get(step.hero_name)} />
      </span>
      <span className="min-w-0 flex-1 text-xs leading-tight font-semibold wrap-anywhere text-ink">{displayName(step.hero_name)}</span>
      {step.lane && <LaneIcon lane={step.lane} className="size-3.5 text-muted" />}
    </li>
  );
}

function Picks({ title, steps, heroMap }: { title: string; steps: DraftCompareStep[]; heroMap: Map<string, Hero> }) {
  if (steps.length === 0) return null;
  return (
    <div className="min-w-0 space-y-1">
      <p className={LABEL}>{title}</p>
      <ul className="space-y-1">
        {steps.map((step) => <HeroRow key={step.step_idx} step={step} heroMap={heroMap} />)}
      </ul>
    </div>
  );
}

function LineCard({ title, line, heroMap }: { title: string; line: DraftCompareLine; heroMap: Map<string, Hero> }) {
  const { t } = useLanguage();
  const byRole = (role: DraftCompareStep["role"]) => line.steps.filter((step) => step.role === role);
  const bans = byRole("ban");
  return (
    <section className="min-w-0 space-y-2 border border-line bg-bg/40 p-2">
      <header>
        <h4 className="text-xs font-bold text-ink">{title}</h4>
        <p className="flex items-baseline justify-between gap-2">
          <span className={LABEL}>{t("โอกาสชนะ")}</span>
          <span className={`font-mono text-sm font-bold tabular-nums ${line.win_rate_pct >= 50 ? "text-good" : "text-muted"}`}>
            {line.win_rate_pct.toFixed(0)}%
          </span>
        </p>
      </header>
      <Picks title={t("เราหยิบตาม")} steps={byRole("partner")} heroMap={heroMap} />
      <Picks title={t("ฝั่งตรงข้ามหยิบ")} steps={byRole("response")} heroMap={heroMap} />
      {bans.length > 0 && (
        <p className="text-[11px] leading-snug wrap-anywhere text-muted">
          {t("แบนที่น่าจะเจอ: {0}", bans.map((step) => displayName(step.hero_name)).join(", "))}
        </p>
      )}
      <Picks title={t("ฝั่งตรงข้ามหยิบต่อ")} steps={byRole("follow_up")} heroMap={heroMap} />
      <Picks title={t("ตัวแก้เกมของเรา")} steps={byRole("reply")} heroMap={heroMap} />
    </section>
  );
}

function BranchFacts({ branch, other }: { branch: DraftCompareBranch; other: string }) {
  const { t } = useLanguage();
  const lane = (key: string) => t(LANE_SHORT[key]?.th ?? key);
  const otherName = displayName(other);
  const pool = branch.pool_left;
  return (
    <ul className="space-y-1 text-xs leading-snug wrap-anywhere text-ink">
      <li>{branch.lane ? t("เติม{0}", lane(branch.lane)) : t("เลนซ้ำกับตัวที่หยิบไปแล้ว")}</li>
      {branch.open_lanes.length > 0 && (
        <li className="text-muted">{t("ยังขาด {0}", branch.open_lanes.map(lane).join(", "))}</li>
      )}
      {branch.other_candidate === "kept" && <li className="text-good">{t("ยังหยิบ {0} ตามได้", otherName)}</li>}
      {branch.other_candidate === "taken" && <li className="text-red">{t("{0} มักโดนหยิบไป", otherName)}</li>}
      {branch.other_candidate === "at_risk" && <li className="text-red">{t("{0} อาจโดนหยิบไป", otherName)}</li>}
      {branch.countered_by.length > 0 && (
        <li className="text-red">{t("ระวัง {0} แก้ทาง", branch.countered_by.map(displayName).join(", "))}</li>
      )}
      {pool && (
        <li className="text-muted">
          {pool.count === 0
            ? t("เกมหน้าไม่เหลือตัวใน Pool เลนนี้")
            : t("เกมหน้า Pool เลนนี้เหลือ {0} ตัว: {1}", pool.count, pool.heroes.map(displayName).join(", ") + (pool.count > pool.heroes.length ? "…" : ""))}
        </li>
      )}
    </ul>
  );
}

export function DraftCompareModal({
  board,
  initialPicks,
  heroes,
  heroMap,
  unavailableHeroes,
  canCompare,
  isAuthenticated,
  onOpenAuthModal,
  onLockHero,
  onClose,
}: DraftCompareModalProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const [picks, setPicks] = useState<readonly string[]>(initialPicks);
  const [opponentPicks, setOpponentPicks] = useState<readonly string[]>([]);
  const [picker, setPicker] = useState<PickerTarget | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [pickA, pickB] = picks;
  const request = useMemo(() => {
    if (!canCompare || !pickA || !pickB) return null;
    const body: DraftCompareRequest = { ...board, candidate_a: pickA, candidate_b: pickB, opponent_override_picks: opponentPicks };
    return JSON.stringify(body);
  }, [board, canCompare, pickA, pickB, opponentPicks]);
  const requestKey = request && `${attempt}:${request}`;

  useEffect(() => {
    if (!request || !requestKey) return;
    const controller = new AbortController();
    compareDraftPicks(JSON.parse(request) as DraftCompareRequest, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setOutcome({ key: requestKey, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && !isAbortError(error)) setOutcome({ key: requestKey, error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [request, requestKey]);

  const current = outcome?.key === requestKey ? outcome : null;
  const data = current?.data;
  const needsUpgrade = !canCompare || current?.error === "pro_required";
  const branches = data ? [data.candidate_a, data.candidate_b] : [];
  // The number of replaceable picks depends on the turn only, so the last answer keeps the slots in place.
  const opponentSlots = outcome?.data?.opponent_slots ?? 0;

  const pickerBlocked = useMemo(() => {
    if (!picker) return undefined;
    const blocked = picker.kind === "candidate" ? new Set(unavailableHeroes) : opponentUnavailableHeroes(board);
    const own = picker.kind === "candidate" ? picks[picker.index] : opponentPicks[picker.index];
    for (const hero of [...picks, ...opponentPicks]) {
      if (hero !== own) blocked.add(hero);
    }
    return blocked;
  }, [picker, unavailableHeroes, board, picks, opponentPicks]);

  const choose = (hero: string) => {
    if (!picker) return;
    const replace = (list: readonly string[]) => {
      const next = [...list];
      next[picker.index] = hero;
      return next;
    };
    if (picker.kind === "candidate") setPicks(replace);
    else setOpponentPicks(replace);
  };

  const verdict = data && (data.verdict === "even"
    ? t("สองตัวนี้สูสีกัน")
    : t("{0} ดูดีกว่า", displayName(data.verdict === "a" ? data.candidate_a.hero_name : data.candidate_b.hero_name)));

  return (
    <>
      <Modal labelledBy={titleId} className="max-w-3xl" onClose={onClose}>
        {(requestClose) => (
          <>
            <header className="sticky top-0 z-10 flex shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-3 py-2 sm:px-4">
              <h2 id={titleId} className="inline-flex min-w-0 items-center gap-2 font-display text-sm font-bold text-ink sm:text-base">
                <ArrowLeftRight className="size-4 shrink-0 text-gold" aria-hidden="true" />
                {t("เทียบ 2 ตัว")}
              </h2>
              <button type="button" onClick={() => requestClose()} aria-label={t("ปิด")}
                className="inline-flex size-8 shrink-0 items-center justify-center text-muted hover:bg-panel-2 hover:text-ink">
                <X size={18} aria-hidden="true" />
              </button>
            </header>

            {needsUpgrade ? (
              <div className="space-y-3 p-5 text-center sm:p-6" data-compare-upgrade>
                <div className="flex items-center justify-center gap-3" aria-hidden="true">
                  {picks.map((hero) => (
                    <span key={hero} className="size-14 overflow-hidden border border-line">
                      <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                    </span>
                  ))}
                </div>
                <p className="mx-auto max-w-sm text-sm leading-relaxed text-ink">
                  {t("เทียบตัวไหนกับตัวไหนก็ได้ก่อนล็อก ดูว่าฝั่งตรงข้ามจะหยิบอะไรตอบ และเราแก้ด้วยตัวไหนได้")}
                </p>
                <p className="text-xs text-muted">{t("ใช้ได้ในแพ็ก Pro, Duo และ Business")}</p>
                {!isAuthenticated && onOpenAuthModal ? (
                  <button type="button" onClick={() => requestClose(() => onOpenAuthModal())} className={PRIMARY}>
                    <StableButtonLabel message="เข้าสู่ระบบ" />
                  </button>
                ) : (
                  <a href="/plans" className={PRIMARY}
                    onClick={(event) => {
                      handleSpaLinkClick(event, "/plans");
                      requestClose();
                    }}>
                    <StableButtonLabel message="ดูแพ็ก" />
                  </a>
                )}
              </div>
            ) : (
              <div className="space-y-3 p-2.5 sm:p-4">
                <div role="status" className="flex min-h-12 flex-col items-center justify-center gap-0.5 border border-line bg-panel-2/50 px-3 py-1.5 text-center">
                  {verdict ? (
                    <>
                      <p className={`text-sm font-bold ${data?.verdict === "even" ? "text-ink" : "text-gold"}`}>{verdict}</p>
                      <p className="text-[11px] leading-snug text-muted">
                        {t("AI ประเมิน จะบอกว่าดีกว่าเมื่อนำ 3% ขึ้นไปในทุกคำตอบที่เทียบ")}
                      </p>
                    </>
                  ) : current?.error ? (
                    <p className="text-xs text-muted">{t("ยังไม่มีผลเทียบ")}</p>
                  ) : (
                    <p className="inline-flex items-center gap-2 text-xs text-muted">
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                      {t("กำลังเทียบ…")}
                    </p>
                  )}
                </div>

                {current?.error && current.error !== "pro_required" && (
                  <Alert className="flex flex-wrap items-center justify-between gap-2">
                    <span>{t(current.error)}</span>
                    <button type="button" onClick={() => setAttempt((value) => value + 1)} className="min-h-8 border border-line-strong px-3 text-ink">
                      <StableButtonLabel message="ลองอีกครั้ง" />
                    </button>
                  </Alert>
                )}

                <div className="grid grid-cols-2 gap-2 sm:gap-3">
                  {picks.map((hero, index) => {
                    const branch = branches[index];
                    const leads = data?.verdict === (index === 0 ? "a" : "b");
                    const name = displayName(hero);
                    return (
                      <article key={hero} aria-label={name} data-compare-branch
                        className={`flex min-w-0 flex-col gap-2 border p-2 sm:p-3 ${leads ? "border-gold/60 bg-gold/5" : "border-line"}`}>
                        <button type="button" onClick={() => setPicker({ kind: "candidate", index })}
                          aria-label={t("เปลี่ยน {0}", name)}
                          className="group flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-left">
                          <span className="size-11 shrink-0 overflow-hidden border border-line group-hover:border-gold/60 sm:size-13">
                            <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block font-display text-sm leading-tight font-bold wrap-anywhere text-ink">{name}</span>
                            <span className="text-xs text-gold underline underline-offset-2">{t("เปลี่ยนตัว")}</span>
                          </span>
                        </button>
                        <button type="button" disabled={unavailableHeroes.has(hero)}
                          onClick={() => requestClose(() => onLockHero(hero))}
                          className={`${PRIMARY} w-full px-2 disabled:opacity-50`}>
                          <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="min-w-0 wrap-anywhere">{t("ล็อก {0}", name)}</span>
                        </button>
                        {branch ? (
                          <>
                            <BranchFacts branch={branch} other={picks[1 - index]} />
                            <LineCard
                              title={branch.likely.steps.length === 0 ? t("หลังล็อกตัวนี้") : opponentPicks.length > 0 ? t("คำตอบที่เลือก") : t("คำตอบที่เจอบ่อย")}
                              line={branch.likely} heroMap={heroMap}
                            />
                            {branch.threat ? (
                              <LineCard title={t("คำตอบที่อันตรายสุด")} line={branch.threat} heroMap={heroMap} />
                            ) : branch.likely.steps.length > 0 && opponentPicks.length === 0 ? (
                              <p className="text-[11px] leading-snug text-muted">{t("คำตอบที่เจอบ่อยคือคำตอบที่อันตรายสุดด้วย")}</p>
                            ) : null}
                          </>
                        ) : (
                          <div className="min-h-64 bg-panel-2/30" aria-hidden="true" />
                        )}
                      </article>
                    );
                  })}
                </div>

                {opponentSlots > 0 && (
                  <section aria-label={t("ลองเปลี่ยนคำตอบของฝั่งตรงข้าม")} className="space-y-2 border border-line p-2 sm:p-3">
                    <div className="flex min-h-6 items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-ink">{t("ลองเปลี่ยนคำตอบของฝั่งตรงข้าม")}</h3>
                      {opponentPicks.length > 0 && (
                        <button type="button" onClick={() => setOpponentPicks([])} className="min-h-6 shrink-0 text-xs text-gold underline underline-offset-2">
                          {t("ใช้ที่ AI คาด")}
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {Array.from({ length: Math.min(opponentSlots, opponentPicks.length + 1) }, (_, index) => {
                        const hero = opponentPicks[index];
                        return (
                          <button key={index} type="button" onClick={() => setPicker({ kind: "opponent", index })}
                            className="inline-flex min-h-9 max-w-full min-w-0 items-center gap-1.5 border border-line-strong bg-panel-2 px-2 text-xs font-semibold text-ink hover:border-gold/60">
                            {hero ? (
                              <>
                                <span className="size-6 shrink-0 overflow-hidden"><HeroPortrait name={hero} hero={heroMap.get(hero)} /></span>
                                <span className="min-w-0 truncate">{displayName(hero)}</span>
                              </>
                            ) : (
                              <>
                                <Plus className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
                                {t("เลือกฮีโร่")}
                              </>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            )}
          </>
        )}
      </Modal>
      {picker && (
        <HeroPickerModal
          heroes={heroes}
          currentHero={(picker.kind === "candidate" ? picks : opponentPicks)[picker.index] ?? ""}
          heroMap={heroMap}
          title={picker.kind === "candidate" ? t("เลือกตัวที่จะเทียบ") : t("ฝั่งตรงข้ามหยิบ")}
          unavailableHeroes={pickerBlocked}
          onSelect={choose}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  );
}
