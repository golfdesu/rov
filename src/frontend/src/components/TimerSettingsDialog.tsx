import { useLanguage } from "../i18n/language";
import { Timer, TimerReset, Volume2, VolumeX, X, Zap } from "lucide-react";
import { useId } from "react";
import { isLocalTestHost, TIMER_PRESETS } from "../hooks/useDraftTimer";
import { Modal } from "./Modal";
import type { DraftTimerControlProps } from "./ScoreBar";
import { StableButtonLabel } from "./StableButtonLabel";

/** Draft timer settings dialog, loaded only when a user opens it. */
export default function TimerSettingsDialog({
  timer,
  onClose,
}: {
  timer: DraftTimerControlProps;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const timerSettingsTitleId = useId();
  const closeTimerSettings = onClose;
  return (
    <Modal labelledBy={timerSettingsTitleId} className="max-w-sm border-gold/40" onClose={closeTimerSettings}>
      {(requestClose) => (
        <>
          <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
            <div className="flex items-center gap-2">
              <Timer className="h-4 w-4 text-gold" />
              <h2 id={timerSettingsTitleId} className="font-display text-sm font-bold tracking-wide text-ink">
                {t("ตั้งค่าตัวจับเวลาดราฟต์")}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("ปิดตั้งค่าเวลา")}
              className="inline-flex h-7 w-7 items-center justify-center text-dim transition-colors hover:bg-panel-2 hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-4 p-4 text-xs">
            {/* Enable toggle */}
            <div className="flex items-center justify-between gap-2 border border-line bg-panel-2/60 px-3 py-2.5">
              <div>
                <div className="font-display font-bold text-ink">{t("สถานะตัวจับเวลา")}</div>
                <div className="text-[11px] text-dim">{t("นับใหม่ทุกเทิร์น")}</div>
              </div>
              <button
                type="button"
                aria-pressed={timer.enabled}
                onClick={timer.onToggleEnabled}
                className={`inline-flex min-h-7 items-center gap-1.5 border border-line-strong px-3 py-1 font-mono text-[11px] font-bold transition-colors ${
                  timer.enabled
                    ? "bg-panel-2 text-ink"
                    : "bg-panel text-muted hover:text-ink"
                }`}
              >
                <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full bg-good ${timer.enabled ? "" : "invisible"}`} />
                <StableButtonLabel message={timer.enabled ? "เปิดอยู่" : "ปิดอยู่"} alternatives={["เปิดอยู่", "ปิดอยู่"]} />
              </button>
            </div>

            {/* Preset selection */}
            <div className="space-y-1.5">
              <div className="font-display text-[11px] font-bold uppercase tracking-wider text-muted">
                {t("เวลาต่อเทิร์น")}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {TIMER_PRESETS.filter((p) => !p.devOnly || isLocalTestHost()).map((p) => {
                  const active = timer.preset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => timer.onSetPreset(p.id)}
                      className={`flex min-h-9 min-w-0 flex-col items-start justify-center border px-2.5 py-1.5 text-left transition-colors ${
                        p.devOnly ? "col-span-2 border-dashed" : ""
                      } ${
                        active
                          ? "border-gold bg-gold/15 text-gold"
                          : "border-line bg-bg/60 text-muted hover:border-line-strong hover:text-ink"
                      }`}
                    >
                      <span className="max-w-full truncate font-mono text-[11px] font-bold"><StableButtonLabel message={p.label} className="inline-grid text-left" /></span>
                      <span className="text-[10px] text-dim"><StableButtonLabel message={p.description} className="inline-grid text-left" /></span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sound + Auto-lock toggles */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={timer.onToggleSound}
                className="flex min-h-9 w-full items-center justify-between gap-2 border border-line bg-bg/60 px-3 py-2 text-left transition-colors hover:border-line-strong"
              >
                <span className="flex min-w-0 items-center gap-2 font-display font-semibold text-ink">
                  {timer.soundEnabled ? (
                    <Volume2 className="h-4 w-4 shrink-0 text-gold" />
                  ) : (
                    <VolumeX className="h-4 w-4 shrink-0 text-dim" />
                  )}
                  <StableButtonLabel message="เสียงเตือน 5 วิสุดท้าย" className="inline-grid text-left" />
                </span>
                <span
                  className={`shrink-0 border px-2 py-0.5 font-mono text-[10px] font-bold ${
                    timer.soundEnabled
                      ? "border-gold/50 bg-gold/15 text-gold"
                      : "border-line bg-panel text-dim"
                  }`}
                >
                  {timer.soundEnabled ? "ON" : "OFF"}
                </span>
              </button>

              <button
                type="button"
                onClick={timer.onToggleAutoLock}
                className="flex min-h-9 w-full items-center justify-between gap-2 border border-line bg-bg/60 px-3 py-2 text-left transition-colors hover:border-line-strong"
              >
                <div className="flex min-w-0 items-center gap-1.5 font-display font-semibold text-ink">
                  <Zap className="h-4 w-4 shrink-0 text-gold" />
                  <span><StableButtonLabel message="ล็อกตัวแนะนำ #1 เมื่อหมดเวลา" className="inline-grid text-left" /></span>
                </div>
                <span
                  className={`shrink-0 border px-2 py-0.5 font-mono text-[10px] font-bold ${
                    timer.autoLock
                      ? "border-red/60 bg-red/15 text-red"
                      : "border-line bg-panel text-dim"
                  }`}
                >
                  {timer.autoLock ? "ON" : "OFF"}
                </span>
              </button>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-panel-2/40 px-4 py-2.5">
            <button
              type="button"
              onClick={() => {
                timer.onResetTurn();
                requestClose();
              }}
              className="inline-flex min-h-7 items-center gap-1 border border-line-strong bg-panel px-3 py-1 font-display text-xs font-semibold text-muted transition-colors hover:text-ink"
            >
              <TimerReset className="h-3.5 w-3.5" />
              <span><StableButtonLabel message="รีเซ็ตเวลาเทิร์น" /></span>
            </button>
            <button
              type="button"
              onClick={() => requestClose()}
              className="min-h-7 border border-gold bg-gold px-4 py-1 font-display text-xs font-bold text-bg transition-colors hover:bg-gold/90 glow-gold"
            >
              <StableButtonLabel message="เสร็จสิ้น" />
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
