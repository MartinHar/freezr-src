// Where floating UI goes around a selection. Pure functions in CSS pixels of
// one overlay window (the display's viewport).

import type { Point, Rect, Size } from "./selection";

/** Space between the selection and the toolbar / label. */
export const GAP = 8;
/** Minimum distance from the screen edge. */
export const MARGIN = 8;

export interface Placement {
  x: number;
  y: number;
}

export type ToolbarSide = "below" | "above" | "inside";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Annotation toolbar (SPEC §4a rule 3): below the selection by default, above
 * when there is no room below, never off-screen and never covering the
 * selection. Only when neither fits (selection fills the screen) does it go
 * inside, at the bottom. Right-aligned with the selection, because the primary
 * actions sit at the right end.
 */
export function placeToolbar(
  selection: Rect,
  toolbar: Size,
  viewport: Size,
): Placement & { side: ToolbarSide } {
  const x = clamp(
    selection.x + selection.width - toolbar.width,
    MARGIN,
    viewport.width - toolbar.width - MARGIN,
  );
  const bottom = selection.y + selection.height;

  const below = bottom + GAP;
  if (below + toolbar.height + MARGIN <= viewport.height) return { x, y: below, side: "below" };

  const above = selection.y - GAP - toolbar.height;
  if (above >= MARGIN) return { x, y: above, side: "above" };

  const inside = clamp(
    bottom - GAP - toolbar.height,
    MARGIN,
    viewport.height - toolbar.height - MARGIN,
  );
  return { x, y: inside, side: "inside" };
}

/**
 * Dimensions label: above the top-left corner of the selection, or just inside
 * it when there is no room above. Always fully on screen.
 */
export function placeLabel(
  selection: Rect,
  label: Size,
  viewport: Size,
): Placement & { inside: boolean } {
  const x = clamp(selection.x, 0, viewport.width - label.width);
  const above = selection.y - GAP / 2 - label.height;
  if (above >= 0) return { x, y: above, inside: false };
  const y = clamp(selection.y + GAP / 2, 0, viewport.height - label.height);
  return { x: clamp(selection.x + GAP / 2, 0, viewport.width - label.width), y, inside: true };
}

/** Distance between the cursor and the loupe. */
export const LOUPE_OFFSET = 24;

/**
 * Loupe next to the cursor: below-right by default, flipped to the left
 * and/or above near the right and bottom edges.
 */
export function placeLoupe(cursor: Point, loupe: Size, viewport: Size): Placement {
  let x = cursor.x + LOUPE_OFFSET;
  if (x + loupe.width > viewport.width) x = cursor.x - LOUPE_OFFSET - loupe.width;
  let y = cursor.y + LOUPE_OFFSET;
  if (y + loupe.height > viewport.height) y = cursor.y - LOUPE_OFFSET - loupe.height;
  return {
    x: clamp(x, 0, viewport.width - loupe.width),
    y: clamp(y, 0, viewport.height - loupe.height),
  };
}

/** True when two rectangles overlap. */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export type PopoverSide = "below" | "above";

/**
 * Popover next to a toolbar button: on the preferred side when it fits,
 * otherwise on the side with more room; shifted sideways to stay on screen.
 * `shiftX` is the offset from being centred on the anchor.
 */
export function placePopover(
  anchor: Rect,
  popover: Size,
  viewport: Size,
  preferred: PopoverSide,
): { side: PopoverSide; shiftX: number } {
  const roomBelow = viewport.height - (anchor.y + anchor.height) - GAP - MARGIN;
  const roomAbove = anchor.y - GAP - MARGIN;
  const fitsBelow = popover.height <= roomBelow;
  const fitsAbove = popover.height <= roomAbove;
  let side: PopoverSide;
  if (preferred === "below")
    side = fitsBelow || (!fitsAbove && roomBelow >= roomAbove) ? "below" : "above";
  else side = fitsAbove || (!fitsBelow && roomAbove >= roomBelow) ? "above" : "below";

  const centred = anchor.x + anchor.width / 2 - popover.width / 2;
  const x = clamp(centred, MARGIN, viewport.width - popover.width - MARGIN);
  return { side, shiftX: x - centred };
}

/** Radial toolbar: radius of the disc around the round button (180 px wide). */
export const RADIAL_RADIUS = 90;
/** Arc toolbar: how far the half ring reaches from the round button. */
export const ARC_REACH = 128;
/** Radius of the round button (40 px). */
export const HUB_RADIUS = 20;

/** Which way the arc opens, away from the selection. */
export type ArcDirection = "down" | "up" | "right" | "left";

export interface RingPlacement {
  /** Centre of the round button. */
  x: number;
  y: number;
  /** Arc: the side it opens to. Radial: the side of the selection it sits on. */
  side: ArcDirection | "inside";
}

/**
 * Radial toolbar (Settings → Toolbar): the round button with its 180 px disc
 * goes right of the selection, near the bottom corner (where Copy / Save
 * usually are), else left, below, above; inside the bottom-right corner only
 * when nothing else fits. The disc never covers the selection otherwise.
 */
export function placeRadial(selection: Rect, viewport: Size): RingPlacement {
  const r = RADIAL_RADIUS;
  const right = selection.x + selection.width;
  const bottom = selection.y + selection.height;
  const cy = clamp(bottom - r, r + MARGIN, viewport.height - r - MARGIN);
  const cx = clamp(right - r, r + MARGIN, viewport.width - r - MARGIN);
  if (right + GAP + 2 * r + MARGIN <= viewport.width)
    return { x: right + GAP + r, y: cy, side: "right" };
  if (selection.x - GAP - 2 * r >= MARGIN) return { x: selection.x - GAP - r, y: cy, side: "left" };
  if (bottom + GAP + 2 * r + MARGIN <= viewport.height)
    return { x: cx, y: bottom + GAP + r, side: "down" };
  if (selection.y - GAP - 2 * r >= MARGIN) return { x: cx, y: selection.y - GAP - r, side: "up" };
  return {
    x: clamp(right - GAP - r, r + MARGIN, viewport.width - r - MARGIN),
    y: clamp(bottom - GAP - r, r + MARGIN, viewport.height - r - MARGIN),
    side: "inside",
  };
}

/**
 * Arc toolbar (Settings → Toolbar): the round button sits just outside the
 * selection and the half ring opens away from it: below (centred on the
 * selection) by default, else above, right, left. When the selection fills
 * the screen it goes inside the bottom edge and opens upward.
 */
export function placeArc(selection: Rect, viewport: Size): RingPlacement {
  const reach = ARC_REACH;
  const hub = HUB_RADIUS;
  const right = selection.x + selection.width;
  const bottom = selection.y + selection.height;
  const cx = clamp(
    selection.x + selection.width / 2,
    reach + MARGIN,
    viewport.width - reach - MARGIN,
  );
  const cy = clamp(
    selection.y + selection.height / 2,
    reach + MARGIN,
    viewport.height - reach - MARGIN,
  );
  if (bottom + GAP + hub + reach + MARGIN <= viewport.height)
    return { x: cx, y: bottom + GAP + hub, side: "down" };
  if (selection.y - GAP - hub - reach >= MARGIN)
    return { x: cx, y: selection.y - GAP - hub, side: "up" };
  if (right + GAP + hub + reach + MARGIN <= viewport.width)
    return { x: right + GAP + hub, y: cy, side: "right" };
  if (selection.x - GAP - hub - reach >= MARGIN)
    return { x: selection.x - GAP - hub, y: cy, side: "left" };
  return {
    x: cx,
    y: clamp(bottom - GAP - hub, reach + MARGIN, viewport.height - hub - MARGIN),
    side: "inside",
  };
}

/**
 * Where a ring button's tooltip goes: outward from the round button (below
 * the lower buttons, above the upper ones), and for buttons on the far left or
 * right of the ring it grows inward, so it never leaves the screen.
 */
export function tipSide(angle: number): { v: "above" | "below"; h: "start" | "center" | "end" } {
  const rad = (angle * Math.PI) / 180;
  const v = Math.sin(rad) > 0.05 ? "below" : "above";
  const cos = Math.cos(rad);
  const h = cos < -0.5 ? "start" : cos > 0.5 ? "end" : "center";
  return { v, h };
}
