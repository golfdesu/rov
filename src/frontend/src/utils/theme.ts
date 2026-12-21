import type { CSSProperties } from "react";
import { browserStorage } from "./storage";

export type AppTheme = "violet" | "onyx" | "navy" | "crimson";

export interface ThemeOption {
  id: AppTheme;
  label: string;
  swatchBg: string;
  swatchPanel: string;
  swatchPanel2: string;
  themeColor: string;
}

export interface NameFramePreset {
  id: string;
  label: string;
  color: string;
}

export const DEFAULT_THEME: AppTheme = "violet";

export const THEME_STORAGE_KEY = "minidraft_theme_v1";

export const NAME_FRAME_PRESETS: readonly NameFramePreset[] = [
  { id: "gold", label: "ทอง", color: "#f5c451" },
  { id: "blue", label: "ฟ้า", color: "#3b9eff" },
  { id: "emerald", label: "เขียว", color: "#34d399" },
  { id: "purple", label: "ม่วง", color: "#c084fc" },
  { id: "crimson", label: "แดง", color: "#ff4d5e" },
  { id: "amber", label: "ส้ม", color: "#ff9f5a" },
  { id: "silver", label: "เงิน", color: "#dce7f5" },
];

export function getDefaultNameFrameColor(
  user?: { is_paid?: boolean; pass_tier?: string | null } | null,
  isAdmin = false,
): string | null {
  if (!user?.is_paid && !isAdmin) return null;
  if (isAdmin) return "#c084fc";
  if (user?.pass_tier === "business") return "#3b9eff";
  if (user?.pass_tier === "duo") return "#34d399";
  return "#f5c451";
}

export function resolveNameFrameColor(
  user?: { is_paid?: boolean; pass_tier?: string | null; name_frame_color?: string | null } | null,
  isAdmin = false,
): string | null {
  if (!user?.is_paid && !isAdmin) return null;
  return normalizeFrameColor(user?.name_frame_color) ?? getDefaultNameFrameColor(user, isAdmin);
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    id: "violet",
    label: "สนธยา",
    swatchBg: "#09070e",
    swatchPanel: "#120f1c",
    swatchPanel2: "#1c172b",
    themeColor: "#09070e",
  },
  {
    id: "onyx",
    label: "ชาร์โคล",
    swatchBg: "#090807",
    swatchPanel: "#141210",
    swatchPanel2: "#1f1b17",
    themeColor: "#090807",
  },
  {
    id: "navy",
    label: "กรมท่า",
    swatchBg: "#05070b",
    swatchPanel: "#0a101d",
    swatchPanel2: "#141f36",
    themeColor: "#05070b",
  },
  {
    id: "crimson",
    label: "ทับทิม",
    swatchBg: "#0d0608",
    swatchPanel: "#190c10",
    swatchPanel2: "#28141a",
    themeColor: "#0d0608",
  },
];

export function isAppTheme(value: string | null | undefined): value is AppTheme {
  return value === "violet" || value === "onyx" || value === "navy" || value === "crimson";
}

export function normalizeFrameColor(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

export function getNameFrameStyle(color?: string | null): CSSProperties | undefined {
  const hex = normalizeFrameColor(color);
  if (!hex) return undefined;
  return {
    borderColor: hex,
    backgroundColor: `${hex}22`,
    boxShadow: `0 0 0 1px ${hex}40, inset 0 0 12px ${hex}24`,
  };
}

export function getNameBannerStyle(color?: string | null): CSSProperties | undefined {
  const hex = normalizeFrameColor(color);
  if (!hex) return undefined;
  return {
    borderColor: hex,
    backgroundImage: `linear-gradient(to right, ${hex}24, transparent 60%)`,
    boxShadow: `0 0 0 1px ${hex}38, inset 0 0 16px ${hex}1c`,
  };
}

export function getNameAccentStyle(color?: string | null): CSSProperties | undefined {
  const hex = normalizeFrameColor(color);
  if (!hex) return undefined;
  return {
    borderColor: `${hex}66`,
    backgroundColor: `${hex}22`,
    color: hex,
  };
}

function themeCacheKey(username?: string | null): string | null {
  const clean = username?.trim();
  return clean ? `${THEME_STORAGE_KEY}:user:${clean}` : null;
}

export function getStoredTheme(username?: string | null): AppTheme {
  const key = themeCacheKey(username);
  if (!key) return DEFAULT_THEME;
  try {
    const raw = browserStorage.getItem(key);
    return isAppTheme(raw) ? raw : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function setStoredTheme(theme: AppTheme, username?: string | null): void {
  const key = themeCacheKey(username);
  if (!key) return;
  try {
    browserStorage.setItem(key, theme);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function applyTheme(theme: AppTheme): AppTheme {
  const option = THEME_OPTIONS.find((item) => item.id === theme) ?? THEME_OPTIONS[0];
  if (typeof document !== "undefined") {
    if (option.id === DEFAULT_THEME) {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", option.id);
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", option.themeColor);
    }
  }
  return option.id;
}

export function setTheme(theme: AppTheme, username?: string | null): AppTheme {
  const applied = applyTheme(theme);
  setStoredTheme(applied, username);
  return applied;
}

export function initTheme(): AppTheme {
  return applyTheme(DEFAULT_THEME);
}
