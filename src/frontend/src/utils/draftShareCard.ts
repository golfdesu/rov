import type { LaneKey, Hero } from "../types/draft";
import { LANE_SHORT } from "./draft";
import { displayName } from "./heroNames";
import {
  drawCover,
  fetchImageCatalog,
  FONT,
  label,
  loadCardImage,
  loadHeroCardPaths,
  loadImage,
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
const PICK_HEIGHT = 306;
const CAPTION_HEIGHT = 62;
const PORTRAIT_HEIGHT = PICK_HEIGHT - CAPTION_HEIGHT;
const BAN_ICON_SIZE = 52;
const BAN_GAP = 10;

const BG = "#0a0d14";
const SURFACE = "#121620";
const GOLD = "#d4b06a";
const GOLD_LINE = "rgba(212, 176, 106, 0.58)";
const GOLD_FAINT = "rgba(212, 176, 106, 0.28)";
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
    if (artwork?.image) {
      drawCover(ctx, artwork.image, x, y, PICK_WIDTH, PORTRAIT_HEIGHT, artwork.isCard ? 0.08 : 0.2);
    } else {
      label(
        ctx,
        displayName(hero).slice(0, 2).toUpperCase(),
        x + PICK_WIDTH / 2,
        y + PORTRAIT_HEIGHT / 2,
        PICK_WIDTH - 24,
        `700 48px ${FONT}`,
        sideColor,
        "center",
      );
    }

    const fade = ctx.createLinearGradient(0, y + PORTRAIT_HEIGHT - 56, 0, y + PORTRAIT_HEIGHT);
    fade.addColorStop(0, "rgba(10, 13, 20, 0)");
    fade.addColorStop(1, "rgba(10, 13, 20, 0.85)");
    ctx.fillStyle = fade;
    ctx.fillRect(x, y + PORTRAIT_HEIGHT - 56, PICK_WIDTH, 56);

    const captionY = y + PORTRAIT_HEIGHT;
    ctx.fillStyle = SURFACE;
    ctx.fillRect(x, captionY, PICK_WIDTH, CAPTION_HEIGHT);
    ctx.fillStyle = GOLD_FAINT;
    ctx.fillRect(x, captionY, PICK_WIDTH, 1);

    if (lane) {
      label(ctx, displayName(hero), x + PICK_WIDTH / 2, captionY + 23, PICK_WIDTH - 16, `700 20px ${FONT}`, IVORY, "center");
      label(ctx, lane.toUpperCase(), x + PICK_WIDTH / 2, captionY + 46, PICK_WIDTH - 16, `600 14px ${FONT}`, GOLD, "center");
    } else {
      label(
        ctx,
        displayName(hero),
        x + PICK_WIDTH / 2,
        captionY + CAPTION_HEIGHT / 2,
        PICK_WIDTH - 16,
        `700 20px ${FONT}`,
        IVORY,
        "center",
      );
    }
  } else {
    label(ctx, "–", x + PICK_WIDTH / 2, y + PICK_HEIGHT / 2, PICK_WIDTH - 20, `500 32px ${FONT}`, MUTED, "center");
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
    ctx.strokeStyle = "rgba(212, 176, 106, 0.82)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(x + 5, y + BAN_ICON_SIZE - 5);
    ctx.lineTo(x + BAN_ICON_SIZE - 5, y + 5);
    ctx.stroke();
  } else {
    label(ctx, "–", x + BAN_ICON_SIZE / 2, y + BAN_ICON_SIZE / 2, BAN_ICON_SIZE - 12, `500 20px ${FONT}`, MUTED, "center");
  }
  ctx.restore();

  label(
    ctx,
    `BAN 0${index + 1}`,
    x + BAN_ICON_SIZE / 2,
    y + BAN_ICON_SIZE + 12,
    BAN_ICON_SIZE + 8,
    `600 11px ${FONT}`,
    MUTED,
    "center",
  );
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
    Promise.race([
      document.fonts?.ready ?? Promise.resolve(),
      new Promise<void>((resolve) => window.setTimeout(resolve, 650)),
    ]),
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
  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.28, W / 2, H / 2, H * 0.72);
  vignette.addColorStop(0, "rgba(255, 255, 255, 0.015)");
  vignette.addColorStop(1, "rgba(0, 0, 0, 0.38)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
  drawRegistrationTicks(ctx);

  // Masthead: vector MiniDraft M emblem (Option 2) + match title + stacked gold game meta.
  const isPractice = data.mode === "practice";
  drawMiniDraftEmblem(ctx, MARGIN, 66, 64);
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
  const headlineX = MARGIN + 84;
  const headlineMaxW = CONTENT_WIDTH - 84 - 250;
  if (subline) {
    label(ctx, headline, headlineX, 85, headlineMaxW, `800 40px ${FONT}`, IVORY);
    label(ctx, subline, headlineX, 122, headlineMaxW, `500 20px ${FONT}`, MUTED);
  } else {
    label(ctx, headline, headlineX, 98, headlineMaxW, `800 42px ${FONT}`, IVORY);
  }

  const rightMetaTop = data.gameLabel.toUpperCase();
  const rightMetaBottom = data.winnerSide
    ? `${teamName[data.winnerSide]} ${isThai ? "ชนะ" : "WINS"}`
    : data.inProgress
      ? isThai
        ? "กำลังดราฟต์"
        : "IN PROGRESS"
      : "ARENA OF VALOR";
  label(ctx, rightMetaTop, W - MARGIN, 84, 240, `700 26px ${FONT}`, GOLD, "right");
  label(ctx, rightMetaBottom, W - MARGIN, 116, 240, `600 17px ${FONT}`, "rgba(212, 176, 106, 0.8)", "right");

  ctx.fillStyle = GOLD_LINE;
  ctx.fillRect(MARGIN, 162, CONTENT_WIDTH, 1.5);

  const hasWinRate = data.blueWinRate !== null && Number.isFinite(data.blueWinRate);

  const drawTeam = (side: Side, indexLabel: string, y: number, teamPicks: string[]) => {
    const accent = EDITORIAL_SIDE[side];
    const banStartX = W - MARGIN - (4 * BAN_ICON_SIZE + 3 * BAN_GAP);
    const hasCustomSideName = teamName[side].toUpperCase() !== sideLabel[side].toUpperCase();

    ctx.fillStyle = accent;
    ctx.fillRect(MARGIN, y + 14, 4, 28);

    const titleText = `${indexLabel} — ${teamName[side].toUpperCase()}`;
    const maxTitleW = banStartX - MARGIN - 40 - (data.winnerSide === side ? 82 : 0);
    label(ctx, titleText, MARGIN + 18, y + (hasCustomSideName ? 22 : 28), maxTitleW, `700 27px ${FONT}`, IVORY);
    if (hasCustomSideName) {
      label(ctx, sideLabel[side].toUpperCase(), MARGIN + 18, y + 48, maxTitleW, `500 16px ${FONT}`, MUTED);
    }

    if (data.winnerSide === side) {
      ctx.font = `700 27px ${FONT}`;
      const measuredTitleW = Math.min(maxTitleW, ctx.measureText(titleText).width);
      const badgeText = isThai ? "ชนะ" : "WIN";
      ctx.font = `700 14px ${FONT}`;
      const badgeW = Math.max(52, ctx.measureText(badgeText).width + 20);
      const badgeX = MARGIN + 18 + measuredTitleW + 14;
      const badgeY = y + (hasCustomSideName ? 10 : 16);
      ctx.fillStyle = "rgba(212, 176, 106, 0.16)";
      ctx.fillRect(badgeX, badgeY, badgeW, 24);
      ctx.strokeStyle = GOLD_LINE;
      ctx.lineWidth = 1;
      ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, badgeW - 1, 23);
      label(ctx, badgeText, badgeX + badgeW / 2, badgeY + 12, badgeW - 8, `700 14px ${FONT}`, GOLD, "center");
    }

    const visibleBans = bansBySide[side];
    for (let slot = 0; slot < 4; slot++) {
      const hero = visibleBans[slot];
      drawBan(ctx, banStartX + slot * (BAN_ICON_SIZE + BAN_GAP), y, slot, hero ? avatarImages.get(hero) ?? null : null);
    }

    const pickY = y + 82;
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

  drawTeam("blue", "01", 190, data.bluePicks);

  // Center editorial Win Probability / VS band.
  if (hasWinRate) {
    const rawBluePct = Math.max(0, Math.min(100, data.blueWinRate!));
    const blueRounded = Math.round(rawBluePct * 10) / 10;
    const redRounded = Math.round((100 - blueRounded) * 10) / 10;

    ctx.fillStyle = GOLD_LINE;
    ctx.fillRect(MARGIN, 614, CONTENT_WIDTH, 1.5);
    ctx.fillRect(MARGIN, 734, CONTENT_WIDTH, 1.5);

    label(ctx, `${blueRounded.toFixed(1)}%`, MARGIN, 674, 240, `800 58px ${FONT}`, EDITORIAL_SIDE.blue, "left");
    label(ctx, `${redRounded.toFixed(1)}%`, W - MARGIN, 674, 240, `800 58px ${FONT}`, EDITORIAL_SIDE.red, "right");

    const estimateLabel = isThai ? "ผลประเมินดราฟต์" : "WIN PROBABILITY";
    label(ctx, estimateLabel, W / 2, 646, 360, `600 17px ${FONT}`, MUTED, "center");
    label(ctx, "VS", W / 2, 668, 80, `600 15px ${FONT}`, GOLD, "center");

    const meterW = 416;
    const meterH = 10;
    const meterX = (W - meterW) / 2;
    const meterY = 688;
    const gap = 3;
    const blueW = Math.max(0, Math.min(meterW, (meterW * blueRounded) / 100));
    const leftEnd = Math.max(0, blueW - gap / 2);
    const rightStart = Math.min(meterW, blueW + gap / 2);
    ctx.fillStyle = EDITORIAL_SIDE.blue;
    if (leftEnd > 0) ctx.fillRect(meterX, meterY, leftEnd, meterH);
    ctx.fillStyle = EDITORIAL_SIDE.red;
    if (meterW - rightStart > 0) ctx.fillRect(meterX + rightStart, meterY, meterW - rightStart, meterH);
  } else {
    ctx.fillStyle = GOLD_LINE;
    ctx.fillRect(MARGIN, 620, CONTENT_WIDTH, 1.5);
    ctx.fillRect(MARGIN, 684, CONTENT_WIDTH, 1.5);
    label(ctx, "VS", W / 2, 652, 120, `700 20px ${FONT}`, GOLD, "center");
  }

  drawTeam("red", "02", hasWinRate ? 766 : 724, data.redPicks);

  // Editorial spaced footer.
  label(ctx, "·   M I N I D R A F T . A P P   ·", W / 2, 1282, CONTENT_WIDTH, `600 18px ${FONT}`, GOLD, "center");

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}
