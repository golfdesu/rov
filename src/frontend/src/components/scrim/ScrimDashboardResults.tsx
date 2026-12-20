import { useState, type ComponentProps, type ReactNode } from "react";
import { useLanguage } from "../../i18n/language";
import type { Hero } from "../../types/draft";
import type { ScrimAdvancedStats } from "../../utils/scrimAdvancedStats";
import type { ScrimInsight } from "../../utils/scrimInsights";
import type {
  AllTeamsAnalyticsSummary,
  AllTeamsHeroPerf,
  HeroPerf,
  ScrimAnalyticsSummary,
} from "../../utils/scrimStats";
import { BlindCounterSlotCard, FlexEffectivenessCard } from "./ScrimAdvancedCards";
import {
  type HeroTableToolbar,
  MethodsReferenceCard,
  ScrimInsightCards,
  ScrimTabBar,
} from "./ScrimDashboardCards";
import { ScrimAllTeamsResults } from "./ScrimAllTeamsResults";
import { ScrimTeamResults } from "./ScrimTeamResults";
import type { ScrimDashboardTab } from "./scrimPresentation";

export interface ScrimCardToggleProps {
  isCardExpanded: (key: string) => boolean;
  toggleCard: (key: string) => void;
}

export interface ScrimDashboardResultsProps {
  allStats: AllTeamsAnalyticsSummary | null;
  stats: ScrimAnalyticsSummary;
  focusTeam: string;
  opponentFilter: string;
  setOpponentFilter: (opponent: string) => void;
  insights: ScrimInsight[];
  heroMap: Map<string, Hero>;
  advancedStats: ScrimAdvancedStats;
  showAdvanced: boolean;
  activeTab: ScrimDashboardTab;
  setActiveTab: (tab: ScrimDashboardTab) => void;
  openInsight: (insight: ScrimInsight) => void;
  selectSpecificTeam: (teamName: string) => void;
  filteredHeroRows: HeroPerf[];
  filteredAllHeroRows: AllTeamsHeroPerf[];
  heroControls: ComponentProps<typeof HeroTableToolbar>;
  enemyTab: "tough" | "favorable";
  setEnemyTab: (tab: "tough" | "favorable") => void;
  periodDiff: ReactNode;
}

export function ScrimDashboardResults({
  allStats,
  stats,
  focusTeam,
  opponentFilter,
  setOpponentFilter,
  insights,
  heroMap,
  advancedStats,
  showAdvanced,
  activeTab,
  setActiveTab,
  openInsight,
  selectSpecificTeam,
  filteredHeroRows,
  filteredAllHeroRows,
  heroControls,
  enemyTab,
  setEnemyTab,
  periodDiff,
}: ScrimDashboardResultsProps) {
  const { t } = useLanguage();
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const isCardExpanded = (key: string) => Boolean(expandedCards[key]);
  const toggleCard = (key: string) => setExpandedCards((prev) => ({ ...prev, [key]: !prev[key] }));
  const overallWrPct = stats.decided > 0 ? (stats.wins / stats.decided) * 100 : 0;
  const activeSideTest = allStats ? allStats.sideTest : stats.sideTest;
  const sideVerdict = !activeSideTest.significant95
    ? "ข้อมูลยังไม่พอสรุปว่าฝั่งไหนดีกว่า"
    : activeSideTest.diffPct > 0
      ? "ฝั่ง Blue ชนะบ่อยกว่าในชุดนี้"
      : "ฝั่ง Red ชนะบ่อยกว่าในชุดนี้";

  const teamLabel = allStats ? t("ทุกทีม") : focusTeam || t("ทีมของคุณ");
  const tabs = <ScrimTabBar activeTab={activeTab} onSelectTab={setActiveTab} teamLabel={teamLabel} />;
  const draftDetails = (
    <section className="min-w-0 space-y-4">
      <BlindCounterSlotCard advanced={advancedStats} heroMap={heroMap} />
      <FlexEffectivenessCard advanced={advancedStats} heroMap={heroMap} />
    </section>
  );

  return (
    <>
      <ScrimInsightCards
        heading={allStats ? t("สิ่งที่น่าสนใจในทัวร์นาเมนต์") : t("จุดแข็งและจุดอ่อนของ {0}", focusTeam || t("ทีมของคุณ"))}
        insights={insights}
        heroMap={heroMap}
        onOpen={openInsight}
      />
      {allStats ? (
        <ScrimAllTeamsResults
          allStats={allStats}
          heroMap={heroMap}
          advancedStats={advancedStats}
          showAdvanced={showAdvanced}
          activeTab={activeTab}
          selectSpecificTeam={selectSpecificTeam}
          filteredAllHeroRows={filteredAllHeroRows}
          heroControls={heroControls}
          isCardExpanded={isCardExpanded}
          toggleCard={toggleCard}
          periodDiff={periodDiff}
          tabs={tabs}
          draftDetails={draftDetails}
          sideVerdict={sideVerdict}
        />
      ) : (
        <ScrimTeamResults
          stats={stats}
          opponentFilter={opponentFilter}
          setOpponentFilter={setOpponentFilter}
          heroMap={heroMap}
          advancedStats={advancedStats}
          showAdvanced={showAdvanced}
          activeTab={activeTab}
          filteredHeroRows={filteredHeroRows}
          heroControls={heroControls}
          enemyTab={enemyTab}
          setEnemyTab={setEnemyTab}
          isCardExpanded={isCardExpanded}
          toggleCard={toggleCard}
          periodDiff={periodDiff}
          tabs={tabs}
          draftDetails={draftDetails}
          sideVerdict={sideVerdict}
          overallWrPct={overallWrPct}
        />
      )}
      {showAdvanced && <MethodsReferenceCard />}
    </>
  );
}
