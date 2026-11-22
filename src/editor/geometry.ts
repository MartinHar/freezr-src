// Geometry of annotation objects: bounds, hit testing, move and resize.
// Pure functions in device pixels.

import { normalize, type Handle } from "../overlay/selection";
import type { Annotation, HandleId, Point, Rect, StepObject, TextObject } from "./types";

/** Height of one text line relative to the font size. */
export const LINE_HEIGHT = 1.25;
/** Average glyph width relative to the font size (for bounds without a DOM). */
const CHAR_WIDTH = 0.6;

/** Radius of a step marker. */
export function stepRadius(fontSize: number): number {
  return Math.round(fontSize * 0.9);
}

/** Size of a text object (estimated; renderers may pass a measuring function). */
export function textSize(
  obj: TextObject,
  measure?: (line: string, fontSize: number) => number,
): { width: number; height: number } {
  const lines = obj.text.split("\n");
  const widest = Math.max(
    ...lines.map((l) =>
      measure ? measure(l, obj.style.fontSize) : l.length * obj.style.fontSize * CHAR_WIDTH,
    ),
    obj.style.fontSize * CHAR_WIDTH,
  );
  return { width: widest, height: lines.length * obj.style.fontSize * LINE_HEIGHT };
}

function boundsOfPoints(points: Point[]): Rect {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Bounding box of an object (without stroke width). */
export function bounds(obj: Annotation): Rect {
  switch (obj.type) {
    case "arrow":
    case "ruler":
      return normalize(obj.start, obj.end);
    case "rect":
    case "ellipse":
    case "blur":
    case "redact":
      return obj.rect;
    case "pen":
    case "highlighter":
      return boundsOfPoints(obj.points);
    case "text": {
      const s = textSize(obj);
      return { x: obj.at.x, y: obj.at.y, ...s };
    }
    case "step": {
      const r = stepRadius(obj.style.fontSize);
      return { x: obj.at.x - r, y: obj.at.y - r, width: 2 * r, height: 2 * r };
    }
  }
}

/** Distance from `p` to the segment a–b. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function insideRect(p: Point, r: Rect, pad = 0): boolean {
  return (
    p.x >= r.x - pad &&
    p.x <= r.x + r.width + pad &&
    p.y >= r.y - pad &&
    p.y <= r.y + r.height + pad
  );
}

/** True when `p` touches the object. `tolerance` is extra slack in device pixels. */
export function hits(obj: Annotation, p: Point, tolerance: number): boolean {
  const reach = obj.style.width / 2 + tolerance;
  switch (obj.type) {
    case "arrow":
    case "ruler":
      return distanceToSegment(p, obj.start, obj.end) <= reach;
    case "pen":
    case "highlighter": {
      if (obj.points.length === 1)
        return Math.hypot(p.x - obj.points[0].x, p.y - obj.points[0].y) <= reach;
      for (let i = 1; i < obj.points.length; i++) {
        if (distanceToSegment(p, obj.points[i - 1], obj.points[i]) <= reach) return true;
      }
      return false;
    }
    case "rect": {
      const r = obj.rect;
      if (!insideRect(p, r, reach)) return false;
      // On the outline only, so objects drawn inside stay reachable.
      return !insideRect(p, {
        x: r.x + reach,
        y: r.y + reach,
        width: r.width - 2 * reach,
        height: r.height - 2 * reach,
      });
    }
    case "ellipse": {
      const { x, y, width, height } = obj.rect;
      const rx = width / 2;
      const ry = height / 2;
      if (rx <= 0 || ry <= 0) return insideRect(p, obj.rect, reach);
      const cx = x + rx;
      const cy = y + ry;
      // Normalised radial distance; the outline is at 1.
      const d = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
      return Math.abs(d - 1) * Math.min(rx, ry) <= reach;
    }
    case "blur":
    case "redact":
    case "text":
      return insideRect(p, bounds(obj), tolerance);
    case "step": {
      const r = stepRadius(obj.style.fontSize);
      return Math.hypot(p.x - obj.at.x, p.y - obj.at.y) <= r + tolerance;
    }
  }
}

/** Topmost object under `p` (last in the list is on top). */
export function topmostAt(objects: Annotation[], p: Point, tolerance: number): Annotation | null {
  for (let i = objects.length - 1; i >= 0; i--) {
    if (hits(objects[i], p, tolerance)) return objects[i];
  }
  return null;
}

function shift(p: Point, dx: number, dy: number): Point {
  return { x: p.x + dx, y: p.y + dy };
}

/** The same object moved by (dx, dy). */
export function translate<T extends Annotation>(obj: T, dx: number, dy: number): T {
  switch (obj.type) {
    case "arrow":
    case "ruler":
      return { ...obj, start: shift(obj.start, dx, dy), end: shift(obj.end, dx, dy) };
    case "rect":
    case "ellipse":
    case "blur":
    case "redact":
      return { ...obj, rect: { ...obj.rect, x: obj.rect.x + dx, y: obj.rect.y + dy } };
    case "pen":
    case "highlighter":
      return { ...obj, points: obj.points.map((p) => shift(p, dx, dy)) };
    case "text":
    case "step":
      return { ...obj, at: shift(obj.at, dx, dy) };
  }
  return obj;
}

/** Handles an object offers when selected. Text and steps scale from their corners. */
export function handlesOf(obj: Annotation): HandleId[] {
  switch (obj.type) {
    case "arrow":
    case "ruler":
      return ["start", "end"];
    case "text":
    case "step":
      return ["nw", "ne", "se", "sw"];
    default:
      return ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  }
}

/** Position of a handle. */
export function handlePosition(obj: Annotation, handle: HandleId): Point {
  if (obj.type === "arrow" || obj.type === "ruler") {
    if (handle === "start") return obj.start;
    if (handle === "end") return obj.end;
  }
  const b = bounds(obj);
  const xs: Record<string, number> = { w: b.x, e: b.x + b.width };
  const ys: Record<string, number> = { n: b.y, s: b.y + b.height };
  const x = xs[handle.replace(/[ns]/, "")] ?? b.x + b.width / 2;
  const y = ys[handle.replace(/[ew]/, "")] ?? b.y + b.height / 2;
  return { x, y };
}

/** Handle of the selected object under `p`, if any. */
export function handleAt(obj: Annotation, p: Point, tolerance: number): HandleId | null {
  for (const h of handlesOf(obj)) {
    const hp = handlePosition(obj, h);
    if (Math.abs(p.x - hp.x) <= tolerance && Math.abs(p.y - hp.y) <= tolerance) return h;
  }
  return null;
}

/** New bounds when dragging a box handle of `b` to `p` (flips past the opposite edge). */
function resizeBox(b: Rect, handle: Handle, p: Point): Rect {
  let x1 = b.x;
  let y1 = b.y;
  let x2 = b.x + b.width;
  let y2 = b.y + b.height;
  if (handle.includes("w")) x1 = p.x;
  if (handle.includes("e")) x2 = p.x;
  if (handle.includes("n")) y1 = p.y;
  if (handle.includes("s")) y2 = p.y;
  return normalize({ x: x1, y: y1 }, { x: x2, y: y2 });
}

/** Map a point from one box to another (for scaling strokes). */
function mapPoint(p: Point, from: Rect, to: Rect): Point {
  const sx = from.width === 0 ? 1 : to.width / from.width;
  const sy = from.height === 0 ? 1 : to.height / from.height;
  return { x: to.x + (p.x - from.x) * sx, y: to.y + (p.y - from.y) * sy };
}

/** The object with `handle` dragged to `p`. */
export function resizeObject<T extends Annotation>(obj: T, handle: HandleId, p: Point): T {
  switch (obj.type) {
    case "arrow":
    case "ruler":
      if (handle === "start") return { ...obj, start: p };
      if (handle === "end") return { ...obj, end: p };
      return obj;
    case "rect":
    case "ellipse":
    case "blur":
    case "redact":
      if (handle === "start" || handle === "end") return obj;
      return { ...obj, rect: resizeBox(obj.rect, handle, p) };
    case "pen":
    case "highlighter": {
      if (handle === "start" || handle === "end") return obj;
      const from = bounds(obj);
      const to = resizeBox(from, handle, p);
      return { ...obj, points: obj.points.map((q) => mapPoint(q, from, to)) };
    }
    case "text":
    case "step":
      return scaleFromCorner(obj, handle, p) as T;
    default:
      return obj;
  }
}

/** Smallest and largest font size a corner drag can give, in device pixels. */
export const MIN_SCALED_FONT = 4;
export const MAX_SCALED_FONT = 2000;

/**
 * Text and steps: dragging a corner scales the font size (they keep their
 * shape); the opposite corner stays where it is.
 */
function scaleFromCorner<T extends TextObject | StepObject>(obj: T, handle: HandleId, p: Point): T {
  if (handle !== "nw" && handle !== "ne" && handle !== "se" && handle !== "sw") return obj;
  const b = bounds(obj);
  const west = handle.endsWith("w");
  const north = handle.startsWith("n");
  const ax = west ? b.x + b.width : b.x; // fixed corner
  const ay = north ? b.y + b.height : b.y;
  const k = Math.max(Math.abs(p.x - ax) / b.width, Math.abs(p.y - ay) / b.height);
  const fontSize = Math.min(
    MAX_SCALED_FONT,
    Math.max(MIN_SCALED_FONT, Math.round(obj.style.fontSize * k)),
  );
  const sized = { ...obj, style: { ...obj.style, fontSize } } as T;
  const nb = bounds(sized);
  const x = west ? ax - nb.width : ax;
  const y = north ? ay - nb.height : ay;
  return translate(sized, x - nb.x, y - nb.y);
}

/** Snap `end` so the line from `start` is horizontal, vertical or 45° (Shift). */
export function constrainLine(start: Point, end: Point): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const angle = Math.atan2(dy, dx);
  const step = Math.PI / 4;
  const snapped = Math.round(angle / step) * step;
  const len = Math.hypot(dx, dy);
  return {
    x: Math.round(start.x + Math.cos(snapped) * len),
    y: Math.round(start.y + Math.sin(snapped) * len),
  };
}

/** Rectangle from a drag; with `square`, width and height are equal (Shift). */
export function boxFromDrag(start: Point, end: Point, square: boolean): Rect {
  if (!square) return normalize(start, end);
  const size = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y));
  return normalize(start, {
    x: start.x + Math.sign(end.x - start.x || 1) * size,
    y: start.y + Math.sign(end.y - start.y || 1) * size,
  });
}
