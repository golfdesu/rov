import { useCallback, useMemo, useRef, useState } from "react";
import { SegmentedControl } from "../ui/SegmentedControl";
import { ToggleChip } from "../ui/ToggleChip";
import { Bot, Check, ChevronDown, CirclePlus, Shuffle, Sparkles } from "@keyline-icons/react/sharp";
import { usePopover } from "../../hooks/usePopover";
import { useLanguage } from "../../i18n/language";
import type { DraftStep } from "../../types/draft";
import { trackTelemetryEvent } from "../../utils/telemetry";
import { PRACTICE_GAME_COUNTS, type PracticeGameCount, type PracticeRoundMeta } from "../../utils/practiceHistory";
import {
  PRACTICE_DIFFICULTIES,
  PRACTICE_PERSONAS,
  PRACTICE_STYLES,
  type PracticeBotDifficulty,
  type PracticeBotPersona,
  type PracticeBotStyle,
} from "../../utils/practicePersona";
import { StableButtonLabel } from "../StableButtonLabel";
import type { Side } from "../practiceShared";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";

interface PracticeLeagueStylePopoverProps {
  persona: PracticeBotPersona;
  style: PracticeBotStyle;
  onSelectPersona: (value: PracticeBotPersona) => void;
  onSelectStyle: (value: PracticeBotStyle) => void;
}

function PracticeLeagueStylePopover({
  persona,
  style,
  onSelectPersona,
  onSelectStyle,
}: PracticeLeagueStylePopoverProps) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopover({ open, ref: containerRef, onClose: close, returnFocusRef: buttonRef });

  const activePersona = PRACTICE_PERSONAS.find((p) => p.id === persona) ?? PRACTICE_PERSONAS[0];
  const activeStyle = PRACTICE_STYLES.find((s) => s.id === style) ?? PRACTICE_STYLES[0];
  const triggerLabel =
    style === "balanced"
      ? t(activePersona.label)
      : `${activePersona.shortLabel} · ${t(activeStyle.shortLabel)}`;

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1 sm:w-[144px] sm:flex-none">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("เมต้าลีกและสไตล์ AI ({0})", triggerLabel)}
        title={`${t(activePersona.description)} · ${t(activeStyle.description)}`}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex min-h-7 w-full items-center justify-between gap-1 clip-chamfer-sm border bg-bg px-2 font-display text-xs font-semibold text-ink transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
          open ? "border-gold/60" : "border-transparent hover:border-line-strong"
        }`}
      >
        <span className="truncate">{triggerLabel}</span>
        <ChevronDown
          className={`size-3 shrink-0 text-muted transition-transform ${open ? "rotate-180 text-gold" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t("เมต้าลีกและสไตล์ AI")}
          className="absolute top-full left-0 z-40 mt-1.5 max-h-[75vh] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto whitespace-normal clip-chamfer-sm border border-line-strong bg-panel p-2 shadow-2xl"
        >
          <div id="practice-league-heading" className="px-1.5 pb-1 font-mono text-[10px] font-bold tracking-wider text-dim">
            {t("เมต้าตามลีก")}
          </div>
          <div role="radiogroup" aria-labelledby="practice-league-heading" className="flex flex-col gap-0.5">
            {PRACTICE_PERSONAS.map((opt) => {
              const selected = opt.id === persona;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onSelectPersona(opt.id)}
                  className={`flex w-full flex-col clip-chamfer-sm px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                    selected ? "bg-gold/15" : "hover:bg-panel-2"
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className={`font-display text-xs font-semibold ${selected ? "text-gold" : "text-ink"}`}>
                      {t(opt.label)}
                    </span>
                    {selected && <Check className="size-3.5 shrink-0 text-gold" aria-hidden="true" />}
                  </span>
                  <span className="mt-0.5 font-display text-[11px] leading-snug text-muted">
                    {t(opt.description)}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-2 border-t border-line/70 pt-2">
            <div className="px-1 pb-1.5 font-mono text-[10px] font-bold tracking-wider text-dim">
              {t("สไตล์การดราฟต์ · {0}", activePersona.shortLabel)}
            </div>
            <SegmentedControl
              fullWidth
              size="sm"
              ariaLabel={t("สไตล์การดราฟต์")}
              value={style}
              onChange={onSelectStyle}
              options={PRACTICE_STYLES.map((opt) => ({
                value: opt.id,
                label: t(opt.shortLabel),
                ariaLabel: t(opt.label),
                title: t(opt.description),
              }))}
            />
            <p className="mt-1.5 px-1 font-display text-[11px] leading-snug text-muted">
              {t(activeStyle.description)}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

interface PracticeDifficultyMenuProps {
  difficulty: PracticeBotDifficulty;
  onSelect: (value: PracticeBotDifficulty) => void;
}

function PracticeDifficultyMenu({ difficulty, onSelect }: PracticeDifficultyMenuProps) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopover({ open, ref: containerRef, onClose: close, returnFocusRef: buttonRef });

  const activeDifficulty = useMemo(
    () => PRACTICE_DIFFICULTIES.find((d) => d.id === difficulty) ?? PRACTICE_DIFFICULTIES[1],
    [difficulty],
  );

  return (
    <div ref={containerRef} className="relative w-[108px] shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("ระดับความยาก ({0})", activeDifficulty.label)}
        title={t(activeDifficulty.description)}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex min-h-7 w-full items-center justify-between gap-1 clip-chamfer-sm border bg-bg px-2 font-display text-xs font-semibold text-gold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
          open ? "border-gold/60" : "border-transparent hover:border-line-strong"
        }`}
      >
        <span className="truncate">{activeDifficulty.label}</span>
        <ChevronDown
          className={`size-3 shrink-0 text-muted transition-transform ${open ? "rotate-180 text-gold" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t("ระดับความยาก")}
          className="absolute top-full left-1/2 z-40 mt-1.5 max-h-[75vh] w-64 max-w-[calc(100vw-1rem)] -translate-x-1/2 overflow-y-auto whitespace-normal clip-chamfer-sm border border-line-strong bg-panel p-1.5 shadow-2xl sm:left-auto sm:right-0 sm:translate-x-0"
        >
          <div className="flex flex-col gap-0.5">
            {PRACTICE_DIFFICULTIES.map((opt) => {
              const selected = opt.id === difficulty;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onClick={() => {
                    onSelect(opt.id);
                    setOpen(false);
                  }}
                  className={`flex w-full flex-col clip-chamfer-sm px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold ${
                    selected ? "bg-gold/15" : "hover:bg-panel-2"
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className={`font-display text-xs font-semibold ${selected ? "text-gold" : "text-ink"}`}>
                      {opt.label}
                    </span>
                    {selected && <Check className="size-3.5 shrink-0 text-gold" aria-hidden="true" />}
                  </span>
                  <span className="mt-0.5 font-display text-[11px] leading-snug text-muted">
                    {t(opt.description)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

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
  style: PracticeBotStyle;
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
  style,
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
              <PracticeLeagueStylePopover
                persona={persona}
                style={style}
                onSelectPersona={(nextPersona) => onUpdateMeta((prev) => ({ ...prev, persona: nextPersona }))}
                onSelectStyle={(nextStyle) => onUpdateMeta((prev) => ({ ...prev, style: nextStyle }))}
              />
              <PracticeDifficultyMenu
                difficulty={difficulty}
                onSelect={(nextDifficulty) => onUpdateMeta((prev) => ({ ...prev, difficulty: nextDifficulty }))}
              />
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
