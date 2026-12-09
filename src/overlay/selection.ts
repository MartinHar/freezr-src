// Selection model: pure functions, no DOM. Every coordinate is in device
// pixels of one display's frozen frame; convert to CSS pixels only to draw.

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Smallest selection, in device pixels. */
export const MIN_SIZE = 4;

/** A drag shorter than this (device pixels) is a click, not a selection. */
export const DRAG_THRESHOLD = 3;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function clampPoint(p: Point, bounds: Size): Point {
  return {
    x: clamp(Math.round(p.x), 0, bounds.width),
    y: clamp(Math.round(p.y), 0, bounds.height),
  };
}

/** Rectangle spanned by two corners, in any order. */
export function normalize(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/**
 * Grow a span [start, start + length) to at least `min`, away from the fixed
 * edge `anchor`, staying inside [0, limit]. The span grows towards the side it
 * lies on; when it collapsed onto the anchor, towards `preferNegative`.
 */
function ensureMin(
  start: number,
  length: number,
  anchor: number,
  min: number,
  limit: number,
  preferNegative = false,
) {
  if (length >= min) return { start, length };
  const size = Math.min(min, limit);
  const negative = start < anchor || (start + length <= anchor && preferNegative);
  let s = negative ? anchor - size : anchor;
  s = clamp(s, 0, limit - size);
  return { start: s, length: size };
}

/** Selection while drag-creating from `start` to `current`. */
export function createFromDrag(start: Point, current: Point, bounds: Size): Rect {
  return normalize(clampPoint(start, bounds), clampPoint(current, bounds));
}

/** True when the pointer moved far enough to count as a drag. */
export function isDrag(start: Point, current: Point): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) >= DRAG_THRESHOLD;
}

/** Make a finished selection valid: inside the display and at least MIN_SIZE. */
export function finalize(rect: Rect, bounds: Size): Rect {
  const x = clamp(Math.round(rect.x), 0, bounds.width);
  const y = clamp(Math.round(rect.y), 0, bounds.height);
  const w = ensureMin(
    x,
    Math.min(Math.round(rect.width), bounds.width - x),
    x,
    MIN_SIZE,
    bounds.width,
  );
  const h = ensureMin(
    y,
    Math.min(Math.round(rect.height), bounds.height - y),
    y,
    MIN_SIZE,
    bounds.height,
  );
  return { x: w.start, y: h.start, width: w.length, height: h.length };
}

/** Move by (dx, dy), keeping the size and staying inside the display. */
export function move(rect: Rect, dx: number, dy: number, bounds: Size): Rect {
  return {
    ...rect,
    x: clamp(Math.round(rect.x + dx), 0, bounds.width - rect.width),
    y: clamp(Math.round(rect.y + dy), 0, bounds.height - rect.height),
  };
}

/**
 * Drag `handle` of `original` to `point`. The opposite edge stays fixed;
 * dragging past it flips the selection. Result is clamped and at least MIN_SIZE.
 */
export function resize(original: Rect, handle: Handle, point: Point, bounds: Size): Rect {
  const p = clampPoint(point, bounds);
  const left = original.x;
  const top = original.y;
  const right = original.x + original.width;
  const bottom = original.y + original.height;

  let x1 = left;
  let x2 = right;
  let y1 = top;
  let y2 = bottom;
  // Fixed edges (anchors) for each axis the handle moves.
  let anchorX = left;
  let anchorY = top;

  if (handle.includes("w")) {
    x1 = p.x;
    x2 = right;
    anchorX = right;
  } else if (handle.includes("e")) {
    x1 = left;
    x2 = p.x;
    anchorX = left;
  }
  if (handle.includes("n")) {
    y1 = p.y;
    y2 = bottom;
    anchorY = bottom;
  } else if (handle.includes("s")) {
    y1 = top;
    y2 = p.y;
    anchorY = top;
  }

  const r = normalize({ x: x1, y: y1 }, { x: x2, y: y2 });
  const movesX = handle.includes("w") || handle.includes("e");
  const movesY = handle.includes("n") || handle.includes("s");
  const w = movesX
    ? ensureMin(r.x, r.width, anchorX, MIN_SIZE, bounds.width, handle.includes("w"))
    : { start: r.x, length: r.width };
  const h = movesY
    ? ensureMin(r.y, r.height, anchorY, MIN_SIZE, bounds.height, handle.includes("n"))
    : { start: r.y, length: r.height };
  return { x: w.start, y: h.start, width: w.length, height: h.length };
}

/** The whole display. */
export function selectAll(bounds: Size): Rect {
  return { x: 0, y: 0, width: bounds.width, height: bounds.height };
}

/**
 * What is under `point`: a handle, the inside of the selection, or nothing.
 * `tolerance` is the half size of a handle's hit area, in device pixels.
 */
/** The front-most window (list ordered front to back) under a point (SPEC F13). */
export function windowAt(windows: Rect[], p: Point): Rect | null {
  return (
    windows.find((w) => p.x >= w.x && p.y >= w.y && p.x < w.x + w.width && p.y < w.y + w.height) ??
    null
  );
}

export function hitTest(rect: Rect, point: Point, tolerance: number): Handle | "inside" | null {
  const { x, y } = point;
  const left = rect.x;
  const right = rect.x + rect.width;
  const top = rect.y;
  const bottom = rect.y + rect.height;
  const cx = left + rect.width / 2;
  const cy = top + rect.height / 2;
  const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;

  // Corners first, then edge midpoints, then the edges themselves.
  const corners: [Handle, number, number][] = [
    ["nw", left, top],
    ["ne", right, top],
    ["se", right, bottom],
    ["sw", left, bottom],
  ];
  for (const [h, hx, hy] of corners) if (near(x, hx) && near(y, hy)) return h;
  const mids: [Handle, number, number][] = [
    ["n", cx, top],
    ["e", right, cy],
    ["s", cx, bottom],
    ["w", left, cy],
  ];
  for (const [h, hx, hy] of mids) if (near(x, hx) && near(y, hy)) return h;

  const insideX = x >= left - tolerance && x <= right + tolerance;
  const insideY = y >= top - tolerance && y <= bottom + tolerance;
  if (insideX && near(y, top)) return "n";
  if (insideX && near(y, bottom)) return "s";
  if (insideY && near(x, left)) return "w";
  if (insideY && near(x, right)) return "e";

  if (x > left && x < right && y > top && y < bottom) return "inside";
  return null;
}

/** Device pixels → CSS pixels for drawing. */
export function toCss(rect: Rect, scale: number): Rect {
  return {
    x: rect.x / scale,
    y: rect.y / scale,
    width: rect.width / scale,
    height: rect.height / scale,
  };
}

/** A pointer position in CSS pixels → device pixels. */
export function toDevice(p: Point, scale: number): Point {
  return { x: p.x * scale, y: p.y * scale };
}

/** Cursor to show for a hit-test result. */
export function cursorFor(hit: Handle | "inside" | null): string {
  switch (hit) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "inside":
      return "move";
    default:
      return "crosshair";
  }
}
