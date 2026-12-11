import type { Message } from "../i18n/language";
import { LANE_SHORT } from "./draft";
import { displayName } from "./heroNames";
import type { AllTeamsAnalyticsSummary, ScrimAnalyticsSummary } from "./scrimStats";

export type ScrimInsightTone = "good" | "bad" | "info";
export type ScrimInsightTab = "overview" | "draft" | "heroes" | "matchups";
type ScrimInsightGroup = "side" | "hero" | "combo" | "trend";

export interface ScrimInsight {
  id: string;
  tone: ScrimInsightTone;
  title: Message;
  detail: Message;
  heroes: string[];
  tab: ScrimInsightTab;
  anchor: string;
  /** Hero name to put in the hero table search box when the card opens the hero table. */
  heroSearch?: string;
  /** Team to drill into when the card is a team highlight in the all-teams view. */
  team?: string;
  group: ScrimInsightGroup;
  score: number;
}

export const MIN_HERO_GAMES = 5;
export const MIN_DUO_GAMES = 4;
export const MIN_DECIDED_FOR_INSIGHTS = 6;
const MAX_INSIGHTS = 4;

const pct = (wins: number, decided: number) => (decided > 0 ? (wins / decided) * 100 : 0);
const round = (value: number) => Math.round(value);
/** Scales an effect size by how much data backs it (full weight at 12 decided games). */
const weight = (effectPts: number, decided: number) => Math.abs(effectPts) * Math.min(1, decided / 12);
const lane = (key: string) => LANE_SHORT[key]?.en ?? key;

/** Keeps the strongest insight of each group first, then fills the remaining slots by score. */
function pickTop(candidates: ScrimInsight[]): ScrimInsight[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const picked: ScrimInsight[] = [];
  const seenGroups = new Set<ScrimInsightGroup>();
  for (const item of sorted) {
    if (picked.length >= MAX_INSIGHTS) break;
    if (seenGroups.has(item.group)) continue;
    seenGroups.add(item.group);
    picked.push(item);
  }
  for (const item of sorted) {
    if (picked.length >= MAX_INSIGHTS) break;
    if (!picked.includes(item)) picked.push(item);
  }
  return picked.sort((a, b) => b.score - a.score);
}

export function buildTeamInsights(stats: ScrimAnalyticsSummary): ScrimInsight[] {
  if (stats.decided < MIN_DECIDED_FOR_INSIGHTS) return [];
  const teamWr = pct(stats.wins, stats.decided);
  const out: ScrimInsight[] = [];

  // Side: Blue vs Red
  if (stats.blueDecided >= 4 && stats.redDecided >= 4) {
    const blue = pct(stats.blueWins, stats.blueDecided);
    const red = pct(stats.redWins, stats.redDecided);
    const diff = blue - red;
    if (Math.abs(diff) >= 15 || stats.sideTest.significant95) {
      const strongBlue = diff > 0;
      const weak = strongBlue ? red : blue;
      out.push({
        id: "side",
        tone: weak < 45 ? "bad" : "info",
        title: strongBlue
          ? ["ฝั่ง Blue ชนะ {0}% แต่ฝั่ง Red ชนะแค่ {1}%", round(blue), round(red)]
          : ["ฝั่ง Red ชนะ {0}% แต่ฝั่ง Blue ชนะแค่ {1}%", round(red), round(blue)],
        detail: [
          "Blue {0}-{1} · Red {2}-{3}",
          stats.blueWins,
          stats.blueDecided - stats.blueWins,
          stats.redWins,
          stats.redDecided - stats.redWins,
        ],
        heroes: [],
        tab: "overview",
        anchor: "scrim-form",
        group: "side",
        score: weight(diff, Math.min(stats.blueDecided, stats.redDecided) * 2) + (stats.sideTest.significant95 ? 10 : 0),
      });
    }
  }

  // Deciding games G5–G7
  let lateWins = 0;
  let lateDecided = 0;
  for (const n of [5, 6, 7]) {
    const row = stats.byGameNum.get(n);
    if (!row) continue;
    lateWins += row.wins;
    lateDecided += row.decided;
  }
  if (lateDecided >= 3) {
    const late = pct(lateWins, lateDecided);
    const diff = late - teamWr;
    if (Math.abs(diff) >= 20) {
      out.push({
        id: "late-games",
        tone: diff > 0 ? "good" : "bad",
        title: diff > 0
          ? ["เกมตัดสิน G5–G7 ชนะ {0} จาก {1} เกม", lateWins, lateDecided]
          : ["เกมตัดสิน G5–G7 ชนะแค่ {0} จาก {1} เกม", lateWins, lateDecided],
        detail: ["ภาพรวมทุกเกมชนะ {0}%", round(teamWr)],
        heroes: [],
        tab: "overview",
        anchor: "scrim-form",
        group: "side",
        score: weight(diff, lateDecided),
      });
    }
  }

  // Heroes that carry or drag
  const eligibleHeroes = stats.allyList.filter((h) => h.decided >= MIN_HERO_GAMES);
  const carry = eligibleHeroes
    .filter((h) => pct(h.wins, h.decided) >= 65 && h.bayesianDeltaPct >= 5)
    .sort((a, b) => b.bayesianDeltaPct - a.bayesianDeltaPct || b.decided - a.decided)[0];
  if (carry) {
    out.push({
      id: `carry-${carry.hero}`,
      tone: "good",
      title: ["{0} พาชนะ: หยิบ {1} เกม ชนะ {2}", displayName(carry.hero), carry.decided, carry.wins],
      detail: ["ชนะ {0}% สูงกว่าค่าเฉลี่ยทีม ({1}%)", round(pct(carry.wins, carry.decided)), round(teamWr)],
      heroes: [carry.hero],
      tab: "heroes",
      anchor: "scrim-heroes",
      heroSearch: displayName(carry.hero),
      group: "hero",
      score: weight(pct(carry.wins, carry.decided) - teamWr, carry.decided),
    });
  }
  const drag = eligibleHeroes
    .filter((h) => pct(h.wins, h.decided) <= 35 && h.bayesianDeltaPct <= -5)
    .sort((a, b) => a.bayesianDeltaPct - b.bayesianDeltaPct || b.decided - a.decided)[0];
  if (drag) {
    out.push({
      id: `drag-${drag.hero}`,
      tone: "bad",
      title: ["{0} ยังไม่เวิร์ก: หยิบ {1} เกม ชนะแค่ {2}", displayName(drag.hero), drag.decided, drag.wins],
      detail: ["ชนะ {0}% ต่ำกว่าค่าเฉลี่ยทีม ({1}%)", round(pct(drag.wins, drag.decided)), round(teamWr)],
      heroes: [drag.hero],
      tab: "heroes",
      anchor: "scrim-heroes",
      heroSearch: displayName(drag.hero),
      group: "hero",
      score: weight(pct(drag.wins, drag.decided) - teamWr, drag.decided),
    });
  }

  // Duos
  const duo = stats.topDuos.find((d) => d.decided >= MIN_DUO_GAMES && pct(d.wins, d.decided) >= 70 && d.synergyLiftPct > 0);
  if (duo) {
    out.push({
      id: `duo-${duo.a}-${duo.b}`,
      tone: "good",
      title: ["คู่ {0} + {1} ชนะ {2}-{3}", displayName(duo.a), displayName(duo.b), duo.wins, duo.losses],
      detail: ["หยิบคู่กัน {0} เกม ชนะ {1}%", duo.games, round(pct(duo.wins, duo.decided))],
      heroes: [duo.a, duo.b],
      tab: "matchups",
      anchor: "scrim-matchups",
      group: "combo",
      score: weight(pct(duo.wins, duo.decided) - teamWr, duo.decided),
    });
  }

  // Lane matchups and enemy heroes we struggle against
  const laneLoss = stats.laneWeaknesses.find((m) => m.decided >= 3 && pct(m.wins, m.decided) <= 34);
  if (laneLoss) {
    out.push({
      id: `lane-${laneLoss.lane}-${laneLoss.allyHero}-${laneLoss.enemyHero}`,
      tone: "bad",
      title: [
        "{0} เจอ {1} ในเลน {2} ชนะแค่ {3} จาก {4}",
        displayName(laneLoss.allyHero),
        displayName(laneLoss.enemyHero),
        lane(laneLoss.lane),
        laneLoss.wins,
        laneLoss.decided,
      ],
      detail: ["ลองเปลี่ยนตัวหรือแบน {0} เมื่อต้องลงเลนนี้", displayName(laneLoss.enemyHero)],
      heroes: [laneLoss.allyHero, laneLoss.enemyHero],
      tab: "matchups",
      anchor: "scrim-matchups",
      group: "combo",
      score: weight(pct(laneLoss.wins, laneLoss.decided) - teamWr, laneLoss.decided),
    });
  }
  const threat = stats.toughestEnemies.find((e) => e.decided >= MIN_HERO_GAMES && pct(e.ourWins, e.decided) <= 35);
  if (threat) {
    out.push({
      id: `threat-${threat.hero}`,
      tone: "bad",
      title: ["เจอ {0} ฝั่งตรงข้าม ชนะแค่ {1} จาก {2}", displayName(threat.hero), threat.ourWins, threat.decided],
      detail: ["ตัวเลือกแบนที่น่าคิดก่อนเริ่มดราฟต์"],
      heroes: [threat.hero],
      tab: "matchups",
      anchor: "scrim-matchups",
      group: "combo",
      score: weight(pct(threat.ourWins, threat.decided) - teamWr, threat.decided),
    });
  }

  // Bans aimed at us
  const targetBan = stats.bansAgainstUs[0];
  if (targetBan && stats.total >= 6 && targetBan.total >= 3 && targetBan.total / stats.total >= 0.4) {
    const share = (targetBan.total / stats.total) * 100;
    out.push({
      id: `ban-${targetBan.hero}`,
      tone: "info",
      title: ["คู่แข่งแบน {0} ใส่ {1} จาก {2} เกม", displayName(targetBan.hero), targetBan.total, stats.total],
      detail: ["เตรียมตัวสำรองไว้ เพราะมักหยิบตัวนี้ไม่ได้"],
      heroes: [targetBan.hero],
      tab: "draft",
      anchor: "scrim-draft",
      group: "trend",
      score: (share - 30) * Math.min(1, stats.total / 12),
    });
  }

  // Recent form: last 10 decided games vs the whole set
  const recent = stats.ewmaSeries.slice(-10);
  const recentWins = recent.filter((p) => p.win).length;
  const formDiff = pct(recentWins, recent.length) - teamWr;
  if (stats.decided >= recent.length + 5 && recent.length >= 8 && Math.abs(formDiff) >= 15) {
    const rising = formDiff > 0;
    out.push({
      id: "form",
      tone: rising ? "good" : "bad",
      title: rising
        ? ["ฟอร์มช่วงหลังดีขึ้น: ชนะ {0} จาก {1} เกมล่าสุด", recentWins, recent.length]
        : ["ฟอร์มช่วงหลังดรอป: ชนะ {0} จาก {1} เกมล่าสุด", recentWins, recent.length],
      detail: ["ภาพรวมทุกเกมชนะ {0}%", round(teamWr)],
      heroes: [],
      tab: "overview",
      anchor: "scrim-form",
      group: "trend",
      score: weight(formDiff, recent.length),
    });
  }

  return pickTop(out);
}

export function buildAllTeamsInsights(all: AllTeamsAnalyticsSummary): ScrimInsight[] {
  if (all.decided < MIN_DECIDED_FOR_INSIGHTS) return [];
  const out: ScrimInsight[] = [];

  // Side advantage across the tournament
  const blue = pct(all.blueWins, all.decided);
  const red = pct(all.redWins, all.decided);
  const sideDiff = blue - red;
  if (all.decided >= 10 && (Math.abs(sideDiff) >= 10 || all.sideTest.significant95)) {
    const blueAhead = sideDiff > 0;
    out.push({
      id: "all-side",
      tone: "info",
      title: blueAhead
        ? ["ฝั่ง Blue ได้เปรียบ: ชนะ {0}% ของทุกเกม", round(blue)]
        : ["ฝั่ง Red ได้เปรียบ: ชนะ {0}% ของทุกเกม", round(red)],
      detail: ["Blue {0} · Red {1} จาก {2} เกม", all.blueWins, all.redWins, all.decided],
      heroes: [],
      tab: "overview",
      anchor: "scrim-form",
      group: "side",
      score: weight(sideDiff, all.decided) + (all.sideTest.significant95 ? 10 : 0),
    });
  }

  // Best team
  const topTeam = all.teamRows
    .filter((r) => r.decided >= 5)
    .sort((a, b) => pct(b.wins, b.decided) - pct(a.wins, a.decided) || b.decided - a.decided)[0];
  if (topTeam && pct(topTeam.wins, topTeam.decided) >= 60) {
    out.push({
      id: `all-team-${topTeam.team}`,
      tone: "good",
      title: ["{0} ฟอร์มดีสุด ชนะ {1}-{2}", topTeam.team, topTeam.wins, topTeam.losses],
      detail: ["กดเพื่อเจาะลึกทีมนี้"],
      heroes: [],
      tab: "overview",
      anchor: "scrim-form",
      team: topTeam.team,
      group: "side",
      score: weight(pct(topTeam.wins, topTeam.decided) - 50, topTeam.decided),
    });
  }

  // Most contested hero
  const contested = all.topContested[0];
  if (contested && contested.contestPct >= 40) {
    out.push({
      id: `all-contest-${contested.hero}`,
      tone: "info",
      title: ["{0} โดนแย่งมากสุด: หยิบหรือแบน {1}% ของเกม", displayName(contested.hero), round(contested.contestPct)],
      detail: ["หยิบ {0} · แบน {1} ครั้ง", contested.games, contested.bans],
      heroes: [contested.hero],
      tab: "draft",
      anchor: "scrim-draft",
      group: "trend",
      score: (contested.contestPct - 30) * Math.min(1, all.total / 20),
    });
  }

  // Strongest hero by win rate
  const strongHero = all.heroList
    .filter((h) => h.decided >= 8 && pct(h.wins, h.decided) >= 62)
    .sort((a, b) => b.bayesianWr - a.bayesianWr || b.decided - a.decided)[0];
  if (strongHero) {
    out.push({
      id: `all-hero-${strongHero.hero}`,
      tone: "good",
      title: ["{0} ชนะ {1}% จาก {2} เกม", displayName(strongHero.hero), round(pct(strongHero.wins, strongHero.decided)), strongHero.decided],
      detail: ["ฮีโร่ที่ทีมหยิบแล้วชนะบ่อยสุดในชุดนี้"],
      heroes: [strongHero.hero],
      tab: "heroes",
      anchor: "scrim-heroes",
      heroSearch: displayName(strongHero.hero),
      group: "hero",
      score: weight(pct(strongHero.wins, strongHero.decided) - 50, strongHero.decided),
    });
  }

  // Duo
  const duo = all.topDuos.find((d) => d.decided >= MIN_DUO_GAMES && pct(d.wins, d.decided) >= 70 && d.synergyLiftPct > 0);
  if (duo) {
    out.push({
      id: `all-duo-${duo.a}-${duo.b}`,
      tone: "good",
      title: ["คู่ {0} + {1} ชนะ {2}-{3}", displayName(duo.a), displayName(duo.b), duo.wins, duo.losses],
      detail: ["หยิบคู่กัน {0} เกม ชนะ {1}%", duo.games, round(pct(duo.wins, duo.decided))],
      heroes: [duo.a, duo.b],
      tab: "matchups",
      anchor: "scrim-matchups",
      group: "combo",
      score: weight(pct(duo.wins, duo.decided) - 50, duo.decided),
    });
  }

  return pickTop(out);
}
