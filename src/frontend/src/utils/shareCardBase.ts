import { DEFAULT_THEME, isAppTheme, THEME_OPTIONS, type AppTheme } from "./theme";

export const SHARE_CARD_WIDTH = 1200;
export const SHARE_CARD_HEIGHT = 1500;
export const PICK_CARD_HEIGHT_RATIO = 5 / 3;

export const DISPLAY_FONT = '"Chakra Petch", "IBM Plex Sans Thai", sans-serif';
export const MONO_FONT = '"JetBrains Mono", "IBM Plex Sans Thai", monospace';
export const BODY_FONT = '"IBM Plex Sans Thai", "Inter", sans-serif';

export const EDITORIAL_GOLD = "#d4b06a";
export const GOLD_LIGHT = "rgba(235, 204, 138, 0.85)";
export const GOLD_LINE = "rgba(212, 176, 106, 0.58)";
export const GOLD_TICK = "rgba(212, 176, 106, 0.48)";
export const IVORY = "#f6f4ee";
export const EDITORIAL_MUTED = "#9ba3b4";
export const EDITORIAL_SIDE = {
  blue: "#6aa9e9",
  red: "#d96b78",
} as const;
export const EDITORIAL_SIDE_RGB = {
  blue: "106, 169, 233",
  red: "217, 107, 120",
} as const;

export interface ShareThemePalette {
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
  slate: {
    topGlow: "rgba(148, 168, 198, 0.22)",
    ambientGlow: "rgba(110, 132, 164, 0.11)",
  },
  obsidian: {
    topGlow: "rgba(196, 200, 214, 0.18)",
    ambientGlow: "rgba(144, 148, 166, 0.09)",
  },
  forest: {
    topGlow: "rgba(74, 158, 118, 0.20)",
    ambientGlow: "rgba(48, 110, 80, 0.10)",
  },
  crimson: {
    topGlow: "rgba(176, 62, 82, 0.20)",
    ambientGlow: "rgba(128, 38, 54, 0.10)",
  },
  rose: {
    topGlow: "rgba(218, 96, 174, 0.25)",
    ambientGlow: "rgba(176, 66, 138, 0.12)",
  },
  ember: {
    topGlow: "rgba(224, 126, 72, 0.22)",
    ambientGlow: "rgba(178, 92, 48, 0.11)",
  },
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
    fill: EDITORIAL_GOLD,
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

function hexToRgb(hex: string): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

export function resolveShareThemePalette(): ShareThemePalette {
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

export async function ensureEditorialFonts(): Promise<void> {
  if (!document.fonts) return;
  await Promise.race([
    Promise.allSettled([
      document.fonts.load('700 48px "Chakra Petch"'),
      document.fonts.load('700 72px "Chakra Petch"'),
      document.fonts.load('500 15px "JetBrains Mono"'),
      document.fonts.load('700 12px "JetBrains Mono"'),
      document.fonts.load('500 20px "IBM Plex Sans Thai"', "ฮีโร่ Tier List"),
      document.fonts.load('600 18px "IBM Plex Sans Thai"', "ฮีโร่ Tier List"),
      document.fonts.load('700 20px "IBM Plex Sans Thai"', "ฮีโร่ Tier List"),
      document.fonts.ready,
    ]),
    new Promise<void>((resolve) => window.setTimeout(resolve, 650)),
  ]);
}

export function drawMiniDraftEmblem(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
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

export function drawInnerFrameAndTicks(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  inset = 24,
  arm = 16,
) {
  const pts: ReadonlyArray<[number, number]> = [
    [inset, inset],
    [w - inset, inset],
    [inset, h - inset],
    [w - inset, h - inset],
  ];
  ctx.save();
  ctx.strokeStyle = "rgba(212, 176, 106, 0.16)";
  ctx.lineWidth = 1;
  ctx.strokeRect(inset + 0.5, inset + 0.5, w - inset * 2 - 1, h - inset * 2 - 1);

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

export function drawEditorialBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  palette: ShareThemePalette,
  extraGlows: ReadonlyArray<[number, number, number, string]> = [],
) {
  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, palette.surfaceHi);
  bgGrad.addColorStop(0.42, palette.surface);
  bgGrad.addColorStop(1, palette.bg);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  const glows: ReadonlyArray<[number, number, number, string]> = [
    [w / 2, Math.min(130, h * 0.1), Math.max(680, w * 0.6), palette.topGlow],
    [w / 2, h * 0.52, Math.max(740, w * 0.65), palette.ambientGlow],
    ...extraGlows,
  ];
  for (const [gx, gy, gr, color] of glows) {
    const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    glow.addColorStop(0, color);
    glow.addColorStop(1, `rgba(${palette.bgRgb}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  }

  const maxDim = Math.max(w, h);
  const vignette = ctx.createRadialGradient(w / 2, h / 2, maxDim * 0.24, w / 2, h / 2, maxDim * 0.72);
  vignette.addColorStop(0, "rgba(255, 255, 255, 0.015)");
  vignette.addColorStop(1, "rgba(0, 0, 0, 0.28)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);

  drawInnerFrameAndTicks(ctx, w, h);
}

export function drawGoldRule(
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

    ctx.fillStyle = EDITORIAL_GOLD;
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

export function drawMetallicGoldBorder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  lineWidth = 1.2,
) {
  ctx.save();
  const borderGrad = ctx.createLinearGradient(x, y, x, y + h);
  borderGrad.addColorStop(0, "rgba(212, 176, 106, 0.55)");
  borderGrad.addColorStop(1, "rgba(212, 176, 106, 0.16)");
  ctx.strokeStyle = borderGrad;
  ctx.lineWidth = lineWidth;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.restore();
}

export function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, radius);
    return;
  }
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

export function drawEditorialPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: ShareThemePalette,
  borderColor = "rgba(212, 176, 106, 0.24)",
) {
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = palette.surface;
  ctx.fillRect(x, y, w, h);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.restore();
}

export function drawEditorialFooter(
  ctx: CanvasRenderingContext2D,
  w: number,
  ruleY: number,
  textY: number,
  margin: number,
  palette: ShareThemePalette,
  footerText = "·   M I N I D R A F T . A P P   ·",
) {
  const contentW = w - 2 * margin;
  drawGoldRule(ctx, margin, ruleY, contentW, palette, true);
  label(ctx, footerText, w / 2, textY, contentW, `500 16px ${MONO_FONT}`, EDITORIAL_GOLD, "center");
}

export const ASSET_TIMEOUT_MS = 2000;
let heroCardPaths: Promise<Record<string, string>> | undefined;
const cardImageCache = new Map<string, Promise<HTMLImageElement | null>>();
const staticImageCache = new Map<string, Promise<HTMLImageElement | null>>();
const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("th", { granularity: "grapheme" })
    : null;

export function splitGraphemes(text: string): string[] {
  if (!graphemeSegmenter) return Array.from(text);
  return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
}

async function fetchWithTimeout(input: string, init: RequestInit, ms: number): Promise<Response> {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return fetch(input, { ...init, signal: AbortSignal.timeout(ms) });
  }
  if (typeof AbortController === "undefined") {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchImageCatalog(path: string): Promise<Record<string, string>> {
  const response = await fetchWithTimeout(path, { cache: "no-cache" }, ASSET_TIMEOUT_MS);
  if (!response.ok) throw new Error("Hero image catalog unavailable");
  const paths: unknown = await response.json();
  if (!paths || typeof paths !== "object" || Array.isArray(paths)) {
    throw new Error("Invalid hero image catalog");
  }
  return paths as Record<string, string>;
}

export function loadHeroCardPaths(): Promise<Record<string, string>> {
  if (!heroCardPaths) {
    heroCardPaths = fetchImageCatalog("/hero_cards.json").catch(() => {
      heroCardPaths = undefined;
      return {};
    });
  }
  return heroCardPaths;
}

export function loadCardImage(path?: string): Promise<HTMLImageElement | null> {
  if (typeof path !== "string" || !path.startsWith("/cards/")) return Promise.resolve(null);
  const cached = cardImageCache.get(path);
  if (cached) return cached;
  const pending = (async () => {
    let url: string | undefined;
    try {
      // The same portrait URL can have a new crop while its HTTP cache entry is fresh.
      const response = await fetchWithTimeout(path, { cache: "no-cache" }, ASSET_TIMEOUT_MS);
      if (!response.ok) return null;
      url = URL.createObjectURL(await response.blob());
      const image = await loadImage(url);
      if (!image) return null;
      if (typeof image.decode === "function") {
        await image.decode();
      }
      return image;
    } catch {
      return null;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  })().then((image) => {
    if (!image) cardImageCache.delete(path);
    return image;
  });
  cardImageCache.set(path, pending);
  return pending;
}

export function loadImage(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  const cacheable = src.startsWith("/");
  if (cacheable) {
    const cached = staticImageCache.get(src);
    if (cached) return cached;
  }
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    const timer = window.setTimeout(() => finish(null), ASSET_TIMEOUT_MS);
    function finish(result: HTMLImageElement | null) {
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(result);
    }
    image.crossOrigin = "anonymous";
    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null);
    image.onerror = () => finish(null);
    image.src = src;
  }).then((image) => {
    if (cacheable && !image) staticImageCache.delete(src);
    return image;
  });
  if (cacheable) staticImageCache.set(src, pending);
  return pending;
}

export function drawCover(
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

export function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  font: string,
  color = IVORY,
  align: CanvasTextAlign = "left",
) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.textAlign = align;
  if (ctx.measureText(text).width > maxWidth) {
    const chars = splitGraphemes(text);
    while (chars.length > 0 && ctx.measureText(chars.join("") + "…").width > maxWidth) chars.pop();
    text = chars.join("").trimEnd() + "…";
  }
  ctx.fillText(text, x, y);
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
