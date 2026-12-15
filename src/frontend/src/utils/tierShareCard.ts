import type { Hero } from "../types/draft";
import { type CustomTierRow, DEFAULT_TIER_LIST_TITLE, TIER_COLOR_PALETTE } from "./customTierList";
import { localCalendarDate } from "./draft";
import { displayName } from "./heroNames";
import {
  chamferPath,
  drawCover,
  drawPanel,
  FONT,
  GOLD,
  INK,
  label,
  loadImage,
  MUTED,
} from "./shareCardBase";

export interface TierShareCardData {
  title: string;
  subtitle: string;
  rows: CustomTierRow[];
  heroMap: Map<string, Hero>;
  showHeroNames: boolean;
  language: "th" | "en";
}

const MARGIN = 44;
const HEADER_TOP = 43;
const ROWS_START_Y = 202;
const FOOTER_RESERVE = 82;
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

  // Preload brand logo, fonts, and unique hero portraits in parallel.
  const distinctHeroes = Array.from(new Set(nonEmptyRows.flatMap((row) => row.heroes)));
  const [, logo, ...loadedEntries] = await Promise.all([
    Promise.race([
      document.fonts?.ready ?? Promise.resolve(),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
    ]),
    loadImage("/logo.png"),
    ...distinctHeroes.map(async (heroName) => {
      const hero = data.heroMap.get(heroName);
      const image = await loadImage(hero?.image_url);
      return [heroName, image] as const;
    }),
  ]);
  const imageMap = new Map<string, HTMLImageElement | null>(loadedEntries);

  // Outer chamfered background + glow matching draftShareCard.
  const background = ctx.createLinearGradient(0, 0, W, H);
  background.addColorStop(0, "#070b14");
  background.addColorStop(0.5, "#0d1526");
  background.addColorStop(1, "#080d18");
  ctx.save();
  chamferPath(ctx, 0, 0, W, H, 28);
  ctx.clip();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, W, H);

  const goldGlow = ctx.createRadialGradient(W / 2, 120, 30, W / 2, 120, Math.max(600, W * 0.45));
  goldGlow.addColorStop(0, "rgba(245, 196, 81, 0.10)");
  goldGlow.addColorStop(1, "rgba(245, 196, 81, 0)");
  ctx.fillStyle = goldGlow;
  ctx.fillRect(0, 0, W, H);

  const blueGlow = ctx.createRadialGradient(W * 0.18, Math.min(H - 180, 920), 20, W * 0.18, Math.min(H - 180, 920), Math.max(540, W * 0.4));
  blueGlow.addColorStop(0, "rgba(59, 130, 246, 0.12)");
  blueGlow.addColorStop(1, "rgba(59, 130, 246, 0)");
  ctx.fillStyle = blueGlow;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  // Inner gold chamfer frame.
  ctx.strokeStyle = "rgba(245, 196, 81, 0.26)";
  ctx.lineWidth = 2;
  chamferPath(ctx, 18, 18, W - 36, H - 36, 20);
  ctx.stroke();

  // Top brand header.
  if (logo) ctx.drawImage(logo, MARGIN, HEADER_TOP, 38, 38);
  const brandX = logo ? MARGIN + 49 : MARGIN;
  const brandFont = `700 26px ${FONT}`;
  ctx.font = brandFont;
  label(ctx, "MINI", brandX, 63, 110, brandFont);
  label(ctx, "DRAFT", brandX + ctx.measureText("MINI").width, 63, 120, brandFont, GOLD);

  // Top-right chamfered badge pill.
  const totalHeroes = nonEmptyRows.reduce((acc, row) => acc + row.heroes.length, 0);
  const heroCountLabel = data.language === "en" ? `${totalHeroes} heroes` : `${totalHeroes} ฮีโร่`;
  ctx.font = `600 22px ${FONT}`;
  const pillW = Math.min(300, Math.max(140, ctx.measureText(heroCountLabel).width + 36));
  const pillX = W - MARGIN - pillW;
  chamferPath(ctx, pillX, HEADER_TOP, pillW, 40, 6);
  ctx.fillStyle = "rgba(245, 196, 81, 0.12)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(245, 196, 81, 0.34)";
  ctx.stroke();
  label(ctx, heroCountLabel, pillX + pillW / 2, 63, pillW - 24, `600 22px ${FONT}`, GOLD, "center");

  // Card title & subtitle.
  const titleText = data.title.trim() || DEFAULT_TIER_LIST_TITLE;
  const subParts = [data.subtitle.trim(), localCalendarDate()].filter(Boolean);
  label(ctx, titleText, MARGIN, 122, CONTENT_W, `700 46px ${FONT}`);
  label(ctx, subParts.join("  ·  "), MARGIN, 166, CONTENT_W, `500 24px ${FONT}`, MUTED);

  // Tier rows.
  let cursorY = ROWS_START_Y;
  if (measured.length === 0) {
    drawPanel(ctx, MARGIN, cursorY, CONTENT_W, 200);
    const emptyMsg = data.language === "en" ? "No heroes placed yet" : "ยังไม่ได้จัดฮีโร่ลงแถว";
    label(ctx, emptyMsg, W / 2, cursorY + 100, CONTENT_W - 40, `600 24px ${FONT}`, MUTED, "center");
  } else {
    for (const { row, height, cellH } of measured) {
      if (cursorY + height > H - FOOTER_RESERVE + 10) break;
      const palette = TIER_COLOR_PALETTE[row.color] ?? TIER_COLOR_PALETTE.slate;
      drawPanel(ctx, MARGIN, cursorY, CONTENT_W, height);

      // Left colored tier badge clipped cleanly inside the panel chamfer.
      ctx.save();
      chamferPath(ctx, MARGIN, cursorY, CONTENT_W, height, 10);
      ctx.clip();
      ctx.fillStyle = palette.badgeBg;
      ctx.fillRect(MARGIN, cursorY, BADGE_W, height);
      ctx.fillStyle = palette.accentHex;
      ctx.fillRect(MARGIN, cursorY, 5, height);
      ctx.restore();

      ctx.strokeStyle = "#2a364a";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(MARGIN + BADGE_W, cursorY);
      ctx.lineTo(MARGIN + BADGE_W, cursorY + height);
      ctx.stroke();

      const badgeFontSize = row.label.length <= 2 ? 32 : row.label.length <= 4 ? 24 : 18;
      label(
        ctx,
        row.label || "-",
        MARGIN + BADGE_W / 2,
        cursorY + height / 2,
        BADGE_W - 18,
        `700 ${badgeFontSize}px ${FONT}`,
        palette.badgeText,
        "center",
      );

      // Hero tiles inside the row.
      const startX = MARGIN + BADGE_W + AREA_PAD_X;
      const startY = cursorY + AREA_PAD_Y;

      row.heroes.forEach((heroName, idx) => {
        const col = idx % cols;
        const line = Math.floor(idx / cols);
        const tileX = startX + col * (TILE_SIZE + TILE_GAP);
        const tileY = startY + line * (cellH + TILE_GAP);

        ctx.save();
        chamferPath(ctx, tileX, tileY, TILE_SIZE, TILE_SIZE, 8);
        ctx.clip();
        ctx.fillStyle = "#17243a";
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
            `700 26px ${FONT}`,
            palette.badgeText,
            "center",
          );
        }
        ctx.restore();

        chamferPath(ctx, tileX, tileY, TILE_SIZE, TILE_SIZE, 8);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
        ctx.lineWidth = 1;
        ctx.stroke();

        if (data.showHeroNames) {
          label(
            ctx,
            displayName(heroName),
            tileX + TILE_SIZE / 2,
            tileY + TILE_SIZE + 13,
            TILE_SIZE,
            `500 13px ${FONT}`,
            INK,
            "center",
          );
        }
      });

      cursorY += height + ROW_GAP;
    }
  }

  // Footer matching draftShareCard.
  const dividerY = H - 64;
  const footerY = H - 37;
  ctx.fillStyle = "#39475c";
  ctx.fillRect(MARGIN, dividerY, CONTENT_W, 2);
  label(ctx, "minidraft.app/tier", MARGIN, footerY, CONTENT_W / 2, `600 22px ${FONT}`, GOLD);
  label(ctx, "Arena of Valor", W - MARGIN, footerY, CONTENT_W / 2, `500 22px ${FONT}`, MUTED, "right");

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Failed to export tier card PNG");
  return blob;
}
