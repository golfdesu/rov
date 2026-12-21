import type { Hero } from "../types/draft";
import type { AllTeamsAnalyticsSummary, ScrimAnalyticsSummary } from "./scrimStats";
import { LANE_SHORT } from "./draft";
import { displayName } from "./heroNames";
import { getHeroFallbackImage } from "./imageFallback";
import {
  BODY_FONT,
  DISPLAY_FONT,
  drawEditorialBackdrop,
  drawEditorialFooter,
  drawEditorialPanel,
  drawGoldRule,
  drawMiniDraftEmblem,
  drawRoundedRect,
  EDITORIAL_GOLD,
  EDITORIAL_MUTED,
  EDITORIAL_SIDE,
  ensureEditorialFonts,
  IVORY,
  label as drawLabel,
  loadImage,
  MONO_FONT,
  resolveShareThemePalette,
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
  type ShareThemePalette,
} from "./shareCardBase";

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
const MARGIN = 52;
const CONTENT_WIDTH = WIDTH - 2 * MARGIN;
const GAP = 20;
const COLUMN_WIDTH = (CONTENT_WIDTH - GAP) / 2;
const RIGHT = MARGIN + COLUMN_WIDTH + GAP;
const BLUE = EDITORIAL_SIDE.blue;
const RED = EDITORIAL_SIDE.red;
const GREEN = "#7ad69e";
const DIVIDER = "rgba(212, 176, 106, 0.16)";

async function resolveAvatar(name: string, heroMap: Map<string, Hero>): Promise<HTMLImageElement | null> {
  const sources = new Set([heroMap.get(name)?.image_url, getHeroFallbackImage(displayName(name))]);
  for (const src of sources) {
    if (!src) continue;
    const image = await loadImage(src);
    if (image) return image;
  }
  return null;
}

function heading(
  ctx: CanvasRenderingContext2D,
  title: string,
  x: number,
  y: number,
  w: number,
  accent = EDITORIAL_GOLD,
) {
  ctx.fillStyle = accent;
  ctx.fillRect(x, y - 11, 3.5, 22);
  drawLabel(ctx, title, x + 13, y, w - 13, `700 24px ${DISPLAY_FONT}`, IVORY);
}

function avatar(
  ctx: CanvasRenderingContext2D,
  name: string,
  image: HTMLImageElement | null | undefined,
  x: number,
  y: number,
  size: number,
  palette: ShareThemePalette,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, size, size);
  ctx.clip();
  ctx.fillStyle = palette.surfaceHi;
  ctx.fillRect(x, y, size, size);
  if (image) {
    const crop = Math.min(image.naturalWidth, image.naturalHeight);
    const sx = (image.naturalWidth - crop) / 2;
    const sy = (image.naturalHeight - crop) * 0.2;
    ctx.drawImage(image, sx, sy, crop, crop, x, y, size, size);
  } else {
    drawLabel(
      ctx,
      displayName(name).slice(0, 2).toUpperCase(),
      x + size / 2,
      y + size / 2,
      size,
      `700 18px ${DISPLAY_FONT}`,
      EDITORIAL_MUTED,
      "center",
    );
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(212, 176, 106, 0.28)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1);
}

function record(wins: number, losses: number) {
  return `${wins}W – ${losses}L`;
}

function percent(wins: number, decided: number) {
  return decided > 0 ? `${((wins / decided) * 100).toFixed(1)}%` : "—";
}

function bar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  proportion: number,
  color: string,
  palette: ShareThemePalette,
  track?: string,
) {
  const radius = Math.min(4, h / 2);
  ctx.save();
  ctx.fillStyle = track ?? palette.bg;
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w * Math.min(1, Math.max(0, proportion)), h);
  ctx.restore();
  ctx.strokeStyle = "rgba(212, 176, 106, 0.2)";
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1), Math.max(0, radius - 0.5));
  ctx.stroke();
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
  palette: ShareThemePalette,
) {
  drawEditorialPanel(ctx, x, y, COLUMN_WIDTH, height, palette);
  heading(ctx, title, x + 22, y + 36, COLUMN_WIDTH - 146, accent);
  drawLabel(ctx, metric.toUpperCase(), x + COLUMN_WIDTH - 22, y + 36, 104, `500 14px ${MONO_FONT}`, EDITORIAL_MUTED, "right");
  if (!rows.length) {
    drawLabel(ctx, emptyLabel, x + 22, y + 90, COLUMN_WIDTH - 44, `500 20px ${BODY_FONT}`, EDITORIAL_MUTED);
  }
  rows.forEach((row, index) => {
    const top = y + 66 + index * 66;
    const portraits = row.portraits ?? [];
    const right = x + COLUMN_WIDTH - 22;
    const nameX = x + 22 + (portraits.length ? portraits.length * 51 + 10 : 0);
    const textWidth = right - nameX - 114;
    ctx.fillStyle = DIVIDER;
    ctx.fillRect(x + 22, top, COLUMN_WIDTH - 44, 1);
    portraits.forEach((name, slot) => avatar(ctx, name, images.get(name), x + 22 + slot * 51, top + 10, 46, palette));
    drawLabel(ctx, row.title, nameX, top + 24, textWidth, `700 22px ${BODY_FONT}`, IVORY);
    drawLabel(ctx, row.detail, nameX, top + 48, textWidth, `500 17px ${BODY_FONT}`, EDITORIAL_MUTED);
    drawLabel(ctx, row.value, right, top + (row.rate === undefined ? 33 : 24), 104, `700 22px ${MONO_FONT}`, accent, "right");
    if (row.rate !== undefined) bar(ctx, right - 92, top + 44, 92, 6, row.rate, accent, palette);
  });
}

function drawOpponentResults(
  ctx: CanvasRenderingContext2D,
  data: ScrimShareCardData,
  empty: string,
  palette: ShareThemePalette,
) {
  const th = data.language === "th";
  const selected = data.opponent?.trim().toLowerCase();
  const rows = data.stats.opponentRows
    .filter((row) => !selected || row.opponent.toLowerCase() === selected)
    .sort((a, b) => b.games - a.games || a.opponent.localeCompare(b.opponent))
    .slice(0, 3);
  const left = MARGIN + 22;
  const width = CONTENT_WIDTH - 44;
  heading(ctx, th ? "ผลงานเจอแต่ละทีม" : "Results by opponent", left, 1236, width / 2);
  if (!selected && rows.length) {
    drawLabel(
      ctx,
      th ? "คู่แข่งที่เจอบ่อยสุด" : "MOST PLAYED OPPONENTS",
      left + width,
      1236,
      width / 2,
      `500 14px ${MONO_FONT}`,
      EDITORIAL_MUTED,
      "right",
    );
  }
  ctx.fillStyle = DIVIDER;
  ctx.fillRect(left, 1262, width, 1);
  if (!rows.length) {
    drawLabel(ctx, empty, left, 1312, width, `500 20px ${BODY_FONT}`, EDITORIAL_MUTED);
    return;
  }

  const cellWidth = (width + GAP) / rows.length;
  rows.forEach(({ opponent, wins, losses }, index) => {
    const x = left + cellWidth * index;
    const right = x + cellWidth - GAP - 18;
    const decided = wins + losses;
    const color = !decided ? EDITORIAL_MUTED : wins >= losses ? GREEN : RED;
    if (index > 0) {
      ctx.fillStyle = DIVIDER;
      ctx.fillRect(x - 17, 1280, 1, 78);
    }
    drawLabel(ctx, opponent, x, 1300, right - x - 122, `700 30px ${DISPLAY_FONT}`, IVORY);
    drawLabel(ctx, percent(wins, decided), right, 1300, 112, `700 28px ${MONO_FONT}`, color, "right");
    const detail = decided
      ? (th ? `ชนะ ${wins} · แพ้ ${losses}` : record(wins, losses))
      : (th ? "ยังไม่บันทึกผล" : "No recorded results");
    drawLabel(ctx, detail, x, 1344, right - x - 114, `500 20px ${BODY_FONT}`, EDITORIAL_MUTED);
    if (decided) bar(ctx, right - 102, 1342, 102, 7, wins / decided, color, palette);
  });
}

export async function renderScrimShareCard(data: ScrimShareCardData): Promise<Blob> {
  const th = data.language === "th";
  const all = data.mode === "all_teams" ? data.allStats : null;
  const { stats } = data;
  const empty = th ? "ข้อมูลยังไม่พอ" : "Not enough data";
  const games = (n: number) => `${n}${th ? " เกม" : n === 1 ? " game" : " games"}`;
  const series = (n: number) => `${n} ${th ? "แมตช์" : n === 1 ? "match" : "matches"}`;

  const picks: ReportRow[] = all
    ? all.topContested.slice(0, 5).map((hero) => ({
        title: displayName(hero.hero),
        detail: `${hero.contestPct.toFixed(0)}${th ? "% หยิบ/แบน · " : "% contest · "}${hero.games}${th ? " หยิบ · " : "P / "}${hero.bans}${th ? " แบน" : "B"}`,
        value: percent(hero.wins, hero.decided),
        rate: hero.decided ? hero.wins / hero.decided : undefined,
        portraits: [hero.hero],
      }))
    : stats.allyList.slice(0, 5).map((hero) => ({
        title: displayName(hero.hero),
        detail: `${games(hero.games)} · ${record(hero.wins, hero.losses)}`,
        value: percent(hero.wins, hero.decided),
        rate: hero.decided ? hero.wins / hero.decided : undefined,
        portraits: [hero.hero],
      }));

  const bansAgainst = stats.bansAgainstUs.length > 0;
  const bans: ReportRow[] = (all?.topBans ?? (bansAgainst ? stats.bansAgainstUs : stats.bansByUs)).slice(0, 5).map((ban) => ({
    title: displayName(ban.hero),
    detail: `${th ? "ช่วงแรก " : "Phase 1: "}${ban.p1}${th ? " · ช่วงท้าย " : " · Phase 2: "}${ban.p2}`,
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
        detail: `${games(hero.games)} · ${record(hero.ourWins, hero.ourLosses)}`,
        value: percent(hero.ourWins, hero.decided),
        rate: hero.decided ? hero.ourWins / hero.decided : undefined,
        portraits: [hero.hero],
      }));

  const duos: ReportRow[] = (all?.topDuos ?? stats.topDuos).slice(0, 3).map((duo) => ({
    title: `${displayName(duo.a)} + ${displayName(duo.b)}`,
    detail: `${games(duo.games)} · ${record(duo.wins, duo.losses)}`,
    value: percent(duo.wins, duo.decided),
    rate: duo.decided ? duo.wins / duo.decided : undefined,
    portraits: [duo.a, duo.b],
  }));

  const laneMatchups = all?.laneStrengths.slice(0, 3) ?? [];
  const names = new Set([
    ...[...picks, ...bans, ...opponents, ...duos].flatMap((row) => row.portraits ?? []),
    ...laneMatchups.flatMap(({ allyHero, enemyHero }) => [allyHero, enemyHero]),
  ]);
  const [, images] = await Promise.all([
    ensureEditorialFonts(),
    Promise.all([...names].map(async (name) => [name, await resolveAvatar(name, data.heroMap)] as const)),
  ]);
  const portraits = new Map(images);

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");

  const palette = resolveShareThemePalette();
  drawEditorialBackdrop(ctx, WIDTH, HEIGHT, palette);

  // Editorial masthead.
  drawMiniDraftEmblem(ctx, MARGIN, 52, 66);
  const titleX = MARGIN + 86;
  const mode = all ? (th ? "ภาพรวมทุกทีม" : "TOURNAMENT ANALYTICS") : (th ? "สถิติทีม" : "TEAM ANALYTICS");
  const titleMaxW = CONTENT_WIDTH - 86 - 290;
  drawLabel(ctx, data.title, titleX, 75, titleMaxW, `700 44px ${DISPLAY_FONT}`, IVORY);
  const scope = all ? `${data.subtitle} · ${all.teamRows.length}${th ? " ทีม" : " teams"}` : data.subtitle;
  drawLabel(ctx, scope, titleX, 114, titleMaxW, `500 21px ${BODY_FONT}`, EDITORIAL_MUTED);

  drawLabel(ctx, mode, WIDTH - MARGIN, 72, 280, `700 24px ${DISPLAY_FONT}`, EDITORIAL_GOLD, "right");
  drawLabel(ctx, "ARENA OF VALOR", WIDTH - MARGIN, 106, 280, `500 14px ${MONO_FONT}`, "rgba(212, 176, 106, 0.82)", "right");

  drawGoldRule(ctx, MARGIN, 152, CONTENT_WIDTH, palette);

  const kpis = all ? [
    { label: th ? "จำนวนเกม" : "GAMES", value: String(all.total), detail: series(all.seriesCount), color: EDITORIAL_GOLD },
    { label: th ? "ฝั่งน้ำเงิน" : "BLUE SIDE", value: percent(all.blueWins, all.decided), detail: `${all.blueWins}${th ? " ชนะ" : " wins"}`, color: BLUE },
    { label: th ? "ฝั่งแดง" : "RED SIDE", value: percent(all.redWins, all.decided), detail: `${all.redWins}${th ? " ชนะ" : " wins"}`, color: RED },
    { label: th ? "ฮีโร่ที่ถูกหยิบ" : "HEROES PICKED", value: String(all.uniqueHeroCount), detail: `${th ? "พูลถ่วงน้ำหนัก " : "Effective pool "}${all.effectiveHeroPool.toFixed(1)}`, color: IVORY },
  ] : [
    { label: th ? "อัตราชนะรวม" : "OVERALL WR", value: percent(stats.wins, stats.decided), detail: record(stats.wins, stats.losses), color: EDITORIAL_GOLD },
    { label: th ? "ฝั่งน้ำเงิน" : "BLUE SIDE", value: percent(stats.blueWins, stats.blueDecided), detail: record(stats.blueWins, stats.blueDecided - stats.blueWins), color: BLUE },
    { label: th ? "ฝั่งแดง" : "RED SIDE", value: percent(stats.redWins, stats.redDecided), detail: record(stats.redWins, stats.redDecided - stats.redWins), color: RED },
    { label: th ? "ฮีโร่ที่หยิบ" : "HEROES PICKED", value: String(stats.uniqueHeroCount), detail: `${th ? "พูลถ่วงน้ำหนัก " : "Effective pool "}${stats.effectiveHeroPool.toFixed(1)}`, color: IVORY },
  ];

  const kpiWidth = (CONTENT_WIDTH - 3 * GAP) / 4;
  kpis.forEach(({ label, value, detail, color }, index) => {
    const x = MARGIN + index * (kpiWidth + GAP);
    drawEditorialPanel(ctx, x, 176, kpiWidth, 126, palette);
    ctx.fillStyle = color;
    ctx.fillRect(x, 194, 4, 90);
    drawLabel(ctx, label, x + 20, 202, kpiWidth - 36, `500 15px ${MONO_FONT}`, EDITORIAL_MUTED);
    drawLabel(ctx, value, x + 20, 246, kpiWidth - 36, `700 42px ${DISPLAY_FONT}`, color);
    drawLabel(ctx, detail, x + 20, 282, kpiWidth - 36, `500 17px ${BODY_FONT}`, EDITORIAL_MUTED);
  });

  const y = 322;
  const outcomes = all
    ? [...all.byGameNum].map(([game, row]) => ({ game, wins: row.blueWins, decided: row.decided }))
    : [...stats.byGameNum].map(([game, row]) => ({ game, wins: row.wins, decided: row.decided }));
  const gameRows = outcomes.filter((row) => row.game >= 1 && row.game <= 7 && row.decided > 0).sort((a, b) => a.game - b.game);
  const gameTitle = all ? (th ? "อัตราชนะฝั่งน้ำเงินตามเกม" : "Blue side WR by game") : (th ? "อัตราชนะตามเกม" : "Win rate by game");
  const gameAccent = all ? BLUE : EDITORIAL_GOLD;
  drawEditorialPanel(ctx, MARGIN, y, COLUMN_WIDTH, 126, palette);
  heading(ctx, gameTitle, MARGIN + 22, y + 26, COLUMN_WIDTH - 44, gameAccent);
  if (!gameRows.length) {
    drawLabel(ctx, empty, MARGIN + 22, y + 78, COLUMN_WIDTH - 44, `500 20px ${BODY_FONT}`, EDITORIAL_MUTED);
  }
  const gameCellWidth = (COLUMN_WIDTH - 44) / Math.max(3, gameRows.length);
  gameRows.forEach(({ game, wins, decided }, index) => {
    const x = MARGIN + 22 + gameCellWidth * index;
    const width = gameCellWidth - 4;
    const center = x + gameCellWidth / 2;
    drawLabel(ctx, `G${game}`, center, y + 54, width, `700 15px ${MONO_FONT}`, EDITORIAL_MUTED, "center");
    drawLabel(ctx, percent(wins, decided), center, y + 75, width, `700 17px ${MONO_FONT}`, gameAccent, "center");
    bar(ctx, x + 5, y + 90, gameCellWidth - 10, 6, wins / decided, gameAccent, palette);
    drawLabel(ctx, `${wins}/${decided}`, center, y + 109, width, `500 13px ${MONO_FONT}`, EDITORIAL_MUTED, "center");
  });

  drawEditorialPanel(ctx, RIGHT, y, COLUMN_WIDTH, 126, palette);
  if (all) {
    heading(ctx, th ? "เกมที่ชนะ แยกตามฝั่ง" : "Wins by side", RIGHT + 22, y + 32, COLUMN_WIDTH - 44);
    if (all.decided) {
      drawLabel(ctx, `${th ? "น้ำเงิน " : "Blue "}${all.blueWins}`, RIGHT + 22, y + 71, COLUMN_WIDTH / 2 - 22, `700 22px ${BODY_FONT}`, BLUE);
      drawLabel(ctx, `${th ? "แดง " : "Red "}${all.redWins}`, WIDTH - MARGIN - 22, y + 71, COLUMN_WIDTH / 2 - 22, `700 22px ${BODY_FONT}`, RED, "right");
      bar(ctx, RIGHT + 22, y + 95, COLUMN_WIDTH - 44, 12, all.blueWins / all.decided, BLUE, palette, RED);
    } else {
      drawLabel(ctx, empty, RIGHT + 22, y + 78, COLUMN_WIDTH - 44, `500 20px ${BODY_FONT}`, EDITORIAL_MUTED);
    }
  } else {
    const estimate = stats.draftEdge;
    if (estimate && estimate.evaluatedGames > 0) {
      heading(ctx, th ? "ผลจริงเทียบผลประเมินดราฟต์" : "Results vs draft estimate", RIGHT + 22, y + 32, COLUMN_WIDTH - 44);
      drawLabel(ctx, th ? `ชนะจริง ${estimate.actualWins}` : `${estimate.actualWins} actual wins`, RIGHT + 22, y + 72, COLUMN_WIDTH / 2 - 22, `700 26px ${DISPLAY_FONT}`, IVORY);
      drawLabel(ctx, th ? `ประเมิน ${estimate.expectedWins.toFixed(1)}` : `${estimate.expectedWins.toFixed(1)} expected`, WIDTH - MARGIN - 22, y + 72, COLUMN_WIDTH / 2 - 22, `600 22px ${DISPLAY_FONT}`, EDITORIAL_GOLD, "right");
      const edge = `${estimate.avgDraftEdgePct >= 0 ? "+" : ""}${estimate.avgDraftEdgePct.toFixed(1)}`;
      const edgeLabel = th ? `ได้เปรียบเฉลี่ย ${edge} จุด` : `Avg. edge ${edge} pp`;
      drawLabel(ctx, `${games(estimate.evaluatedGames)} · ${edgeLabel}`, RIGHT + 22, y + 104, COLUMN_WIDTH - 44, `500 18px ${BODY_FONT}`, EDITORIAL_MUTED);
    } else {
      heading(ctx, th ? "เกมที่บันทึกผล" : "Games with results", RIGHT + 22, y + 32, COLUMN_WIDTH - 44);
      drawLabel(ctx, `${stats.decided} / ${stats.total}`, RIGHT + 22, y + 80, COLUMN_WIDTH - 44, `700 34px ${DISPLAY_FONT}`, IVORY);
    }
  }

  const pickTitle = all ? (th ? "ฮีโร่ยอดหยิบและแบน" : "Most contested heroes") : (th ? "ฮีโร่ที่ทีมหยิบบ่อย" : "Most picked heroes");
  const banTitle = all ? (th ? "ฮีโร่ที่ถูกแบนบ่อย" : "Most banned heroes")
    : bansAgainst ? (th ? "ฮีโร่ที่คู่แข่งแบน" : "Bans by opponents") : (th ? "ฮีโร่ที่ทีมแบน" : "Bans by this team");
  const opponentTitle = all ? (th ? "ทีมที่มีอัตราชนะสูงสุด" : "Teams by win rate") : (th ? "ฮีโร่คู่แข่งที่รับมือยาก" : "Toughest enemy heroes");
  const winRate = th ? "อัตราชนะ" : "Win rate";
  drawList(ctx, pickTitle, picks, portraits, MARGIN, 468, 412, EDITORIAL_GOLD, empty, winRate, palette);
  drawList(ctx, banTitle, bans, portraits, RIGHT, 468, 412, RED, empty, th ? "ครั้ง" : "Bans", palette);
  drawList(ctx, opponentTitle, opponents, portraits, MARGIN, 900, 282, all ? BLUE : RED, empty, all ? winRate : (th ? "ทีมเราชนะ" : "Our WR"), palette);
  drawList(ctx, th ? "คู่ฮีโร่เด่น" : "Standout duos", duos, portraits, RIGHT, 900, 282, GREEN, empty, winRate, palette);

  drawEditorialPanel(ctx, MARGIN, 1202, CONTENT_WIDTH, 180, palette);
  if (all) {
    heading(ctx, th ? "คู่เลนเด่น" : "Standout lane matchups", MARGIN + 22, 1236, CONTENT_WIDTH - 44, GREEN);
    if (!laneMatchups.length) {
      drawLabel(ctx, empty, MARGIN + 22, 1312, CONTENT_WIDTH - 44, `500 20px ${BODY_FONT}`, EDITORIAL_MUTED);
    }
    const matchupWidth = (CONTENT_WIDTH - 44 - 2 * GAP) / 3;
    laneMatchups.forEach(({ lane, allyHero, enemyHero, wins, losses, decided }, index) => {
      const x = MARGIN + 22 + (matchupWidth + GAP) * index;
      const right = x + matchupWidth;
      ctx.fillStyle = DIVIDER;
      ctx.fillRect(x, 1262, matchupWidth, 1);
      avatar(ctx, allyHero, portraits.get(allyHero), x, 1276, 38, palette);
      drawLabel(ctx, "VS", x + 50, 1295, 24, `600 13px ${MONO_FONT}`, EDITORIAL_MUTED, "center");
      avatar(ctx, enemyHero, portraits.get(enemyHero), x + 62, 1276, 38, palette);
      drawLabel(ctx, (LANE_SHORT[lane]?.[data.language] ?? lane).toUpperCase(), right, 1295, matchupWidth - 114, `500 15px ${MONO_FONT}`, EDITORIAL_MUTED, "right");
      drawLabel(ctx, `${displayName(allyHero)} vs ${displayName(enemyHero)}`, x, 1334, matchupWidth, `700 21px ${BODY_FONT}`, IVORY);
      drawLabel(ctx, record(wins, losses), x, 1360, matchupWidth - 96, `500 16px ${MONO_FONT}`, EDITORIAL_MUTED);
      drawLabel(ctx, percent(wins, decided), right, 1360, 90, `700 21px ${MONO_FONT}`, GREEN, "right");
    });
  } else {
    drawOpponentResults(ctx, data, empty, palette);
  }

  drawEditorialFooter(ctx, WIDTH, 1412, 1446, MARGIN, palette);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}
