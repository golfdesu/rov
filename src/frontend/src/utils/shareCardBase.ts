export const SHARE_CARD_WIDTH = 1200;
export const SHARE_CARD_HEIGHT = 1500;
export const PICK_CARD_HEIGHT_RATIO = 5 / 3;

export const FONT = '"Segoe UI", "IBM Plex Sans Thai", system-ui, sans-serif';
export const SIDE_COLOR = { blue: "#85bbff", red: "#ff9ba5" };
export const GOLD = "#f5c451";
export const INK = "#f6f8fc";
export const MUTED = "#abb8cc";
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

export async function fetchImageCatalog(path: string): Promise<Record<string, string>> {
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
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), ASSET_TIMEOUT_MS);
    let url: string | undefined;
    try {
      // The same portrait URL can have a new crop while its HTTP cache entry is fresh.
      const response = await fetch(path, { cache: "no-cache", signal: controller.signal });
      if (!response.ok) return null;
      url = URL.createObjectURL(await response.blob());
      const image = await loadImage(url);
      if (image && typeof image.decode === "function") {
        await image.decode().catch(() => {});
      }
      return image;
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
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
  color = INK,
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

export function chamferPath(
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

export function drawPanel(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  chamferPath(ctx, x, y, width, height, 10);
  ctx.fillStyle = "#0f1726";
  ctx.fill();
  ctx.strokeStyle = "#2a364a";
  ctx.lineWidth = 1.5;
  ctx.stroke();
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
