import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { useLanguage } from "../i18n/language";
import { applyTheme, readTheme, saveTheme, type Theme } from "../utils/theme";

interface ThemeToggleProps {
  className?: string;
}

export function ThemeToggle({ className = "" }: ThemeToggleProps) {
  const { t } = useLanguage();
  const [theme, setTheme] = useState<Theme>(() => readTheme());
  const isDark = theme === "dark";
  const label = isDark ? t("เปิดโหมดสว่าง") : t("เปิดโหมดมืด");

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? "light" : "dark")}
      aria-label={label}
      title={label}
      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center border-2 border-line-strong bg-panel-2 text-ink transition-colors hover:bg-butter hover:text-on-butter ${className}`}
    >
      {isDark ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
    </button>
  );
}
