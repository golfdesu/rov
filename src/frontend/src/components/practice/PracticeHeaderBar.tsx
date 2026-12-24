import { SegmentedControl } from "../ui/SegmentedControl";
import { ToggleChip } from "../ui/ToggleChip";
import { Bot, CirclePlus, Shuffle, Sparkles } from "@keyline-icons/react/sharp";
import { useLanguage } from "../../i18n/language";
import type { DraftStep } from "../../types/draft";
import { trackTelemetryEvent } from "../../utils/telemetry";
import { PRACTICE_GAME_COUNTS, type PracticeGameCount, type PracticeRoundMeta } from "../../utils/practiceHistory";
import {
  PRACTICE_DIFFICULTIES,
  PRACTICE_PERSONAS,
  type PracticeBotDifficulty,
  type PracticeBotPersona,
} from "../../utils/practicePersona";
import { StableButtonLabel } from "../StableButtonLabel";
import type { Side } from "../practiceShared";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";

interface PracticeHeaderBarProps {
  gameCount: PracticeGameCount;
  gameNumber: number;
  quotaLimit: number | null;
  quotaRemaining: number | null;
  resetCountdown: string;
  playerSide: Side;
  currentStep: DraftStep | null;
  showHints: boolean;
  persona: PracticeBotPersona;
  difficulty: PracticeBotDifficulty;
  hasAnyAction: boolean;
  onUpdateMeta: (updater: (prev: PracticeRoundMeta) => PracticeRoundMeta) => void;
  requestSwitchSide: (targetSide: Side, allowSameSide?: boolean) => void;
  onRequestRestart: () => void;
  onRestart: () => void;
}

/** Practice sub-header: series length, game and quota chips, side switcher, hints and new round. */
export function PracticeHeaderBar({
  gameCount,
  gameNumber,
  quotaLimit,
  quotaRemaining,
  resetCountdown,
  playerSide,
  currentStep,
  showHints,
  persona,
  difficulty,
  hasAnyAction,
  onUpdateMeta,
  requestSwitchSide,
  onRequestRestart,
  onRestart,
}: PracticeHeaderBarProps) {
  const { t } = useLanguage();
  return (
    <>
      {/* Sub-Header Controls Bar (Single compact row on mobile, full bar on >= sm) */}
      <div className="shrink-0 border-b border-line bg-panel/60 px-2 py-1 sm:px-3 sm:py-1.5 xl:px-4">
        <div className="mx-auto flex max-w-[1920px] flex-wrap items-center justify-between gap-1 sm:gap-1.5">
          {/* Left: Mode badge + Series BoX selector + Game Status */}
          <div className="order-1 flex min-w-0 items-center gap-1 sm:flex-wrap sm:gap-2">
            <div className="hidden items-center gap-1.5 sm:flex">
              <Bot className="size-4 shrink-0 text-gold" aria-hidden="true" />
              <span className="font-brand text-xs font-bold tracking-wide text-ink sm:text-sm">
                {t("ซ้อมดราฟต์บอท")}
              </span>
            </div>

            <Select
              size="sm"
              aria-label={t("จำนวนเกม")}
              value={gameCount}
              onChange={(e) => onUpdateMeta((prev) => ({ ...prev, gameCount: Number(e.target.value) as PracticeGameCount }))}
              className="min-h-7 shrink-0 border-transparent bg-bg px-1.5 font-mono font-bold tabular-nums text-gold sm:hidden"
            >
              {PRACTICE_GAME_COUNTS.map((count) => (
                <option key={count} value={count} disabled={count < gameNumber} className="bg-panel text-ink">
                  Bo{count}
                </option>
              ))}
            </Select>

            <SegmentedControl
              options={PRACTICE_GAME_COUNTS.map((count) => ({
                value: count,
                label: <span className="font-mono tabular-nums">Bo{count}</span>,
                disabled: count < gameNumber,
              }))}
              value={gameCount}
              onChange={(count) => onUpdateMeta((prev) => ({ ...prev, gameCount: count }))}
              ariaLabel={t("จำนวนเกม")}
              size="sm"
              className="shrink-0 max-sm:hidden"
            />

            <span className="shrink-0 clip-chamfer-sm border border-transparent bg-line px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums text-ink sm:px-2">
              <span>{t("เกม {0}/{1}", gameNumber, gameCount)}</span>
            </span>

            {gameNumber > 1 && (
              <span className="hidden clip-chamfer-sm bg-panel-2 px-1.5 py-0.5 font-display text-[10px] text-muted sm:inline-block">
                {gameNumber === 7 ? t("G7 ใช้ฮีโร่เดิมได้") : "Global Ban"}
              </span>
            )}

            {quotaLimit !== null && quotaRemaining !== null && (
              <span
                title={t("รีเซ็ตในอีก {0} (วันจันทร์ 00:00 น.)", resetCountdown)}
                className={`shrink-0 clip-chamfer-sm border px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums sm:px-2 ${
                  quotaRemaining === 0
                    ? "border-transparent bg-red/15 text-red"
                    : quotaRemaining <= 3
                      ? "border-transparent bg-gold/10 text-gold"
                      : "border-transparent bg-line text-muted"
                }`}
              >
                <span className="sm:hidden">{t("เหลือ {0} เกม", quotaRemaining)}</span>
                <span className="hidden sm:inline">
                  {t("เหลือ {0}/{1} เกม · รีเซ็ตใน {2}", quotaRemaining, quotaLimit, resetCountdown)}
                </span>
              </span>
            )}
          </div>

          {/* Mobile Row 1 Right / Desktop Right: AI Hints + New Round */}
          <div className="order-2 ml-auto flex shrink-0 items-center gap-1 sm:order-3 sm:ml-0 sm:gap-1.5">
            {currentStep && (
              <ToggleChip
                active={showHints}
                size="sm"
                aria-label={t("ตัวช่วย")}
                title={t("ตัวช่วย")}
                onClick={() => {
                  if (showHints) trackTelemetryEvent("feat_practice_hints_off");
                  onUpdateMeta((prev) => ({ ...prev, showHints: !prev.showHints }));
                }}
              >
                <Sparkles className={`size-3.5 shrink-0 ${showHints ? "text-gold" : "text-dim"}`} aria-hidden="true" />
                <span><StableButtonLabel message="ตัวช่วย" /></span>
              </ToggleChip>
            )}

            <Button
              type="button"
              onClick={() => {
                if (hasAnyAction || gameNumber > 1) {
                  onRequestRestart();
                } else {
                  onRestart();
                }
              }}
              aria-label={t("เริ่มรอบใหม่")}
              title={t("เริ่มรอบใหม่")}
              size="toolbar"
            >
              <CirclePlus className="size-3.5 shrink-0 text-gold" aria-hidden="true" />
              <span className="sm:hidden"><StableButtonLabel message="รอบใหม่" /></span>
              <span className="hidden sm:inline"><StableButtonLabel message="เริ่มรอบใหม่" /></span>
            </Button>
          </div>

          {/* Mobile Row 2 / Desktop Middle-Right: Persona + Difficulty + Side switcher */}
          <div className="order-3 flex w-full min-w-0 items-center justify-between gap-1 sm:order-2 sm:ml-auto sm:w-auto sm:justify-start sm:gap-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1 sm:flex-none sm:gap-1.5">
              <Select
                size="sm"
                aria-label={t("สไตล์ AI")}
                title={t(PRACTICE_PERSONAS.find((p) => p.id === persona)?.description ?? "")}
                value={persona}
                onChange={(e) => onUpdateMeta((prev) => ({ ...prev, persona: e.target.value as PracticeBotPersona }))}
                className="min-h-7 min-w-0 flex-1 border-transparent bg-bg px-1.5 sm:flex-none sm:px-2"
              >
                {PRACTICE_PERSONAS.map((opt) => (
                  <option key={opt.id} value={opt.id} className="bg-panel text-ink">
                    {t(opt.label)}
                  </option>
                ))}
              </Select>
              <Select
                size="sm"
                aria-label={t("ระดับความยาก")}
                value={difficulty}
                onChange={(e) => onUpdateMeta((prev) => ({ ...prev, difficulty: e.target.value as PracticeBotDifficulty }))}
                className="min-h-7 shrink-0 border-transparent bg-bg px-1.5 text-gold sm:px-2"
              >
                {PRACTICE_DIFFICULTIES.map((opt) => (
                  <option key={opt.id} value={opt.id} className="bg-panel text-ink">
                    {t(opt.label)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="inline-flex shrink-0 items-center clip-chamfer-sm bg-panel">
              <SegmentedControl
                options={[
                  {
                    value: "blue",
                    label: <><span className="sm:hidden">{t("น้ำเงิน")}</span><span className="hidden sm:inline"><StableButtonLabel message="ฝั่งน้ำเงิน" /></span></>,
                    ariaLabel: t("ฝั่งน้ำเงิน"),
                    title: t("ฝั่งน้ำเงิน"),
                  },
                  {
                    value: "red",
                    label: <><span className="sm:hidden">{t("แดง")}</span><span className="hidden sm:inline"><StableButtonLabel message="ฝั่งแดง" /></span></>,
                    ariaLabel: t("ฝั่งแดง"),
                    title: t("ฝั่งแดง"),
                  },
                ]}
                value={playerSide}
                onChange={requestSwitchSide}
                ariaLabel={t("เลือกฝั่งที่ต้องการดู")}
                size="sm"
                optionClassName="max-sm:px-1.5 first:aria-checked:bg-blue/20 first:aria-checked:text-blue last:aria-checked:bg-red/20 last:aria-checked:text-red"
              />
              <button
                type="button"
                title={t("สุ่มฝั่ง")}
                aria-label={t("สุ่มฝั่ง")}
                onClick={() => requestSwitchSide(Math.random() < 0.5 ? "blue" : "red", true)}
                className="inline-flex h-7 items-center gap-1 clip-chamfer-sm border-l border-line px-1.5 font-display text-[11px] font-semibold text-muted transition-colors hover:text-gold sm:px-2"
              >
                <Shuffle className="size-3 shrink-0" aria-hidden="true" />
                <span className="hidden md:inline"><StableButtonLabel message="สุ่มฝั่ง" /></span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
