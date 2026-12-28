import { useEffect, useMemo, useState } from "react";
import { useTierListViewState } from "../hooks/useTierListViewState";
import { useLanguage } from "../i18n/language";
import type { AuthUser } from "../types/auth";
import type { Hero } from "../types/draft";
import { heroSlug, heroSlugFromPath } from "../utils/heroPages";
import { handleSpaLinkClick, navigateTo, useLocationSearch, usePathname } from "../utils/navigation";
import { useDropPrerender, usePageMeta } from "../utils/pageMeta";
import { decodeTierListShareParam } from "../utils/tierShareLink";
import { trackTelemetryEvent } from "../utils/telemetry";
import { Alert } from "./Alert";
import { HeroCounterPage } from "./HeroCounterPage";
import { MetaExplorerView } from "./MetaExplorerView";
import { StableButtonLabel } from "./StableButtonLabel";
import { TierListBuilder } from "./TierListBuilder";
import { SegmentedControl } from "./ui/SegmentedControl";
import { Spinner } from "./ui/Spinner";

const TIER_MODE_TABS = [
  { value: "pro", label: "Pro Meta" },
  { value: "custom", label: "จัดเอง" },
] as const;

interface TierListViewProps {
  heroes: Hero[];
  heroMap: Map<string, Hero>;
  isLoading: boolean;
  /** The server list did not load, so the tiers are unknown. */
  unavailable: boolean;
  authUser?: AuthUser | null;
  billingEnabled?: boolean;
  onOpenAuthModal?: () => void;
  onOpenPlans?: () => void;
}

/** The Tier List / Pro Meta / Pro Hero Pools view at /tier, /meta & /pro-pools, and hero pages at /counter/{slug}. */
export function TierListView({
  heroes,
  heroMap,
  isLoading,
  unavailable,
  authUser = null,
  billingEnabled = false,
  onOpenAuthModal,
  onOpenPlans,
}: TierListViewProps) {
  const { t } = useLanguage();
  const [quickAssignHost, setQuickAssignHost] = useState<HTMLDivElement | null>(null);
  const pathname = usePathname();
  const locationSearch = useLocationSearch();
  const [shareQuery, setShareQuery] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("share");
  });
  useEffect(() => {
    const next = new URLSearchParams(locationSearch).get("share");
    if (next) setShareQuery(next);
  }, [locationSearch]);
  const cleanPath = pathname.replace(/\/+$/, "");
  const isMetaRoute = cleanPath === "/meta";
  const isProPoolsRoute = cleanPath === "/pro-pools";
  const slug = heroSlugFromPath(pathname);
  const openHero = slug === null ? undefined : heroes.find((hero) => heroSlug(hero.name) === slug);
  const { mode, selectMode, scrollRef, recordScroll } = useTierListViewState(
    !isMetaRoute && !isProPoolsRoute && slug === null && !isLoading && !unavailable,
    shareQuery ? "custom" : undefined,
  );
  const showProMeta = isMetaRoute || isProPoolsRoute || (mode === "pro" && slug === null);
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
      options={TIER_MODE_TABS.map(({ value, label }) => ({
        value,
        label: <StableButtonLabel message={label} />,
      }))}
      value={showProMeta ? "pro" : "custom"}
      onChange={(next) => {
        if (next === "pro") {
          trackTelemetryEvent("feat_meta_explorer");
          selectMode("pro");
          return;
        }
        trackTelemetryEvent("feat_tier_custom");
        selectMode("custom");
        if (isMetaRoute || isProPoolsRoute) navigateTo("/tier");
      }}
      ariaLabel={t("โหมด Tier List")}
      className="max-w-full"
    />
  );

  if (openHero) return <HeroCounterPage key={openHero.name} hero={openHero.name} heroMap={heroMap} />;
  if (slug !== null && !isLoading) {
    return (
      <main className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-4 pb-20 sm:px-4 sm:pt-5 lg:pb-24">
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
      <div className="shrink-0 px-3 sm:px-6">
        <header className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
          <h1 id="tier-list-title" className="min-w-0 font-brand text-lg font-bold tracking-wide text-ink sm:text-xl">
            {showProMeta ? t("สำรวจเมต้าโปร") : "Tier List RoV"}
          </h1>
          {modeSwitcher}
        </header>
        {!showProMeta && <div ref={setQuickAssignHost} className="mx-auto max-w-[1920px] pt-2 empty:hidden" />}
      </div>
      {showProMeta ? (
        <MetaExplorerView
          heroes={heroes}
          heroMap={heroMap}
          initialTab={isProPoolsRoute ? "players" : isMetaRoute ? "heroes" : "tier"}
          canonicalPath={isProPoolsRoute ? "/pro-pools" : isMetaRoute ? "/meta" : "/tier"}
          heroesLoading={isLoading}
          heroesUnavailable={unavailable}
          authUser={authUser}
          billingEnabled={billingEnabled}
          onOpenAuthModal={onOpenAuthModal}
          scrollRef={scrollRef}
          onScrollCapture={recordScroll}
        />
      ) : (
        <main
          aria-labelledby="tier-list-title"
          ref={scrollRef}
          onScrollCapture={recordScroll}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 pb-20 sm:px-6 lg:flex lg:flex-col lg:overflow-hidden lg:pb-24"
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
      )}
    </div>
  );
}
