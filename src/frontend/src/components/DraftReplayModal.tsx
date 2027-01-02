import { IconButton } from "./ui/IconButton";
import {
  ChevronLeft,
  ChevronRight,
  Lock,
  Pause,
  Play,
  Sparkles,
  TriangleAlert as AlertTriangle,
  X,
} from "@keyline-icons/react/sharp";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError, getExpectedAuthUser } from "../api/client";
import {
  fetchDraftReplayReview,
  inferReplayLeague,
  type DraftReplayReviewResponse,
  type ReplayRecommendation,
} from "../api/replayReview";
import { useLanguage } from "../i18n/language";
import { LEAGUE_CODES, type Hero, type LeagueCode, type RecordedDraftGame } from "../types/draft";
import {
  buildReplayFrames,
  classifyReplayMove,
  draftOutcomeComparison,
  recReasonMeta,
  replayWinSeries,
  summarizeReplaySides,
  type ReplayMoveGrade,
} from "../utils/draftReplay";
import { displayName } from "../utils/heroNames";
import { handleSpaLinkClick } from "../utils/navigation";
import { trackTelemetryEvent } from "../utils/telemetry";
import { HeroPortrait } from "./HeroPortrait";
import { Modal } from "./Modal";
import { Button, ButtonLink } from "./ui/Button";
import { Select } from "./ui/Select";

const REPLAY_LEAGUES = LEAGUE_CODES;

interface DraftReplayModalProps {
  game: RecordedDraftGame;
  heroMap: Map<string, Hero>;
  accountScope?: string;
  onClose: () => void;
}

const CHART_W = 540;
const CHART_H = 128;
const PAD_L = 34;
const PAD_R = 12;
const PAD_Y = 16;
const Y_MIN = 25;
const Y_MAX = 75;
const Y_TICKS = [60, 50, 40] as const;

const GRADE_STYLES: Record<ReplayMoveGrade, { label: string; badge: string; dot: string }> = {
  great: { label: "ดีเยี่ยม", badge: "bg-good/15 text-good", dot: "bg-good" },
  best: { label: "ดีสุด", badge: "bg-blue/15 text-blue", dot: "bg-blue" },
  good: { label: "ดี", badge: "bg-panel text-muted", dot: "bg-muted" },
  inaccuracy: { label: "พลาดเล็กน้อย", badge: "bg-warn/15 text-warn", dot: "bg-warn" },
  mistake: { label: "พลาด", badge: "bg-red/15 text-red", dot: "bg-red" },
};

function yForWin(wr: number): number {
  const clamped = Math.max(Y_MIN, Math.min(Y_MAX, wr));
  return PAD_Y + ((Y_MAX - clamped) / (Y_MAX - Y_MIN)) * (CHART_H - PAD_Y * 2);
}

function xForIdx(idx: number): number {
  return PAD_L + (idx / 18) * (CHART_W - PAD_L - PAD_R);
}

function formatSigned(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
}

function toBlueWinRate(side: "blue" | "red", sideWinRatePct: number): number {
  return side === "blue" ? sideWinRatePct : 100 - sideWinRatePct;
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

  useEffect(() => {
    trackTelemetryEvent("feat_replay_open");
  }, []);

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
  const activeGrade = stepReview ? classifyReplayMove(stepReview) : null;
  const turningSteps = useMemo(() => new Set(review?.turning_points.map((tp) => tp.step + 1) ?? []), [review]);
  const sideSummary = useMemo(() => (review ? summarizeReplaySides(review) : null), [review]);
  const stepGrades = useMemo(
    () => (review ? review.steps.map((s) => classifyReplayMove(s)) : null),
    [review],
  );
  const finalBlueWr = review?.final_blue_win_rate_pct ?? winSeries[18] ?? (Number.isFinite(game.blueWinRate) ? game.blueWinRate : null);
  const outcome = useMemo(() => draftOutcomeComparison(game, finalBlueWr), [game, finalBlueWr]);

  const points = winSeries
    .map((wr, idx) => (wr === null ? null : { idx, wr, x: xForIdx(idx), y: yForWin(wr) }))
    .filter((p): p is { idx: number; wr: number; x: number; y: number } => p !== null);

  const midY = yForWin(50);
  const phaseDividerX = (xForIdx(10) + xForIdx(11)) / 2;

  function formatRecReason(rec: ReplayRecommendation): string | null {
    const meta = recReasonMeta(rec);
    const names = meta.heroes.map((h) => displayName(h)).join(", ");
    if (meta.kind === "counter") return t("Counter {0}", names);
    if (meta.kind === "combo") return t("เข้ากับ {0}", names);
    if (meta.kind === "ban_unlock") return t("ปลดล็อกจากแบน {0}", names);
    if (meta.kind === "edge" && meta.pct !== null) return t("คะแนนเสริม +{0}%", meta.pct.toFixed(1));
    return null;
  }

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
    <Modal labelledBy={titleId} className="max-w-4xl overflow-hidden" onClose={onClose}>
      {(requestClose) => (
        <>
          <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={titleId} className="truncate font-display text-base font-bold text-ink">
                  {t("รีวิวดราฟต์ย้อนหลัง")} · G{game.gameNumber}
                </h2>
                {outcome.actualWinnerSide && (
                  <span
                    className={`px-1.5 py-0.5 font-display text-[10px] font-bold ${
                      outcome.actualWinnerSide === "blue" ? "bg-blue/15 text-blue" : "bg-red/15 text-red"
                    }`}
                  >
                    {t("{0} ชนะจริง", outcome.actualWinnerSide === "blue" ? game.blueTeamName : game.redTeamName)}
                  </span>
                )}
                {outcome.status && (
                  <span
                    className={`px-1.5 py-0.5 font-display text-[10px] font-semibold ${
                      outcome.status === "upset"
                        ? "bg-warn/15 text-warn"
                        : outcome.status === "matched"
                          ? "bg-good/15 text-good"
                          : "bg-panel-2 text-muted"
                    }`}
                  >
                    {outcome.status === "upset"
                      ? t("พลิกดราฟต์")
                      : outcome.status === "matched"
                        ? t("ตรงกับดราฟต์")
                        : t("ดราฟต์สูสี")}
                  </span>
                )}
              </div>
              <p className="truncate text-xs text-muted">
                <span className="font-semibold text-blue">{game.blueTeamName}</span>{" "}
                <span className="font-mono text-dim">vs</span>{" "}
                <span className="font-semibold text-red">{game.redTeamName}</span>
                {finalBlueWr !== null && (
                  <span className="ml-2 font-mono text-[11px] tabular-nums text-dim">
                    Blue {finalBlueWr.toFixed(1)}% · Red {(100 - finalBlueWr).toFixed(1)}%
                  </span>
                )}
              </p>
              {((game.tags?.length ?? 0) > 0 || game.notes) && (
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                  {(game.tags ?? []).map((tag) => (
                    <span key={tag} className="bg-gold/15 px-1.5 py-0.5 font-display text-[10px] font-semibold text-gold">
                      {tag}
                    </span>
                  ))}
                  {game.notes && <span className="min-w-0 break-words text-dim">{game.notes}</span>}
                </div>
              )}
            </div>
            <IconButton
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดหน้าต่าง")}
            >
              <X className="size-4" aria-hidden="true" />
            </IconButton>
          </header>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
            {/* Team Draft Accuracy Summary (after AI review) */}
            {sideSummary && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {([
                  { key: "blue", name: game.blueTeamName, color: "text-blue", bar: "bg-blue", stats: sideSummary.blue },
                  { key: "red", name: game.redTeamName, color: "text-red", bar: "bg-red", stats: sideSummary.red },
                ] as const).map((team) => (
                  <div key={team.key} className="min-w-0 bg-panel-2 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`truncate font-display text-xs font-bold ${team.color}`}>{team.name}</span>
                      <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-ink">
                        {team.stats.accuracy}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden bg-bg">
                      <div className={`h-full ${team.bar}`} style={{ width: `${team.stats.accuracy}%` }} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px] text-muted">
                      <span className="text-good">{t("ดีเยี่ยม")} {team.stats.great}</span>
                      <span className="text-blue">{t("ดีสุด")} {team.stats.best}</span>
                      <span className="text-warn">{t("พลาดเล็กน้อย")} {team.stats.inaccuracy}</span>
                      <span className="text-red">{t("พลาด")} {team.stats.mistake}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Momentum Chart + Controls */}
            <section className="space-y-2 bg-panel-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-display font-bold text-ink">{t("โอกาสชนะฝั่ง Blue")}</span>
                  <span className="text-[11px] text-dim">
                    {stepIdx === 0 ? t("ก่อนเริ่มดราฟต์") : frame.step?.phase === 1 ? "Phase 1" : "Phase 2"}
                  </span>
                </div>
                <span className="font-mono font-bold tabular-nums text-gold">
                  {winSeries[stepIdx] !== null ? `Blue ${winSeries[stepIdx]!.toFixed(1)}%` : "—"}
                </span>
              </div>

              <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="h-32 w-full overflow-visible" role="img" aria-label={t("กราฟโอกาสชนะฝั่ง Blue")}>
                {/* Blue / Red territory shading around 50% */}
                <rect x={PAD_L} y={PAD_Y} width={CHART_W - PAD_L - PAD_R} height={midY - PAD_Y} fill="var(--color-blue)" opacity="0.06" />
                <rect x={PAD_L} y={midY} width={CHART_W - PAD_L - PAD_R} height={CHART_H - PAD_Y - midY} fill="var(--color-red)" opacity="0.06" />

                {/* Y-axis ticks */}
                {Y_TICKS.map((tick) => (
                  <g key={tick}>
                    <line
                      x1={PAD_L}
                      y1={yForWin(tick)}
                      x2={CHART_W - PAD_R}
                      y2={yForWin(tick)}
                      stroke="currentColor"
                      strokeDasharray={tick === 50 ? "3 3" : "2 4"}
                      className={tick === 50 ? "text-dim/55" : "text-dim/25"}
                    />
                    <text
                      x={PAD_L - 5}
                      y={yForWin(tick) + 3}
                      textAnchor="end"
                      className="fill-dim font-mono text-[9px]"
                    >
                      {tick}%
                    </text>
                  </g>
                ))}

                {/* Phase 1 / Phase 2 divider */}
                <line
                  x1={phaseDividerX}
                  y1={PAD_Y - 2}
                  x2={phaseDividerX}
                  y2={CHART_H - PAD_Y}
                  stroke="currentColor"
                  strokeDasharray="2 3"
                  className="text-dim/40"
                />
                <text x={(PAD_L + phaseDividerX) / 2} y={PAD_Y - 5} textAnchor="middle" className="fill-dim font-mono text-[8.5px]">P1</text>
                <text x={(phaseDividerX + CHART_W - PAD_R) / 2} y={PAD_Y - 5} textAnchor="middle" className="fill-dim font-mono text-[8.5px]">P2</text>

                {/* Active step guide line */}
                <line
                  x1={xForIdx(stepIdx)}
                  y1={PAD_Y}
                  x2={xForIdx(stepIdx)}
                  y2={CHART_H - PAD_Y}
                  stroke="var(--color-gold)"
                  strokeOpacity="0.45"
                  strokeWidth="1"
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
                  const grade = p.idx > 0 ? stepGrades?.[p.idx - 1] ?? null : null;
                  const isTurn = turningSteps.has(p.idx);
                  const fill =
                    grade === "mistake"
                      ? "var(--color-red)"
                      : grade === "inaccuracy"
                        ? "var(--color-warn)"
                        : grade === "great"
                          ? "var(--color-good)"
                          : isTurn
                            ? "var(--color-red)"
                            : active
                              ? "var(--color-gold)"
                              : "var(--color-blue)";
                  return (
                    <circle
                      key={p.idx}
                      cx={p.x}
                      cy={p.y}
                      r={active ? 5 : grade === "mistake" || isTurn ? 4 : 2.8}
                      fill={fill}
                      stroke={active ? "var(--color-ink)" : "none"}
                      strokeWidth={active ? 1.5 : 0}
                      className="cursor-pointer"
                      onClick={() => { setPlaying(false); setStepIdx(p.idx); }}
                    >
                      <title>{`${p.idx}/18 · Blue ${p.wr.toFixed(1)}%`}</title>
                    </circle>
                  );
                })}
              </svg>

              {!review && points.length <= 2 && (
                <p className="text-[11px] text-dim">{t("กดวิเคราะห์ด้วย AI เพื่อดูกราฟครบ 18 ตา")}</p>
              )}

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

              {/* 18-Step Timeline Scrubber */}
              <div className="flex items-center gap-1 overflow-x-auto pt-1 pb-0.5 [scrollbar-width:thin]">
                {frames.slice(1).map((f) => {
                  const active = f.stepIndex === stepIdx;
                  const sideBlue = f.step?.side === "blue";
                  const grade = stepGrades?.[f.stepIndex - 1] ?? null;
                  const gradeMeta = grade ? GRADE_STYLES[grade] : null;
                  return (
                    <button
                      key={f.stepIndex}
                      type="button"
                      onClick={() => { setPlaying(false); setStepIdx(f.stepIndex); }}
                      title={`${f.step?.label ?? ""} · ${f.actingHero ? displayName(f.actingHero) : "—"}`}
                      className={`relative flex w-9 shrink-0 flex-col items-center gap-0.5 border px-0.5 py-1 transition-colors ${
                        f.stepIndex === 11 ? "ml-1.5" : ""
                      } ${
                        active
                          ? "border-gold bg-gold/15"
                          : "border-transparent bg-bg/70 hover:bg-bg"
                      }`}
                    >
                      <span className={`font-mono text-[9px] font-bold ${sideBlue ? "text-blue" : "text-red"}`}>
                        {f.step?.label ?? f.stepIndex}
                      </span>
                      <div className={`size-6 overflow-hidden bg-panel ${f.step?.action === "ban" ? "opacity-75 grayscale" : ""}`}>
                        {f.actingHero ? <HeroPortrait name={f.actingHero} hero={heroMap.get(f.actingHero)} /> : null}
                      </div>
                      {gradeMeta && (
                        <span
                          aria-hidden="true"
                          className={`absolute top-0.5 right-0.5 size-1.5 rounded-full ${gradeMeta.dot}`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Active Step Spotlight + Actual vs AI Top 3 */}
            {stepIdx > 0 && frame.step && (
              <section className="space-y-2.5 bg-panel-2 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className={`size-10 shrink-0 overflow-hidden bg-bg ring-2 ${
                        frame.step.side === "blue" ? "ring-blue" : "ring-red"
                      } ${frame.step.action === "ban" ? "grayscale" : ""}`}
                    >
                      {frame.actingHero ? <HeroPortrait name={frame.actingHero} hero={heroMap.get(frame.actingHero)} /> : null}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`font-mono text-[11px] font-bold ${frame.step.side === "blue" ? "text-blue" : "text-red"}`}>
                          {frame.step.label}
                        </span>
                        <span className="truncate font-display text-sm font-bold text-ink">
                          {frame.actingHero ? displayName(frame.actingHero) : t("ไม่ระบุ")}
                        </span>
                        <span className="bg-bg px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-muted">
                          {frame.step.action}
                        </span>
                        {activeGrade && (
                          <span className={`px-1.5 py-0.5 font-display text-[10px] font-bold ${GRADE_STYLES[activeGrade].badge}`}>
                            {t(GRADE_STYLES[activeGrade].label)}
                          </span>
                        )}
                      </div>
                      {stepReview ? (
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]">
                          <span className="font-mono tabular-nums text-muted">
                            Blue {stepReview.blue_win_rate_before.toFixed(1)}% → {stepReview.blue_win_rate_after.toFixed(1)}%
                          </span>
                          <span className={`font-mono font-bold tabular-nums ${stepReview.actor_delta_pct >= 0 ? "text-good" : "text-red"}`}>
                            {stepReview.side === "blue" ? "Blue" : "Red"} {formatSigned(stepReview.actor_delta_pct)}
                          </span>
                          {stepReview.missed_edge_pct >= 0.5 && stepReview.best_alternative && (
                            <span className="font-display font-semibold text-warn">
                              {t("มีตัวที่ดีกว่า +{0}%", stepReview.missed_edge_pct.toFixed(1))}
                            </span>
                          )}
                        </div>
                      ) : (
                        <p className="text-[11px] text-dim">
                          {frame.step.side === "blue" ? game.blueTeamName : game.redTeamName} · {frame.step.phase === 1 ? "Phase 1" : "Phase 2"}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {stepReview && stepReview.recommendations.length > 0 && (
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                    {stepReview.recommendations.map((rec, i) => {
                      const isActual =
                        stepReview.actual_hero !== null &&
                        rec.hero_name.toLowerCase() === stepReview.actual_hero.toLowerCase();
                      const blueWr = toBlueWinRate(stepReview.side, rec.predicted_win_rate_pct);
                      const reason = formatRecReason(rec);
                      return (
                        <div
                          key={`${rec.hero_name}-${i}`}
                          className={`flex min-w-0 items-center gap-2 border px-2 py-1.5 ${
                            isActual ? "border-gold/50 bg-gold/10" : "border-transparent bg-bg/75"
                          }`}
                        >
                          <div className="size-8 shrink-0 overflow-hidden bg-panel">
                            <HeroPortrait name={rec.hero_name} hero={heroMap.get(rec.hero_name)} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-xs font-semibold text-ink">
                                #{i + 1} {displayName(rec.hero_name)}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] font-bold tabular-nums text-gold">
                                Blue {blueWr.toFixed(1)}%
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted">
                              {rec.primary_lane && <span className="font-mono text-dim">{rec.primary_lane}</span>}
                              {isActual && (
                                <span className="font-semibold text-gold">
                                  {stepReview.action === "ban" ? t("แบนจริง") : t("เลือกจริง")}
                                </span>
                              )}
                              {reason && <span className="truncate text-dim">{reason}</span>}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Current Frame Board */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {([
                { key: "blue", label: game.blueTeamName, color: "text-blue", bans: frame.blueBans, picks: frame.bluePicks },
                { key: "red", label: game.redTeamName, color: "text-red", bans: frame.redBans, picks: frame.redPicks },
              ] as const).map((side) => (
                <div key={side.key} className="space-y-2 bg-panel-2 p-3">
                  <p className={`truncate font-display text-xs font-bold ${side.color}`}>{side.label}</p>
                  <div className="flex flex-wrap gap-1">
                    {side.bans.map((hero, i) => {
                      const isLatest = frame.step?.side === side.key && frame.step?.action === "ban" && i === side.bans.length - 1;
                      return (
                        <div
                          key={`b-${hero}-${i}`}
                          className={`size-7 overflow-hidden bg-bg ${isLatest ? "ring-2 ring-gold" : "opacity-65 grayscale"}`}
                          title={displayName(hero)}
                        >
                          <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {side.picks.map((hero, i) => {
                      const isLatest = frame.step?.side === side.key && frame.step?.action === "pick" && i === side.picks.length - 1;
                      return (
                        <div
                          key={`p-${hero}-${i}`}
                          className={`flex items-center gap-1.5 bg-bg px-1.5 py-1 ${isLatest ? "ring-2 ring-gold" : ""}`}
                        >
                          <div className="size-7 shrink-0 overflow-hidden">
                            <HeroPortrait name={hero} hero={heroMap.get(hero)} />
                          </div>
                          <span className="max-w-[78px] truncate text-[11px] font-semibold text-ink">{displayName(hero)}</span>
                        </div>
                      );
                    })}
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
                  <Select
                    size="sm"
                    aria-label={t("ลีกสำหรับวิเคราะห์")}
                    value={league}
                    onChange={(e) => {
                      reviewAbortRef.current?.abort();
                      setLeague(e.target.value as LeagueCode);
                      setReview(null);
                      setReviewError(null);
                      setReviewLoading(false);
                    }}
                    className="border-transparent bg-bg"
                  >
                    {REPLAY_LEAGUES.map((lg) => (
                      <option key={lg} value={lg}>{lg}</option>
                    ))}
                  </Select>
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

              {review && (
                review.turning_points.length === 0 ? (
                  <p className="text-xs text-good">{t("ไม่พบจุดพลาดใหญ่ ดราฟต์นี้ค่อนข้างนิ่งตลอดเกม")}</p>
                ) : (
                  <div className="grid gap-1.5">
                    {review.turning_points.map((tp) => {
                      const lost = tp.actor_delta_pct <= -1.5;
                      return (
                        <button
                          key={tp.step}
                          type="button"
                          onClick={() => { setPlaying(false); setStepIdx(tp.step + 1); }}
                          className="flex min-w-0 flex-wrap items-center justify-between gap-2 border border-transparent bg-bg px-2.5 py-2 text-left text-xs transition-colors hover:border-gold/40"
                        >
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <AlertTriangle className={`size-3.5 shrink-0 ${lost ? "text-red" : "text-warn"}`} aria-hidden="true" />
                            <span className={`font-mono text-[10px] font-bold ${tp.side === "blue" ? "text-blue" : "text-red"}`}>
                              #{tp.step + 1} {tp.side === "blue" ? "B" : "R"}
                            </span>
                            <span className="truncate font-semibold text-ink">
                              {displayName(tp.actual_hero)}
                            </span>
                            {tp.best_alternative && (
                              <span className="truncate text-dim">→ {displayName(tp.best_alternative)}</span>
                            )}
                          </span>
                          <span className={`shrink-0 font-mono text-[11px] font-bold tabular-nums ${lost ? "text-red" : "text-warn"}`}>
                            {lost
                              ? `${tp.actor_delta_pct.toFixed(1)}%`
                              : t("พลาดโอกาส +{0}%", tp.missed_edge_pct.toFixed(1))}
                          </span>
                        </button>
                      );
                    })}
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
