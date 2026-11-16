import { useEffect, useRef } from "react";
import { placeLoupe } from "../../overlay/placement";
import type { Point, Size } from "../../overlay/selection";

/** Device pixels shown across the loupe (odd, so one pixel is the centre). */
export const LOUPE_PIXELS = 15;
/** Size of the zoomed area in CSS pixels. */
export const LOUPE_SIZE = 120;
const CAPTION_HEIGHT = 24;

interface Props {
  /** Cursor in CSS pixels (for placement). */
  cursor: Point;
  /** Pixel under the cursor, in device pixels of the frame. */
  pixel: Point;
  /** The full frame in device pixels, or null while it is not loaded yet. */
  source: CanvasImageSource | null;
  viewport: Size;
}

/** Zoomed view of the pixels around the cursor, with a centre marker and coordinates. */
export function Loupe({ cursor, pixel, source, viewport }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = { width: LOUPE_SIZE, height: LOUPE_SIZE + CAPTION_HEIGHT };
  const pos = placeLoupe(cursor, size, viewport);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = LOUPE_SIZE * dpr;
    canvas.height = LOUPE_SIZE * dpr;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#2c2c2e";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const half = Math.floor(LOUPE_PIXELS / 2);
    if (source) {
      ctx.drawImage(
        source,
        pixel.x - half,
        pixel.y - half,
        LOUPE_PIXELS,
        LOUPE_PIXELS,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    }
    // Centre marker: outline of the pixel under the cursor.
    const cell = canvas.width / LOUPE_PIXELS;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeStyle = "#ffffff";
    ctx.strokeRect(half * cell, half * cell, cell, cell);
    ctx.strokeStyle = "#000000";
    ctx.strokeRect(
      half * cell - ctx.lineWidth,
      half * cell - ctx.lineWidth,
      cell + 2 * ctx.lineWidth,
      cell + 2 * ctx.lineWidth,
    );
  }, [pixel.x, pixel.y, source]);

  return (
    <div className="loupe" style={{ left: pos.x, top: pos.y }} aria-hidden="true">
      <canvas ref={canvasRef} style={{ width: LOUPE_SIZE, height: LOUPE_SIZE }} />
      <div className="loupe-caption" data-testid="loupe-coordinates">
        {Math.round(pixel.x)}, {Math.round(pixel.y)}
      </div>
    </div>
  );
}
