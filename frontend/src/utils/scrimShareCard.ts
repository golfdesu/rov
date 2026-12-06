import type { Hero } from "../types/draft";
import type { AllTeamsAnalyticsSummary, ScrimAnalyticsSummary } from "./scrimStats";
import { LANE_SHORT } from "./draft";
import { SHARE_CARD_HEIGHT, SHARE_CARD_WIDTH } from "./draftShareCard";
import { displayName } from "./heroNames";
import { getHeroFallbackImage } from "./imageFallback";
import { splitGraphemes } from "./shareCardBase";

export interface ScrimShareCardData {
  mode: "team" | "all_teams";
  title: string;
  subtitle: string;
  opponent?: string;
  stats: ScrimAnalyticsSummary;
  allStats: AllTeamsAnalyticsSummary | null;
  heroMap: Map<string, Hero>;
  language: "th" | "en";
}

interface ReportRow {
  title: string;
  detail: string;
  value: string;
  rate?: number;
  portraits?: string[];
}

const WIDTH = SHARE_CARD_WIDTH;
const HEIGHT = SHARE_CARD_HEIGHT;
const MARGIN = 44;
const CONTENT_WIDTH = WIDTH - 2 * MARGIN;
const GAP = 20;
const COLUMN_WIDTH = (CONTENT_WIDTH - GAP) / 2;
const RIGHT = MARGIN + COLUMN_WIDTH + GAP;
const INK = "#f8fafc";
const MUTED = "#abb8cc";
const GOLD = "#f5c451";
const BLUE = "#85bbff";
const RED = "#ff9ba5";
const GREEN = "#86efac";
const FONT = '"Chakra Petch", "IBM Plex Sans Thai", "Segoe UI", sans-serif';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => finish(null), 2000);
    function finish(result: HTMLImageElement | null) {
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    }
    img.crossOrigin = "anonymous";
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

async function resolveAvatar(name: string, heroMap: Map<string, Hero>): Promise<HTMLImageElement | null> {
  const sources = new Set([heroMap.get(name)?.image_url, getHeroFallbackImage(displayName(name))]);
  for (const src of sources) {
    if (!src) continue;
    const image = await loadImage(src);
    if (image) return image;
  }
  return null;
}

function text(
  ctx: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  maxWidth: number,
  size: number,
  weight = 600,
  color = INK,
  align: CanvasTextAlign = "left",
) {
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.font = weight + " " + size + "px " + FONT;
  ctx.fillStyle = color;
  if (ctx.measureText(value).width > maxWidth) {
    const characters = splitGraphemes(value);
    while (characters.length && ctx.measureText(characters.join("") + "…").width > maxWidth) characters.pop();
    value = characters.join("").trimEnd() + "…";
  }
  ctx.fillText(value, x, y);
}

function roundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function panel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  roundedPath(ctx, x, y, w, h, 10);
  ctx.fillStyle = "#111b2c";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#334158";
  ctx.stroke();
}

function heading(ctx: CanvasRenderingContext2D, title: string, x: number, y: number, w: number, accent = GOLD) {
  ctx.fillStyle = accent;
  ctx.fillRect(x, y - 11, 4, 22);
  text(ctx, title, x + 14, y, w - 14, 27, 700);
}

function avatar(
  ctx: CanvasRenderingContext2D,
  name: string,
  image: HTMLImageElement | null | undefined,
  x: number,
  y: number,
  size: number,
) {
  ctx.save();
  roundedPath(ctx, x, y, size, size, 6);
  ctx.clip();
  ctx.fillStyle = "#233149";
  ctx.fillRect(x, y, size, size);
  if (image) {
    const crop = Math.min(image.naturalWidth, image.naturalHeight);
    const sx = (image.naturalWidth - crop) / 2;
    const sy = (image.naturalHeight - crop) * 0.2;
    ctx.drawImage(image, sx, sy, crop, crop, x, y, size, size);
  } else {
    text(ctx, displayName(name).slice(0, 2).toUpperCase(), x + size / 2, y + size / 2, size, 19, 700, MUTED, "center");
  }
  ctx.restore();
}

function record(wins: number, losses: number) {
  return wins + "W – " + losses + "L";
}

function percent(wins: number, decided: number) {
  return decided > 0 ? (wins / decided * 100).toFixed(1) + "%" : "—";
}

function bar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, proportion: number, color: string, track = "#29364d") {
  ctx.save();
  roundedPath(ctx, x, y, w, h, h / 2);
  ctx.clip();
  ctx.fillStyle = track;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w * Math.min(1, Math.max(0, proportion)), h);
  ctx.restore();
}

function drawList(
  ctx: CanvasRenderingContext2D,
  title: string,
  rows: ReportRow[],
  images: Map<string, HTMLImageElement | null>,
  x: number,
  y: number,
  height: number,
  accent: string,
  emptyLabel: string,
  metric: string,
) {
  panel(ctx, x, y, COLUMN_WIDTH, height);
  heading(ctx, title, x + 22, y + 36, COLUMN_WIDTH - 152, accent);
  text(ctx, metric, x + COLUMN_WIDTH - 22, y + 36, 104, 19, 600, MUTED, "right");
  if (!rows.length) {
    text(ctx, emptyLabel, x + 22, y + 88, COLUMN_WIDTH - 44, 22, 500, MUTED);
  }
  rows.forEach((row, index) => {
    const top = y + 65 + index * 64;
    const portraits = row.portraits ?? [];
    const right = x + COLUMN_WIDTH - 22;
    const nameX = x + 22 + (portraits.length ? portraits.length * 51 + 10 : 0);
    const textWidth = right - nameX - 118;
    ctx.fillStyle = "#29364d";
    ctx.fillRect(x + 22, top, COLUMN_WIDTH - 44, 1);
    portraits.forEach((name, slot) => avatar(ctx, name, images.get(name), x + 22 + slot * 51, top + 10, 46));
    text(ctx, row.title, nameX, top + 24, textWidth, 26, 700);
    text(ctx, row.detail, nameX, top + 47, textWidth, 20, 500, MUTED);
    text(ctx, row.value, right, top + (row.rate === undefined ? 32 : 24), 104, 25, 700, accent, "right");
    if (row.rate !== undefined) bar(ctx, right - 92, top + 43, 92, 5, row.rate, accent);
  });
}

function drawOpponentResults(ctx: CanvasRenderingContext2D, data: ScrimShareCardData, empty: string) {
  const th = data.language === "th";
  const selected = data.opponent?.trim().toLowerCase();
  const rows = data.stats.opponentRows
    .filter((row) => !selected || row.opponent.toLowerCase() === selected)
    .sort((a, b) => b.games - a.games || a.opponent.localeCompare(b.opponent))
    .slice(0, 3);
  const left = MARGIN + 22;
  const width = CONTENT_WIDTH - 44;
  heading(ctx, th ? "ผลงานเจอแต่ละทีม" : "Results by opponent", left, 1264, width / 2);
  if (!selected && rows.length) {
    text(ctx, th ? "คู่แข่งที่เจอบ่อยสุด" : "Most played opponents", left + width, 1264, width / 2, 21, 600, MUTED, "right");
  }
  ctx.fillStyle = "#29364d";
  ctx.fillRect(left, 1288, width, 1);
  if (!rows.length) {
    text(ctx, empty, left, 1328, width, 22, 500, MUTED);
    return;
  }

  const cellWidth = (width + GAP) / rows.length;
  rows.forEach(({ opponent, wins, losses }, index) => {
    const x = left + cellWidth * index;
    const right = x + cellWidth - GAP - 18;
    const decided = wins + losses;
    const color = !decided ? MUTED : wins >= losses ? GREEN : RED;
    if (index > 0) {
      ctx.fillStyle = "#29364d";
      ctx.fillRect(x - 17, 1304, 1, 72);
    }
    text(ctx, opponent, x, 1322, right - x - 126, 34, 800);
    text(ctx, percent(wins, decided), right, 1322, 112, 32, 800, color, "right");
    const detail = decided
      ? (th ? "ชนะ " + wins + " · แพ้ " + losses : record(wins, losses))
      : (th ? "ยังไม่บันทึกผล" : "No recorded results");
    text(ctx, detail, x, 1364, right - x - 113, 23, 600, MUTED);
    if (decided) bar(ctx, right - 100, 1362, 100, 6, wins / decided, color);
  });
}

export async function renderScrimShareCard(data: ScrimShareCardData): Promise<Blob> {
  const th = data.language === "th";
  const all = data.mode === "all_teams" ? data.allStats : null;
  const { stats } = data;
  const empty = th ? "ข้อมูลยังไม่พอ" : "Not enough data";
  const games = (n: number) => n + (th ? " เกม" : n === 1 ? " game" : " games");
  const series = (n: number) => `${n} ${th ? "แมตช์" : n === 1 ? "match" : "matches"}`;

  const picks: ReportRow[] = all
    ? all.topContested.slice(0, 5).map((hero) => ({
        title: displayName(hero.hero),
        detail: hero.contestPct.toFixed(0) + (th ? "% หยิบ/แบน · " : "% contest · ") + hero.games + (th ? " หยิบ · " : "P / ") + hero.bans + (th ? " แบน" : "B"),
        value: percent(hero.wins, hero.decided),
        rate: hero.decided ? hero.wins / hero.decided : undefined,
        portraits: [hero.hero],
      }))
    : stats.allyList.slice(0, 5).map((hero) => ({
        title: displayName(hero.hero),
        detail: games(hero.games) + " · " + record(hero.wins, hero.losses),
        value: percent(hero.wins, hero.decided),
        rate: hero.decided ? hero.wins / hero.decided : undefined,
        portraits: [hero.hero],
      }));

  const bansAgainst = stats.bansAgainstUs.length > 0;
  const bans: ReportRow[] = (all?.topBans ?? (bansAgainst ? stats.bansAgainstUs : stats.bansByUs)).slice(0, 5).map((ban) => ({
    title: displayName(ban.hero),
    detail: (th ? "ช่วงแรก " : "Phase 1: ") + ban.p1 + (th ? " · ช่วงท้าย " : " · Phase 2: ") + ban.p2,
    value: String(ban.total),
    portraits: [ban.hero],
  }));

  const opponents: ReportRow[] = all
    ? all.teamRows.filter((team) => team.decided > 0).slice(0, 3).map((team) => ({
        title: team.team,
        detail: record(team.wins, team.losses),
        value: percent(team.wins, team.decided),
        rate: team.wins / team.decided,
      }))
    : stats.toughestEnemies.slice(0, 3).map((hero) => ({
        title: displayName(hero.hero),
        detail: games(hero.games) + " · " + record(hero.ourWins, hero.ourLosses),
        value: percent(hero.ourWins, hero.decided),
        rate: hero.decided ? hero.ourWins / hero.decided : undefined,
        portraits: [hero.hero],
      }));

  const duos: ReportRow[] = (all?.topDuos ?? stats.topDuos).slice(0, 3).map((duo) => ({
    title: displayName(duo.a) + " + " + displayName(duo.b),
    detail: games(duo.games) + " · " + record(duo.wins, duo.losses),
    value: percent(duo.wins, duo.decided),
    rate: duo.decided ? duo.wins / duo.decided : undefined,
    portraits: [duo.a, duo.b],
  }));

  const laneMatchups = all?.laneStrengths.slice(0, 3) ?? [];
  const names = new Set([
    ...[...picks, ...bans, ...opponents, ...duos].flatMap((row) => row.portraits ?? []),
    ...laneMatchups.flatMap(({ allyHero, enemyHero }) => [allyHero, enemyHero]),
  ]);
  const [logo, images] = await Promise.all([
    loadImage("/logo.png"),
    Promise.all([...names].map(async (name) => [name, await resolveAvatar(name, data.heroMap)] as const)),
    Promise.race([document.fonts?.ready, new Promise((resolve) => window.setTimeout(resolve, 450))]),
  ]);
  const portraits = new Map(images);

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");

  const background = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  background.addColorStop(0, "#070b14");
  background.addColorStop(0.5, "#0d1526");
  background.addColorStop(1, "#080d18");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const glow = ctx.createRadialGradient(600, 80, 30, 600, 80, 680);
  glow.addColorStop(0, "rgba(245, 196, 81, 0.10)");
  glow.addColorStop(1, "rgba(245, 196, 81, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  ctx.strokeStyle = "rgba(245, 196, 81, 0.26)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(14, 14, WIDTH - 28, HEIGHT - 28);

  if (logo) ctx.drawImage(logo, MARGIN, 39, 42, 42);
  const brandX = MARGIN + (logo ? 54 : 0);
  text(ctx, "MINI", brandX, 60, 150, 30, 800);
  text(ctx, "DRAFT", brandX + ctx.measureText("MINI").width, 60, 150, 30, 800, GOLD);
  const mode = all ? (th ? "ภาพรวมทุกทีม" : "TOURNAMENT ANALYTICS") : (th ? "สถิติทีม" : "TEAM ANALYTICS");
  text(ctx, mode, WIDTH - MARGIN, 60, CONTENT_WIDTH / 2, 24, 700, GOLD, "right");
  text(ctx, data.title, MARGIN, 130, CONTENT_WIDTH, 58, 800);
  const scope = all ? data.subtitle + " · " + all.teamRows.length + (th ? " ทีม" : " teams") : data.subtitle;
  text(ctx, scope, MARGIN, 183, CONTENT_WIDTH, 26, 500, MUTED);

  const kpis = all ? [
    { label: th ? "จำนวนเกม" : "Games", value: String(all.total), detail: series(all.seriesCount), color: GOLD },
    { label: th ? "ฝั่งน้ำเงิน" : "Blue side", value: percent(all.blueWins, all.decided), detail: all.blueWins + (th ? " ชนะ" : " wins"), color: BLUE },
    { label: th ? "ฝั่งแดง" : "Red side", value: percent(all.redWins, all.decided), detail: all.redWins + (th ? " ชนะ" : " wins"), color: RED },
    { label: th ? "ฮีโร่ที่ถูกหยิบ" : "Heroes picked", value: String(all.uniqueHeroCount), detail: (th ? "พูลถ่วงน้ำหนัก " : "Effective pool ") + all.effectiveHeroPool.toFixed(1), color: INK },
  ] : [
    { label: th ? "อัตราชนะรวม" : "Overall win rate", value: percent(stats.wins, stats.decided), detail: record(stats.wins, stats.losses), color: GOLD },
    { label: th ? "ฝั่งน้ำเงิน" : "Blue side", value: percent(stats.blueWins, stats.blueDecided), detail: record(stats.blueWins, stats.blueDecided - stats.blueWins), color: BLUE },
    { label: th ? "ฝั่งแดง" : "Red side", value: percent(stats.redWins, stats.redDecided), detail: record(stats.redWins, stats.redDecided - stats.redWins), color: RED },
    { label: th ? "ฮีโร่ที่หยิบ" : "Heroes picked", value: String(stats.uniqueHeroCount), detail: (th ? "พูลถ่วงน้ำหนัก " : "Effective pool ") + stats.effectiveHeroPool.toFixed(1), color: INK },
  ];

  const kpiWidth = (CONTENT_WIDTH - 3 * GAP) / 4;
  kpis.forEach(({ label, value, detail, color }, index) => {
    const x = MARGIN + index * (kpiWidth + GAP);
    panel(ctx, x, 222, kpiWidth, 127);
    ctx.fillStyle = color;
    ctx.fillRect(x + 1, 240, 4, 91);
    text(ctx, label, x + 20, 246, kpiWidth - 40, 23, 600, MUTED);
    text(ctx, value, x + 20, 290, kpiWidth - 40, 42, 800, color);
    text(ctx, detail, x + 20, 326, kpiWidth - 40, 21, 500, MUTED);
  });

  const y = 369;
  const outcomes = all
    ? [...all.byGameNum].map(([game, row]) => ({ game, wins: row.blueWins, decided: row.decided }))
    : [...stats.byGameNum].map(([game, row]) => ({ game, wins: row.wins, decided: row.decided }));
  const gameRows = outcomes.filter((row) => row.game >= 1 && row.game <= 7 && row.decided > 0).sort((a, b) => a.game - b.game);
  const gameTitle = all ? (th ? "อัตราชนะฝั่งน้ำเงินตามเกม" : "Blue side win rate by game") : (th ? "อัตราชนะตามเกม" : "Win rate by game");
  const gameAccent = all ? BLUE : GOLD;
  panel(ctx, MARGIN, y, COLUMN_WIDTH, 126);
  heading(ctx, gameTitle, MARGIN + 22, y + 25, COLUMN_WIDTH - 44, gameAccent);
  if (!gameRows.length) {
    text(ctx, empty, MARGIN + 22, y + 77, COLUMN_WIDTH - 44, 22, 500, MUTED);
  }
  const gameCellWidth = (COLUMN_WIDTH - 44) / Math.max(3, gameRows.length);
  gameRows.forEach(({ game, wins, decided }, index) => {
    const x = MARGIN + 22 + gameCellWidth * index;
    const width = gameCellWidth - 4;
    const center = x + gameCellWidth / 2;
    text(ctx, "G" + game, center, y + 52, width, 18, 700, MUTED, "center");
    text(ctx, percent(wins, decided), center, y + 74, width, 19, 700, gameAccent, "center");
    bar(ctx, x + 5, y + 89, gameCellWidth - 10, 5, wins / decided, gameAccent);
    text(ctx, wins + " / " + decided, center, y + 108, width, 15, 500, MUTED, "center");
  });

  panel(ctx, RIGHT, y, COLUMN_WIDTH, 126);
  if (all) {
    heading(ctx, th ? "เกมที่ชนะ แยกตามฝั่ง" : "Wins by side", RIGHT + 22, y + 32, COLUMN_WIDTH - 44);
    if (all.decided) {
      text(ctx, (th ? "น้ำเงิน " : "Blue ") + all.blueWins, RIGHT + 22, y + 71, COLUMN_WIDTH / 2 - 22, 25, 700, BLUE);
      text(ctx, (th ? "แดง " : "Red ") + all.redWins, WIDTH - MARGIN - 22, y + 71, COLUMN_WIDTH / 2 - 22, 25, 700, RED, "right");
      bar(ctx, RIGHT + 22, y + 95, COLUMN_WIDTH - 44, 12, all.blueWins / all.decided, BLUE, RED);
    } else {
      text(ctx, empty, RIGHT + 22, y + 77, COLUMN_WIDTH - 44, 22, 500, MUTED);
    }
  } else {
    const estimate = stats.draftEdge;
    if (estimate && estimate.evaluatedGames > 0) {
      heading(ctx, th ? "ผลจริงเทียบผลประเมินดราฟต์" : "Results vs draft estimate", RIGHT + 22, y + 33, COLUMN_WIDTH - 44);
      text(ctx, th ? "ชนะจริง " + estimate.actualWins : estimate.actualWins + " actual wins", RIGHT + 22, y + 74, COLUMN_WIDTH / 2 - 22, 28, 700, INK);
      text(ctx, th ? "ประเมิน " + estimate.expectedWins.toFixed(1) : estimate.expectedWins.toFixed(1) + " expected", WIDTH - MARGIN - 22, y + 74, COLUMN_WIDTH / 2 - 22, 25, 600, GOLD, "right");
      const edge = (estimate.avgDraftEdgePct >= 0 ? "+" : "") + estimate.avgDraftEdgePct.toFixed(1);
      const edgeLabel = th ? "ได้เปรียบเฉลี่ย " + edge + " จุด" : "Avg. edge " + edge + " pp";
      text(ctx, games(estimate.evaluatedGames) + " · " + edgeLabel, RIGHT + 22, y + 104, COLUMN_WIDTH - 44, 20, 500, MUTED);
    } else {
      heading(ctx, th ? "เกมที่บันทึกผล" : "Games with results", RIGHT + 22, y + 33, COLUMN_WIDTH - 44);
      text(ctx, stats.decided + " / " + stats.total, RIGHT + 22, y + 80, COLUMN_WIDTH - 44, 34, 800);
    }
  }

  const pickTitle = all ? (th ? "ฮีโร่ยอดหยิบและแบน" : "Most contested heroes") : (th ? "ฮีโร่ที่ทีมหยิบบ่อย" : "Most picked heroes");
  const banTitle = all ? (th ? "ฮีโร่ที่ถูกแบนบ่อย" : "Most banned heroes")
    : bansAgainst ? (th ? "ฮีโร่ที่คู่แข่งแบน" : "Bans by opponents") : (th ? "ฮีโร่ที่ทีมแบน" : "Bans by this team");
  const opponentTitle = all ? (th ? "ทีมที่มีอัตราชนะสูงสุด" : "Teams by win rate") : (th ? "ฮีโร่คู่แข่งที่รับมือยาก" : "Toughest enemy heroes");
  const winRate = th ? "อัตราชนะ" : "Win rate";
  drawList(ctx, pickTitle, picks, portraits, MARGIN, 515, 405, GOLD, empty, winRate);
  drawList(ctx, banTitle, bans, portraits, RIGHT, 515, 405, RED, empty, th ? "ครั้ง" : "Bans");
  drawList(ctx, opponentTitle, opponents, portraits, MARGIN, 940, 272, all ? BLUE : RED, empty, all ? winRate : (th ? "ทีมเราชนะ" : "Our WR"));
  drawList(ctx, th ? "คู่ฮีโร่เด่น" : "Standout duos", duos, portraits, RIGHT, 940, 272, GREEN, empty, winRate);

  panel(ctx, MARGIN, 1232, CONTENT_WIDTH, 167);
  if (all) {
    heading(ctx, th ? "คู่เลนเด่น" : "Standout lane matchups", MARGIN + 22, 1264, CONTENT_WIDTH - 44, GREEN);
    if (!laneMatchups.length) {
      text(ctx, empty, MARGIN + 22, 1328, CONTENT_WIDTH - 44, 22, 500, MUTED);
    }
    const matchupWidth = (CONTENT_WIDTH - 44 - 2 * GAP) / 3;
    laneMatchups.forEach(({ lane, allyHero, enemyHero, wins, losses, decided }, index) => {
      const x = MARGIN + 22 + (matchupWidth + GAP) * index;
      const right = x + matchupWidth;
      ctx.fillStyle = "#29364d";
      ctx.fillRect(x, 1287, matchupWidth, 1);
      avatar(ctx, allyHero, portraits.get(allyHero), x, 1298, 36);
      text(ctx, "vs", x + 48, 1316, 24, 17, 600, MUTED, "center");
      avatar(ctx, enemyHero, portraits.get(enemyHero), x + 60, 1298, 36);
      text(ctx, LANE_SHORT[lane]?.[data.language] ?? lane, right, 1316, matchupWidth - 112, 20, 600, MUTED, "right");
      text(ctx, displayName(allyHero) + " vs " + displayName(enemyHero), x, 1351, matchupWidth, 23, 700);
      text(ctx, record(wins, losses), x, 1377, matchupWidth - 96, 19, 500, MUTED);
      text(ctx, percent(wins, decided), right, 1377, 90, 23, 700, GREEN, "right");
    });
  } else {
    drawOpponentResults(ctx, data, empty);
  }

  ctx.fillStyle = "#39475c";
  ctx.fillRect(MARGIN, 1432, CONTENT_WIDTH, 1);
  text(ctx, "minidraft.app", MARGIN, 1460, CONTENT_WIDTH / 2, 23, 700, GOLD);
  text(ctx, "Arena of Valor", WIDTH - MARGIN, 1460, CONTENT_WIDTH / 2, 22, 500, MUTED, "right");

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}
