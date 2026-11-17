import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  SIDE_GAP,
  TOP_GAP,
  clampZoom,
  contentOffset,
  fitZoom,
  stepZoom,
} from "./zoom";

describe("zoom", () => {
  it("steps up and down through the zoom levels", () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.75);
    // From an in-between zoom (pinch) to the next step in that direction.
    expect(stepZoom(0.8, 1)).toBe(1);
    expect(stepZoom(0.8, -1)).toBe(0.75);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });

  it("fits the width but never enlarges", () => {
    expect(fitZoom(800, 1280)).toBe(1);
    expect(fitZoom(2448, 1272)).toBe(0.5);
    expect(fitZoom(100_000, 1280)).toBe(MIN_ZOOM);
  });

  it("clamps pinch zoom", () => {
    expect(clampZoom(10)).toBe(MAX_ZOOM);
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(1.1)).toBe(1.1);
  });
});

describe("contentOffset", () => {
  it("centres an image smaller than the window, below the toolbar gap", () => {
    // 1000 x 800 window, 400 x 200 image.
    const o = contentOffset(400, 200, 1000, 800);
    expect(o.left).toBe(300);
    expect(o.top).toBe(TOP_GAP + (800 - TOP_GAP - SIDE_GAP - 200) / 2);
  });

  it("keeps the margins when the image is bigger than the window", () => {
    expect(contentOffset(3000, 5000, 1000, 800)).toEqual({ left: SIDE_GAP, top: TOP_GAP });
  });
});
