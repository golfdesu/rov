import type { LaneKey, Hero } from "../types/draft";
import { LANE_SHORT } from "./draft";
import { displayName } from "./heroNames";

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

export const SHARE_CARD_WIDTH = 1200;
export const SHARE_CARD_HEIGHT = 1500;

// Keep the draft composition in its original 4:5 coordinate space.
const W = 1080;
const H = 1350;
const MARGIN = 44;
const CONTENT_WIDTH = W - 2 * MARGIN;
const PICK_GAP = 12;
const PICK_WIDTH = (CONTENT_WIDTH - PICK_GAP * 4) / 5;
const PICK_HEIGHT = PICK_WIDTH * (5 / 3);
const FONT = '"Segoe UI", "IBM Plex Sans Thai", system-ui, sans-serif';
const BAN_ICON_SIZE = 52;
const BAN_GAP = 12;
const SIDE_COLOR = { blue: "#85bbff", red: "#ff9ba5" };
const GOLD = "#f5c451";
const INK = "#f6f8fc";
const MUTED = "#abb8cc";
const ASSET_TIMEOUT_MS = 2000;

let heroCardPaths: Promise<Record<string, string>> | undefined;

async function fetchImageCatalog(path: string): Promise<Record<string, string>> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ASSET_TIMEOUT_MS);
  try {
    const response = await fetch(path, { cache: "no-cache", signal: controller.signal });
    if (!response.ok) throw new Error("Hero image catalog unavailable");
    const paths: unknown = await response.json();
    if (!paths || typeof paths !== "object" || Array.isArray(paths)) {
      throw new Error("Invalid hero image catalog");
    }
    return paths as Record<string, string>;
  } finally {
    window.clearTimeout(timer);
  }
}

function loadHeroCardPaths(): Promise<Record<string, string>> {
  if (!heroCardPaths) {
    heroCardPaths = fetchImageCatalog("/hero_cards.json").catch(() => {
      heroCardPaths = undefined;
      return {};
    });
  }
  return heroCardPaths;
}

function loadImage(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const image = new Image();
    const timer = window.setTimeout(() => finish(null), ASSET_TIMEOUT_MS);
    function finish(result: HTMLImageElement | null) {
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(result);
    }
    image.crossOrigin = "anonymous";
    image.onload = () => finish(image);
    image.onerror = () => finish(null);
    image.src = src;
  });
}

async function loadCardImage(path: string): Promise<HTMLImageElement | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ASSET_TIMEOUT_MS);
  let url: string | undefined;
  try {
    // The same portrait URL can have a new crop, even while its HTTP cache entry is still fresh.
    const response = await fetch(path, { cache: "no-cache", signal: controller.signal });
    if (!response.ok) return null;
    url = URL.createObjectURL(await response.blob());
    return await loadImage(url);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    if (url) URL.revokeObjectURL(url);
  }
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
  positionY = 0.2,
) {
  // Match the draft board's HeroPortrait object position (50% 20%).
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const imageWidth = image.naturalWidth * scale;
  const imageHeight = image.naturalHeight * scale;
  ctx.drawImage(image, x + (width - imageWidth) / 2, y + (height - imageHeight) * positionY, imageWidth, imageHeight);
}

function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  font: string,
  color = INK,
  align: CanvasTextAlign = "left",
) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.textAlign = align;
  if (ctx.measureText(text).width > maxWidth) {
    const chars = Array.from(text);
    while (chars.length > 0 && ctx.measureText(chars.join("") + "…").width > maxWidth) chars.pop();
    text = chars.join("").trimEnd() + "…";
  }
  ctx.fillText(text, x, y);
}

function chamferPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  cut: number,
) {
  // Match clip-chamfer: top-left and bottom-right cuts only.
  ctx.beginPath();
  ctx.moveTo(x + cut, y);
  ctx.lineTo(x + width, y);
  ctx.lineTo(x + width, y + height - cut);
  ctx.lineTo(x + width - cut, y + height);
  ctx.lineTo(x, y + height);
  ctx.lineTo(x, y + cut);
  ctx.closePath();
}

function drawPanel(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  chamferPath(ctx, x, y, width, height, 10);
  ctx.fillStyle = "#0f1726";
  ctx.fill();
  ctx.strokeStyle = "#2a364a";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawPick(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  hero: string | undefined,
  lane: string,
  artwork: { image: HTMLImageElement | null; isCard: boolean } | undefined,
  accent: string,
) {
  const width = PICK_WIDTH;
  const height = PICK_HEIGHT;
  ctx.save();
  chamferPath(ctx, x, y, width, height, 16);
  ctx.clip();
  ctx.fillStyle = "#17243a";
  ctx.fillRect(x, y, width, height);

  if (hero) {
    if (artwork?.image) {
      if (artwork.isCard) {
        drawCover(ctx, artwork.image, x, y, width, height, 0);
      } else {
        drawCover(ctx, artwork.image, x, y + (height - width - 56) / 2, width, width);
      }
    } else {
      label(ctx, displayName(hero).slice(0, 2).toUpperCase(), x + width / 2, y + height / 2, width - 20, `700 56px ${FONT}`, accent, "center");
    }

    const bottom = y + height;
    const caption = ctx.createLinearGradient(0, bottom - 94, 0, bottom);
    caption.addColorStop(0, "rgba(10, 16, 28, 0)");
    caption.addColorStop(0.52, "rgba(10, 16, 28, 0.9)");
    caption.addColorStop(1, "#0a101c");
    ctx.fillStyle = caption;
    ctx.fillRect(x, bottom - 94, width, 94);
    label(ctx, displayName(hero), x + 12, bottom - (lane ? 43 : 27), width - 24, `700 24px ${FONT}`);
    if (lane) {
      label(ctx, lane, x + 12, bottom - 17, width - 24, `600 19px ${FONT}`, MUTED);
    }
  } else {
    label(ctx, "–", x + width / 2, y + height / 2, width - 16, `500 36px ${FONT}`, MUTED, "center");
  }
  ctx.restore();

  chamferPath(ctx, x, y, width, height, 16);
  ctx.strokeStyle = hero ? accent : "#34435b";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawBan(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  image: HTMLImageElement | null,
) {
  const size = BAN_ICON_SIZE;
  ctx.save();
  chamferPath(ctx, x, y, size, size, 7);
  ctx.clip();
  ctx.fillStyle = "#1d2a40";
  ctx.fillRect(x, y, size, size);
  if (image) drawCover(ctx, image, x, y, size, size);
  ctx.restore();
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
  const [, cardEntries, avatarEntries, logo] = await Promise.all([
    Promise.race([
      document.fonts?.ready ?? Promise.resolve(),
      new Promise<void>((resolve) => window.setTimeout(resolve, 650)),
    ]),
    picks.length ? loadHeroCardPaths().then((paths) => Promise.all(
      [...new Set(picks)].map(async (hero) => {
        const path = paths[hero];
        const card = typeof path === "string" && path.startsWith("/cards/") ? await loadCardImage(path) : null;
        return [hero, { image: card ?? await getAvatar(hero), isCard: Boolean(card) }] as const;
      }),
    )) : [],
    Promise.all([...new Set(bans)].map(async (hero) => [hero, await getAvatar(hero)] as const)),
    loadImage("/logo.png"),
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
  const sideLabel = {
    blue: isThai ? "ฝั่งน้ำเงิน" : "Blue side",
    red: isThai ? "ฝั่งแดง" : "Red side",
  };
  const teamName = {
    blue: data.blueTeamName.trim() || sideLabel.blue,
    red: data.redTeamName.trim() || sideLabel.red,
  };

  const background = ctx.createLinearGradient(0, 0, W, H);
  background.addColorStop(0, "#070b14");
  background.addColorStop(0.5, "#0d1526");
  background.addColorStop(1, "#080d18");
  ctx.save();
  chamferPath(ctx, 0, 0, W, H, 28);
  ctx.clip();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, W, H);
  const goldGlow = ctx.createRadialGradient(W / 2, 120, 30, W / 2, 120, 520);
  goldGlow.addColorStop(0, "rgba(245, 196, 81, 0.10)");
  goldGlow.addColorStop(1, "rgba(245, 196, 81, 0)");
  ctx.fillStyle = goldGlow;
  ctx.fillRect(0, 0, W, H);
  const blueGlow = ctx.createRadialGradient(180, 920, 20, 180, 920, 520);
  blueGlow.addColorStop(0, "rgba(59, 130, 246, 0.12)");
  blueGlow.addColorStop(1, "rgba(59, 130, 246, 0)");
  ctx.fillStyle = blueGlow;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  ctx.strokeStyle = "rgba(245, 196, 81, 0.26)";
  ctx.lineWidth = 2;
  chamferPath(ctx, 18, 18, W - 36, H - 36, 20);
  ctx.stroke();

  const isPractice = data.mode === "practice";
  if (logo) ctx.drawImage(logo, MARGIN, 43, 38, 38);
  const brandX = logo ? MARGIN + 49 : MARGIN;
  const brandFont = `700 26px ${FONT}`;
  label(ctx, "MINI", brandX, 63, 110, brandFont);
  label(ctx, "DRAFT", brandX + ctx.measureText("MINI").width, 63, 120, brandFont, GOLD);

  ctx.font = `600 22px ${FONT}`;
  const gameWidth = Math.min(330, ctx.measureText(data.gameLabel).width + 34);
  const gameX = W - MARGIN - gameWidth;
  chamferPath(ctx, gameX, 43, gameWidth, 40, 6);
  ctx.fillStyle = "rgba(245, 196, 81, 0.12)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(245, 196, 81, 0.34)";
  ctx.stroke();
  label(ctx, data.gameLabel, gameX + gameWidth / 2, 63, gameWidth - 24, `600 22px ${FONT}`, GOLD, "center");

  const title = isPractice
    ? (isThai ? "ฝึกดราฟต์ vs AI" : "Draft vs AI")
    : `${teamName.blue} vs ${teamName.red}`;
  label(ctx, title, MARGIN, 116, CONTENT_WIDTH, `700 52px ${FONT}`);
  if (data.contextLabel) {
    label(ctx, data.contextLabel, MARGIN, 162, CONTENT_WIDTH, `500 28px ${FONT}`, MUTED);
  }

  if (data.winnerSide || data.inProgress) {
    const result = data.winnerSide
      ? (isThai ? `${teamName[data.winnerSide]} ชนะ` : `${teamName[data.winnerSide]} wins`)
      : (isThai ? "กำลังดราฟต์" : "Draft in progress");
    label(ctx, result, MARGIN, 204, CONTENT_WIDTH, `700 34px ${FONT}`);
  }

  if (data.blueWinRate !== null && Number.isFinite(data.blueWinRate)) {
    const bluePct = Math.round(Math.max(0, Math.min(100, data.blueWinRate)));
    const redPct = 100 - bluePct;
    const estimateLabel = isThai ? "ผลประเมินดราฟต์" : "Draft estimate";
    drawPanel(ctx, MARGIN, 225, CONTENT_WIDTH, 75);
    label(ctx, estimateLabel, W / 2, 247, 340, `500 21px ${FONT}`, MUTED, "center");
    label(ctx, `${bluePct}% · ${teamName.blue}`, MARGIN + 16, 247, 280, `700 26px ${FONT}`, SIDE_COLOR.blue);
    label(ctx, `${redPct}% · ${teamName.red}`, W - MARGIN - 16, 247, 280, `700 26px ${FONT}`, SIDE_COLOR.red, "right");

    const barX = MARGIN + 16;
    const barY = 270;
    const barHeight = 15;
    const barWidth = CONTENT_WIDTH - 32;
    const blueWidth = barWidth * bluePct / 100;
    ctx.save();
    chamferPath(ctx, barX, barY, barWidth, barHeight, 4);
    ctx.clip();
    ctx.fillStyle = SIDE_COLOR.blue;
    ctx.fillRect(barX, barY, blueWidth, barHeight);
    ctx.fillStyle = SIDE_COLOR.red;
    ctx.fillRect(barX + blueWidth, barY, barWidth - blueWidth, barHeight);
    ctx.restore();
  }

  const firstBanX = MARGIN + 80;

  const drawTeam = (
    side: Side,
    y: number,
    teamPicks: string[],
  ) => {
    const accent = SIDE_COLOR[side];
    const pickY = y + 53;
    const banY = pickY + PICK_HEIGHT + 18;
    drawPanel(ctx, MARGIN - 12, y, CONTENT_WIDTH + 24, banY + 65 - y);
    ctx.fillStyle = accent;
    ctx.fillRect(MARGIN, y + 14, 5, 25);
    label(ctx, teamName[side], MARGIN + 18, y + 27, 712, `700 31px ${FONT}`);
    if (teamName[side] !== sideLabel[side]) {
      label(ctx, sideLabel[side], W - MARGIN, y + 27, 242, `500 22px ${FONT}`, MUTED, "right");
    }

    for (let slot = 0; slot < 5; slot++) {
      const hero = teamPicks[slot];
      const lane = hero ? data.pickLanes?.[hero] : undefined;
      drawPick(ctx, MARGIN + slot * (PICK_WIDTH + PICK_GAP), pickY, hero,
        lane ? (LANE_SHORT[lane]?.[data.language] ?? "") : "",
        hero ? pickArtwork.get(hero) : undefined, accent);
    }

    const bansLabel = isThai ? "แบน" : "Bans";
    ctx.fillStyle = "#253145";
    ctx.fillRect(MARGIN, banY - 9, CONTENT_WIDTH, 1);
    label(ctx, bansLabel, MARGIN, banY + BAN_ICON_SIZE / 2, firstBanX - MARGIN - BAN_GAP, `600 24px ${FONT}`, MUTED);
    const visibleBans = bansBySide[side];
    if (!visibleBans.length) {
      label(ctx, "–", firstBanX, banY + BAN_ICON_SIZE / 2, 40, `500 27px ${FONT}`, MUTED);
    }
    visibleBans.forEach((hero, index) => {
      const x = firstBanX + index * (BAN_ICON_SIZE + BAN_GAP);
      drawBan(ctx, x, banY, avatarImages.get(hero) ?? null);
    });
  };

  drawTeam("blue", 319, data.bluePicks);
  drawTeam("red", 780, data.redPicks);

  ctx.fillStyle = "#39475c";
  ctx.fillRect(MARGIN, 1288, CONTENT_WIDTH, 2);
  label(ctx, "minidraft.app", MARGIN, 1315, CONTENT_WIDTH / 2, `600 22px ${FONT}`, GOLD);
  label(ctx, "Arena of Valor", W - MARGIN, 1315, CONTENT_WIDTH / 2, `500 22px ${FONT}`, MUTED, "right");

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}

export function canNativeShareImage(): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.share !== "function" ||
    typeof navigator.canShare !== "function"
  ) {
    return false;
  }
  try {
    const probe = new File([new Uint8Array([0])], "draft.png", { type: "image/png" });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export async function shareCardNative(blob: Blob, filename: string, title: string): Promise<void> {
  const file = new File([blob], filename, { type: "image/png" });
  await navigator.share({ files: [file], title });
}

export function canCopyImageToClipboard(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  );
}

export async function copyCardToClipboard(blob: Blob): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

export function downloadCardPng(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
