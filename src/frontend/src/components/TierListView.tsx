import { lazy, Suspense, useMemo, useState } from "react";
import { useTierListViewState } from "../hooks/useTierListViewState";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import type { Hero } from "../types/draft";
import { heroSlug, heroSlugFromPath } from "../utils/heroPages";
import { handleSpaLinkClick, navigateTo, usePathname } from "../utils/navigation";
import { useDropPrerender, usePageMeta } from "../utils/pageMeta";
import { decodeTierListShareParam } from "../utils/tierShareLink";
import { trackTelemetryEvent } from "../utils/telemetry";
import { Alert } from "./Alert";
import { HeroCounterPage } from "./HeroCounterPage";
import { StableButtonLabel } from "./StableButtonLabel";
import { TierListBuilder } from "./TierListBuilder";
import { SegmentedControl } from "./ui/SegmentedControl";
import { Spinner } from "./ui/Spinner";

const MetaExplorerView = lazy(() =>
  import("./MetaExplorerView").then((m) => ({ default: m.MetaExplorerView })),
);

interface TierListViewProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isLoading: boolean;
  /** The server list did not load, so the tiers are unknown. */
  unavailable: boolean;
  authUser?: AuthUser | null;
  onOpenPlans?: () => void;
}

/** The Tier List / Pro Meta view at /tier & /meta, and the hero pages at /counter/{slug}. */
export function TierListView({ heroes, heroMap, isLoading, unavailable, authUser = null, onOpenPlans }: TierListViewProps) {
  const { t } = useLanguage();
  const [quickAssignHost, setQuickAssignHost] = useState<HTMLDivElement | null>(null);
  const [shareQuery, setShareQuery] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("share");
  });

  const pathname = usePathname();
  const isMetaRoute = pathname.replace(/\/+$/, "") === "/meta";
  const slug = heroSlugFromPath(pathname);
  const openHero = slug === null ? undefined : heroes.find((hero) => heroSlug(hero.name) === slug);
  const { mode, selectMode, scrollRef, recordScroll } = useTierListViewState(
    !isMetaRoute && slug === null && !isLoading && !unavailable,
    shareQuery ? "custom" : undefined,
  );
  const showProMeta = isMetaRoute || (mode === "pro" && slug === null);
  const sharedBoard = useMemo(
    () => (shareQuery && heroes.length > 0 ? decodeTierListShareParam(shareQuery, heroes) : null),
    [heroes, shareQuery],
  );
  const dismissShared = () => {
    setShareQuery(null);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("share")) {
        url.searchParams.delete("share");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    }
  };

  usePageMeta(
    showProMeta || openHero ? null : slug !== null ? t("ไม่พบฮีโร่นี้ | MiniDraft") : t("Tier List RoV จากเกมโปรลีก | MiniDraft"),
    "/tier",
  );
  useDropPrerender(!showProMeta && !isLoading && !openHero);

  const modeSwitcher = (
    <SegmentedControl
      options={[
        { value: "pro" as const, label: <StableButtonLabel message="Pro Meta" /> },
        { value: "custom" as const, label: <StableButtonLabel message="จัดเอง" /> },
      ]}
      value={showProMeta ? "pro" : "custom"}
      onChange={(next) => {
        if (next === "pro") {
          trackTelemetryEvent("feat_meta_explorer");
          selectMode("pro");
          return;
        }
        trackTelemetryEvent("feat_tier_custom");
        selectMode("custom");
        if (isMetaRoute) navigateTo("/tier");
      }}
      ariaLabel={t("โหมด Tier List")}
      className="max-w-full"
    />
  );

  if (showProMeta) {
    return (
      <Suspense fallback={<div className="flex flex-1 items-center justify-center p-6 text-xs text-muted">{t("กำลังโหลด…")}</div>}>
        <MetaExplorerView
          heroes={heroes}
          heroMap={heroMap}
          headerSwitcher={modeSwitcher}
          initialTab={isMetaRoute ? "heroes" : "tier"}
          canonicalPath={isMetaRoute ? "/meta" : "/tier"}
          heroesLoading={isLoading}
          heroesUnavailable={unavailable}
        />
      </Suspense>
    );
  }
  if (openHero) return <HeroCounterPage key={openHero.name} hero={openHero.name} heroMap={heroMap} />;
  if (slug !== null && !isLoading) {
    return (
      <main className="min-h-0 flex-1 overflow-y-auto px-2.5 py-4 sm:px-4 sm:py-5 lg:pb-24">
        <div className="mx-auto max-w-6xl space-y-2">
          <h1 className="font-brand text-lg font-bold tracking-wide text-ink sm:text-xl">{t("ไม่พบฮีโร่นี้")}</h1>
          <a href="/tier" onClick={(event) => handleSpaLinkClick(event, "/tier")}
            className="inline-flex min-h-8 items-center text-sm text-gold underline underline-offset-2">
            {t("ดูฮีโร่ทั้งหมด")}
          </a>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden pt-4 sm:pt-5">
      <div className="shrink-0 px-2.5 sm:px-4">
        <header className="mx-auto grid max-w-6xl items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <h1 id="tier-list-title" className="min-w-0 font-brand text-lg font-bold tracking-wide text-ink sm:text-xl">Tier List RoV</h1>
          <div className="flex flex-wrap items-center gap-2 justify-self-start">
            {modeSwitcher}
          </div>
        </header>
        <div ref={setQuickAssignHost} className="mx-auto max-w-[1920px] pt-2 empty:hidden" />
      </div>
      <main
        aria-labelledby="tier-list-title"
        ref={scrollRef}
        onScrollCapture={recordScroll}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-2.5 pb-4 sm:px-4 sm:pb-5 lg:flex lg:flex-col lg:overflow-hidden lg:pb-24"
      >
        <div className="mx-auto w-full min-w-0 max-w-[1920px] space-y-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:gap-3 lg:space-y-0">
          <p className="shrink-0 text-xs leading-relaxed text-muted sm:text-sm">
            {t("จัด Tier List ของคุณเองแล้วบันทึกเป็นรูปแชร์")}
          </p>

          {isLoading ? (
            <p role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted">
              <Spinner size="md" />
              {t("กำลังโหลด…")}
            </p>
          ) : unavailable ? (
            <Alert>{t("โหลดข้อมูลไม่สำเร็จ")}</Alert>
          ) : (
            <TierListBuilder
              heroes={heroes}
              heroMap={heroMap}
              authUser={authUser}
              onOpenPlans={onOpenPlans}
              quickAssignHost={quickAssignHost}
              sharedBoard={sharedBoard}
              onDismissShared={dismissShared}
            />
          )}
        </div>
      </main>
    </div>
  );
}
