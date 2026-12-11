// Flatten tests on a real (Node) canvas, so pixels can be compared exactly.
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";
import { exportRect, flatten, type PixelCanvas } from "./flatten";
import type { ScratchCanvas } from "./render";
import type { Annotation, Rect, Style } from "./types";

const make = (w: number, h: number) => createCanvas(w, h) as unknown as ScratchCanvas;
const STYLE: Style = { color: "#ff0000", width: 4, fontSize: 24 };

/** A frame where every pixel has a different, known colour. */
function frame(width = 200, height = 120): PixelCanvas {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      img.data[i] = (x * 7) & 255;
      img.data[i + 1] = (y * 13) & 255;
      img.data[i + 2] = (x * y) & 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas as unknown as PixelCanvas;
}

function sourcePixel(src: PixelCanvas, x: number, y: number): number[] {
  return Array.from(src.getContext("2d")!.getImageData(x, y, 1, 1).data);
}

function outPixel(out: { width: number; data: Uint8ClampedArray }, x: number, y: number) {
  const i = (y * out.width + x) * 4;
  return Array.from(out.data.slice(i, i + 4));
}

const opts = { scale: 2, includeRulers: true, createCanvas: make };
const SEL: Rect = { x: 30, y: 20, width: 120, height: 80 };

describe("flatten", () => {
  it("has the selection's device-pixel size", () => {
    const out = flatten(frame(), SEL, [], opts);
    expect(out.width).toBe(120);
    expect(out.height).toBe(80);
    expect(out.data.length).toBe(120 * 80 * 4);
  });

  it("keeps unannotated pixels identical to the source", () => {
    const src = frame();
    const arrow: Annotation = {
      id: "a",
      type: "arrow",
      style: STYLE,
      start: { x: 40, y: 30 },
      end: { x: 60, y: 40 },
    };
    const out = flatten(src, SEL, [arrow], opts);
    // Far from the arrow: exact match, pixel for pixel.
    for (let y = 40; y < 80; y++) {
      for (let x = 60; x < 120; x++) {
        expect(outPixel(out, x, y)).toEqual(sourcePixel(src, SEL.x + x, SEL.y + y));
      }
    }
    // Under the arrow: changed.
    expect(outPixel(out, 20, 15)).not.toEqual(sourcePixel(src, 50, 35));
  });

  it("bakes a redact in: every pixel under it is black", () => {
    const src = frame();
    const redact: Annotation = {
      id: "r",
      type: "redact",
      style: STYLE,
      rect: { x: 50.4, y: 30.6, width: 40.2, height: 20.1 },
    };
    const out = flatten(src, SEL, [redact], opts);
    // Snapped outward to whole pixels: 50..91 × 30..51 in the frame.
    for (let y = 10; y < 31; y++) {
      for (let x = 20; x < 61; x++) expect(outPixel(out, x, y)).toEqual([0, 0, 0, 255]);
    }
    expect(outPixel(out, 61, 10)).toEqual(sourcePixel(src, 91, 30));
  });

  it("bakes a blur in: the pixels under it differ from the source", () => {
    const src = frame();
    const blur: Annotation = {
      id: "b",
      type: "blur",
      style: STYLE,
      rect: { x: 40, y: 30, width: 80, height: 40 },
    };
    const out = flatten(src, SEL, [blur], opts);
    // Pixelated in 20 px blocks: inside a block every pixel has the same colour.
    expect(outPixel(out, 10, 10)).toEqual(outPixel(out, 29, 29));
    // Source pixels inside one block all differ, so at most one per block can
    // keep its original value by chance.
    let same = 0;
    for (let y = 10; y < 50; y++) {
      for (let x = 10; x < 90; x++) {
        if (outPixel(out, x, y).join() === sourcePixel(src, SEL.x + x, SEL.y + y).join()) same++;
      }
    }
    expect(same).toBeLessThanOrEqual((80 / 20) * (40 / 20));
    // Outside the blur: unchanged.
    expect(outPixel(out, 100, 5)).toEqual(sourcePixel(src, 130, 25));
  });

  it("blur holds no detail: different text under it gives the same pixels", () => {
    const rect = { x: 40, y: 30, width: 80, height: 40 };
    const blur: Annotation = { id: "b", type: "blur", style: STYLE, rect };
    // The same amount of ink in different places, like two different numbers.
    const withInk = (xs: number[]) => {
      const canvas = createCanvas(200, 120);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 200, 120);
      ctx.fillStyle = "#000000";
      for (const x of xs) ctx.fillRect(x, 40, 5, 20);
      return flatten(canvas as unknown as PixelCanvas, SEL, [blur], opts);
    };
    const one = withInk([45, 60, 75]);
    const two = withInk([55, 90, 110]);
    expect(one.data.every((v, i) => v === two.data[i])).toBe(true);
    // It still looks like a mosaic, not one flat colour.
    const colors = new Set<string>();
    for (let y = 10; y < 50; y += 20)
      for (let x = 10; x < 90; x += 20) colors.add(outPixel(one, x, y).join());
    expect(colors.size).toBeGreaterThan(3);
  });

  it("leaves rulers out when the export setting is off", () => {
    const src = frame();
    const ruler: Annotation = {
      id: "m",
      type: "ruler",
      style: STYLE,
      start: { x: 40, y: 50 },
      end: { x: 140, y: 50 },
    };
    const without = flatten(src, SEL, [ruler], { ...opts, includeRulers: false });
    const plain = flatten(src, SEL, [], opts);
    expect(Array.from(without.data)).toEqual(Array.from(plain.data));
    const withRuler = flatten(src, SEL, [ruler], opts);
    expect(Array.from(withRuler.data)).not.toEqual(Array.from(plain.data));
  });

  it("rejects an empty selection", () => {
    expect(() => flatten(frame(), { x: 10, y: 10, width: 0, height: 5 }, [], opts)).toThrow();
  });
});

describe("exportRect", () => {
  it("rounds to whole pixels and stays inside the frame", () => {
    expect(
      exportRect({ x: 10.4, y: 5.6, width: 20.2, height: 10.5 }, { width: 100, height: 100 }),
    ).toEqual({ x: 10, y: 6, width: 20, height: 11 });
    expect(
      exportRect({ x: 90, y: 95, width: 50, height: 50 }, { width: 100, height: 100 }),
    ).toEqual({ x: 90, y: 95, width: 10, height: 5 });
  });
});
