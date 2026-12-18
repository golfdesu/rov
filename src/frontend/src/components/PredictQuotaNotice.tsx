import { lazy, Suspense } from "react";
import { useLanguage } from "../i18n/language";
import type { PredictQuota } from "../types/draft";
import { ErrorBoundary } from "./ErrorBoundary";

// Both live in one lazy chunk to keep the entry bundle small; an old tab that cannot load it after a deploy
// falls back to plain text instead of crashing the AI panel.
const PredictQuotaLock = lazy(() => import("./PredictQuotaLock"));
const LazyQuotaCounter = lazy(() => import("./PredictQuotaLock").then((m) => ({ default: m.PredictQuotaCounter })));

export function PredictQuotaNotice(props: { quota: PredictQuota; onSignIn?: () => void; practice?: boolean }) {
  const { t } = useLanguage();
  const fallback = <output className="block p-2 text-xs text-muted">{t("ใช้คำแนะนำ AI ครบโควตาแล้ว")}</output>;
  return (
    <ErrorBoundary fallback={fallback}>
      <Suspense fallback={fallback}><PredictQuotaLock {...props} /></Suspense>
    </ErrorBoundary>
  );
}

export function PredictQuotaCounter({ quota }: { quota: PredictQuota }) {
  // Same one-line height as the counter, so the panel does not shift while the chunk loads.
  const placeholder = <p className="min-w-0 shrink-0 px-2 py-0.5 text-[10px] text-muted" aria-hidden="true">&nbsp;</p>;
  return (
    <ErrorBoundary fallback={placeholder}>
      <Suspense fallback={placeholder}><LazyQuotaCounter quota={quota} /></Suspense>
    </ErrorBoundary>
  );
}
