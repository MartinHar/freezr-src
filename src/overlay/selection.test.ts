import { describe, expect, it } from "vitest";
import {
  HANDLES,
  MIN_SIZE,
  createFromDrag,
  cursorFor,
  finalize,
  hitTest,
  isDrag,
  move,
  normalize,
  resize,
  selectAll,
  toCss,
  toDevice,
  type Handle,
  type Rect,
} from "./selection";

const BOUNDS = { width: 1000, height: 800 };
const R: Rect = { x: 100, y: 100, width: 200, height: 100 };

describe("normalize and create", () => {
  it("handles drags in every direction", () => {
    const expected = { x: 10, y: 20, width: 30, height: 40 };
    expect(normalize({ x: 10, y: 20 }, { x: 40, y: 60 })).toEqual(expected);
    expect(normalize({ x: 40, y: 60 }, { x: 10, y: 20 })).toEqual(expected);
    expect(normalize({ x: 40, y: 20 }, { x: 10, y: 60 })).toEqual(expected);
    expect(normalize({ x: 10, y: 60 }, { x: 40, y: 20 })).toEqual(expected);
  });

  it("clamps a drag that leaves the display", () => {
    expect(createFromDrag({ x: 900, y: 700 }, { x: 1500, y: -50 }, BOUNDS)).toEqual({
      x: 900,
      y: 0,
      width: 100,
      height: 700,
    });
  });

  it("rounds to whole device pixels", () => {
    expect(createFromDrag({ x: 10.4, y: 10.6 }, { x: 20.5, y: 30.2 }, BOUNDS)).toEqual({
      x: 10,
      y: 11,
      width: 11,
      height: 19,
    });
  });

  it("tells a click from a drag", () => {
    expect(isDrag({ x: 0, y: 0 }, { x: 1, y: 1 })).toBe(false);
    expect(isDrag({ x: 0, y: 0 }, { x: 3, y: 0 })).toBe(true);
  });
});

describe("finalize", () => {
  it("grows a tiny selection to the minimum size", () => {
    expect(finalize({ x: 50, y: 50, width: 1, height: 0 }, BOUNDS)).toEqual({
      x: 50,
      y: 50,
      width: MIN_SIZE,
      height: MIN_SIZE,
    });
  });

  it("keeps the minimum size at the far edge by growing inwards", () => {
    expect(finalize({ x: 999, y: 799, width: 1, height: 1 }, BOUNDS)).toEqual({
      x: 1000 - MIN_SIZE,
      y: 800 - MIN_SIZE,
      width: MIN_SIZE,
      height: MIN_SIZE,
    });
  });

  it("cuts a selection that sticks out of the display", () => {
    expect(finalize({ x: 900, y: -10, width: 300, height: 100 }, BOUNDS)).toEqual({
      x: 900,
      y: 0,
      width: 100,
      height: 100,
    });
  });
});

describe("move", () => {
  it("moves and keeps the size", () => {
    expect(move(R, 10, -20, BOUNDS)).toEqual({ ...R, x: 110, y: 80 });
  });

  it("stops at every display edge", () => {
    expect(move(R, -500, -500, BOUNDS)).toEqual({ ...R, x: 0, y: 0 });
    expect(move(R, 5000, 5000, BOUNDS)).toEqual({ ...R, x: 800, y: 700 });
  });
});

describe("resize", () => {
  // Drag each handle 10 px outwards.
  const outwards: Record<Handle, [number, number, Rect]> = {
    nw: [90, 90, { x: 90, y: 90, width: 210, height: 110 }],
    n: [150, 90, { x: 100, y: 90, width: 200, height: 110 }],
    ne: [310, 90, { x: 100, y: 90, width: 210, height: 110 }],
    e: [310, 150, { x: 100, y: 100, width: 210, height: 100 }],
    se: [310, 210, { x: 100, y: 100, width: 210, height: 110 }],
    s: [150, 210, { x: 100, y: 100, width: 200, height: 110 }],
    sw: [90, 210, { x: 90, y: 100, width: 210, height: 110 }],
    w: [90, 150, { x: 90, y: 100, width: 210, height: 100 }],
  };

  for (const handle of HANDLES) {
    it(`resizes with the ${handle} handle`, () => {
      const [x, y, expected] = outwards[handle];
      expect(resize(R, handle, { x, y }, BOUNDS)).toEqual(expected);
    });
  }

  it("edge handles change one axis only", () => {
    expect(resize(R, "e", { x: 400, y: 0 }, BOUNDS)).toEqual({ ...R, width: 300 });
    expect(resize(R, "n", { x: 999, y: 50 }, BOUNDS)).toEqual({ ...R, y: 50, height: 150 });
  });

  it("flips when a handle is dragged past the opposite edge", () => {
    expect(resize(R, "e", { x: 50, y: 150 }, BOUNDS)).toEqual({ ...R, x: 50, width: 50 });
    expect(resize(R, "se", { x: 40, y: 60 }, BOUNDS)).toEqual({
      x: 40,
      y: 60,
      width: 60,
      height: 40,
    });
  });

  it("never gets smaller than the minimum size", () => {
    expect(resize(R, "e", { x: 101, y: 150 }, BOUNDS)).toEqual({ ...R, width: MIN_SIZE });
    expect(resize(R, "w", { x: 299, y: 150 }, BOUNDS)).toEqual({
      ...R,
      x: 300 - MIN_SIZE,
      width: MIN_SIZE,
    });
    expect(resize(R, "n", { x: 150, y: 200 }, BOUNDS)).toEqual({
      ...R,
      y: 200 - MIN_SIZE,
      height: MIN_SIZE,
    });
  });

  it("is clamped to the display", () => {
    expect(resize(R, "se", { x: 5000, y: 5000 }, BOUNDS)).toEqual({
      x: 100,
      y: 100,
      width: 900,
      height: 700,
    });
    expect(resize(R, "nw", { x: -50, y: -50 }, BOUNDS)).toEqual({
      x: 0,
      y: 0,
      width: 300,
      height: 200,
    });
  });
});

describe("hitTest", () => {
  it("finds every handle", () => {
    expect(hitTest(R, { x: 100, y: 100 }, 6)).toBe("nw");
    expect(hitTest(R, { x: 200, y: 98 }, 6)).toBe("n");
    expect(hitTest(R, { x: 303, y: 100 }, 6)).toBe("ne");
    expect(hitTest(R, { x: 300, y: 150 }, 6)).toBe("e");
    expect(hitTest(R, { x: 300, y: 200 }, 6)).toBe("se");
    expect(hitTest(R, { x: 200, y: 204 }, 6)).toBe("s");
    expect(hitTest(R, { x: 100, y: 200 }, 6)).toBe("sw");
    expect(hitTest(R, { x: 96, y: 150 }, 6)).toBe("w");
  });

  it("finds an edge away from its midpoint", () => {
    expect(hitTest(R, { x: 130, y: 101 }, 6)).toBe("n");
    expect(hitTest(R, { x: 299, y: 180 }, 6)).toBe("e");
  });

  it("finds the inside and the outside", () => {
    expect(hitTest(R, { x: 200, y: 150 }, 6)).toBe("inside");
    expect(hitTest(R, { x: 50, y: 50 }, 6)).toBeNull();
    expect(hitTest(R, { x: 500, y: 150 }, 6)).toBeNull();
  });

  it("maps results to cursors", () => {
    expect(cursorFor("nw")).toBe("nwse-resize");
    expect(cursorFor("ne")).toBe("nesw-resize");
    expect(cursorFor("n")).toBe("ns-resize");
    expect(cursorFor("w")).toBe("ew-resize");
    expect(cursorFor("inside")).toBe("move");
    expect(cursorFor(null)).toBe("crosshair");
  });
});

describe("helpers", () => {
  it("selects the whole display", () => {
    expect(selectAll(BOUNDS)).toEqual({ x: 0, y: 0, width: 1000, height: 800 });
  });

  it("converts between device and CSS pixels", () => {
    expect(toCss({ x: 200, y: 100, width: 50, height: 30 }, 2)).toEqual({
      x: 100,
      y: 50,
      width: 25,
      height: 15,
    });
    expect(toDevice({ x: 100.5, y: 10 }, 2)).toEqual({ x: 201, y: 20 });
    expect(toDevice({ x: 100, y: 10 }, 1.25)).toEqual({ x: 125, y: 12.5 });
  });
});
