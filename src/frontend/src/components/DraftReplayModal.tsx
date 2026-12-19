import { AlertTriangle, ChevronLeft, ChevronRight, Lock, Pause, Play, Sparkles, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError, getExpectedAuthUser } from "../api/client";
import {
  fetchDraftReplayReview,
  inferReplayLeague,
  type DraftReplayReviewResponse,
} from "../api/replayReview";
import { useLanguage } from "../i18n/language";
import type { Hero, LeagueCode, RecordedDraftGame } from "../types/draft";
import { buildReplayFrames, replayWinSeries } from "../utils/draftReplay";
import { displayName } from "../utils/heroNames";
import { handleSpaLinkClick } from "../utils/navigation";
import { HeroPortrait } from "./HeroPortrait";
import { Modal } from "./Modal";
import { Button, ButtonLink } from "./ui/Button";

const REPLAY_LEAGUES: readonly LeagueCode[] = ["GLOBAL", "RPL", "GCS", "AOG", "INTL"];

interface DraftReplayModalProps {
  game: RecordedDraftGame;
  heroMap: Map<string, Hero>;
  accountScope?: string;
  onClose: () => void;
}

const CHART_W = 520;
const CHART_H = 120;
const PAD_X = 16;
const PAD_Y = 14;

function yForWin(wr: number): number {
  const clamped = Math.max(20, Math.min(80, wr));
  return PAD_Y + ((80 - clamped) / 60) * (CHART_H - PAD_Y * 2);
}

function xForIdx(idx: number): number {
  return PAD_X + (idx / 18) * (CHART_W - PAD_X * 2);
}

export function DraftReplayModal({ game, heroMap, accountScope, onClose }: DraftReplayModalProps) {
  const effectiveAccountScope = accountScope ?? getExpectedAuthUser() ?? "guest";
  const { t } = useLanguage();
  const titleId = useId();
  const frames = useMemo(() => buildReplayFrames(game), [game]);
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [league, setLeague] = useState<LeagueCode>(() => inferReplayLeague(game));
  const [review, setReview] = useState<DraftReplayReviewResponse | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<"sign_in" | "pro_required" | "failed" | null>(null);
  const reviewAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => reviewAbortRef.current?.abort(), []);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setStepIdx((prev) => {
        if (prev >= 18) {
          setPlaying(false);
          return 18;
        }
        return prev + 1;
      });
    }, 1050);
    return () => window.clearInterval(timer);
  }, [playing]);

  const winSeries = useMemo(() => replayWinSeries(frames, review), [frames, review]);
  const frame = frames[stepIdx] ?? frames[0]!;
  const stepReview = stepIdx > 0 ? review?.steps[stepIdx - 1] ?? null : null;
  const turningSteps = useMemo(() => new Set(review?.turning_points.map((tp) => tp.step + 1) ?? []), [review]);

  const points = winSeries
    .map((wr, idx) => (wr === null ? null : { idx, wr, x: xForIdx(idx), y: yForWin(wr) }))
    .filter((p): p is { idx: number; wr: number; x: number; y: number } => p !== null);

  async function runAiReview() {
    reviewAbortRef.current?.abort();
    const ctrl = new AbortController();
    reviewAbortRef.current = ctrl;
    setReviewLoading(true);
    setReviewError(null);
    try {
      const data = await fetchDraftReplayReview(game, league, ctrl.signal, effectiveAccountScope);
      if (!ctrl.signal.aborted) setReview(data);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof ApiError && err.status === 403) {
        setReviewError(err.detail === "sign_in" ? "sign_in" : "pro_required");
      } else {
        setReviewError("failed");
      }
    } finally {
      if (!ctrl.signal.aborted) setReviewLoading(false);
    }
  }

  return (
    <Modal labelledBy={titleId} className="max-w-3xl overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <div className="min-w-0 space-y-1">
              <h2 id={titleId} className="truncate font-display text-base font-bold text-ink">
                {t("รีวิวดราฟต์ย้อนหลัง")} · G{game.gameNumber}
              </h2>
              <p className="truncate text-xs text-muted">
                <span className="font-semibold text-blue">{game.blueTeamName}</span>{" "}
                <span className="font-mono text-dim">vs</span>{" "}
                <span className="font-semibold text-red">{game.redTeamName}</span>
              </p>
              {((game.tags?.length ?? 0) > 0 || game.notes) && (
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                  {(game.tags ?? []).map((tag) => (
                    <span key={tag} className="border border-transparent bg-gold/15 px-1.5 py-0.5 font-display text-[10px] font-semibold text-gold">
                      {tag}
                    </span>
                  ))}
                  {game.notes && <span className="min-w-0 break-words text-dim">{game.notes}</span>}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดหน้าต่าง")}
              className="grid size-8 shrink-0 place-items-center text-muted transition-colors hover:bg-panel-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-gold"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
            {/* Win Probability SVG Chart */}
            <section className="space-y-2 bg-panel-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-display font-bold text-ink">{t("กราฟโอกาสชนะฝั่ง Blue")}</span>
                <span className="font-mono font-bold tabular-nums text-gold">
                  {winSeries[stepIdx] !== null ? `${winSeries[stepIdx]!.toFixed(1)}%` : "—"}
                </span>
              </div>
              <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="h-28 w-full overflow-visible" role="img" aria-label={t("กราฟโอกาสชนะฝั่ง Blue")}>
                <line
                  x1={PAD_X}
                  y1={yForWin(50)}
                  x2={CHART_W - PAD_X}
                  y2={yForWin(50)}
                  stroke="currentColor"
                  strokeDasharray="3 3"
                  className="text-dim/40"
                />
                {points.length >= 2 && (
                  <polyline
                    fill="none"
                    stroke="var(--color-gold)"
                    strokeWidth="2"
                    points={points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                  />
                )}
                {points.map((p) => {
                  const active = p.idx === stepIdx;
                  const isTurn = turningSteps.has(p.idx);
                  return (
                    <circle
                      key={p.idx}
                      cx={p.x}
                      cy={p.y}
                      r={active ? 5 : isTurn ? 4 : 2.8}
                      fill={isTurn ? "var(--color-red)" : active ? "var(--color-gold)" : "var(--color-blue)"}
                      className="cursor-pointer"
                      onClick={() => { setPlaying(false); setStepIdx(p.idx); }}
                    >
                      <title>{`${p.idx}/18 · ${p.wr.toFixed(1)}%`}</title>
                    </circle>
                  );
                })}
              </svg>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Button size="sm" icon={ChevronLeft} disabled={stepIdx <= 0} onClick={() => { setPlaying(false); setStepIdx((s) => Math.max(0, s - 1)); }} aria-label={t("ตาก่อนหน้า")}>
                    <span className="sr-only">{t("ตาก่อนหน้า")}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={playing ? Pause : Play}
                    onClick={() => {
                      if (stepIdx >= 18) setStepIdx(0);
                      setPlaying((p) => !p);
                    }}
                  >
                    {playing ? t("พัก") : t("เล่น")}
                  </Button>
                  <Button size="sm" icon={ChevronRight} disabled={stepIdx >= 18} onClick={() => { setPlaying(false); setStepIdx((s) => Math.min(18, s + 1)); }} aria-label={t("ตาถัดไป")}>
                    <span className="sr-only">{t("ตาถัดไป")}</span>
                  </Button>
                </div>
                <span className="font-mono text-xs tabular-nums text-muted">
                  {frame.step?.label ? `${frame.step.label} · ` : ""}{stepIdx}/18
                </span>
              </div>
            </section>

            {/* Current Frame Board */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {([
                { label: game.blueTeamName, color: "text-blue", bans: frame.blueBans, picks: frame.bluePicks },
                { label: game.redTeamName, color: "text-red", bans: frame.redBans, picks: frame.redPicks },
              ] as const).map((side) => (
                <div key={side.label} className="space-y-2 bg-panel-2 p-3">
                  <p className={`truncate font-display text-xs font-bold ${side.color}`}>{side.label}</p>
                  <div className="flex flex-wrap gap-1">
                    {side.bans.map((hero, i) => (
                      <div key={`b-${hero}-${i}`} className="size-7 overflow-hidden bg-bg opacity-65 grayscale" title={displayName(hero)}>
                        <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {side.picks.map((hero, i) => (
                      <div key={`p-${hero}-${i}`} className="flex items-center gap-1.5 bg-bg px-1.5 py-1">
                        <div className="size-7 shrink-0 overflow-hidden">
                          <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                        </div>
                        <span className="max-w-[78px] truncate text-[11px] font-semibold text-ink">{displayName(hero)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* AI Mistake Review */}
            <section className="space-y-2.5 bg-panel-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-display text-xs font-bold text-ink">
                  <Sparkles className="size-3.5 text-gold" aria-hidden="true" />
                  <span>{t("วิเคราะห์จุดเปลี่ยนด้วย AI")}</span>
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={t("ลีกสำหรับวิเคราะห์")}
                    value={league}
                    onChange={(e) => {
                      reviewAbortRef.current?.abort();
                      setLeague(e.target.value as LeagueCode);
                      setReview(null);
                      setReviewError(null);
                      setReviewLoading(false);
                    }}
                    className="min-h-8 border border-transparent bg-bg px-2 text-xs font-semibold text-ink focus-visible:outline-2 focus-visible:outline-gold"
                  >
                    {REPLAY_LEAGUES.map((lg) => (
                      <option key={lg} value={lg}>{lg}</option>
                    ))}
                  </select>
                  {!review && (
                    <Button size="sm" variant="primary" disabled={reviewLoading} onClick={runAiReview}>
                      {reviewLoading ? t("กำลังวิเคราะห์…") : t("วิเคราะห์จุดเปลี่ยนด้วย AI")}
                    </Button>
                  )}
                </div>
              </div>

              {reviewError === "sign_in" || reviewError === "pro_required" ? (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-gold/10 px-3 py-2 text-xs text-gold">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{reviewError === "sign_in" ? t("เข้าสู่ระบบเพื่อใช้งานวิเคราะห์จุดเปลี่ยน") : t("ฟีเจอร์นี้สำหรับสมาชิก Pro, Duo หรือ Business")}</span>
                  </span>
                  <ButtonLink size="sm" variant="secondary" href="/plans" onClick={(e) => handleSpaLinkClick(e, "/plans")}>
                    {t("ดูแพ็กเกจ")}
                  </ButtonLink>
                </div>
              ) : reviewError === "failed" ? (
                <p role="alert" className="text-xs text-red">{t("วิเคราะห์ดราฟต์ไม่สำเร็จ ลองอีกครั้ง")}</p>
              ) : null}

              {stepReview && (
                <div className="grid gap-1.5 bg-bg/60 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-ink">
                      {stepReview.actual_hero ? displayName(stepReview.actual_hero) : "—"}
                    </span>
                    <span className={`font-mono font-bold tabular-nums ${stepReview.actor_delta_pct >= 0 ? "text-good" : "text-red"}`}>
                      {stepReview.actor_delta_pct >= 0 ? "+" : ""}{stepReview.actor_delta_pct.toFixed(1)}%
                    </span>
                  </div>
                  {stepReview.best_alternative && (
                    <p className="text-muted">
                      {t("AI แนะนำอันดับ 1")}:{" "}
                      <span className="font-semibold text-gold">{displayName(stepReview.best_alternative.hero_name)}</span>{" "}
                      <span className="font-mono text-[11px] tabular-nums">({stepReview.best_alternative.predicted_win_rate_pct.toFixed(1)}%)</span>
                    </p>
                  )}
                </div>
              )}

              {review && (
                review.turning_points.length === 0 ? (
                  <p className="text-xs text-good">{t("ไม่พบจุดพลาดใหญ่ ดราฟต์นี้ค่อนข้างนิ่งตลอดเกม")}</p>
                ) : (
                  <div className="grid gap-1.5">
                    {review.turning_points.map((tp) => (
                      <button
                        key={tp.step}
                        type="button"
                        onClick={() => { setPlaying(false); setStepIdx(tp.step + 1); }}
                        className="flex min-w-0 flex-wrap items-center justify-between gap-2 border border-transparent bg-bg px-2.5 py-2 text-left text-xs transition-colors hover:border-gold/40"
                      >
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <AlertTriangle className="size-3.5 shrink-0 text-red" aria-hidden="true" />
                          <span className="truncate font-semibold text-ink">
                            #{tp.step + 1} {tp.side === "blue" ? "B" : "R"} · {displayName(tp.actual_hero)}
                          </span>
                          {tp.best_alternative && (
                            <span className="truncate text-dim">→ {displayName(tp.best_alternative)}</span>
                          )}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] font-bold tabular-nums text-red">
                          {tp.missed_edge_pct > 0 ? `-${tp.missed_edge_pct.toFixed(1)}%` : `${tp.actor_delta_pct.toFixed(1)}%`}
                        </span>
                      </button>
                    ))}
                  </div>
                )
              )}
            </section>
          </div>
        </>
      )}
    </Modal>
  );
}
