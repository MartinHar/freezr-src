import { describe, expect, it } from "vitest";
import {
  GAP,
  LOUPE_OFFSET,
  MARGIN,
  overlaps,
  placeLabel,
  placeLoupe,
  placePopover,
  placeToolbar,
  placeArc,
  placeRadial,
  tipSide,
  ARC_REACH,
  HUB_RADIUS,
  RADIAL_RADIUS,
  type RingPlacement,
} from "./placement";
import type { Rect } from "./selection";

const VIEW = { width: 1440, height: 900 };
const TOOLBAR = { width: 400, height: 44 };

function toolbarRect(sel: Rect) {
  const p = placeToolbar(sel, TOOLBAR, VIEW);
  return { ...p, rect: { x: p.x, y: p.y, ...TOOLBAR } };
}

function onScreen(r: Rect) {
  return r.x >= 0 && r.y >= 0 && r.x + r.width <= VIEW.width && r.y + r.height <= VIEW.height;
}

describe("placeToolbar", () => {
  it("goes below the selection, right-aligned", () => {
    const sel = { x: 300, y: 200, width: 600, height: 300 };
    const { side, rect } = toolbarRect(sel);
    expect(side).toBe("below");
    expect(rect.y).toBe(500 + GAP);
    expect(rect.x + rect.width).toBe(900);
    expect(overlaps(rect, sel)).toBe(false);
  });

  it("goes above when there is no room below", () => {
    const sel = { x: 300, y: 400, width: 600, height: 480 };
    const { side, rect } = toolbarRect(sel);
    expect(side).toBe("above");
    expect(rect.y + rect.height).toBe(400 - GAP);
    expect(overlaps(rect, sel)).toBe(false);
  });

  it("stays on screen at the left edge", () => {
    const sel = { x: 0, y: 100, width: 100, height: 100 };
    const { rect } = toolbarRect(sel);
    expect(rect.x).toBe(MARGIN);
    expect(onScreen(rect)).toBe(true);
    expect(overlaps(rect, sel)).toBe(false);
  });

  it("stays on screen at the right edge", () => {
    const sel = { x: 1300, y: 100, width: 140, height: 100 };
    const { rect } = toolbarRect(sel);
    expect(rect.x + rect.width).toBeLessThanOrEqual(VIEW.width - MARGIN);
    expect(onScreen(rect)).toBe(true);
  });

  it("works at the top edge", () => {
    const sel = { x: 500, y: 0, width: 300, height: 50 };
    const { side, rect } = toolbarRect(sel);
    expect(side).toBe("below");
    expect(overlaps(rect, sel)).toBe(false);
  });

  it("works at the bottom edge", () => {
    const sel = { x: 500, y: 850, width: 300, height: 50 };
    const { side, rect } = toolbarRect(sel);
    expect(side).toBe("above");
    expect(onScreen(rect)).toBe(true);
    expect(overlaps(rect, sel)).toBe(false);
  });

  it("goes inside, on screen, only when the selection fills the screen", () => {
    const sel = { x: 0, y: 0, width: VIEW.width, height: VIEW.height };
    const { side, rect } = toolbarRect(sel);
    expect(side).toBe("inside");
    expect(onScreen(rect)).toBe(true);
    expect(rect.y + rect.height).toBe(VIEW.height - MARGIN);
  });

  it("never covers the selection when it fits above or below", () => {
    for (let y = 0; y <= VIEW.height - 100; y += 50) {
      for (const h of [20, 100, 400]) {
        if (y + h > VIEW.height) continue;
        const sel = { x: 200, y, width: 500, height: h };
        const { side, rect } = toolbarRect(sel);
        expect(onScreen(rect)).toBe(true);
        if (side !== "inside") expect(overlaps(rect, sel)).toBe(false);
      }
    }
  });
});

describe("placeLabel", () => {
  const LABEL = { width: 90, height: 22 };

  it("sits above the top-left corner", () => {
    expect(placeLabel({ x: 100, y: 100, width: 200, height: 100 }, LABEL, VIEW)).toEqual({
      x: 100,
      y: 100 - GAP / 2 - 22,
      inside: false,
    });
  });

  it("moves inside when there is no room above", () => {
    const p = placeLabel({ x: 100, y: 5, width: 200, height: 100 }, LABEL, VIEW);
    expect(p.inside).toBe(true);
    expect(p.y).toBe(5 + GAP / 2);
  });

  it("stays on screen at the right edge", () => {
    const p = placeLabel({ x: 1430, y: 300, width: 10, height: 10 }, LABEL, VIEW);
    expect(p.x).toBe(VIEW.width - LABEL.width);
  });
});

describe("placeLoupe", () => {
  const LOUPE = { width: 132, height: 160 };

  it("is below-right of the cursor by default", () => {
    expect(placeLoupe({ x: 100, y: 100 }, LOUPE, VIEW)).toEqual({
      x: 100 + LOUPE_OFFSET,
      y: 100 + LOUPE_OFFSET,
    });
  });

  it("flips left near the right edge and up near the bottom edge", () => {
    expect(placeLoupe({ x: 1400, y: 880 }, LOUPE, VIEW)).toEqual({
      x: 1400 - LOUPE_OFFSET - LOUPE.width,
      y: 880 - LOUPE_OFFSET - LOUPE.height,
    });
  });

  it("stays on screen in a corner", () => {
    const p = placeLoupe({ x: 0, y: 0 }, LOUPE, { width: 150, height: 170 });
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.y).toBeGreaterThanOrEqual(0);
  });
});

describe("placePopover", () => {
  const POP = { width: 400, height: 260 };
  const anchor = (x: number, y: number) => ({ x, y, width: 32, height: 32 });

  it("opens on the preferred side when it fits", () => {
    expect(placePopover(anchor(600, 100), POP, VIEW, "below")).toEqual({
      side: "below",
      shiftX: 0,
    });
    expect(placePopover(anchor(600, 500), POP, VIEW, "above")).toEqual({
      side: "above",
      shiftX: 0,
    });
  });

  it("flips above when there is no room below (toolbar near the bottom)", () => {
    expect(placePopover(anchor(600, 800), POP, VIEW, "below").side).toBe("above");
  });

  it("flips below when there is no room above (toolbar near the top)", () => {
    expect(placePopover(anchor(600, 20), POP, VIEW, "above").side).toBe("below");
  });

  it("shifts sideways to stay on screen", () => {
    const left = placePopover(anchor(10, 100), POP, VIEW, "below");
    // Centred would start at 10 + 16 - 200 = -174; it must start at MARGIN.
    expect(-174 + left.shiftX).toBe(MARGIN);
    const right = placePopover(anchor(1420, 100), POP, VIEW, "below");
    expect(1420 + 16 - 200 + right.shiftX + POP.width).toBe(VIEW.width - MARGIN);
  });

  it("picks the roomier side when neither fits", () => {
    const tall = { width: 400, height: 2000 };
    expect(placePopover(anchor(600, 700), tall, VIEW, "below").side).toBe("above");
    expect(placePopover(anchor(600, 100), tall, VIEW, "above").side).toBe("below");
  });
});

/** Space the radial disc takes. */
function radialRect(p: RingPlacement): Rect {
  const r = RADIAL_RADIUS;
  return { x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r };
}

/** Space the arc takes: the round button plus the half ring on its open side. */
function arcRect(p: RingPlacement): Rect {
  const [reach, hub] = [ARC_REACH, HUB_RADIUS];
  switch (p.side) {
    case "down":
      return { x: p.x - reach, y: p.y - hub, width: 2 * reach, height: hub + reach };
    case "right":
      return { x: p.x - hub, y: p.y - reach, width: hub + reach, height: 2 * reach };
    case "left":
      return { x: p.x - reach, y: p.y - reach, width: hub + reach, height: 2 * reach };
    default: // up, inside
      return { x: p.x - reach, y: p.y - reach, width: 2 * reach, height: hub + reach };
  }
}

describe("placeRadial", () => {
  it("sits right of the selection, near its bottom corner", () => {
    const sel = { x: 200, y: 200, width: 600, height: 400 };
    const p = placeRadial(sel, VIEW);
    expect(p.side).toBe("right");
    expect(p.x - RADIAL_RADIUS).toBe(sel.x + sel.width + GAP);
    expect(p.y + RADIAL_RADIUS).toBe(sel.y + sel.height);
    expect(overlaps(radialRect(p), sel)).toBe(false);
  });

  it("goes left, then below, then above when there is no room", () => {
    const left = { x: 400, y: 200, width: 1000, height: 400 };
    expect(placeRadial(left, VIEW).side).toBe("left");
    const below = { x: 100, y: 100, width: 1300, height: 400 };
    expect(placeRadial(below, VIEW).side).toBe("down");
    const above = { x: 100, y: 400, width: 1300, height: 480 };
    expect(placeRadial(above, VIEW).side).toBe("up");
    for (const sel of [left, below, above]) {
      const r = radialRect(placeRadial(sel, VIEW));
      expect(overlaps(r, sel)).toBe(false);
      expect(onScreen(r)).toBe(true);
    }
  });

  it("goes inside the bottom-right corner of a full-screen selection, on screen", () => {
    const sel = { x: 0, y: 0, width: VIEW.width, height: VIEW.height };
    const p = placeRadial(sel, VIEW);
    expect(p.side).toBe("inside");
    expect(onScreen(radialRect(p))).toBe(true);
  });

  it("stays on screen next to a selection at the top edge", () => {
    const sel = { x: 100, y: 0, width: 300, height: 40 };
    const r = radialRect(placeRadial(sel, VIEW));
    expect(r.y).toBeGreaterThanOrEqual(MARGIN);
    expect(onScreen(r)).toBe(true);
  });
});

describe("placeArc", () => {
  it("opens below, centred on the selection", () => {
    const sel = { x: 300, y: 100, width: 600, height: 300 };
    const p = placeArc(sel, VIEW);
    expect(p).toEqual({ x: 600, y: 400 + GAP + HUB_RADIUS, side: "down" });
    expect(overlaps(arcRect(p), sel)).toBe(false);
  });

  it("opens above, right or left when below is full", () => {
    const cases: [Rect, string][] = [
      [{ x: 300, y: 400, width: 600, height: 420 }, "up"],
      [{ x: 100, y: 80, width: 900, height: 760 }, "right"],
      [{ x: 400, y: 80, width: 1000, height: 760 }, "left"],
    ];
    for (const [sel, side] of cases) {
      const p = placeArc(sel, VIEW);
      expect(p.side).toBe(side);
      expect(overlaps(arcRect(p), sel)).toBe(false);
      expect(onScreen(arcRect(p))).toBe(true);
    }
  });

  it("goes inside the bottom edge of a full-screen selection and stays on screen", () => {
    const sel = { x: 0, y: 0, width: VIEW.width, height: VIEW.height };
    const p = placeArc(sel, VIEW);
    expect(p.side).toBe("inside");
    expect(onScreen(arcRect(p))).toBe(true);
  });

  it("keeps the ring on screen for a small selection near a corner", () => {
    const sel = { x: 1380, y: 20, width: 50, height: 40 };
    expect(onScreen(arcRect(placeArc(sel, VIEW)))).toBe(true);
  });
});

describe("tipSide (ring tooltips)", () => {
  it("points outward from the round button", () => {
    expect(tipSide(90).v).toBe("below"); // under the button
    expect(tipSide(-90).v).toBe("above");
    expect(tipSide(18).v).toBe("below");
    expect(tipSide(-18).v).toBe("above");
  });

  it("grows inward on the far left and right, centred in the middle", () => {
    expect(tipSide(166).h).toBe("start");
    expect(tipSide(-162).h).toBe("start");
    expect(tipSide(14).h).toBe("end");
    expect(tipSide(90).h).toBe("center");
  });
});
