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

const BG = "#0a0d14";
const SURFACE = "#121620";
const GOLD = "#d4b06a";
const GOLD_LINE = "rgba(212, 176, 106, 0.58)";
const GOLD_FAINT = "rgba(212, 176, 106, 0.30)";
const GOLD_TICK = "rgba(212, 176, 106, 0.48)";
const IVORY = "#f6f4ee";
const MUTED = "#9ba3b4";
const EDITORIAL_SIDE: Record<Side, string> = {
  blue: "#6aa9e9",
  red: "#d96b78",
};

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

function drawRegistrationTicks(ctx: CanvasRenderingContext2D) {
  const arm = 18;
  const pts: ReadonlyArray<[number, number]> = [
    [30, 34],
    [W - 30, 34],
    [30, H - 34],
    [W - 30, H - 34],
  ];
  ctx.save();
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
  sideColor: string,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, PICK_WIDTH, PICK_HEIGHT);
  ctx.clip();

  ctx.fillStyle = SURFACE;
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
    const gradient = ctx.createLinearGradient(0, bottom - 104, 0, bottom);
    gradient.addColorStop(0, "rgba(10, 13, 20, 0)");
    gradient.addColorStop(0.58, "rgba(10, 13, 20, 0.86)");
    gradient.addColorStop(1, "rgba(10, 13, 20, 0.96)");
    ctx.fillStyle = gradient;
    ctx.fillRect(x, bottom - 104, PICK_WIDTH, 104);

    if (lane) {
      label(ctx, displayName(hero), x + PICK_WIDTH / 2, bottom - 42, PICK_WIDTH - 14, `700 21px ${BODY_FONT}`, IVORY, "center");
      label(ctx, lane.toUpperCase(), x + PICK_WIDTH / 2, bottom - 18, PICK_WIDTH - 14, `700 13px ${MONO_FONT}`, GOLD, "center");
    } else {
      label(ctx, displayName(hero), x + PICK_WIDTH / 2, bottom - 24, PICK_WIDTH - 14, `700 21px ${BODY_FONT}`, IVORY, "center");
    }
  } else {
    label(ctx, "–", x + PICK_WIDTH / 2, y + PICK_HEIGHT / 2, PICK_WIDTH - 20, `500 32px ${MONO_FONT}`, MUTED, "center");
  }
  ctx.restore();

  ctx.strokeStyle = hero ? GOLD_FAINT : "#232a36";
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, PICK_WIDTH - 1, PICK_HEIGHT - 1);
}

function drawBan(ctx: CanvasRenderingContext2D, x: number, y: number, index: number, image: HTMLImageElement | null) {
  ctx.save();
  ctx.fillStyle = "#141923";
  ctx.fillRect(x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
  if (image) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
    ctx.clip();
    ctx.filter = "grayscale(100%) contrast(1.06)";
    drawCover(ctx, image, x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
    ctx.filter = "none";
    ctx.fillStyle = "rgba(10, 13, 20, 0.22)";
    ctx.fillRect(x, y, BAN_ICON_SIZE, BAN_ICON_SIZE);
    ctx.restore();
  }
  ctx.strokeStyle = GOLD_LINE;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(x + 0.5, y + 0.5, BAN_ICON_SIZE - 1, BAN_ICON_SIZE - 1);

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
      document.fonts.load('700 13px "JetBrains Mono"'),
      document.fonts.load('700 21px "IBM Plex Sans Thai"'),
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

  // Matte midnight charcoal canvas + soft edge vignette + gold registration ticks.
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);
  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.26, W / 2, H / 2, H * 0.72);
  vignette.addColorStop(0, "rgba(255, 255, 255, 0.015)");
  vignette.addColorStop(1, "rgba(0, 0, 0, 0.42)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
  drawRegistrationTicks(ctx);

  // Masthead: vector MiniDraft M emblem (72x72) + Chakra Petch headline + gold game metadata.
  const isPractice = data.mode === "practice";
  drawMiniDraftEmblem(ctx, MARGIN, 62, 72);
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
    label(ctx, headline, headlineX, 84, headlineMaxW, `700 46px ${DISPLAY_FONT}`, IVORY);
    label(ctx, subline, headlineX, 124, headlineMaxW, `500 20px ${BODY_FONT}`, MUTED);
  } else {
    label(ctx, headline, headlineX, 98, headlineMaxW, `700 48px ${DISPLAY_FONT}`, IVORY);
  }

  const rightMetaTop = data.gameLabel.toUpperCase();
  const rightMetaBottom = data.winnerSide
    ? `${teamName[data.winnerSide]} ${isThai ? "ชนะ" : "WINS"}`
    : data.inProgress
      ? isThai
        ? "กำลังดราฟต์"
        : "IN PROGRESS"
      : "ARENA OF VALOR";
  label(ctx, rightMetaTop, W - MARGIN, 84, 240, `700 28px ${DISPLAY_FONT}`, GOLD, "right");
  label(ctx, rightMetaBottom, W - MARGIN, 118, 240, `500 15px ${MONO_FONT}`, "rgba(212, 176, 106, 0.82)", "right");

  ctx.fillStyle = GOLD_LINE;
  ctx.fillRect(MARGIN, 166, CONTENT_WIDTH, 1.5);

  const hasWinRate = data.blueWinRate !== null && Number.isFinite(data.blueWinRate);

  const drawTeam = (side: Side, indexLabel: string, y: number, teamPicks: string[]) => {
    const accent = EDITORIAL_SIDE[side];
    const banStartX = W - MARGIN - (4 * BAN_ICON_SIZE + 3 * BAN_GAP);
    const hasCustomSideName = teamName[side].toUpperCase() !== sideLabel[side].toUpperCase();

    ctx.fillStyle = accent;
    ctx.fillRect(MARGIN, y + 14, 4, 30);

    const titleText = `${indexLabel} — ${teamName[side].toUpperCase()}`;
    const maxTitleW = banStartX - MARGIN - 40 - (data.winnerSide === side ? 82 : 0);
    label(ctx, titleText, MARGIN + 18, y + (hasCustomSideName ? 24 : 29), maxTitleW, `700 28px ${DISPLAY_FONT}`, IVORY);
    if (hasCustomSideName) {
      label(ctx, sideLabel[side].toUpperCase(), MARGIN + 18, y + 52, maxTitleW, `500 14px ${MONO_FONT}`, MUTED);
    }

    if (data.winnerSide === side) {
      ctx.font = `700 28px ${DISPLAY_FONT}`;
      const measuredTitleW = Math.min(maxTitleW, ctx.measureText(titleText).width);
      const badgeText = isThai ? "ชนะ" : "WIN";
      ctx.font = `700 13px ${MONO_FONT}`;
      const badgeW = Math.max(52, ctx.measureText(badgeText).width + 20);
      const badgeX = MARGIN + 18 + measuredTitleW + 14;
      const badgeY = y + (hasCustomSideName ? 12 : 17);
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
      drawBan(ctx, banStartX + slot * (BAN_ICON_SIZE + BAN_GAP), y, slot, hero ? avatarImages.get(hero) ?? null : null);
    }

    const pickY = y + 86;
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
        accent,
      );
    }
  };

  drawTeam("blue", "01", 188, data.bluePicks);

  // Center editorial Win Probability / VS band.
  if (hasWinRate) {
    const rawBluePct = Math.max(0, Math.min(100, data.blueWinRate!));
    const blueRounded = Math.round(rawBluePct * 10) / 10;
    const redRounded = Math.round((100 - blueRounded) * 10) / 10;

    ctx.fillStyle = GOLD_LINE;
    ctx.fillRect(MARGIN, 612, CONTENT_WIDTH, 1.5);
    ctx.fillRect(MARGIN, 736, CONTENT_WIDTH, 1.5);

    label(ctx, `${blueRounded.toFixed(1)}%`, MARGIN, 674, 280, `700 72px ${DISPLAY_FONT}`, EDITORIAL_SIDE.blue, "left");
    label(ctx, `${redRounded.toFixed(1)}%`, W - MARGIN, 674, 280, `700 72px ${DISPLAY_FONT}`, EDITORIAL_SIDE.red, "right");

    const estimateLabel = isThai ? "ผลประเมินดราฟต์" : "WIN PROBABILITY";
    label(ctx, estimateLabel, W / 2, 644, 320, `500 15px ${MONO_FONT}`, MUTED, "center");
    label(ctx, "VS", W / 2, 666, 80, `600 14px ${MONO_FONT}`, GOLD, "center");

    const meterW = 336;
    const meterH = 10;
    const meterX = (W - meterW) / 2;
    const meterY = 690;
    const gap = 4;
    const blueW = Math.max(0, Math.min(meterW, (meterW * blueRounded) / 100));
    const leftEnd = Math.max(0, blueW - gap / 2);
    const rightStart = Math.min(meterW, blueW + gap / 2);
    if (leftEnd > 0) {
      ctx.fillStyle = EDITORIAL_SIDE.blue;
      drawRoundedRect(ctx, meterX, meterY, leftEnd, meterH, 3);
      ctx.fill();
    }
    if (meterW - rightStart > 0) {
      ctx.fillStyle = EDITORIAL_SIDE.red;
      drawRoundedRect(ctx, meterX + rightStart, meterY, meterW - rightStart, meterH, 3);
      ctx.fill();
    }
  } else {
    ctx.fillStyle = GOLD_LINE;
    ctx.fillRect(MARGIN, 618, CONTENT_WIDTH, 1.5);
    ctx.fillRect(MARGIN, 682, CONTENT_WIDTH, 1.5);
    label(ctx, "VS", W / 2, 650, 120, `700 18px ${MONO_FONT}`, GOLD, "center");
  }

  drawTeam("red", "02", hasWinRate ? 764 : 722, data.redPicks);

  // Editorial spaced footer.
  label(ctx, "·   M I N I D R A F T . A P P   ·", W / 2, 1286, CONTENT_WIDTH, `500 16px ${MONO_FONT}`, GOLD, "center");

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}
