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

const THEME_STORAGE_KEY = "minidraft_theme_v1";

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

function isAppTheme(value: string | null): value is AppTheme {
  return value === "violet" || value === "onyx" || value === "navy" || value === "crimson";
}

export function getStoredTheme(): AppTheme {
  try {
    const raw = browserStorage.getItem(THEME_STORAGE_KEY);
    return isAppTheme(raw) ? raw : "violet";
  } catch {
    return "violet";
  }
}

export function applyTheme(theme: AppTheme): AppTheme {
  const option = THEME_OPTIONS.find((item) => item.id === theme) ?? THEME_OPTIONS[0];
  if (typeof document !== "undefined") {
    if (option.id === "violet") {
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

export function setTheme(theme: AppTheme): AppTheme {
  const applied = applyTheme(theme);
  try {
    browserStorage.setItem(THEME_STORAGE_KEY, applied);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return applied;
}

export function initTheme(): AppTheme {
  return applyTheme(getStoredTheme());
}
