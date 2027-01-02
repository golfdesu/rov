import type { Hero } from "../types/draft";
import { type CustomTierRow, DEFAULT_TIER_LIST_TITLE, TIER_COLOR_PALETTE } from "./customTierList";
import { localCalendarDate } from "./draft";
import { displayName } from "./heroNames";
import { getHeroFallbackImage } from "./imageFallback";
import {
  BODY_FONT,
  DISPLAY_FONT,
  drawCover,
  drawEditorialBackdrop,
  drawEditorialFooter,
  drawEditorialPanel,
  drawGoldRule,
  drawMiniDraftEmblem,
  EDITORIAL_GOLD,
  EDITORIAL_MUTED,
  ensureEditorialFonts,
  IVORY,
  label,
  loadImage,
  MONO_FONT,
  resolveShareThemePalette,
} from "./shareCardBase";

export interface TierShareCardData {
  title: string;
  subtitle: string;
  rows: CustomTierRow[];
  heroMap: Map<string, Hero>;
  showHeroNames: boolean;
  language: "th" | "en";
}

const MARGIN = 48;
const ROWS_START_Y = 174;
const FOOTER_RESERVE = 104;
const ROW_GAP = 14;
const BADGE_W = 108;
const AREA_PAD_X = 17;
const AREA_PAD_Y = 14;
const TILE_SIZE = 84;
const TILE_GAP = 10;
const NAME_H = 22;
const MIN_ROW_H = 114;
const MIN_CANVAS_H = 560;
const MAX_CANVAS_H = 4096;

const MIN_COLS = 10;
const MAX_COLS = 14;
const MAX_LINES_PER_TIER = 4;

interface MeasuredRow {
  row: CustomTierRow;
  height: number;
  cellH: number;
}

function pickColumns(rows: CustomTierRow[]): number {
  let maxInRow = 0;
  for (const row of rows) {
    maxInRow = Math.max(maxInRow, row.heroes.length);
  }
  return Math.min(MAX_COLS, Math.max(MIN_COLS, Math.ceil(maxInRow / MAX_LINES_PER_TIER)));
}

function measureLayout(rows: CustomTierRow[], showHeroNames: boolean) {
  const cols = pickColumns(rows);
  const contentW = BADGE_W + AREA_PAD_X * 2 + cols * TILE_SIZE + (cols - 1) * TILE_GAP;
  const width = contentW + MARGIN * 2;
  const cellH = showHeroNames ? TILE_SIZE + NAME_H : TILE_SIZE;
  const measured: MeasuredRow[] = [];
  let rowsTotal = 0;

  for (const row of rows) {
    const lines = Math.max(1, Math.ceil(row.heroes.length / cols));
    const gridH = lines * cellH + Math.max(0, lines - 1) * TILE_GAP;
    const height = Math.max(MIN_ROW_H, AREA_PAD_Y * 2 + gridH);
    measured.push({ row, height, cellH });
    rowsTotal += height;
  }

  if (measured.length > 1) {
    rowsTotal += (measured.length - 1) * ROW_GAP;
  }

  const contentH = ROWS_START_Y + (measured.length > 0 ? rowsTotal : 200) + FOOTER_RESERVE;
  return {
    cols,
    width,
    contentW,
    measured,
    height: Math.max(MIN_CANVAS_H, Math.min(MAX_CANVAS_H, contentH)),
  };
}

export async function renderTierShareCard(data: TierShareCardData): Promise<Blob> {
  const nonEmptyRows = data.rows.filter((row) => row.heroes.length > 0);
  const { cols, width: W, contentW: CONTENT_W, measured, height: H } = measureLayout(nonEmptyRows, data.showHeroNames);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");

  // Preload editorial fonts and unique hero portraits with bounded concurrency so large tier lists
  // do not saturate mobile connections against the per-image timeout.
  const distinctHeroes = Array.from(new Set(nonEmptyRows.flatMap((row) => row.heroes)));
  const imageMap = new Map<string, HTMLImageElement | null>();
  const CONCURRENCY = 12;
  let nextIndex = 0;
  async function loadNextPortrait(): Promise<void> {
    while (nextIndex < distinctHeroes.length) {
      const heroName = distinctHeroes[nextIndex++];
      const hero = data.heroMap.get(heroName);
      const primaryUrl = hero?.image_url;
      const fallbackUrl = getHeroFallbackImage(displayName(heroName));
      // oxlint-disable-next-line no-await-in-loop -- bounded worker pool limits concurrent portrait fetches
      let image = primaryUrl ? await loadImage(primaryUrl) : null;
      if (!image && fallbackUrl !== primaryUrl) {
        // oxlint-disable-next-line no-await-in-loop -- fallback only runs when primary avatar fails
        image = await loadImage(fallbackUrl);
      }
      imageMap.set(heroName, image);
    }
  }
  const workerCount = Math.min(CONCURRENCY, distinctHeroes.length);
  await Promise.all([
    ensureEditorialFonts(),
    ...Array.from({ length: workerCount }, () => loadNextPortrait()),
  ]);

  const palette = resolveShareThemePalette();
  drawEditorialBackdrop(ctx, W, H, palette);

  // Editorial masthead.
  drawMiniDraftEmblem(ctx, MARGIN, 48, 62);
  const totalHeroes = nonEmptyRows.reduce((acc, row) => acc + row.heroes.length, 0);
  const heroCountLabel = data.language === "en" ? `${totalHeroes} HEROES` : `${totalHeroes} ฮีโร่`;
  const titleX = MARGIN + 80;
  const titleMaxW = CONTENT_W - 80 - 200;
  const titleText = data.title.trim() || DEFAULT_TIER_LIST_TITLE;
  const subParts = [data.subtitle.trim(), localCalendarDate()].filter(Boolean);
  label(ctx, titleText, titleX, 70, titleMaxW, `700 44px ${DISPLAY_FONT}`, IVORY);
  label(ctx, subParts.join("  ·  "), titleX, 110, titleMaxW, `500 20px ${BODY_FONT}`, EDITORIAL_MUTED);

  label(ctx, heroCountLabel, W - MARGIN, 69, 190, `700 26px ${DISPLAY_FONT}`, EDITORIAL_GOLD, "right");
  label(ctx, "TIER LIST", W - MARGIN, 102, 190, `500 14px ${MONO_FONT}`, "rgba(212, 176, 106, 0.82)", "right");

  drawGoldRule(ctx, MARGIN, 148, CONTENT_W, palette);

  // Tier rows.
  let cursorY = ROWS_START_Y;
  if (measured.length === 0) {
    drawEditorialPanel(ctx, MARGIN, cursorY, CONTENT_W, 200, palette);
    const emptyMsg = data.language === "en" ? "No heroes placed yet" : "ยังไม่ได้จัดฮีโร่ลงแถว";
    label(ctx, emptyMsg, W / 2, cursorY + 100, CONTENT_W - 40, `600 24px ${BODY_FONT}`, EDITORIAL_MUTED, "center");
  } else {
    for (const { row, height, cellH } of measured) {
      if (cursorY + height > H - FOOTER_RESERVE + 10) break;
      const tierPalette = TIER_COLOR_PALETTE[row.color] ?? TIER_COLOR_PALETTE.slate;
      drawEditorialPanel(ctx, MARGIN, cursorY, CONTENT_W, height, palette);

      // Left colored tier badge inside the editorial panel.
      ctx.fillStyle = tierPalette.badgeBg;
      ctx.fillRect(MARGIN + 1, cursorY + 1, BADGE_W - 1, height - 2);
      ctx.fillStyle = tierPalette.accentHex;
      ctx.fillRect(MARGIN, cursorY, 5, height);

      ctx.strokeStyle = "rgba(212, 176, 106, 0.24)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(MARGIN + BADGE_W + 0.5, cursorY);
      ctx.lineTo(MARGIN + BADGE_W + 0.5, cursorY + height);
      ctx.stroke();

      const badgeFontSize = row.label.length <= 2 ? 32 : row.label.length <= 4 ? 24 : 18;
      label(
        ctx,
        row.label || "-",
        MARGIN + BADGE_W / 2,
        cursorY + height / 2,
        BADGE_W - 18,
        `700 ${badgeFontSize}px ${DISPLAY_FONT}`,
        tierPalette.badgeText,
        "center",
      );

      // Sharp hero tiles with subtle studio elevation and gold-tinted border.
      const startX = MARGIN + BADGE_W + AREA_PAD_X;
      const startY = cursorY + AREA_PAD_Y;

      row.heroes.forEach((heroName, idx) => {
        const col = idx % cols;
        const line = Math.floor(idx / cols);
        const tileX = startX + col * (TILE_SIZE + TILE_GAP);
        const tileY = startY + line * (cellH + TILE_GAP);

        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 4;
        ctx.fillStyle = palette.surfaceHi;
        ctx.fillRect(tileX, tileY, TILE_SIZE, TILE_SIZE);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.rect(tileX, tileY, TILE_SIZE, TILE_SIZE);
        ctx.clip();
        ctx.fillStyle = palette.surfaceHi;
        ctx.fillRect(tileX, tileY, TILE_SIZE, TILE_SIZE);

        const img = imageMap.get(heroName);
        if (img) {
          drawCover(ctx, img, tileX, tileY, TILE_SIZE, TILE_SIZE);
        } else {
          label(
            ctx,
            displayName(heroName).slice(0, 2).toUpperCase(),
            tileX + TILE_SIZE / 2,
            tileY + TILE_SIZE / 2,
            TILE_SIZE - 12,
            `700 26px ${DISPLAY_FONT}`,
            tierPalette.badgeText,
            "center",
          );
        }
        ctx.restore();

        ctx.strokeStyle = "rgba(212, 176, 106, 0.32)";
        ctx.lineWidth = 1;
        ctx.strokeRect(tileX + 0.5, tileY + 0.5, TILE_SIZE - 1, TILE_SIZE - 1);

        if (data.showHeroNames) {
          label(
            ctx,
            displayName(heroName),
            tileX + TILE_SIZE / 2,
            tileY + TILE_SIZE + 13,
            TILE_SIZE,
            `500 13px ${BODY_FONT}`,
            IVORY,
            "center",
          );
        }
      });

      cursorY += height + ROW_GAP;
    }
  }

  drawEditorialFooter(ctx, W, H - 76, H - 48, MARGIN, palette, "·   M I N I D R A F T . A P P / T I E R   ·");

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Failed to export tier card PNG");
  return blob;
}
