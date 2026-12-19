import { Check, CircleCheck, Lock, Sparkles, Users } from "@keyline-icons/react/sharp";
import { lazy, Suspense, useMemo, useState } from "react";
import { useLanguage } from "../../i18n/language";
import { CANONICAL_DRAFT_STEPS, type DraftPredictionResponse, type Hero } from "../../types/draft";
import type { LiveRoomConfig, LiveRoomState, ParticipantInfo, RoomRole } from "../../types/rooms";
import { displayName } from "../../utils/heroNames";
import { HeroGrid } from "../HeroGrid";
import { HeroPortrait } from "../HeroPortrait";
import { StableButtonLabel } from "../StableButtonLabel";
import { TeamColumn } from "../TeamColumn";
import { Button } from "../ui/Button";
import { Tabs } from "../ui/Tabs";

const DraftGamePlanPanel = lazy(() =>
  import("../DraftGamePlanPanel").then((m) => ({ default: m.DraftGamePlanPanel })),
);

interface LiveRoomBoardProps {
  config: LiveRoomConfig;
  state: LiveRoomState;
  role: RoomRole;
  participants: ParticipantInfo[];
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isHeroesLoading: boolean;
  isPaid: boolean;
  remainingMs: number | null;
  aiPrediction: DraftPredictionResponse | null;
  aiLoading: boolean;
  onReady: (ready: boolean) => void;
  onHover: (hero: string | null) => void;
  onLock: (hero: string) => void;
  onOpenAuthModal: () => void;
}

function formatTimer(ms: number | null): string {
  if (ms === null) return "--";
  return String(Math.ceil(ms / 1000)).padStart(2, "0");
}

function seriesWins(state: LiveRoomState): { winsA: number; winsB: number } {
  let winsA = 0;
  let winsB = 0;
  for (const g of state.games) {
    const winnerTeam =
      g.winner_side === "blue"
        ? g.blue_side_team
        : g.winner_side === "red"
          ? g.blue_side_team === "A"
            ? "B"
            : "A"
          : null;
    if (winnerTeam === "A") winsA += 1;
    else if (winnerTeam === "B") winsB += 1;
  }
  return { winsA, winsB };
}

export function LiveRoomBoard({
  config,
  state,
  role,
  participants,
  heroes,
  heroMap,
  isHeroesLoading,
  isPaid,
  remainingMs,
  aiPrediction,
  aiLoading,
  onReady,
  onHover,
  onLock,
  onOpenAuthModal,
}: LiveRoomBoardProps) {
  const { t } = useLanguage();
  const [selection, setSelection] = useState<{ hero: string; rev: number } | null>(null);
  const [centerTab, setCenterTab] = useState<"heroes" | "plan">("heroes");

  const currentStep = state.step_index < 18 ? CANONICAL_DRAFT_STEPS[state.step_index] : null;
  const activeRole: RoomRole | null = currentStep ? currentStep.side : null;
  const canAct =
    state.status === "drafting" &&
    currentStep !== null &&
    (role === "host" || role === activeRole);

  const blueTeamName = state.blue_side_team === "A" ? config.team_a_name : config.team_b_name;
  const redTeamName = state.blue_side_team === "A" ? config.team_b_name : config.team_a_name;
  const blueUsed = state.blue_side_team === "A" ? state.global_bans.team_a_used : state.global_bans.team_b_used;
  const redUsed = state.blue_side_team === "A" ? state.global_bans.team_b_used : state.global_bans.team_a_used;

  const unavailableHeroes = useMemo(() => {
    const set = new Set<string>([
      ...state.blue_picks,
      ...state.red_picks,
      ...state.blue_bans,
      ...state.red_bans,
    ]);
    if (config.global_ban && currentStep?.action === "pick") {
      for (const h of state.global_bans.universal_bans) set.add(h);
      const teamUsed = currentStep.side === "blue" ? blueUsed : redUsed;
      for (const h of teamUsed) set.add(h);
    }
    return set;
  }, [state.blue_picks, state.red_picks, state.blue_bans, state.red_bans, state.global_bans, config.global_ban, currentStep, blueUsed, redUsed]);

  const recommendedRanks = useMemo(() => {
    const map = new Map<string, number>();
    if (!aiPrediction || role === "spectator") return map;
    aiPrediction.recommendations.forEach((rec, idx) => map.set(rec.hero_name, idx + 1));
    return map;
  }, [aiPrediction, role]);

  const activeHover = currentStep ? (currentStep.side === "blue" ? state.blue_hover : state.red_hover) : null;
  const pendingCandidate = selection?.rev === state.rev && !unavailableHeroes.has(selection.hero) ? selection.hero : null;
  const { winsA, winsB } = seriesWins(state);
  const myReady = role === "blue" ? state.blue_ready : role === "red" ? state.red_ready : false;
  const showPlanTab = state.status === "game_complete" || state.status === "series_complete";

  function handleSelectHero(hero: string) {
    if (!canAct || unavailableHeroes.has(hero)) return;
    setSelection({ hero, rev: state.rev });
    onHover(hero);
  }

  function handleConfirmLock() {
    if (!canAct || !pendingCandidate) return;
    onLock(pendingCandidate);
    setSelection(null);
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6 sm:px-4 lg:pb-24">
      <div className="mx-auto max-w-[1920px] space-y-3">
        {/* Broadcast Turn & Score Banner */}
        <section className="flex flex-wrap items-center justify-between gap-3 clip-chamfer surface-card border border-line/60 bg-panel px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-3">
              <span className="min-w-0 truncate font-brand text-xs font-bold text-blue sm:text-sm">{blueTeamName}</span>
            <span className="font-mono text-sm font-bold text-ink tabular-nums">
              {state.blue_side_team === "A" ? `${winsA} : ${winsB}` : `${winsB} : ${winsA}`}
            </span>
            <span className="min-w-0 truncate font-brand text-xs font-bold text-red sm:text-sm">{redTeamName}</span>
            <span className="font-mono text-[11px] tabular-nums text-dim">
              {t("เกม {0}", state.game_number)} / Bo{config.best_of}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {currentStep && state.status !== "lobby" && (
              <span
                className={`font-brand text-xs font-bold tracking-wide ${currentStep.side === "blue" ? "text-blue" : "text-red"}`}
              >
                {currentStep.label ?? `${currentStep.side === "blue" ? "Blue" : "Red"} ${currentStep.action}`}
              </span>
            )}
            {config.timer_seconds !== null && (
              <span
                className={`min-w-[2.5rem] clip-chamfer-sm bg-bg px-2 py-0.5 text-center font-mono text-lg font-bold tabular-nums ${
                  remainingMs !== null && remainingMs <= 10_000 ? "text-red" : "text-gold"
                }`}
              >
                {formatTimer(remainingMs)}
              </span>
            )}
            <span className="inline-flex items-center gap-1 font-mono text-xs tabular-nums text-muted">
              <Users className="size-3.5" aria-hidden="true" />
              {participants.length}
            </span>
          </div>
        </section>

        {/* Lobby Ready Panel */}
        {state.status === "lobby" && (
          <section className="flex flex-wrap items-center justify-between gap-4 clip-chamfer surface-card border border-line/60 bg-panel p-4 sm:p-5">
            <div className="min-w-0 space-y-2">
              <h2 className="font-brand text-base font-bold tracking-wide text-ink">{t("รอสองฝั่งกดพร้อมเริ่ม")}</h2>
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <span className={`inline-flex min-w-0 items-center gap-1.5 ${state.blue_ready ? "text-good" : "text-muted"}`}>
                  <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words font-brand">{blueTeamName}: {state.blue_ready ? t("พร้อมแล้ว") : t("ยังไม่พร้อม")}</span>
                </span>
                <span className={`inline-flex min-w-0 items-center gap-1.5 ${state.red_ready ? "text-good" : "text-muted"}`}>
                  <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words font-brand">{redTeamName}: {state.red_ready ? t("พร้อมแล้ว") : t("ยังไม่พร้อม")}</span>
                </span>
              </div>
            </div>
            {(role === "blue" || role === "red") && (
              <Button
                variant={myReady ? "secondary" : "primary"}
                bold
                icon={Check}
                onClick={() => onReady(!myReady)}
              >
                <StableButtonLabel
                  message={myReady ? "ยกเลิกพร้อม" : "พร้อมเริ่ม"}
                  alternatives={["ยกเลิกพร้อม", "พร้อมเริ่ม"]}
                />
              </Button>
            )}
          </section>
        )}

        {/* Active 3-Column Broadcast Layout */}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 xl:grid-cols-[minmax(250px,300px)_minmax(0,1fr)_minmax(250px,300px)]">
          {/* Compact mobile/tablet teams */}
          <div className="grid min-w-0 grid-cols-2 gap-2 xl:hidden">
            <div className="min-w-0">
              <TeamColumn
                side="blue"
                teamName={blueTeamName}
                picks={state.blue_picks}
                bans={state.blue_bans}
                pickLanes={state.pick_lanes}
                usedHeroes={blueUsed}
                gameNumber={state.game_number}
                heroMap={heroMap}
                currentStep={currentStep}
                variant="compact"
              />
            </div>
            <div className="min-w-0">
              <TeamColumn
                side="red"
                teamName={redTeamName}
                picks={state.red_picks}
                bans={state.red_bans}
                pickLanes={state.pick_lanes}
                usedHeroes={redUsed}
                gameNumber={state.game_number}
                heroMap={heroMap}
                currentStep={currentStep}
                variant="compact"
              />
            </div>
          </div>

          <div className="hidden min-w-0 xl:block">
            <TeamColumn
              side="blue"
              teamName={blueTeamName}
              picks={state.blue_picks}
              bans={state.blue_bans}
              pickLanes={state.pick_lanes}
              usedHeroes={blueUsed}
              gameNumber={state.game_number}
              heroMap={heroMap}
              currentStep={currentStep}
              variant="full"
            />
          </div>

          {/* Center Column */}
          <div className="min-w-0 space-y-3">
            {/* Hover Preview & Primary Lock Bar */}
            {currentStep && state.status !== "lobby" && (
              <div className="flex flex-wrap items-center justify-between gap-2 clip-chamfer surface-card border border-line/60 bg-panel px-3 py-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  {activeHover && heroMap.get(activeHover) ? (
                    <>
                      <div className="size-9 shrink-0 overflow-hidden clip-chamfer-sm">
                        <HeroPortrait name={activeHover} hero={heroMap.get(activeHover)} />
                      </div>
                      <div className="min-w-0">
                        <span className="block font-display text-[11px] font-semibold text-muted">{t("กำลังเล็ง")}</span>
                        <span className="block truncate font-brand text-sm font-bold text-ink">
                          {displayName(activeHover)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <span className="text-xs text-muted">
                      {canAct ? t("แตะฮีโร่ด้านล่างเพื่อเล็งก่อนกดยืนยัน") : t("รอฝั่งที่ถึงตาเลือกฮีโร่")}
                    </span>
                  )}
                </div>

                {canAct && (
                  <Button
                    variant="primary"
                    icon={Lock}
                    disabled={!pendingCandidate}
                    onClick={handleConfirmLock}
                  >
                    <StableButtonLabel message="ยืนยันตัวละคร" />
                  </Button>
                )}
              </div>
            )}

            {/* Optional Private AI Strip (never shown to Spectators or when ai_mode=off) */}
            {config.ai_mode === "private" && role !== "spectator" && state.status === "drafting" && (
              <div className="clip-chamfer surface-card border border-line/60 bg-panel px-3 py-2">
                <div className="flex items-center gap-2 pb-1.5">
                  <Sparkles className="size-3.5 text-gold" aria-hidden="true" />
                  <span className="font-display text-[11px] font-bold text-gold">{t("AI ส่วนตัว")}</span>
                  {aiLoading && <span className="text-[11px] text-dim">{t("กำลังคำนวณ…")}</span>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(aiPrediction?.recommendations ?? []).slice(0, 5).map((rec) => (
                    <button
                      key={rec.hero_name}
                      type="button"
                      disabled={!canAct || unavailableHeroes.has(rec.hero_name)}
                      onClick={() => handleSelectHero(rec.hero_name)}
                      className="inline-flex min-h-8 items-center gap-1.5 clip-chamfer-sm bg-panel-2 px-2 py-1 text-xs text-ink hover:bg-line-strong disabled:opacity-45"
                    >
                      <span className="truncate font-brand font-semibold">{displayName(rec.hero_name)}</span>
                      <span className="font-mono text-[11px] text-gold tabular-nums">
                        {rec.probability_pct.toFixed(0)}%
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {showPlanTab && (
              <Tabs
                label={t("มุมมองหลังดราฟต์")}
                value={centerTab}
                onChange={setCenterTab}
                items={[
                  { key: "heroes", label: t("รายชื่อฮีโร่") },
                  { key: "plan", label: t("แผนการเล่น") },
                ]}
              />
            )}

            {showPlanTab && centerTab === "plan" ? (
              <Suspense fallback={null}>
                <DraftGamePlanPanel
                  bluePicks={state.blue_picks}
                  redPicks={state.red_picks}
                  blueBans={state.blue_bans}
                  redBans={state.red_bans}
                  pickLanes={state.pick_lanes}
                  heroMap={heroMap}
                  blueName={blueTeamName}
                  redName={redTeamName}
                  isPaidUser={isPaid}
                  onSignIn={onOpenAuthModal}
                />
              </Suspense>
            ) : (
              <HeroGrid
                heroes={heroes}
                unavailableHeroes={unavailableHeroes}
                blueUsedHeroes={config.global_ban ? blueUsed : undefined}
                redUsedHeroes={config.global_ban ? redUsed : undefined}
                universalBans={config.global_ban ? state.global_bans.universal_bans : undefined}
                blueTeamName={blueTeamName}
                redTeamName={redTeamName}
                recommendedRanks={recommendedRanks}
                missingAllyLanes={[]}
                currentStep={currentStep}
                allowLock={canAct}
                isHeroesLoading={isHeroesLoading}
                onLockHero={handleSelectHero}
              />
            )}
          </div>

          <div className="hidden min-w-0 xl:block">
            <TeamColumn
              side="red"
              teamName={redTeamName}
              picks={state.red_picks}
              bans={state.red_bans}
              pickLanes={state.pick_lanes}
              usedHeroes={redUsed}
              gameNumber={state.game_number}
              heroMap={heroMap}
              currentStep={currentStep}
              variant="full"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
