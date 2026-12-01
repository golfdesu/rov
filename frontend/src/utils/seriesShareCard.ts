import { createTranslator, loadEnglishMessages, type Language } from "../i18n/language";
import type { Hero, LaneKey, RecordedDraftGame } from "../types/draft";
import { LANE_SHORT } from "./draft";
import { displayName } from "./heroNames";
import {
  chamferPath, drawCover, drawPanel, fetchImageCatalog, FONT, GOLD, INK, label,
  loadCardImage, loadHeroCardPaths, loadImage, MUTED, PICK_CARD_HEIGHT_RATIO, SHARE_CARD_WIDTH, SIDE_COLOR,
} from "./shareCardBase";

export interface SeriesShareCardData {
  seriesTitle: string;
  tournamentName?: string;
  teamAName: string;
  teamBName: string;
  games: RecordedDraftGame[];
  showBans: boolean;
  isTeamHistory: boolean;
  showTeamNames?: boolean;
  heroMap: Map<string, Hero>;
  language: Language;
}

type Side = keyof typeof SIDE_COLOR;
type PickArtwork = { image: HTMLImageElement | null; isCard: boolean };

export const MAX_SERIES_SHARE_GAMES = 7;
const W = 1080;
const MARGIN = 32;
const PANEL_W = W - MARGIN * 2;
const CENTER = W / 2;
const PICK_W = 80;
const PICK_H = PICK_W * PICK_CARD_HEIGHT_RATIO;
const PICK_TOP = 48;
const PICK_GAP = 7;
const STRIP_W = 5 * PICK_W + 4 * PICK_GAP;
const LEFT = MARGIN + 14;
const RIGHT = W - LEFT - STRIP_W;
const ROW_H = PICK_TOP + PICK_H + 12;
const ROW_GAP = 10;
const BAN_SIZE = 28;
const BAN_GAP = 5;
const SIDE_PILL_W = 82;
const WIN_PILL_W = 54;
const SIDE_WASH = { blue: "#3b82f6", red: "#ff6b7a" };

function drawSpotlight(
  ctx: CanvasRenderingContext2D, x: number, y: number, radius: number,
  color: string, width: number, height: number, top = 0,
) {
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
  glow.addColorStop(0, color);
  glow.addColorStop(1, "transparent");
  ctx.fillStyle = glow;
  ctx.fillRect(0, top, width, height);
}

function drawBackground(ctx: CanvasRenderingContext2D, height: number) {
  ctx.save();
  chamferPath(ctx, 0, 0, W, height, 28);
  ctx.clip();
  const background = ctx.createLinearGradient(0, 0, W, height);
  background.addColorStop(0, "#070b14");
  background.addColorStop(0.5, "#0d1526");
  background.addColorStop(1, "#080d18");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, W, height);
  drawSpotlight(ctx, CENTER, 98, 510, "rgba(245, 196, 81, 0.11)", W, height);
  drawSpotlight(ctx, 120, height * 0.55, 560, "rgba(59, 130, 246, 0.09)", W, height);
  drawSpotlight(ctx, W - 120, height * 0.55, 560, "rgba(255, 107, 122, 0.08)", W, height);
  ctx.restore();

  chamferPath(ctx, 18, 18, W - 36, height - 36, 20);
  ctx.strokeStyle = "rgba(245, 196, 81, 0.26)";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawBadge(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, height: number,
  color: string, fontSize: number, fill = color + "20", border = color + "70",
) {
  chamferPath(ctx, x, y, width, height, 6);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  label(ctx, text, x + width / 2, y + height / 2, width - 12, `700 ${fontSize}px ${FONT}`, color, "center");
}

function drawPick(
  ctx: CanvasRenderingContext2D, x: number, y: number, hero: string | undefined,
  artwork: PickArtwork | undefined, lane: LaneKey | undefined, accent: string, won: boolean,
) {
  ctx.save();
  chamferPath(ctx, x, y, PICK_W, PICK_H, 10);
  ctx.clip();
  ctx.fillStyle = "#17243a";
  ctx.fillRect(x, y, PICK_W, PICK_H);
  if (artwork?.image) {
    drawCover(ctx, artwork.image, x, y, PICK_W, PICK_H, artwork.isCard ? 0 : 0.2);
  } else {
    const initials = hero ? displayName(hero).slice(0, 2).toUpperCase() : "–";
    label(ctx, initials, x + PICK_W / 2, y + PICK_H / 2, PICK_W - 12, `700 24px ${FONT}`, MUTED, "center");
  }

  if (hero) {
    const bottom = y + PICK_H;
    const caption = ctx.createLinearGradient(0, bottom - 40, 0, bottom);
    caption.addColorStop(0, "rgba(10, 16, 28, 0)");
    caption.addColorStop(0.6, "rgba(10, 16, 28, 0.9)");
    caption.addColorStop(1, "#0a101c");
    ctx.fillStyle = caption;
    ctx.fillRect(x, bottom - 40, PICK_W, 40);
    const laneLabel = lane ? LANE_SHORT[lane]?.en : undefined;
    label(ctx, laneLabel ?? displayName(hero), x + PICK_W / 2, bottom - 12, PICK_W - 16,
      `700 ${laneLabel ? 14 : 12}px ${FONT}`, laneLabel ? accent : INK, "center");
  }
  ctx.restore();

  chamferPath(ctx, x, y, PICK_W, PICK_H, 10);
  ctx.strokeStyle = hero ? (won ? accent : accent + "91") : "#34435b";
  ctx.lineWidth = won && hero ? 1.8 : 1.25;
  ctx.stroke();
}

function drawBan(
  ctx: CanvasRenderingContext2D, x: number, y: number, hero: string, image: HTMLImageElement | null | undefined,
) {
  ctx.save();
  chamferPath(ctx, x, y, BAN_SIZE, BAN_SIZE, 4);
  ctx.clip();
  ctx.fillStyle = "#1d2a40";
  ctx.fillRect(x, y, BAN_SIZE, BAN_SIZE);
  if (image) {
    ctx.filter = "grayscale(1) brightness(.75)";
    drawCover(ctx, image, x, y, BAN_SIZE, BAN_SIZE);
    ctx.filter = "none";
  } else {
    label(ctx, displayName(hero).slice(0, 2).toUpperCase(), x + BAN_SIZE / 2, y + BAN_SIZE / 2,
      BAN_SIZE - 6, `700 10px ${FONT}`, MUTED, "center");
  }
  ctx.strokeStyle = "#ff7686";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + 3, y + BAN_SIZE - 3);
  ctx.lineTo(x + BAN_SIZE - 3, y + 3);
  ctx.stroke();
  ctx.restore();

  chamferPath(ctx, x, y, BAN_SIZE, BAN_SIZE, 4);
  ctx.strokeStyle = "#3b465c";
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawLeaderAccent(
  ctx: CanvasRenderingContext2D, y: number, height: number, aLeads: boolean, side?: Side,
) {
  const edge = aLeads ? MARGIN : W - MARGIN;
  ctx.save();
  chamferPath(ctx, MARGIN, y, PANEL_W, height, 10);
  ctx.clip();
  const wash = ctx.createLinearGradient(edge, y, CENTER, y);
  wash.addColorStop(0, "#f5c45129");
  wash.addColorStop(0.36, side ? SIDE_WASH[side] + "26" : "#f5c45114");
  wash.addColorStop(1, "transparent");
  ctx.fillStyle = wash;
  ctx.fillRect(aLeads ? MARGIN : CENTER, y, PANEL_W / 2, height);
  ctx.fillStyle = GOLD;
  ctx.fillRect(aLeads ? edge : edge - 4, y, 4, height);
  ctx.restore();
}

function drawGameSpine(
  ctx: CanvasRenderingContext2D, game: RecordedDraftGame, y: number, showNames: boolean,
) {
  const badgeY = y + PICK_TOP + PICK_H / 2 - 38;
  const name = showNames ? game.gameName?.trim() : undefined;
  ctx.fillStyle = "#253145";
  ctx.fillRect(CENTER - 0.5, y + 13, 1, badgeY - y - 21);
  const lineY = badgeY + (name ? 66 : 40);
  ctx.fillRect(CENTER - 0.5, lineY, 1, y + ROW_H - 13 - lineY);
  drawBadge(ctx, `G${game.gameNumber}`, CENTER - 38, badgeY, 76, 32, GOLD, 19, "#131d2f");
  if (game.winner) {
    const aWon = game.winner === "A";
    label(ctx, aWon ? "◀" : "▶", CENTER + (aWon ? -50 : 50), badgeY + 16, 18,
      `700 13px ${FONT}`, GOLD, "center");
  }
  if (name) {
    label(ctx, name, CENTER, badgeY + 48, RIGHT - LEFT - STRIP_W - 16,
      `600 12px ${FONT}`, MUTED, "center");
  }
}

export async function renderSeriesShareCard(data: SeriesShareCardData): Promise<Blob> {
  const games = [...data.games].sort((a, b) => a.gameNumber - b.gameNumber).slice(0, MAX_SERIES_SHARE_GAMES);
  if (!games.length) throw new Error("No games to share");
  const picks = new Set(games.flatMap((game) => [...game.bluePicks.slice(0, 5), ...game.redPicks.slice(0, 5)]).filter(Boolean));
  const bans = new Set(data.showBans
    ? games.flatMap((game) => [...game.blueBans.slice(0, 4), ...game.redBans.slice(0, 4)]).filter(Boolean)
    : []);

  let avatarCatalog: Promise<Record<string, string>> | undefined;
  const avatarLoads = new Map<string, Promise<HTMLImageElement | null>>();
  const loadAvatar = (hero: string) => {
    const cached = avatarLoads.get(hero);
    if (cached) return cached;
    const pending = (async () => {
      const path = data.heroMap.get(hero)?.image_url;
      const image = await loadImage(path);
      if (image) return image;
      avatarCatalog ??= fetchImageCatalog("/hero_images.json").catch(() => ({}));
      const fallback = (await avatarCatalog)[hero];
      return fallback !== path ? loadImage(fallback) : null;
    })();
    avatarLoads.set(hero, pending);
    return pending;
  };
  const [logo, pickEntries, banEntries] = await Promise.all([
    loadImage("/logo.png"),
    picks.size ? loadHeroCardPaths().then((paths) => Promise.all([...picks].map(async (hero) => {
      const card = await loadCardImage(paths[hero]);
      return [hero, { image: card ?? await loadAvatar(hero), isCard: Boolean(card) }] as const;
    }))) : [],
    Promise.all([...bans].map(async (hero) => [hero, await loadAvatar(hero)] as const)),
    data.language === "en" ? loadEnglishMessages() : null,
    Promise.race([
      document.fonts?.ready ?? Promise.resolve(),
      new Promise<void>((resolve) => window.setTimeout(resolve, 650)),
    ]),
  ]);
  const artwork = new Map(pickEntries);
  const avatars = new Map(banEntries);
  const t = createTranslator(data.language);
  const showNames = !data.isTeamHistory || Boolean(data.showTeamNames);
  const context = showNames ? [data.tournamentName?.trim(), data.seriesTitle.trim()].filter(Boolean).join(" · ") : "";
  const teamA = (showNames && data.teamAName.trim()) || t("ทีม A");
  const teamB = (showNames && data.teamBName.trim()) || t("ทีม B");
  const headerHeight = context ? 194 : 164;
  const rowsEnd = headerHeight + games.length * ROW_H + (games.length - 1) * ROW_GAP;
  const height = rowsEnd + 57;
  const canvas = document.createElement("canvas");
  canvas.width = SHARE_CARD_WIDTH;
  canvas.height = Math.round(height * SHARE_CARD_WIDTH / W);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.scale(canvas.width / W, canvas.height / height);

  drawBackground(ctx, height);
  if (logo) ctx.drawImage(logo, MARGIN, 34, 38, 38);
  const brandX = MARGIN + (logo ? 49 : 0);
  const brandFont = `700 26px ${FONT}`;
  label(ctx, "MINI", brandX, 53, 110, brandFont);
  label(ctx, "DRAFT", brandX + ctx.measureText("MINI").width, 53, 120, brandFont, GOLD);
  const hiddenGames = data.games.length - games.length;
  const badge = (games.length === 1 ? t("1 เกม") : t("{0} เกม", games.length))
    + (hiddenGames > 0 ? ` +${hiddenGames}` : "");
  drawBadge(ctx, badge, W - MARGIN - 128, 34, 128, 38, GOLD, 19);
  if (context) label(ctx, context, MARGIN, 91, PANEL_W, `600 22px ${FONT}`, MUTED);

  let aWins = 0;
  let bWins = 0;
  for (const game of data.games) {
    if (game.winner === "A") aWins++;
    if (game.winner === "B") bWins++;
  }
  const scoreY = headerHeight - 84;
  drawPanel(ctx, MARGIN, scoreY, PANEL_W, 72);
  if (aWins !== bWins) drawLeaderAccent(ctx, scoreY, 72, aWins > bWins);
  ctx.save();
  chamferPath(ctx, CENTER - 76, scoreY + 8, 152, 56, 8);
  ctx.clip();
  drawSpotlight(ctx, CENTER, scoreY + 36, 98, "#f5c45124", W, 72, scoreY);
  ctx.restore();
  label(ctx, teamA, LEFT + STRIP_W / 2, scoreY + 36, STRIP_W - 24, `750 33px ${FONT}`, INK, "center");
  label(ctx, teamB, RIGHT + STRIP_W / 2, scoreY + 36, STRIP_W - 24, `750 33px ${FONT}`, INK, "center");
  label(ctx, `${aWins} – ${bWins}`, CENTER, scoreY + 36, 140, `800 42px ${FONT}`, GOLD, "center");

  const sideText = { blue: t("น้ำเงิน"), red: t("แดง") };
  const banText = t("แบน");
  let y = headerHeight;
  for (const game of games) {
    const sideA: Side = game.blueSideTeam === "B" ? "red" : "blue";
    const sideB: Side = sideA === "blue" ? "red" : "blue";
    drawPanel(ctx, MARGIN, y, PANEL_W, ROW_H);
    if (game.winner) {
      const aWon = game.winner === "A";
      drawLeaderAccent(ctx, y, ROW_H, aWon, aWon ? sideA : sideB);
    }
    for (const [team, x, side] of [["A", LEFT, sideA], ["B", RIGHT, sideB]] as const) {
      const isLeft = team === "A";
      const picks = side === "blue" ? game.bluePicks : game.redPicks;
      const bans = side === "blue" ? game.blueBans : game.redBans;
      const accent = SIDE_COLOR[side];
      const won = game.winner === team;
      const stripY = y + 10;
      const sideX = isLeft ? x : x + STRIP_W - SIDE_PILL_W;
      drawBadge(ctx, sideText[side], sideX, stripY, SIDE_PILL_W, 30, accent, 16);
      if (won) {
        const winX = isLeft ? x + STRIP_W - WIN_PILL_W : x;
        drawBadge(ctx, "WIN", winX, stripY, WIN_PILL_W, 30, "#171203", 15, GOLD, GOLD);
      }

      if (data.showBans) {
        const visibleBans = bans.slice(0, 4).filter(Boolean);
        if (visibleBans.length) {
          const firstBanX = isLeft
            ? sideX + SIDE_PILL_W + 50
            : sideX - 50 - visibleBans.length * (BAN_SIZE + BAN_GAP) + BAN_GAP;
          const banLabelX = isLeft ? sideX + SIDE_PILL_W + 10 : sideX - 10;
          label(ctx, banText, banLabelX, stripY + 15, 34, `600 13px ${FONT}`, MUTED, isLeft ? "left" : "right");
          visibleBans.forEach((hero, index) => {
            drawBan(ctx, firstBanX + index * (BAN_SIZE + BAN_GAP), stripY + 1, hero, avatars.get(hero));
          });
        }
      }

      for (let i = 0; i < 5; i++) {
        const hero = picks[i];
        drawPick(ctx, x + i * (PICK_W + PICK_GAP), y + PICK_TOP, hero, artwork.get(hero), game.pickLanes?.[hero], accent, won);
      }
    }
    drawGameSpine(ctx, game, y, showNames);
    y += ROW_H + ROW_GAP;
  }

  ctx.fillStyle = "#39475c";
  ctx.fillRect(MARGIN, rowsEnd + 8, PANEL_W, 1.5);
  label(ctx, "minidraft.app", MARGIN, rowsEnd + 24, 360, `700 19px ${FONT}`, GOLD);
  label(ctx, "Arena of Valor", W - MARGIN, rowsEnd + 24, 360, `500 19px ${FONT}`, MUTED, "right");
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png");
  });
}
