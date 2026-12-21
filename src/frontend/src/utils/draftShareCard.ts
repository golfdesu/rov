import type { LaneKey, Hero } from "../types/draft";
import { LANE_SHORT } from "./draft";
import { displayName } from "./heroNames";
import {
  drawCover,
  fetchImageCatalog,
  label,
  loadCardImage,
  loadHeroCardPaths,
  loadImage,
  PICK_CARD_HEIGHT_RATIO,
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
} from "./shareCardBase";
import { DEFAULT_THEME, isAppTheme, THEME_OPTIONS, type AppTheme } from "./theme";
export {
  canCopyImageToClipboard,
  canNativeShareImage,
  copyCardToClipboard,
  downloadCardPng,
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
  shareCardNative,
} from "./shareCardBase";

type Side = "blue" | "red";

export interface DraftShareCardData {
  mode: "draft" | "practice";
  blueTeamName: string;
  redTeamName: string;
  blueBans: string[];
  redBans: string[];
  bluePicks: string[];
  redPicks: string[];
  pickLanes?: Record<string, LaneKey>;
  blueWinRate: number | null;
  winnerSide?: Side;
  inProgress?: boolean;
  isTeamHistory?: boolean;
  gameLabel: string;
  contextLabel?: string;
  heroMap: Map<string, Hero>;
  language: "th" | "en";
}

// Swiss-editorial 4:5 poster coordinate space.
const W = 1080;
const H = 1350;
const MARGIN = 52;
const CONTENT_WIDTH = W - 2 * MARGIN;
const PICK_GAP = 14;
const PICK_WIDTH = (CONTENT_WIDTH - PICK_GAP * 4) / 5;
const PICK_HEIGHT = Math.round(PICK_WIDTH * PICK_CARD_HEIGHT_RATIO);
const BAN_ICON_SIZE = 58;
const BAN_GAP = 10;

const DISPLAY_FONT = '"Chakra Petch", "IBM Plex Sans Thai", sans-serif';
const MONO_FONT = '"JetBrains Mono", "IBM Plex Sans Thai", monospace';
const BODY_FONT = '"IBM Plex Sans Thai", "Inter", sans-serif';

const GOLD = "#d4b06a";
const GOLD_LIGHT = "rgba(235, 204, 138, 0.85)";
const GOLD_LINE = "rgba(212, 176, 106, 0.58)";
const GOLD_TICK = "rgba(212, 176, 106, 0.48)";
const IVORY = "#f6f4ee";
const MUTED = "#9ba3b4";
const EDITORIAL_SIDE: Record<Side, string> = {
  blue: "#6aa9e9",
  red: "#d96b78",
};
const EDITORIAL_SIDE_RGB: Record<Side, string> = {
  blue: "106, 169, 233",
  red: "217, 107, 120",
};

interface ShareThemePalette {
  bg: string;
  bgRgb: string;
  surface: string;
  surfaceHi: string;
  topGlow: string;
  ambientGlow: string;
}

const THEME_GLOWS: Record<AppTheme, { topGlow: string; ambientGlow: string }> = {
  violet: {
    topGlow: "rgba(150, 104, 240, 0.28)",
    ambientGlow: "rgba(124, 82, 212, 0.14)",
  },
  onyx: {
    topGlow: "rgba(218, 178, 108, 0.24)",
    ambientGlow: "rgba(184, 144, 84, 0.11)",
  },
  navy: {
    topGlow: "rgba(72, 148, 245, 0.28)",
    ambientGlow: "rgba(48, 114, 212, 0.14)",
  },
  crimson: {
    topGlow: "rgba(228, 72, 102, 0.28)",
    ambientGlow: "rgba(186, 46, 76, 0.15)",
  },
};

function hexToRgb(hex: string): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

function resolveShareThemePalette(): ShareThemePalette {
  const raw = typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") : null;
  const theme: AppTheme = isAppTheme(raw) ? raw : DEFAULT_THEME;
  const option = THEME_OPTIONS.find((item) => item.id === theme) ?? THEME_OPTIONS[0];
  return {
    bg: option.swatchBg,
    bgRgb: hexToRgb(option.swatchBg),
    surface: option.swatchPanel,
    surfaceHi: option.swatchPanel2,
    ...THEME_GLOWS[theme],
  };
}

const LOGO_BARS: ReadonlyArray<{ points: ReadonlyArray<[number, number]>; fill: string }> = [
  {
    points: [
      [140, 160],
      [180, 160],
      [204, 184],
      [204, 520],
      [140, 520],
    ],
    fill: IVORY,
  },
  {
    points: [
      [224, 250],
      [264, 250],
      [288, 274],
      [288, 520],
      [224, 520],
    ],
    fill: IVORY,
  },
  {
    points: [
      [308, 364],
      [332, 340],
      [348, 340],
      [372, 364],
      [372, 520],
      [308, 520],
    ],
    fill: GOLD,
  },
  {
    points: [
      [392, 274],
      [416, 250],
      [456, 250],
      [456, 520],
      [392, 520],
    ],
    fill: IVORY,
  },
  {
    points: [
      [476, 184],
      [500, 160],
      [540, 160],
      [540, 520],
      [476, 520],
    ],
    fill: IVORY,
  },
];

function drawMiniDraftEmblem(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const scale = size / 440;
  ctx.save();
  ctx.translate(x - 120 * scale, y - 120 * scale);
  ctx.scale(scale, scale);
  for (const bar of LOGO_BARS) {
    ctx.beginPath();
    bar.points.forEach(([px, py], idx) => {
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = bar.fill;
    ctx.fill();
  }
  ctx.restore();
}

function drawInnerFrameAndTicks(ctx: CanvasRenderingContext2D) {
  const inset = 24;
  const arm = 16;
  const pts: ReadonlyArray<[number, number]> = [
    [inset, inset],
    [W - inset, inset],
    [inset, H - inset],
    [W - inset, H - inset],
  ];
  ctx.save();
  ctx.strokeStyle = "rgba(212, 176, 106, 0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(inset + 0.5, inset + 0.5, W - inset * 2 - 1, H - inset * 2 - 1);

  ctx.strokeStyle = GOLD_TICK;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (const [cx, cy] of pts) {
    ctx.moveTo(cx - arm / 2, cy);
    ctx.lineTo(cx + arm / 2, cy);
    ctx.moveTo(cx, cy - arm / 2);
    ctx.lineTo(cx, cy + arm / 2);
  }
  ctx.stroke();
  ctx.restore();
}

function drawGoldRule(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  palette: ShareThemePalette,
  centerDiamond = false,
) {
  ctx.save();
  const grad = ctx.createLinearGradient(x, y, x + width, y);
  grad.addColorStop(0, "rgba(212, 176, 106, 0.22)");
  grad.addColorStop(0.5, GOLD_LIGHT);
  grad.addColorStop(1, "rgba(212, 176, 106, 0.22)");
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, width, 1.5);

  if (centerDiamond) {
    const cx = x + width / 2;
    const cy = y + 0.75;
    const r = 5;
    ctx.fillStyle = palette.bg;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r - 2);
    ctx.lineTo(cx + r + 4, cy);
    ctx.lineTo(cx, cy + r + 2);
    ctx.lineTo(cx - r - 4, cy);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = GOLD;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawVsDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, palette: ShareThemePalette, size = 26) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = palette.surface;
  ctx.fillRect(-size / 2, -size / 2, size, size);
  ctx.shadowColor = "transparent";
  ctx.strokeStyle = GOLD_LINE;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-size / 2 + 0.5, -size / 2 + 0.5, size - 1, size - 1);
  ctx.restore();
  label(ctx, "VS", cx, cy + 0.5, size + 10, `700 12px ${MONO_FONT}`, GOLD, "center");
}

function drawMetallicGoldBorder(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lineWidth = 1.2) {
  ctx.save();
  const borderGrad = ctx.createLinearGradient(x, y, x, y + h);
  borderGrad.addColorStop(0, "rgba(212, 176, 106, 0.55)");
  borderGrad.addColorStop(1, "rgba(212, 176, 106, 0.16)");
  ctx.strokeStyle = borderGrad;
  ctx.lineWidth = lineWidth;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.restore();
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawPick(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  hero: string | undefined,
  lane: string,
  artwork: { image: HTMLImageElement | null; isCard: boolean } | undefined,
  side: Side,
  palette: ShareThemePalette,
) {
  const sideColor = EDITORIAL_SIDE[side];
  const sideRgb = EDITORIAL_SIDE_RGB[side];

  // Soft studio elevation shadow beneath the card.
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = palette.surface;
  ctx.fillRect(x, y, PICK_WIDTH, PICK_HEIGHT);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, PICK_WIDTH, PICK_HEIGHT);
  ctx.clip();

  ctx.fillStyle = palette.surface;
  ctx.fillRect(x, y, PICK_WIDTH, PICK_HEIGHT);

  if (hero) {
    // Full-bleed true 3:5 portrait so hero cards are never cropped by a solid caption bar.
    if (artwork?.image) {
      drawCover(ctx, artwork.image, x, y, PICK_WIDTH, PICK_HEIGHT, artwork.isCard ? 0 : 0.2);
    } else {
      label(
        ctx,
        displayName(hero).slice(0, 2).toUpperCase(),
        x + PICK_WIDTH / 2,
        y + PICK_HEIGHT / 2,
        PICK_WIDTH - 24,
        `700 48px ${DISPLAY_FONT}`,
        sideColor,
        "center",
      );
    }

    const bottom = y + PICK_HEIGHT;
    const gradient = ctx.createLinearGradient(0, bottom - 112, 0, bottom);
    gradient.addColorStop(0, `rgba(${palette.bgRgb}, 0)`);
    gradient.addColorStop(0.55, `rgba(${palette.bgRgb}, 0.84)`);
    gradient.addColorStop(1, `rgba(${palette.bgRgb}, 0.96)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(x, bottom - 112, PICK_WIDTH, 112);

    // Crisp 2px top-edge side highlight for filled cards.
    ctx.fillStyle = `rgba(${sideRgb}, 0.75)`;
    ctx.fillRect(x, y, PICK_WIDTH, 2);

    if (lane) {
      const laneText = lane.toUpperCase();
      label(ctx, displayName(hero), x + PICK_WIDTH / 2, bottom - 48, PICK_WIDTH - 14, `700 20px ${BODY_FONT}`, IVORY, "center");
      ctx.font = `700 12px ${MONO_FONT}`;
      const pillW = Math.min(PICK_WIDTH - 20, Math.max(46, ctx.measureText(laneText).width + 18));
      const pillH = 20;
      const pillX = x + (PICK_WIDTH - pillW) / 2;
      const pillY = bottom - 20 - pillH / 2;
      ctx.fillStyle = "rgba(212, 176, 106, 0.14)";
      drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.strokeStyle = "rgba(212, 176, 106, 0.42)";
      ctx.lineWidth = 1;
      drawRoundedRect(ctx, pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1, 3.5);
      ctx.stroke();
      label(ctx, laneText, x + PICK_WIDTH / 2, bottom - 20, pillW - 8, `700 12px ${MONO_FONT}`, GOLD, "center");
    } else {
      label(ctx, displayName(hero), x + PICK_WIDTH / 2, bottom - 24, PICK_WIDTH - 14, `700 20px ${BODY_FONT}`, IVORY, "center");
    }
  } else {
    label(ctx, "–", x + PICK_WIDTH / 2, y + PICK_HEIGHT / 2, PICK_WIDTH - 20, `500 32px ${MONO_FONT}`, MUTED, "center");
  }
  ctx.restore();

  if (hero) {
    drawMetallicGoldBorder(ctx, x, y, PICK_WIDTH, PICK_HEIGHT, 1.2);
  } else {
    ctx.strokeStyle = "#232a36";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, PICK_WIDTH - 1, PICK_HEIGHT - 1);
  }
}

function drawBan(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  index: number,
  image: HTMLImageElement | null,
  palette: ShareThemePalette,
) {
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = palette.surface;
  ctx.fillRect(x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
  ctx.restore();

  ctx.save();
  if (image) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
    ctx.clip();
    ctx.filter = "grayscale(100%) contrast(1.06)";
    drawCover(ctx, image, x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
    ctx.filter = "none";
    ctx.fillStyle = `rgba(${palette.bgRgb}, 0.22)`;
    ctx.fillRect(x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
    ctx.restore();
  }
  drawMetallicGoldBorder(ctx, x, y, BAN_ICON_SIZE, BAN_ICON_SIZE, 1.2);

  if (image) {
    ctx.strokeStyle = "rgba(212, 176, 106, 0.85)";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(x + 5, y + BAN_ICON_SIZE - 5);
    ctx.lineTo(x + BAN_ICON_SIZE - 5, y + 5);
    ctx.stroke();
  } else {
    label(ctx, "–", x + BAN_ICON_SIZE / 2, y + BAN_ICON_SIZE / 2, BAN_ICON_SIZE - 12, `500 20px ${MONO_FONT}`, MUTED, "center");
  }
  ctx.restore();

  label(
    ctx,
    `BAN 0${index + 1}`,
    x + BAN_ICON_SIZE / 2,
    y + BAN_ICON_SIZE + 12,
    BAN_ICON_SIZE + 10,
    `500 11px ${MONO_FONT}`,
    MUTED,
    "center",
  );
}

async function ensureEditorialFonts(): Promise<void> {
  if (!document.fonts) return;
  await Promise.race([
    Promise.allSettled([
      document.fonts.load('700 48px "Chakra Petch"'),
      document.fonts.load('700 72px "Chakra Petch"'),
      document.fonts.load('500 15px "JetBrains Mono"'),
      document.fonts.load('700 12px "JetBrains Mono"'),
      document.fonts.load('700 20px "IBM Plex Sans Thai"'),
      document.fonts.ready,
    ]),
    new Promise<void>((resolve) => window.setTimeout(resolve, 650)),
  ]);
}

export async function renderDraftShareCard(data: DraftShareCardData): Promise<Blob> {
  const picks = [...data.bluePicks.slice(0, 5), ...data.redPicks.slice(0, 5)].filter(Boolean);
  const bansBySide = {
    blue: data.blueBans.slice(0, 4).filter(Boolean),
    red: data.redBans.slice(0, 4).filter(Boolean),
  };
  const bans = [...bansBySide.blue, ...bansBySide.red];
  const avatarPaths = [...picks, ...bans].some((hero) => !data.heroMap.get(hero)?.image_url)
    ? fetchImageCatalog("/hero_images.json").catch((): Record<string, string> => ({}))
    : null;
  const getAvatar = async (hero: string) => loadImage(data.heroMap.get(hero)?.image_url || (await avatarPaths)?.[hero]);
  const [, cardEntries, avatarEntries] = await Promise.all([
    ensureEditorialFonts(),
    picks.length
      ? loadHeroCardPaths().then((paths) =>
          Promise.all(
            [...new Set(picks)].map(async (hero) => {
              const card = await loadCardImage(paths[hero]);
              return [hero, { image: card ?? (await getAvatar(hero)), isCard: Boolean(card) }] as const;
            }),
          ),
        )
      : [],
    Promise.all([...new Set(bans)].map(async (hero) => [hero, await getAvatar(hero)] as const)),
  ]);
  const pickArtwork = new Map(cardEntries);
  const avatarImages = new Map(avatarEntries);

  const canvas = document.createElement("canvas");
  canvas.width = SHARE_CARD_WIDTH;
  canvas.height = SHARE_CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.scale(canvas.width / W, canvas.height / H);

  const isThai = data.language === "th";
  const sideLabel: Record<Side, string> = {
    blue: isThai ? "ฝั่งน้ำเงิน" : "BLUE SIDE",
    red: isThai ? "ฝั่งแดง" : "RED SIDE",
  };
  const rawBlue = data.blueTeamName.trim();
  const rawRed = data.redTeamName.trim();
  const teamName: Record<Side, string> = {
    blue: rawBlue || sideLabel.blue,
    red: rawRed || sideLabel.red,
  };
  const hasCustomTeams = Boolean(
    (rawBlue && rawBlue.toUpperCase() !== sideLabel.blue.toUpperCase()) ||
      (rawRed && rawRed.toUpperCase() !== sideLabel.red.toUpperCase()),
  );

  const palette = resolveShareThemePalette();

  // Theme-synced 3-step studio gradient + radial glows + light vignette + inset frame.
  const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
  bgGrad.addColorStop(0, palette.surfaceHi);
  bgGrad.addColorStop(0.42, palette.surface);
  bgGrad.addColorStop(1, palette.bg);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  const glows: ReadonlyArray<[number, number, number, string]> = [
    [W / 2, 110, 680, palette.topGlow],
    [W / 2, H * 0.52, 740, palette.ambientGlow],
    [W * 0.28, 430, 480, "rgba(106, 169, 233, 0.09)"],
    [W * 0.72, 980, 480, "rgba(217, 107, 120, 0.09)"],
  ];
  for (const [gx, gy, gr, color] of glows) {
    const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    glow.addColorStop(0, color);
    glow.addColorStop(1, `rgba(${palette.bgRgb}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
  }

  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.26, W / 2, H / 2, H * 0.72);
  vignette.addColorStop(0, "rgba(255, 255, 255, 0.015)");
  vignette.addColorStop(1, "rgba(0, 0, 0, 0.28)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
  drawInnerFrameAndTicks(ctx);

  // Masthead: vector MiniDraft M emblem (72x72) + Chakra Petch headline + gold game metadata.
  const isPractice = data.mode === "practice";
  drawMiniDraftEmblem(ctx, MARGIN, 64, 72);
  const headline = isPractice
    ? isThai
      ? "ซ้อมดราฟต์บอท"
      : "DRAFT VS AI"
    : hasCustomTeams
      ? `${teamName.blue} vs ${teamName.red}`
      : isThai
        ? "ดราฟต์แข่งขัน"
        : "PRO DRAFT";
  const subline =
    data.contextLabel?.trim() || (data.inProgress ? (isThai ? "กำลังดราฟต์" : "DRAFT IN PROGRESS") : "");
  const headlineX = MARGIN + 92;
  const headlineMaxW = CONTENT_WIDTH - 92 - 250;
  if (subline) {
    label(ctx, headline, headlineX, 86, headlineMaxW, `700 46px ${DISPLAY_FONT}`, IVORY);
    label(ctx, subline, headlineX, 126, headlineMaxW, `500 20px ${BODY_FONT}`, MUTED);
  } else {
    label(ctx, headline, headlineX, 100, headlineMaxW, `700 48px ${DISPLAY_FONT}`, IVORY);
  }

  const rightMetaTop = data.gameLabel.toUpperCase();
  const rightMetaBottom = data.winnerSide
    ? `${teamName[data.winnerSide]} ${isThai ? "ชนะ" : "WINS"}`
    : data.inProgress
      ? isThai
        ? "กำลังดราฟต์"
        : "IN PROGRESS"
      : "ARENA OF VALOR";
  label(ctx, rightMetaTop, W - MARGIN, 86, 240, `700 28px ${DISPLAY_FONT}`, GOLD, "right");
  label(ctx, rightMetaBottom, W - MARGIN, 120, 240, `500 15px ${MONO_FONT}`, "rgba(212, 176, 106, 0.82)", "right");

  drawGoldRule(ctx, MARGIN, 168, CONTENT_WIDTH, palette);

  const hasWinRate = data.blueWinRate !== null && Number.isFinite(data.blueWinRate);

  const drawTeam = (side: Side, indexLabel: string, y: number, teamPicks: string[]) => {
    const accent = EDITORIAL_SIDE[side];
    const sideRgb = EDITORIAL_SIDE_RGB[side];
    const banStartX = W - MARGIN - (4 * BAN_ICON_SIZE + 3 * BAN_GAP);
    const hasCustomSideName = teamName[side].toUpperCase() !== sideLabel[side].toUpperCase();

    // Soft horizontal fade backdrop anchoring the team header and side bar.
    const headerBackdropW = Math.max(0, banStartX - MARGIN - 20);
    const headerGrad = ctx.createLinearGradient(MARGIN, 0, MARGIN + headerBackdropW, 0);
    headerGrad.addColorStop(0, `rgba(${sideRgb}, 0.11)`);
    headerGrad.addColorStop(1, `rgba(${sideRgb}, 0)`);
    ctx.fillStyle = headerGrad;
    ctx.fillRect(MARGIN, y + 8, headerBackdropW, 52);

    ctx.fillStyle = accent;
    ctx.fillRect(MARGIN, y + 14, 4, 38);

    const titleText = `${indexLabel} — ${teamName[side].toUpperCase()}`;
    const maxTitleW = banStartX - MARGIN - 40 - (data.winnerSide === side ? 82 : 0);
    label(ctx, titleText, MARGIN + 18, y + (hasCustomSideName ? 25 : 34), maxTitleW, `700 28px ${DISPLAY_FONT}`, IVORY);
    if (hasCustomSideName) {
      label(ctx, sideLabel[side].toUpperCase(), MARGIN + 18, y + 51, maxTitleW, `500 14px ${MONO_FONT}`, MUTED);
    }

    if (data.winnerSide === side) {
      ctx.font = `700 28px ${DISPLAY_FONT}`;
      const measuredTitleW = Math.min(maxTitleW, ctx.measureText(titleText).width);
      const badgeText = isThai ? "ชนะ" : "WIN";
      ctx.font = `700 13px ${MONO_FONT}`;
      const badgeW = Math.max(52, ctx.measureText(badgeText).width + 20);
      const badgeX = MARGIN + 18 + measuredTitleW + 14;
      const badgeY = y + (hasCustomSideName ? 13 : 22);
      ctx.fillStyle = "rgba(212, 176, 106, 0.16)";
      ctx.fillRect(badgeX, badgeY, badgeW, 24);
      ctx.strokeStyle = GOLD_LINE;
      ctx.lineWidth = 1;
      ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, badgeW - 1, 23);
      label(ctx, badgeText, badgeX + badgeW / 2, badgeY + 12, badgeW - 8, `700 13px ${MONO_FONT}`, GOLD, "center");
    }

    const visibleBans = bansBySide[side];
    for (let slot = 0; slot < 4; slot++) {
      const hero = visibleBans[slot];
      drawBan(
        ctx,
        banStartX + slot * (BAN_ICON_SIZE + BAN_GAP),
        y,
        slot,
        hero ? avatarImages.get(hero) ?? null : null,
        palette,
      );
    }

    const pickY = y + 88;
    for (let slot = 0; slot < 5; slot++) {
      const hero = teamPicks[slot];
      const lane = hero ? data.pickLanes?.[hero] : undefined;
      drawPick(
        ctx,
        MARGIN + slot * (PICK_WIDTH + PICK_GAP),
        pickY,
        hero,
        lane ? LANE_SHORT[lane]?.[data.language] ?? "" : "",
        hero ? pickArtwork.get(hero) : undefined,
        side,
        palette,
      );
    }
  };

  drawTeam("blue", "01", 194, data.bluePicks);

  // Center editorial Win Probability / VS band.
  if (hasWinRate) {
    const rawBluePct = Math.max(0, Math.min(100, data.blueWinRate!));
    const blueRounded = Math.round(rawBluePct * 10) / 10;
    const redRounded = Math.round((100 - blueRounded) * 10) / 10;

    const bandTop = 620;
    const bandBottom = 750;
    const bandGrad = ctx.createLinearGradient(MARGIN, 0, W - MARGIN, 0);
    bandGrad.addColorStop(0, "rgba(106, 169, 233, 0.09)");
    bandGrad.addColorStop(0.5, "rgba(212, 176, 106, 0.05)");
    bandGrad.addColorStop(1, "rgba(217, 107, 120, 0.09)");
    ctx.fillStyle = bandGrad;
    ctx.fillRect(MARGIN, bandTop, CONTENT_WIDTH, bandBottom - bandTop);

    drawGoldRule(ctx, MARGIN, bandTop, CONTENT_WIDTH, palette);
    drawGoldRule(ctx, MARGIN, bandBottom, CONTENT_WIDTH, palette);

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 14;
    label(ctx, `${blueRounded.toFixed(1)}%`, MARGIN + 4, 685, 280, `700 72px ${DISPLAY_FONT}`, EDITORIAL_SIDE.blue, "left");
    label(ctx, `${redRounded.toFixed(1)}%`, W - MARGIN - 4, 685, 280, `700 72px ${DISPLAY_FONT}`, EDITORIAL_SIDE.red, "right");
    ctx.restore();

    const estimateLabel = isThai ? "ผลประเมินดราฟต์" : "WIN PROBABILITY";
    label(ctx, estimateLabel, W / 2, 646, 320, `500 15px ${MONO_FONT}`, MUTED, "center");
    drawVsDiamond(ctx, W / 2, 678, palette, 24);

    const meterW = 360;
    const meterH = 12;
    const meterX = (W - meterW) / 2;
    const meterY = 706;
    const gap = 4;

    // Recessed meter track.
    ctx.fillStyle = palette.bg;
    drawRoundedRect(ctx, meterX, meterY, meterW, meterH, 4);
    ctx.fill();
    ctx.strokeStyle = "rgba(212, 176, 106, 0.25)";
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, meterX + 0.5, meterY + 0.5, meterW - 1, meterH - 1, 3.5);
    ctx.stroke();

    const blueW = Math.max(0, Math.min(meterW, (meterW * blueRounded) / 100));
    const leftEnd = Math.max(0, blueW - gap / 2);
    const rightStart = Math.min(meterW, blueW + gap / 2);
    if (leftEnd > 0) {
      const blueBarGrad = ctx.createLinearGradient(meterX, 0, meterX + leftEnd, 0);
      blueBarGrad.addColorStop(0, "#4f95e8");
      blueBarGrad.addColorStop(1, "#8bc4ff");
      ctx.fillStyle = blueBarGrad;
      drawRoundedRect(ctx, meterX + 1, meterY + 1, Math.max(0, leftEnd - 1), meterH - 2, 3);
      ctx.fill();
    }
    if (meterW - rightStart > 0) {
      const redBarX = meterX + rightStart;
      const redBarW = Math.max(0, meterW - rightStart - 1);
      if (redBarW > 0) {
        const redBarGrad = ctx.createLinearGradient(redBarX, 0, redBarX + redBarW, 0);
        redBarGrad.addColorStop(0, "#f294a0");
        redBarGrad.addColorStop(1, "#d95567");
        ctx.fillStyle = redBarGrad;
        drawRoundedRect(ctx, redBarX, meterY + 1, redBarW, meterH - 2, 3);
        ctx.fill();
      }
    }
  } else {
    drawGoldRule(ctx, MARGIN, 624, CONTENT_WIDTH, palette);
    drawGoldRule(ctx, MARGIN, 696, CONTENT_WIDTH, palette);
    drawVsDiamond(ctx, W / 2, 660, palette, 26);
  }

  drawTeam("red", "02", hasWinRate ? 780 : 736, data.redPicks);

  // Framed editorial footer.
  drawGoldRule(ctx, MARGIN, 1228, CONTENT_WIDTH, palette, true);
  label(ctx, "·   M I N I D R A F T . A P P   ·", W / 2, 1278, CONTENT_WIDTH, `500 16px ${MONO_FONT}`, GOLD, "center");

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}
