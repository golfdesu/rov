import { ArrowRight, RotateCcw, Share2, Trophy } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import type { useDraft } from "../hooks/useDraft";
import { useLanguage } from "../i18n/language";
import { CANONICAL_DRAFT_STEPS } from "../types/draft";
import {
  heroesByStep,
  LANE_SHORT,
  laneKey,
  reconstructDraftHistory,
} from "../utils/draft";
import { displayName } from "../utils/heroNames";
import { type PracticeGameCount } from "../utils/practiceHistory";
import { HeroPortrait } from "./HeroPortrait";
import { LaneIcon } from "./LaneIcon";
import { BUTTON_CLASS, SIDES, type Side } from "./practiceShared";
import { StableButtonLabel } from "./StableButtonLabel";

const DraftShareModal = lazy(() =>
  import("./DraftShareModal").then((m) => ({ default: m.DraftShareModal })),
);

interface PracticeReviewProps {
  draft: ReturnType<typeof useDraft>;
  playerSide: Side;
  playerEstimate: number | null;
  evaluationFailed: boolean;
  gameCount: PracticeGameCount;
  previousEstimates: Record<number, number | null>;
  quotaExhausted?: boolean;
  onNextGame: (side: Side) => void;
}

export function PracticeReview({
  draft,
  playerSide,
  playerEstimate,
  evaluationFailed,
  gameCount,
  previousEstimates,
  quotaExhausted = false,
  onNextGame,
}: PracticeReviewProps) {
  const { language, t } = useLanguage();
  const [nextSide, setNextSide] = useState<Side>(playerSide);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const stepHeroes = heroesByStep(draft);
  const { history } = reconstructDraftHistory(draft);
  const playerPicks = CANONICAL_DRAFT_STEPS.filter((step) => step.side === playerSide && step.action === "pick");
  const gameNumber = draft.globalBans.gameNumber;
  const seriesFinished = gameCount > 1 && gameNumber === gameCount;

  const blueWin =
    playerEstimate !== null ? (playerSide === "blue" ? playerEstimate : 100 - playerEstimate) : 50;
  const redWin = 100 - blueWin;
  const playerFavoured = playerEstimate !== null && playerEstimate >= 50;
  const shareCardData = useMemo(
    () => ({
      mode: "practice" as const,
      blueTeamName: t(playerSide === "blue" ? "คุณ" : "AI"),
      redTeamName: t(playerSide === "red" ? "คุณ" : "AI"),
      blueBans: draft.blueBans,
      redBans: draft.redBans,
      bluePicks: draft.bluePicks,
      redPicks: draft.redPicks,
      pickLanes: draft.shareLanes,
      blueWinRate: playerEstimate !== null ? blueWin : null,
      gameLabel: t("เกม {0} จาก {1}", gameNumber, gameCount),
      heroMap: draft.heroMap,
      language,
    }),
    [
      blueWin,
      draft.blueBans,
      draft.bluePicks,
      draft.heroMap,
      draft.shareLanes,
      draft.redBans,
      draft.redPicks,
      gameCount,
      gameNumber,
      language,
      playerEstimate,
      playerSide,
      t,
    ],
  );

  return (
    <div className="flex flex-col gap-3">
      {/* Broadcast Post-Draft Verdict Banner */}
      <section className="border border-line bg-panel p-3.5 clip-chamfer sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center border border-gold/40 bg-gold/10 text-gold">
              <Trophy className="size-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-base font-bold tracking-wide text-ink sm:text-lg">
                  {t("ทบทวนดราฟต์")}
                </h2>
                <span className="border border-gold/40 bg-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-gold">
                  {t("เกม {0}/{1}", gameNumber, gameCount)}
                </span>
              </div>
              {playerEstimate !== null ? (
                <p className={`font-mono text-xs font-semibold tabular-nums sm:text-sm ${playerFavoured ? "text-good" : "text-muted"}`}>
                  {t("โอกาสชนะฝั่งคุณ {0}%", playerEstimate.toFixed(1))}
                </p>
              ) : draft.predictQuotaBlocked ? null : evaluationFailed ? (
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-red">
                  <span>{t("ยังประเมินดราฟต์ไม่ได้")}</span>
                  <button type="button" className={`${BUTTON_CLASS} border-line-strong bg-bg text-ink`} onClick={draft.retryPredict}>
                    <StableButtonLabel message="ลองอีกครั้ง" />
                  </button>
                </div>
              ) : (
                <p role="status" className="text-xs text-muted">{t("กำลังประเมินดราฟต์…")}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {playerEstimate !== null && (
              <div className="w-full max-w-xs space-y-1 sm:w-64">
                <div className="flex items-center justify-between font-mono text-xs font-bold tabular-nums">
                  <span className="text-blue">
                    {t(playerSide === "blue" ? "คุณ" : "AI")} · {blueWin.toFixed(1)}%
                  </span>
                  <span className="text-red">
                    {redWin.toFixed(1)}% · {t(playerSide === "red" ? "คุณ" : "AI")}
                  </span>
                </div>
                <div className="relative flex h-2 w-full overflow-hidden bg-panel-2">
                  <div className="h-full bg-gradient-to-r from-blue-deep to-blue" style={{ width: `${blueWin}%` }} />
                  <div className="h-full flex-1 bg-gradient-to-l from-red-deep to-red" />
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={() => setIsShareModalOpen(true)}
              className={`${BUTTON_CLASS} border-gold/50 bg-gold/10 text-gold hover:bg-gold hover:text-bg`}
            >
              <Share2 className="size-3.5 shrink-0" aria-hidden="true" />
              <StableButtonLabel message="แชร์รูป" />
            </button>
          </div>
        </div>
        {isShareModalOpen && (
          <Suspense fallback={null}>
            <DraftShareModal data={shareCardData} onClose={() => setIsShareModalOpen(false)} />
          </Suspense>
        )}

        {/* Next Game Action Bar */}
        {gameNumber < gameCount && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 border-t border-line pt-3">
            <fieldset className="flex flex-wrap items-center gap-2">
              <legend className="sr-only">{t("ฝั่งเกมถัดไป")}</legend>
              <span className="font-display text-xs font-semibold text-muted">{t("ฝั่งเกมถัดไป")}:</span>
              <div className="inline-flex border border-line bg-bg p-0.5">
                {SIDES.map(({ value, label, color }) => {
                  const selected = nextSide === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setNextSide(value)}
                      className={`h-7 px-3 font-display text-xs font-bold transition-colors ${
                        selected ? `bg-gold/15 ${color} ring-1 ring-gold/60 ring-inset` : "text-muted hover:text-ink"
                      }`}
                    >
                      <StableButtonLabel message={label} />
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <button
              type="button"
              className="inline-flex min-h-8 items-center justify-center gap-1.5 border border-gold bg-gold px-4 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 disabled:opacity-50"
              disabled={quotaExhausted || (playerEstimate === null && !evaluationFailed)}
              onClick={() => onNextGame(nextSide)}
            >
              <StableButtonLabel message="เกมถัดไป" />
              <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        )}
      </section>

      {/* Series Summary Card (Bo3/Bo5/Bo7) */}
      {seriesFinished && (
        <section className="space-y-2.5 border border-line bg-panel p-3.5 sm:p-4">
          <h3 className="font-display text-sm font-bold tracking-wide text-gold">{t("ผลประเมินทั้งแมตช์")}</h3>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
            {Array.from({ length: gameCount }, (_, index) => {
              const game = index + 1;
              const estimate = game === gameNumber ? playerEstimate : previousEstimates[game] ?? null;
              const good = estimate !== null && estimate >= 50;
              return (
                <div key={game} className="min-w-0 border border-line bg-bg px-2.5 py-2">
                  <dt className="font-mono text-[10px] font-semibold text-dim">{t("เกม {0}", game)}</dt>
                  <dd className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${estimate === null ? "text-muted" : good ? "text-good" : "text-ink"}`}>
                    {estimate === null ? t("ยังไม่มีผลประเมิน") : `${estimate.toFixed(1)}%`}
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      )}

      {/* 5-Pick Replay Cards with Hero Portraits */}
      <section className="space-y-2.5 border border-line bg-panel p-3.5 sm:p-4">
        <p className="text-xs text-muted">{t("เลือกจังหวะที่จะลองใหม่ แล้วดราฟต์ต่อจากจุดนั้นกับ AI")}</p>
        <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {playerPicks.map((step, pickIdx) => {
            if (!step || !history[step.step]) return null;
            const hero = stepHeroes[step.step];
            if (!hero) return null;
            const heroObj = draft.heroMap.get(hero);
            const lane = draft.displayLanes[hero] ?? (heroObj
              ? laneKey(heroObj.main_pro_lane && heroObj.main_pro_lane !== "Unpicked" ? heroObj.main_pro_lane : heroObj.lane)
              : "");
            const reply = CANONICAL_DRAFT_STEPS.slice(step.step + 1).find((later) => later.side !== playerSide);
            const replyHero = reply ? stepHeroes[reply.step] : null;
            return (
              <button
                key={step.step}
                type="button"
                className="group flex min-h-14 items-center justify-between gap-3 border border-line-strong bg-bg p-2 text-left transition-colors hover:border-gold/60 hover:bg-panel-2 focus-visible:outline-2 focus-visible:outline-gold"
                onClick={() => draft.importDraft(history[step.step])}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <div className={`relative size-11 shrink-0 overflow-hidden border ${playerSide === "blue" ? "border-blue/50" : "border-red/50"}`}>
                    <HeroPortrait name={hero} hero={heroObj} />
                    {lane && (
                      <span className="absolute right-0 bottom-0 grid size-4 place-items-center bg-bg/90">
                        <LaneIcon lane={lane} className="size-3" />
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-display text-sm font-bold text-ink group-hover:text-gold">
                        {t("ลอง Pick {0} ใหม่ · {1}", pickIdx + 1, displayName(hero))}
                      </span>
                      {lane && LANE_SHORT[lane] && (
                        <span className="shrink-0 border border-line bg-panel px-1 font-mono text-[9px] font-bold text-muted">
                          {LANE_SHORT[lane].en}
                        </span>
                      )}
                    </div>
                    {reply && replyHero && (
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                        <div className="size-4 shrink-0 overflow-hidden border border-line">
                          <HeroPortrait name={replyHero} hero={draft.heroMap.get(replyHero)} />
                        </div>
                        <span className="truncate">
                          {t(reply.action === "pick" ? "เทิร์นถัดไปของ AI เลือก {0}" : "เทิร์นถัดไปของ AI แบน {0}", displayName(replyHero))}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
                <span className="flex shrink-0 items-center gap-1 border border-gold/40 bg-gold/10 px-2 py-1 font-display text-[11px] font-bold text-gold transition-colors group-hover:bg-gold group-hover:text-bg">
                  <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline"><StableButtonLabel message="ลองใหม่" /></span>
                </span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
