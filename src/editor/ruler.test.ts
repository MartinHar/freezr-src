import { describe, expect, it } from "vitest";
import { measure, rulerLabel, snapRuler } from "./ruler";

describe("snapRuler", () => {
  it("snaps to horizontal within 5°", () => {
    // 4° off horizontal.
    expect(snapRuler({ x: 0, y: 0 }, { x: 100, y: 7 })).toEqual({ x: 100, y: 0 });
    expect(snapRuler({ x: 100, y: 0 }, { x: 0, y: -7 })).toEqual({ x: 0, y: 0 });
  });

  it("snaps to vertical within 5°", () => {
    expect(snapRuler({ x: 0, y: 0 }, { x: 7, y: 100 })).toEqual({ x: 0, y: 100 });
    expect(snapRuler({ x: 0, y: 100 }, { x: -7, y: 0 })).toEqual({ x: 0, y: 0 });
  });

  it("leaves other angles alone", () => {
    // ~6.8° off horizontal.
    expect(snapRuler({ x: 0, y: 0 }, { x: 100, y: 12 })).toEqual({ x: 100, y: 12 });
    expect(snapRuler({ x: 0, y: 0 }, { x: 100, y: 100 })).toEqual({ x: 100, y: 100 });
  });
});

describe("measure and label", () => {
  it("at 1x, device and logical pixels are the same", () => {
    expect(measure({ x: 0, y: 0 }, { x: 300, y: 400 }, 1).logical.distance).toBe(500);
    expect(rulerLabel({ x: 0, y: 0 }, { x: 240, y: 0 }, 1)).toBe("240 px · Δx 240 · Δy 0");
  });

  it("at 2x, reports logical and device pixels", () => {
    const m = measure({ x: 0, y: 0 }, { x: 480, y: 0 }, 2);
    expect(m.device.distance).toBe(480);
    expect(m.logical.distance).toBe(240);
    expect(rulerLabel({ x: 0, y: 0 }, { x: 480, y: 0 }, 2)).toBe(
      "240 px @2x (480 device px) · Δx 240 · Δy 0",
    );
  });

  it("at 1.25x, shows one decimal where needed", () => {
    expect(rulerLabel({ x: 0, y: 0 }, { x: 300, y: 0 }, 1.25)).toBe(
      "240 px @1.3x (300 device px) · Δx 240 · Δy 0",
    );
    const m = measure({ x: 0, y: 0 }, { x: 101, y: 0 }, 1.25);
    expect(m.logical.distance).toBeCloseTo(80.8);
    expect(rulerLabel({ x: 0, y: 0 }, { x: 101, y: 0 }, 1.25)).toContain("80.8 px");
  });

  it("uses absolute deltas for diagonal lines", () => {
    expect(rulerLabel({ x: 300, y: 400 }, { x: 0, y: 0 }, 1)).toBe("500 px · Δx 300 · Δy 400");
  });
});
