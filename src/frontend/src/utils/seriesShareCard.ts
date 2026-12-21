import { createTranslator, loadEnglishMessages, type Language } from "../i18n/language";
import type { Hero, LaneKey, RecordedDraftGame } from "../types/draft";
import { LANE_SHORT } from "./draft";
import { displayName } from "./heroNames";
import {
  BODY_FONT,
  DISPLAY_FONT,
  drawCover,
  drawEditorialBackdrop,
  drawEditorialFooter,
  drawEditorialPanel,
  drawGoldRule,
  drawMetallicGoldBorder,
  drawMiniDraftEmblem,
  EDITORIAL_GOLD,
  EDITORIAL_MUTED,
  EDITORIAL_SIDE,
  EDITORIAL_SIDE_RGB,
  ensureEditorialFonts,
  fetchImageCatalog,
  GOLD_LINE,
  IVORY,
  label,
  loadCardImage,
  loadHeroCardPaths,
  loadImage,
  MONO_FONT,
  PICK_CARD_HEIGHT_RATIO,
  resolveShareThemePalette,
  SHARE_CARD_WIDTH,
  type ShareThemePalette,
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

type Side = keyof typeof EDITORIAL_SIDE;
type PickArtwork = { image: HTMLImageElement | null; isCard: boolean };

export const MAX_SERIES_SHARE_GAMES = 7;
const W = 1080;
const MARGIN = 44;
const PANEL_W = W - MARGIN * 2;
const CENTER = W / 2;
const PAD_X = 16;
const PICK_W = 78;
const PICK_H = Math.round(PICK_W * PICK_CARD_HEIGHT_RATIO);
const PICK_TOP = 50;
const PICK_GAP = 7;
const STRIP_W = 5 * PICK_W + 4 * PICK_GAP;
const LEFT = MARGIN + PAD_X;
const RIGHT = W - LEFT - STRIP_W;
const ROW_H = PICK_TOP + PICK_H + 14;
const ROW_GAP = 12;
const BAN_SIZE = 28;
const BAN_GAP = 5;
const SIDE_PILL_W = 76;
const WIN_PILL_W = 50;

function drawBadge(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
  font: string,
  fill: string,
  border: string,
) {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
  ctx.restore();
  label(ctx, text, x + width / 2, y + height / 2, width - 10, font, color, "center");
}

function drawPick(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  hero: string | undefined,
  artwork: PickArtwork | undefined,
  lane: LaneKey | undefined,
  side: Side,
  won: boolean,
  palette: ShareThemePalette,
) {
  const accent = EDITORIAL_SIDE[side];
  const sideRgb = EDITORIAL_SIDE_RGB[side];

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = palette.surfaceHi;
  ctx.fillRect(x, y, PICK_W, PICK_H);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, PICK_W, PICK_H);
  ctx.clip();
  ctx.fillStyle = palette.surfaceHi;
  ctx.fillRect(x, y, PICK_W, PICK_H);

  if (artwork?.image) {
    drawCover(ctx, artwork.image, x, y, PICK_W, PICK_H, artwork.isCard ? 0 : 0.2);
  } else {
    const initials = hero ? displayName(hero).slice(0, 2).toUpperCase() : "–";
    label(ctx, initials, x + PICK_W / 2, y + PICK_H / 2, PICK_W - 12, `700 22px ${DISPLAY_FONT}`, EDITORIAL_MUTED, "center");
  }

  if (hero) {
    const bottom = y + PICK_H;
    const caption = ctx.createLinearGradient(0, bottom - 46, 0, bottom);
    caption.addColorStop(0, `rgba(${palette.bgRgb}, 0)`);
    caption.addColorStop(0.58, `rgba(${palette.bgRgb}, 0.86)`);
    caption.addColorStop(1, `rgba(${palette.bgRgb}, 0.96)`);
    ctx.fillStyle = caption;
    ctx.fillRect(x, bottom - 46, PICK_W, 46);

    ctx.fillStyle = `rgba(${sideRgb}, ${won ? 0.95 : 0.7})`;
    ctx.fillRect(x, y, PICK_W, 2);

    const laneLabel = lane ? LANE_SHORT[lane]?.en?.toUpperCase() : undefined;
    if (laneLabel) {
      label(ctx, laneLabel, x + PICK_W / 2, bottom - 13, PICK_W - 10, `700 12px ${MONO_FONT}`, won ? EDITORIAL_GOLD : accent, "center");
    } else {
      label(ctx, displayName(hero), x + PICK_W / 2, bottom - 13, PICK_W - 10, `600 11px ${BODY_FONT}`, IVORY, "center");
    }
  }
  ctx.restore();

  if (hero) {
    drawMetallicGoldBorder(ctx, x, y, PICK_W, PICK_H, won ? 1.5 : 1);
  } else {
    ctx.strokeStyle = "#232a36";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, PICK_W - 1, PICK_H - 1);
  }
}

function drawBan(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  hero: string,
  image: HTMLImageElement | null | undefined,
  palette: ShareThemePalette,
) {
  ctx.save();
  ctx.fillStyle = palette.surface;
  ctx.fillRect(x, y, BAN_SIZE, BAN_SIZE);
  ctx.beginPath();
  ctx.rect(x, y, BAN_SIZE, BAN_SIZE);
  ctx.clip();
  if (image) {
    ctx.filter = "grayscale(100%) contrast(1.06)";
    drawCover(ctx, image, x, y, BAN_SIZE, BAN_SIZE);
    ctx.filter = "none";
    ctx.fillStyle = `rgba(${palette.bgRgb}, 0.24)`;
    ctx.fillRect(x, y, BAN_SIZE, BAN_SIZE);
  } else {
    label(ctx, displayName(hero).slice(0, 2).toUpperCase(), x + BAN_SIZE / 2, y + BAN_SIZE / 2,
      BAN_SIZE - 4, `700 10px ${MONO_FONT}`, EDITORIAL_MUTED, "center");
  }
  ctx.restore();

  drawMetallicGoldBorder(ctx, x, y, BAN_SIZE, BAN_SIZE, 1);

  ctx.save();
  ctx.strokeStyle = "rgba(212, 176, 106, 0.85)";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x + 3, y + BAN_SIZE - 3);
  ctx.lineTo(x + BAN_SIZE - 3, y + 3);
  ctx.stroke();
  ctx.restore();
}

function drawLeaderAccent(
  ctx: CanvasRenderingContext2D,
  y: number,
  height: number,
  aLeads: boolean,
  side?: Side,
) {
  const edge = aLeads ? MARGIN : W - MARGIN;
  ctx.save();
  const wash = ctx.createLinearGradient(edge, y, CENTER, y);
  wash.addColorStop(0, "rgba(212, 176, 106, 0.14)");
  wash.addColorStop(0.42, side ? `rgba(${EDITORIAL_SIDE_RGB[side]}, 0.10)` : "rgba(212, 176, 106, 0.06)");
  wash.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = wash;
  ctx.fillRect(aLeads ? MARGIN : CENTER, y, PANEL_W / 2, height);
  ctx.fillStyle = EDITORIAL_GOLD;
  ctx.fillRect(aLeads ? edge : edge - 4, y, 4, height);
  ctx.restore();
}

function drawGameSpine(
  ctx: CanvasRenderingContext2D,
  game: RecordedDraftGame,
  y: number,
  showNames: boolean,
  palette: ShareThemePalette,
) {
  const badgeY = y + PICK_TOP + PICK_H / 2 - 22;
  const name = showNames ? game.gameName?.trim() : undefined;
  ctx.fillStyle = "rgba(212, 176, 106, 0.22)";
  ctx.fillRect(CENTER - 0.5, y + 14, 1, badgeY - y - 22);
  const lineY = badgeY + (name ? 60 : 38);
  ctx.fillRect(CENTER - 0.5, lineY, 1, Math.max(0, y + ROW_H - 14 - lineY));
  drawBadge(
    ctx,
    `G${game.gameNumber}`,
    CENTER - 34,
    badgeY,
    68,
    30,
    EDITORIAL_GOLD,
    `700 16px ${MONO_FONT}`,
    palette.bg,
    GOLD_LINE,
  );
  if (game.winner) {
    const aWon = game.winner === "A";
    label(
      ctx,
      aWon ? "◀" : "▶",
      CENTER + (aWon ? -46 : 46),
      badgeY + 15,
      18,
      `700 12px ${MONO_FONT}`,
      EDITORIAL_GOLD,
      "center",
    );
  }
  if (name) {
    label(ctx, name, CENTER, badgeY + 45, RIGHT - LEFT - STRIP_W - 14, `500 12px ${BODY_FONT}`, EDITORIAL_MUTED, "center");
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
  const [, pickEntries, banEntries] = await Promise.all([
    ensureEditorialFonts(),
    picks.size ? loadHeroCardPaths().then((paths) => Promise.all([...picks].map(async (hero) => {
      const card = await loadCardImage(paths[hero]);
      return [hero, { image: card ?? await loadAvatar(hero), isCard: Boolean(card) }] as const;
    }))) : [],
    Promise.all([...bans].map(async (hero) => [hero, await loadAvatar(hero)] as const)),
    data.language === "en" ? loadEnglishMessages() : null,
  ]);
  const artwork = new Map(pickEntries);
  const avatars = new Map(banEntries);
  const t = createTranslator(data.language);
  const showNames = !data.isTeamHistory || Boolean(data.showTeamNames);
  const context = showNames ? [data.tournamentName?.trim(), data.seriesTitle.trim()].filter(Boolean).join(" · ") : "";
  const teamA = (showNames && data.teamAName.trim()) || t("ทีม A");
  const teamB = (showNames && data.teamBName.trim()) || t("ทีม B");

  const headerHeight = 228;
  const rowsEnd = headerHeight + games.length * ROW_H + (games.length - 1) * ROW_GAP;
  const height = rowsEnd + 92;
  const canvas = document.createElement("canvas");
  canvas.width = SHARE_CARD_WIDTH;
  canvas.height = Math.round(height * SHARE_CARD_WIDTH / W);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.scale(canvas.width / W, canvas.height / height);

  const palette = resolveShareThemePalette();
  drawEditorialBackdrop(ctx, W, height, palette, [
    [W * 0.16, height * 0.55, 520, "rgba(106, 169, 233, 0.09)"],
    [W * 0.84, height * 0.55, 520, "rgba(217, 107, 120, 0.09)"],
  ]);

  // Editorial masthead.
  drawMiniDraftEmblem(ctx, MARGIN, 46, 54);
  const headline = context || (data.language === "th" ? "สรุปผลซีรีส์" : "SERIES SUMMARY");
  const headlineX = MARGIN + 72;
  const headlineMaxW = PANEL_W - 72 - 190;
  if (context) {
    label(ctx, headline, headlineX, 63, headlineMaxW, `700 30px ${DISPLAY_FONT}`, IVORY);
    label(
      ctx,
      data.language === "th" ? "สรุปผลซีรีส์" : "SERIES SUMMARY",
      headlineX,
      91,
      headlineMaxW,
      `500 13px ${MONO_FONT}`,
      EDITORIAL_MUTED,
    );
  } else {
    label(ctx, headline, headlineX, 74, headlineMaxW, `700 34px ${DISPLAY_FONT}`, IVORY);
  }

  const hiddenGames = data.games.length - games.length;
  const badge = (games.length === 1 ? t("1 เกม") : t("{0} เกม", games.length))
    + (hiddenGames > 0 ? ` +${hiddenGames}` : "");
  label(ctx, badge.toUpperCase(), W - MARGIN, 62, 180, `700 24px ${DISPLAY_FONT}`, EDITORIAL_GOLD, "right");
  label(ctx, "ARENA OF VALOR", W - MARGIN, 88, 180, `500 13px ${MONO_FONT}`, "rgba(212, 176, 106, 0.82)", "right");

  drawGoldRule(ctx, MARGIN, 118, PANEL_W, palette);

  let aWins = 0;
  let bWins = 0;
  for (const game of data.games) {
    if (game.winner === "A") aWins++;
    if (game.winner === "B") bWins++;
  }

  const scoreY = 136;
  drawEditorialPanel(ctx, MARGIN, scoreY, PANEL_W, 74, palette);
  if (aWins !== bWins) drawLeaderAccent(ctx, scoreY, 74, aWins > bWins);
  const centerGlow = ctx.createRadialGradient(CENTER, scoreY + 37, 0, CENTER, scoreY + 37, 110);
  centerGlow.addColorStop(0, "rgba(212, 176, 106, 0.14)");
  centerGlow.addColorStop(1, "rgba(212, 176, 106, 0)");
  ctx.fillStyle = centerGlow;
  ctx.fillRect(CENTER - 110, scoreY + 1, 220, 72);
  label(ctx, teamA, LEFT + STRIP_W / 2, scoreY + 37, STRIP_W - 24, `700 30px ${DISPLAY_FONT}`, IVORY, "center");
  label(ctx, teamB, RIGHT + STRIP_W / 2, scoreY + 37, STRIP_W - 24, `700 30px ${DISPLAY_FONT}`, IVORY, "center");
  label(ctx, `${aWins} – ${bWins}`, CENTER, scoreY + 37, 140, `700 40px ${DISPLAY_FONT}`, EDITORIAL_GOLD, "center");

  const sideText = { blue: t("น้ำเงิน"), red: t("แดง") };
  const banText = t("แบน");
  let y = headerHeight;
  for (const game of games) {
    const sideA: Side = game.blueSideTeam === "B" ? "red" : "blue";
    const sideB: Side = sideA === "blue" ? "red" : "blue";
    drawEditorialPanel(ctx, MARGIN, y, PANEL_W, ROW_H, palette);
    if (game.winner) {
      const aWon = game.winner === "A";
      drawLeaderAccent(ctx, y, ROW_H, aWon, aWon ? sideA : sideB);
    }
    for (const [team, x, side] of [["A", LEFT, sideA], ["B", RIGHT, sideB]] as const) {
      const isLeft = team === "A";
      const picks = side === "blue" ? game.bluePicks : game.redPicks;
      const bans = side === "blue" ? game.blueBans : game.redBans;
      const accent = EDITORIAL_SIDE[side];
      const sideRgb = EDITORIAL_SIDE_RGB[side];
      const won = game.winner === team;
      const stripY = y + 12;
      const sideX = isLeft ? x : x + STRIP_W - SIDE_PILL_W;
      drawBadge(
        ctx,
        sideText[side].toUpperCase(),
        sideX,
        stripY,
        SIDE_PILL_W,
        28,
        accent,
        `700 13px ${MONO_FONT}`,
        `rgba(${sideRgb}, 0.14)`,
        `rgba(${sideRgb}, 0.5)`,
      );
      if (won) {
        const winX = isLeft ? x + STRIP_W - WIN_PILL_W : x;
        drawBadge(
          ctx,
          "WIN",
          winX,
          stripY,
          WIN_PILL_W,
          28,
          palette.bg,
          `700 13px ${MONO_FONT}`,
          EDITORIAL_GOLD,
          EDITORIAL_GOLD,
        );
      }

      if (data.showBans) {
        const visibleBans = bans.slice(0, 4).filter(Boolean);
        if (visibleBans.length) {
          const firstBanX = isLeft
            ? sideX + SIDE_PILL_W + 44
            : sideX - 44 - visibleBans.length * (BAN_SIZE + BAN_GAP) + BAN_GAP;
          const banLabelX = isLeft ? sideX + SIDE_PILL_W + 8 : sideX - 8;
          label(ctx, banText, banLabelX, stripY + 14, 32, `600 12px ${BODY_FONT}`, EDITORIAL_MUTED, isLeft ? "left" : "right");
          visibleBans.forEach((hero, index) => {
            drawBan(ctx, firstBanX + index * (BAN_SIZE + BAN_GAP), stripY, hero, avatars.get(hero), palette);
          });
        }
      }

      for (let i = 0; i < 5; i++) {
        const hero = picks[i];
        drawPick(
          ctx,
          x + i * (PICK_W + PICK_GAP),
          y + PICK_TOP,
          hero,
          artwork.get(hero),
          game.pickLanes?.[hero],
          side,
          won,
          palette,
        );
      }
    }
    drawGameSpine(ctx, game, y, showNames, palette);
    y += ROW_H + ROW_GAP;
  }

  drawEditorialFooter(ctx, W, rowsEnd + 18, rowsEnd + 46, MARGIN, palette);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png");
  });
}
