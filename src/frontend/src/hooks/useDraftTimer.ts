import { browserStorage } from "../utils/storage";
import { registerAutoUpdateGuard } from "../utils/pwa";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { CANONICAL_DRAFT_STEPS, type DraftStep } from "../types/draft";

/** Groups consecutive steps of the same side/action/phase (e.g., Red Pick 1-2, Blue Pick 2-3, Blue Pick 4-5) so double-pick turns share one clock. */
export function getTurnGroupStartStep(stepIndex: number): number {
  const step = CANONICAL_DRAFT_STEPS[stepIndex];
  if (!step) return stepIndex;
  let start = stepIndex;
  while (start > 0) {
    const prev = CANONICAL_DRAFT_STEPS[start - 1];
    if (!prev || prev.side !== step.side || prev.action !== step.action || prev.phase !== step.phase) {
      break;
    }
    start -= 1;
  }
  return start;
}

export function isLocalTestHost(): boolean {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1";
}

export type TimerPresetId = "pro" | "30s" | "45s" | "60s" | "3s";

export interface TimerPresetOption {
  id: TimerPresetId;
  label: string;
  shortLabel: string;
  description: string;
  devOnly?: boolean;
}

export const TIMER_PRESETS: readonly TimerPresetOption[] = [
  {
    id: "pro",
    label: "RoV (40s/60s)",
    shortLabel: "40/60s",
    description: "Ban 40 วินาที · Pick 60 วินาที",
  },
  {
    id: "30s",
    label: "Fast 30s",
    shortLabel: "30s",
    description: "ทุกเทิร์น 30 วินาที",
  },
  {
    id: "45s",
    label: "Standard 45s",
    shortLabel: "45s",
    description: "ทุกเทิร์น 45 วินาที",
  },
  {
    id: "60s",
    label: "Relaxed 60s",
    shortLabel: "60s",
    description: "ทุกเทิร์น 60 วินาที",
  },
  {
    id: "3s",
    label: "Test 3s (สำหรับทดสอบ)",
    shortLabel: "3s",
    description: "โหมดทดสอบด่วน 3 วินาที/เทิร์น (เสียง / Auto-Lock / หมดเวลา)",
    devOnly: true,
  },
];

const TIMER_PREFS_STORAGE_KEY = "minidraft_timer_prefs_v1";

interface TimerPrefs {
  preset: TimerPresetId;
  soundEnabled: boolean;
  autoLock: boolean;
}

const DEFAULT_PREFS: TimerPrefs = {
  preset: "pro",
  soundEnabled: true,
  autoLock: false,
};

function loadTimerPrefs(): TimerPrefs {
  try {
    const raw = browserStorage.getItem(TIMER_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<TimerPrefs>;
    const allowTestPreset = isLocalTestHost();
    const validPreset: TimerPresetId =
      parsed.preset === "pro" ||
      parsed.preset === "30s" ||
      parsed.preset === "45s" ||
      parsed.preset === "60s" ||
      (allowTestPreset && parsed.preset === "3s")
        ? parsed.preset
        : DEFAULT_PREFS.preset;
    return {
      preset: validPreset,
      soundEnabled: parsed.soundEnabled !== undefined ? Boolean(parsed.soundEnabled) : DEFAULT_PREFS.soundEnabled,
      autoLock: Boolean(parsed.autoLock),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function saveTimerPrefs(prefs: TimerPrefs): void {
  try {
    browserStorage.setItem(
      TIMER_PREFS_STORAGE_KEY,
      JSON.stringify({
        preset: prefs.preset,
        soundEnabled: prefs.soundEnabled,
        autoLock: prefs.autoLock,
      }),
    );
  } catch {
    // Ignore storage restrictions
  }
}

// A running clock survives leaving the board, for another tab of the app or another page, and continues from
// the same second. sessionStorage keeps it to this browser tab, and it is read once.
const LEFT_CLOCK_STORAGE_KEY = "minidraft_left_clock_v1";

interface LeftClock {
  game: string;
  step: number;
  secondsLeft: number;
  paused: boolean;
}

function readLeftClock(game: string, step: number): LeftClock | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(LEFT_CLOCK_STORAGE_KEY) ?? "null") as Partial<LeftClock> | null;
    if (saved?.game !== game || saved.step !== step) return null;
    const { secondsLeft } = saved;
    if (typeof secondsLeft !== "number" || !Number.isInteger(secondsLeft) || secondsLeft < 0 || secondsLeft > 60) {
      return null;
    }
    return { game, step, secondsLeft, paused: saved.paused === true };
  } catch {
    return null;
  }
}

function writeLeftClock(clock: LeftClock | null): void {
  try {
    if (clock) sessionStorage.setItem(LEFT_CLOCK_STORAGE_KEY, JSON.stringify(clock));
    else sessionStorage.removeItem(LEFT_CLOCK_STORAGE_KEY);
  } catch {
    // Without storage the clock starts again from the menu.
  }
}

export function getDurationForStep(preset: TimerPresetId, step: DraftStep | null): number {
  if (!step) return 0;
  if (preset === "3s") return 3;
  if (preset === "30s") return 30;
  if (preset === "45s") return 45;
  if (preset === "60s") return 60;
  return step.action === "ban" ? 40 : 60;
}

let sharedAudioCtx: AudioContext | null = null;

function playTone(freqHz: number, durationMs: number, volume = 0.06): void {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume();
    }
    const now = sharedAudioCtx.currentTime;
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freqHz, now);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start(now);
    osc.stop(now + durationMs / 1000);
  } catch {
    // Ignore Web Audio blocks or unsupported environments
  }
}

export interface UseDraftTimerOptions {
  currentStep: DraftStep | null;
  currentStepIndex: number;
  resetSignal: string;
  isBusy: boolean;
  suspended?: boolean;
  fallbackHero: string | null;
  onExpireAutoLock: (heroName: string) => void;
}

export function useDraftTimer({
  currentStep,
  currentStepIndex,
  resetSignal,
  isBusy,
  suspended = false,
  fallbackHero,
  onExpireAutoLock,
}: UseDraftTimerOptions) {
  const [leftClock] = useState(() => readLeftClock(resetSignal, currentStepIndex));
  const [prefs, setPrefs] = useState<TimerPrefs>(loadTimerPrefs);
  const [enabledForSig, setEnabledForSig] = useState<string | null>(() => (leftClock !== null ? resetSignal : null));
  const [manualNonce, setManualNonce] = useState(0);

  const enabled = enabledForSig === resetSignal && currentStep !== null;

  useEffect(() => {
    if (!currentStep && enabledForSig !== null) {
      setEnabledForSig(null);
    }
  }, [currentStep, enabledForSig]);

  const totalSeconds = useMemo(
    () => getDurationForStep(prefs.preset, currentStep),
    [prefs.preset, currentStep],
  );
  const turnGroupStart = useMemo(
    () => getTurnGroupStartStep(currentStepIndex),
    [currentStepIndex],
  );
  const stepSignature = `${turnGroupStart}:${resetSignal}:${prefs.preset}:${manualNonce}`;
  const autoLockKey = `${currentStepIndex}:${resetSignal}:${manualNonce}`;

  const [clock, setClock] = useState<{ sig: string; paused: boolean; secondsLeft: number }>(() => ({
    sig: stepSignature,
    paused: leftClock?.paused ?? false,
    secondsLeft: leftClock?.secondsLeft ?? totalSeconds,
  }));

  const isCurrentSig = clock.sig === stepSignature;
  const paused = isCurrentSig ? clock.paused : false;
  const secondsLeft = isCurrentSig ? clock.secondsLeft : totalSeconds;

  const lastSoundKeyRef = useRef<string | null>(
    leftClock ? `${stepSignature}:${leftClock.secondsLeft}` : null,
  );
  const expiredLockedStepRef = useRef<string | null>(null);

  useEffect(() => {
    saveTimerPrefs(prefs);
  }, [prefs]);

  const saveRunningClock = useEffectEvent(() => {
    writeLeftClock(
      enabled && currentStep
        ? { game: resetSignal, step: currentStepIndex, secondsLeft, paused }
        : null,
    );
  });

  useEffect(() => {
    const save = () => saveRunningClock();
    const forget = () => writeLeftClock(null);
    forget();
    window.addEventListener("pagehide", save);
    window.addEventListener("pageshow", forget);
    return () => {
      save();
      window.removeEventListener("pagehide", save);
      window.removeEventListener("pageshow", forget);
    };
  }, []);

  const readStartSeconds = useEffectEvent(() => secondsLeft);

  // Tick loop anchored to wall-clock deadline (resists background-tab timer throttling)
  useEffect(() => {
    if (!enabled || paused || suspended || !currentStep || totalSeconds <= 0) return;
    let remaining = readStartSeconds();
    if (remaining <= 0) return;

    let id = 0;
    let deadline = 0;
    const stop = () => {
      if (id !== 0) {
        window.clearInterval(id);
        id = 0;
      }
    };
    const pauseForHide = () => {
      if (id !== 0 && deadline > 0) {
        remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      }
      stop();
    };
    const start = () => {
      stop();
      if (remaining <= 0) return;
      deadline = Date.now() + remaining * 1000;
      id = window.setInterval(() => {
        const next = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        remaining = next;
        setClock((prev) =>
          prev.sig === stepSignature && prev.secondsLeft === next
            ? prev
            : { sig: stepSignature, paused: false, secondsLeft: next },
        );
        if (next === 0) stop();
      }, 200);
    };
    // The Back button can bring this page back as it was: hold the clock while it is away.
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) start();
    };
    start();
    window.addEventListener("pagehide", pauseForHide);
    window.addEventListener("pageshow", resume);
    return () => {
      stop();
      window.removeEventListener("pagehide", pauseForHide);
      window.removeEventListener("pageshow", resume);
    };
  }, [enabled, paused, suspended, stepSignature, currentStep, totalSeconds]);

  // Countdown audio cues (5..1 gentle tick, 0 double chime)
  useEffect(() => {
    if (!enabled || paused || suspended || !prefs.soundEnabled || !currentStep) return;
    const soundKey = `${stepSignature}:${secondsLeft}`;
    if (lastSoundKeyRef.current === soundKey) return;
    if (secondsLeft >= 1 && secondsLeft <= 5) {
      lastSoundKeyRef.current = soundKey;
      playTone(660, 50, 0.045);
    } else if (secondsLeft === 0 && totalSeconds > 0) {
      lastSoundKeyRef.current = soundKey;
      playTone(520, 120, 0.07);
      window.setTimeout(() => playTone(780, 140, 0.07), 130);
    }
  }, [secondsLeft, paused, suspended, enabled, prefs.soundEnabled, currentStep, totalSeconds, stepSignature]);

  // Optional Auto-Lock AI #1 when clock hits 00s (tracks individual stepIndex so double-picks lock both slots)
  useEffect(() => {
    if (!enabled || paused || suspended || !prefs.autoLock || !currentStep) return;
    if (secondsLeft > 0 || isBusy || !fallbackHero) return;
    if (expiredLockedStepRef.current === autoLockKey) return;
    expiredLockedStepRef.current = autoLockKey;
    onExpireAutoLock(fallbackHero);
  }, [
    secondsLeft,
    paused,
    suspended,
    enabled,
    prefs.autoLock,
    currentStep,
    isBusy,
    fallbackHero,
    autoLockKey,
    onExpireAutoLock,
  ]);

  const setEnabled = useCallback(
    (next: boolean) => {
      setManualNonce((n) => n + 1);
      setEnabledForSig(next ? resetSignal : null);
    },
    [resetSignal],
  );

  const toggleEnabled = useCallback(() => {
    setManualNonce((n) => n + 1);
    setEnabledForSig((prev) => (prev === resetSignal ? null : resetSignal));
  }, [resetSignal]);

  const togglePaused = useCallback(() => {
    setClock((prev) => {
      const curPaused = prev.sig === stepSignature ? prev.paused : false;
      const curSeconds = prev.sig === stepSignature ? prev.secondsLeft : totalSeconds;
      return { sig: stepSignature, paused: !curPaused, secondsLeft: curSeconds };
    });
  }, [stepSignature, totalSeconds]);

  const resetTurnTimer = useCallback(() => {
    setManualNonce((n) => n + 1);
  }, []);

  const setPreset = useCallback((preset: TimerPresetId) => {
    setPrefs((prev) => ({ ...prev, preset }));
  }, []);

  const timerActiveRef = useRef(false);
  timerActiveRef.current = enabled && !paused && currentStep !== null;
  useEffect(() => registerAutoUpdateGuard(() => !timerActiveRef.current), []);

  const toggleSound = useCallback(() => {
    setPrefs((prev) => ({ ...prev, soundEnabled: !prev.soundEnabled }));
  }, []);

  const toggleAutoLock = useCallback(() => {
    setPrefs((prev) => ({ ...prev, autoLock: !prev.autoLock }));
  }, []);

  return {
    enabled,
    preset: prefs.preset,
    soundEnabled: prefs.soundEnabled,
    autoLock: prefs.autoLock,
    paused,
    secondsLeft,
    totalSeconds,
    isWarning: enabled && currentStep !== null && secondsLeft > 0 && secondsLeft <= 10,
    isCritical: enabled && currentStep !== null && secondsLeft <= 5,
    isExpired: enabled && currentStep !== null && secondsLeft === 0,
    setEnabled,
    toggleEnabled,
    togglePaused,
    resetTurnTimer,
    setPreset,
    toggleSound,
    toggleAutoLock,
  };
}
