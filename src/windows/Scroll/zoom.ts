// Zoom steps of the scrolling capture editor (pure, unit-tested).

/** Zoom steps of the document view. */
export const ZOOMS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
export const MIN_ZOOM = ZOOMS[0];
export const MAX_ZOOM = ZOOMS[ZOOMS.length - 1];
/** Room for the docked toolbar above the image, CSS pixels. */
export const TOP_GAP = 64;
/** Margin left, right and below the image, CSS pixels. */
export const SIDE_GAP = 24;

/** Next zoom step up (`dir` 1) or down (-1) from `zoom`. */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOMS.find((z) => z > zoom + 1e-6) ?? MAX_ZOOM;
  return [...ZOOMS].reverse().find((z) => z < zoom - 1e-6) ?? MIN_ZOOM;
}

/** Zoom that fits the image width into the window (never above 100 %). */
export function fitZoom(imageCssWidth: number, viewportWidth: number): number {
  const room = Math.max(100, viewportWidth - 2 * SIDE_GAP);
  return Math.max(MIN_ZOOM, Math.min(1, room / imageCssWidth));
}

/** Keep `zoom` within the allowed range. */
export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * Where the zoomed image sits in the scroll view: centred when it is smaller
 * than the window, else at the margins (the toolbar keeps `TOP_GAP` free).
 */
export function contentOffset(
  width: number,
  height: number,
  viewWidth: number,
  viewHeight: number,
): { left: number; top: number } {
  return {
    left: Math.max(SIDE_GAP, (viewWidth - width) / 2),
    top: TOP_GAP + Math.max(0, (viewHeight - TOP_GAP - SIDE_GAP - height) / 2),
  };
}
