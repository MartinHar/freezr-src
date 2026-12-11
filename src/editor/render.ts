// Draws annotation objects onto a 2D canvas in device pixels. The same code
// renders on screen and for export (step 06), so what you see is what you get.

import { LINE_HEIGHT, stepRadius } from "./geometry";
import { stepNumbers } from "./history";
import { rulerLabel } from "./ruler";
import type { Annotation, BoxObject, LineObject, Point, StrokeObject, TextObject } from "./types";

/** Size of one blur block, relative to the display scale (CSS px). */
export const BLUR_BLOCK = 10;
export const HIGHLIGHTER_ALPHA = 0.35;
export const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

export interface RenderOptions {
  /** The frozen frame (device pixels), needed for blur. */
  source: CanvasImageSource | null;
  /** Device pixels per logical pixel (ruler labels, blur block size). */
  scale: number;
  /** Draw rulers (on screen always; on export only if the setting says so). */
  includeRulers: boolean;
  /** Objects to skip (for example text being edited in place). */
  hiddenIds?: ReadonlySet<string>;
  /** Makes the scratch canvas for blur (tests pass a Node canvas). */
  createCanvas?: (width: number, height: number) => ScratchCanvas;
}

/** The part of a canvas the renderer needs for scratch work. */
export interface ScratchCanvas {
  width: number;
  height: number;
  getContext(type: "2d"): CanvasRenderingContext2D | null;
}

function defaultCanvas(width: number, height: number): ScratchCanvas | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function drawArrow(ctx: CanvasRenderingContext2D, o: LineObject) {
  const { start, end } = o;
  const w = o.style.width;
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const head = Math.max(w * 4, 12);
  // Stop the shaft inside the head so the tip stays sharp.
  const shaftEnd = {
    x: end.x - Math.cos(angle) * head * 0.8,
    y: end.y - Math.sin(angle) * head * 0.8,
  };
  ctx.strokeStyle = o.style.color;
  ctx.fillStyle = o.style.color;
  ctx.lineWidth = w;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(shaftEnd.x, shaftEnd.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(
    end.x - head * Math.cos(angle - Math.PI / 7),
    end.y - head * Math.sin(angle - Math.PI / 7),
  );
  ctx.lineTo(
    end.x - head * Math.cos(angle + Math.PI / 7),
    end.y - head * Math.sin(angle + Math.PI / 7),
  );
  ctx.closePath();
  ctx.fill();
}

function drawBox(ctx: CanvasRenderingContext2D, o: BoxObject, opts: RenderOptions) {
  const { x, y, width, height } = o.rect;
  if (width <= 0 || height <= 0) return;
  if (o.type === "rect") {
    ctx.strokeStyle = o.style.color;
    ctx.lineWidth = o.style.width;
    ctx.lineJoin = "miter";
    ctx.strokeRect(x, y, width, height);
  } else if (o.type === "ellipse") {
    ctx.strokeStyle = o.style.color;
    ctx.lineWidth = o.style.width;
    ctx.beginPath();
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Whole pixels only: a half-covered edge pixel would still mix in the original.
    const r = snapOut(o.rect);
    if (o.type === "redact") {
      ctx.fillStyle = "#000000";
      ctx.fillRect(r.x, r.y, r.width, r.height);
    } else {
      pixelate(ctx, r, opts);
    }
  }
}

/** Grow a rectangle to the whole device pixels it touches. */
export function snapOut(rect: BoxObject["rect"]): BoxObject["rect"] {
  const x = Math.floor(rect.x);
  const y = Math.floor(rect.y);
  return {
    x,
    y,
    width: Math.ceil(rect.x + rect.width) - x,
    height: Math.ceil(rect.y + rect.height) - y,
  };
}

/** Blur samples the area at most this finely to find its average colour. */
const BLUR_SAMPLES = 32;
/** The average colour is rounded to this many levels per channel. */
const BLUR_LEVELS = 16;
/** Blur blocks are up to this much lighter or darker than the average. */
const BLUR_SHADE = 22;

/** A fixed pseudo-random number in -1…1 for a block. Depends on its place only. */
function blockNoise(col: number, row: number): number {
  let h = Math.imul(col + 1, 0x9e3779b1) ^ Math.imul(row + 1, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 0x7fffffff - 1;
}

/**
 * Blur: cover `rect` with a mosaic that looks pixelated but holds no detail of
 * what is under it. A real mosaic keeps the average of every block, and short
 * text (card numbers, passwords) can be worked out from those. Here the only
 * thing taken from the frame is one rough average colour for the whole area;
 * the pattern is made up from the block positions. It bakes into export.
 */
function pixelate(ctx: CanvasRenderingContext2D, rect: BoxObject["rect"], opts: RenderOptions) {
  const block = Math.max(2, Math.round(BLUR_BLOCK * opts.scale));
  const cols = Math.max(1, Math.round(rect.width / block));
  const rows = Math.max(1, Math.round(rect.height / block));
  const scratch = (w: number, h: number) => opts.createCanvas?.(w, h) ?? defaultCanvas(w, h);
  const color = opts.source ? averageColor(opts.source, rect, scratch) : null;
  const small = color ? scratch(cols, rows) : null;
  const sctx = small?.getContext("2d");
  if (!color || !small || !sctx) {
    // Without the pixels, cover the area completely (never show what is under it).
    ctx.fillStyle = "#808080";
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    return;
  }
  // Keep the pattern visible on white and on black: shift the middle inwards.
  const base = color.map((c) => Math.min(255 - BLUR_SHADE, Math.max(BLUR_SHADE, c)));
  const image = sctx.createImageData(cols, rows);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const shade = Math.round(blockNoise(col, row) * BLUR_SHADE);
      const i = (row * cols + col) * 4;
      for (let c = 0; c < 3; c++) image.data[i + c] = base[c] + shade;
      image.data[i + 3] = 255;
    }
  }
  sctx.putImageData(image, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    small as CanvasImageSource,
    0,
    0,
    cols,
    rows,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
  );
  ctx.restore();
}

/** One rough (rounded) average colour of the frame under `rect`. */
function averageColor(
  source: CanvasImageSource,
  rect: BoxObject["rect"],
  scratch: (width: number, height: number) => ScratchCanvas | null,
): number[] | null {
  const w = Math.max(1, Math.min(BLUR_SAMPLES, rect.width));
  const h = Math.max(1, Math.min(BLUR_SAMPLES, rect.height));
  const canvas = scratch(w, h);
  const ctx = canvas?.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const sum = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue; // outside the frame
    for (let c = 0; c < 3; c++) sum[c] += data[i + c];
    count++;
  }
  if (count === 0) return null;
  const step = 255 / (BLUR_LEVELS - 1);
  return sum.map((v) => Math.round(Math.round(v / count / step) * step));
}

function drawStroke(ctx: CanvasRenderingContext2D, o: StrokeObject) {
  const pts = o.points;
  if (pts.length === 0) return;
  ctx.save();
  ctx.strokeStyle = o.style.color;
  ctx.fillStyle = o.style.color;
  ctx.lineCap = o.type === "highlighter" ? "butt" : "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = o.style.width;
  if (o.type === "highlighter") ctx.globalAlpha = HIGHLIGHTER_ALPHA;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) ctx.lineTo(pts[0].x + 0.01, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  ctx.restore();
}

export function fontFor(size: number, bold = false): string {
  return `${bold ? "700" : "500"} ${size}px ${FONT_FAMILY}`;
}

function drawText(ctx: CanvasRenderingContext2D, o: TextObject) {
  ctx.font = fontFor(o.style.fontSize);
  ctx.fillStyle = o.style.color;
  ctx.textBaseline = "top";
  const lh = o.style.fontSize * LINE_HEIGHT;
  o.text.split("\n").forEach((line, i) => ctx.fillText(line, o.at.x, o.at.y + i * lh));
}

function drawStep(
  ctx: CanvasRenderingContext2D,
  at: Point,
  n: number,
  color: string,
  fontSize: number,
) {
  const r = stepRadius(fontSize);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = Math.max(1, r / 10);
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = fontFor(Math.round(fontSize * (n > 9 ? 0.8 : 1)), true);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(n), at.x, at.y + fontSize * 0.04);
  ctx.textAlign = "start";
}

function drawRuler(ctx: CanvasRenderingContext2D, o: LineObject, opts: RenderOptions) {
  const { start, end } = o;
  const w = Math.max(1, o.style.width / 2);
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const tick = 6 * opts.scale;
  const nx = -Math.sin(angle) * tick;
  const ny = Math.cos(angle) * tick;
  ctx.save();
  ctx.strokeStyle = o.style.color;
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);
  for (const p of [start, end]) {
    ctx.moveTo(p.x - nx, p.y - ny);
    ctx.lineTo(p.x + nx, p.y + ny);
  }
  ctx.stroke();

  // Label on a dark pill, centred on the line.
  const label = rulerLabel(start, end, opts.scale);
  const size = Math.round(12 * opts.scale);
  ctx.font = fontFor(size);
  const tw = ctx.measureText(label).width;
  const pad = 4 * opts.scale;
  const cx = (start.x + end.x) / 2;
  const cy = (start.y + end.y) / 2 + tick + size;
  ctx.fillStyle = "rgba(28, 28, 30, 0.9)";
  ctx.fillRect(cx - tw / 2 - pad, cy - size / 2 - pad, tw + 2 * pad, size + 2 * pad);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, cx, cy);
  ctx.restore();
}

/** Draw every object in list order (last on top). */
export function renderAnnotations(
  ctx: CanvasRenderingContext2D,
  objects: Annotation[],
  opts: RenderOptions,
): void {
  const numbers = stepNumbers(objects);
  for (const o of objects) {
    if (opts.hiddenIds?.has(o.id)) continue;
    ctx.save();
    switch (o.type) {
      case "arrow":
        drawArrow(ctx, o);
        break;
      case "ruler":
        if (opts.includeRulers) drawRuler(ctx, o, opts);
        break;
      case "rect":
      case "ellipse":
      case "blur":
      case "redact":
        drawBox(ctx, o, opts);
        break;
      case "pen":
      case "highlighter":
        drawStroke(ctx, o);
        break;
      case "text":
        drawText(ctx, o);
        break;
      case "step":
        drawStep(ctx, o.at, numbers.get(o.id) ?? 0, o.style.color, o.style.fontSize);
        break;
    }
    ctx.restore();
  }
}
