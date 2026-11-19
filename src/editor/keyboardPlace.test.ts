import { describe, expect, it } from "vitest";
import { bounds } from "./geometry";
import { placeByKeyboard } from "./keyboardPlace";
import type { Annotation, Rect } from "./types";

const sel: Rect = { x: 100, y: 200, width: 600, height: 300 };
const style = { color: "#ff3b30", width: 4, fontSize: 24 };
const inside = (r: Rect) =>
  r.x >= sel.x &&
  r.y >= sel.y &&
  r.x + r.width <= sel.x + sel.width &&
  r.y + r.height <= sel.y + sel.height;

describe("placeByKeyboard", () => {
  it("puts every drawing tool's object inside the selection, around the centre", () => {
    for (const tool of [
      "arrow",
      "ruler",
      "rect",
      "ellipse",
      "blur",
      "redact",
      "pen",
      "highlighter",
      "step",
    ] as const) {
      const p = placeByKeyboard(tool, sel, style, "o1", 1, 0);
      expect(p?.kind, tool).toBe("object");
      const obj = (p as { object: Annotation }).object;
      expect(obj.type).toBe(tool);
      expect(inside(bounds(obj)), tool).toBe(true);
    }
  });

  it("points the arrow at the centre of the selection", () => {
    const p = placeByKeyboard("arrow", sel, style, "o1", 1, 0);
    expect(p).toMatchObject({ object: { end: { x: 400, y: 350 } } });
  });

  it("lines up further steps to the right and keeps them inside", () => {
    const first = placeByKeyboard("step", sel, style, "a", 1, 0);
    const second = placeByKeyboard("step", sel, style, "b", 2, 1);
    const far = placeByKeyboard("step", sel, style, "c", 30, 29);
    const x = (p: typeof first) => (p as { object: { at: { x: number } } }).object.at.x;
    expect(x(second)).toBeGreaterThan(x(first));
    expect(x(far)).toBeLessThanOrEqual(sel.x + sel.width);
    expect(second).toMatchObject({ object: { seq: 2 } });
  });

  it("opens a text field for text and places nothing for the colour picker", () => {
    expect(placeByKeyboard("text", sel, style, "o1", 1, 0)?.kind).toBe("text");
    expect(placeByKeyboard("picker", sel, style, "o1", 1, 0)).toBeNull();
  });
});
