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
