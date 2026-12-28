import { useEffect, useRef, useState } from "react";
import { browserStorage } from "../utils/storage";
import { isTenacityCelebrationActive } from "./TenacityCelebration";

const CONFETTI_SEEN_KEY = "minidraft_celebration_tenacity_aic_2026_confetti_v1";
const DURATION_MS = 3000;
const PARTICLE_COUNT = 72;
const COLORS = ["#f5c451", "#fde68a", "#ffffff", "#a78bfa", "#f59e0b", "#38bdf8"] as const;

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rot: number;
  vrot: number;
  color: string;
}

function shouldRunConfetti(): boolean {
  if (typeof window === "undefined" || !isTenacityCelebrationActive()) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  try {
    return browserStorage.getItem(CONFETTI_SEEN_KEY) !== "1";
  } catch {
    return false;
  }
}

export function TenacityConfetti({ ready }: { ready: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!ready || active || !shouldRunConfetti()) return;
    try {
      browserStorage.setItem(CONFETTI_SEEN_KEY, "1");
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
    setActive(true);
  }, [ready, active]);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setActive(false);
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let width = window.innerWidth;
    let height = window.innerHeight;
    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const particles: Particle[] = Array.from({ length: PARTICLE_COUNT }, (_, idx) => {
      const origin = idx % 3 === 0 ? 0.15 : idx % 3 === 1 ? 0.5 : 0.85;
      const spread = origin === 0.5 ? (Math.random() - 0.5) * 9 : (origin < 0.5 ? 1 : -1) * (2 + Math.random() * 6);
      return {
        x: width * origin + (Math.random() - 0.5) * 40,
        y: -12 - Math.random() * 24,
        vx: spread,
        vy: 2.2 + Math.random() * 4.5,
        w: 6 + Math.random() * 5,
        h: 3.5 + Math.random() * 3.5,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.24,
        color: COLORS[idx % COLORS.length],
      };
    });

    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      if (elapsed >= DURATION_MS) {
        setActive(false);
        return;
      }
      const alpha = elapsed > DURATION_MS * 0.7 ? Math.max(0, 1 - (elapsed - DURATION_MS * 0.7) / (DURATION_MS * 0.3)) : 1;
      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha = alpha;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.14;
        p.vx *= 0.992;
        p.rot += p.vrot;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, [active]);

  if (!active) return null;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 h-full w-full"
    />
  );
}
