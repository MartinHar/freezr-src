// Export: crop the frozen frame to the selection and draw the annotations on
// top with the editor's own renderer (SPEC F10, §6 export fidelity).
//
// Runs in the overlay webview, where the frame pixels and the renderer already
// are. The result is raw RGBA, sent to Rust as a binary IPC body (no base64);
// Rust encodes PNG / JPG and writes the file or the clipboard.

import { renderAnnotations, type ScratchCanvas } from "./render";
import type { Annotation, Rect } from "./types";

/** A canvas that holds the full frozen frame (device pixels). */
export interface PixelCanvas extends ScratchCanvas {
  width: number;
  height: number;
}

export interface FlattenOptions {
  /** Device pixels per logical pixel. */
  scale: number;
  includeRulers: boolean;
  /** Makes canvases (tests pass a Node canvas; default: `document`). */
  createCanvas?: (width: number, height: number) => ScratchCanvas;
}

/** A flattened image: tightly packed RGBA rows, `width * height * 4` bytes. */
export interface FlatImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function documentCanvas(width: number, height: number): ScratchCanvas {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** The selection as whole device pixels inside the frame. */
export function exportRect(selection: Rect, frame: { width: number; height: number }): Rect {
  const x = Math.max(0, Math.min(Math.round(selection.x), frame.width));
  const y = Math.max(0, Math.min(Math.round(selection.y), frame.height));
  return {
    x,
    y,
    width: Math.max(0, Math.min(Math.round(selection.width), frame.width - x)),
    height: Math.max(0, Math.min(Math.round(selection.height), frame.height - y)),
  };
}

/**
 * Crop `source` to `selection` at full device-pixel resolution and bake the
 * annotations in. Blur and redact are drawn over the real pixels, so the
 * original pixels under them are not in the output at all.
 */
export function flatten(
  source: PixelCanvas,
  selection: Rect,
  objects: Annotation[],
  opts: FlattenOptions,
): FlatImage {
  const rect = exportRect(selection, source);
  if (rect.width === 0 || rect.height === 0) throw new Error("The selection is empty.");
  const make = opts.createCanvas ?? documentCanvas;
  const sourceCtx = source.getContext("2d");
  const out = make(rect.width, rect.height);
  const ctx = out.getContext("2d");
  if (!sourceCtx || !ctx) throw new Error("No 2D canvas context.");

  // Copy the pixels exactly (putImageData does no scaling or blending).
  ctx.putImageData(sourceCtx.getImageData(rect.x, rect.y, rect.width, rect.height), 0, 0);

  // Annotations are in frame coordinates; shift them so the selection is at 0,0.
  // Anything outside the selection falls off the canvas.
  ctx.save();
  ctx.translate(-rect.x, -rect.y);
  renderAnnotations(ctx, objects, {
    source: source as unknown as CanvasImageSource,
    scale: opts.scale,
    includeRulers: opts.includeRulers,
    createCanvas: make,
  });
  ctx.restore();

  const data = ctx.getImageData(0, 0, rect.width, rect.height).data;
  return { width: rect.width, height: rect.height, data };
}
