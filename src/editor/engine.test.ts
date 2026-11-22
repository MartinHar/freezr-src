import { describe, expect, it } from "vitest";
import {
  boxFromDrag,
  bounds,
  constrainLine,
  distanceToSegment,
  handleAt,
  handlesOf,
  hits,
  MIN_SCALED_FONT,
  resizeObject,
  topmostAt,
  translate,
} from "./geometry";
import {
  addObject,
  bringToFront,
  canRedo,
  canUndo,
  emptyDoc,
  redo,
  removeObject,
  sendToBack,
  stepNumbers,
  undo,
  updateObject,
  type Doc,
} from "./history";
import type {
  Annotation,
  BoxObject,
  LineObject,
  StepObject,
  StrokeObject,
  Style,
  TextObject,
} from "./types";

const STYLE: Style = { color: "#ff0000", width: 4, fontSize: 32 };

const arrow = (id: string): LineObject => ({
  id,
  type: "arrow",
  style: STYLE,
  start: { x: 0, y: 0 },
  end: { x: 100, y: 0 },
});
const rect = (id: string, x = 10, y = 10): BoxObject => ({
  id,
  type: "rect",
  style: STYLE,
  rect: { x, y, width: 100, height: 50 },
});
const step = (id: string, seq: number): StepObject => ({
  id,
  type: "step",
  style: STYLE,
  at: { x: seq * 100, y: 100 },
  seq,
});

function ids(doc: Doc) {
  return doc.objects.map((o) => o.id);
}

describe("history", () => {
  it("adds, removes and updates with undo / redo", () => {
    let doc = addObject(emptyDoc(), arrow("a"));
    doc = addObject(doc, rect("b"));
    expect(ids(doc)).toEqual(["a", "b"]);

    doc = removeObject(doc, "a");
    expect(ids(doc)).toEqual(["b"]);
    doc = undo(doc);
    expect(ids(doc)).toEqual(["a", "b"]); // back at its original index

    const moved = translate(rect("b"), 5, 5);
    doc = updateObject(doc, moved);
    expect((doc.objects[1] as BoxObject).rect.x).toBe(15);
    doc = undo(doc);
    expect((doc.objects[1] as BoxObject).rect.x).toBe(10);
    doc = redo(doc);
    expect((doc.objects[1] as BoxObject).rect.x).toBe(15);
  });

  it("survives a long mixed sequence of undo and redo", () => {
    let doc = emptyDoc();
    const states: string[] = [];
    const snap = () => JSON.stringify(doc.objects);
    states.push(snap());
    for (let i = 0; i < 6; i++) {
      doc = addObject(doc, rect(`r${i}`, i * 10, 0));
      states.push(snap());
    }
    doc = updateObject(doc, translate(doc.objects[2], 7, 7));
    states.push(snap());
    doc = removeObject(doc, "r4");
    states.push(snap());
    doc = bringToFront(doc, "r0");
    states.push(snap());
    doc = sendToBack(doc, "r5");
    states.push(snap());

    // Undo everything, checking each state on the way back.
    for (let i = states.length - 2; i >= 0; i--) {
      doc = undo(doc);
      expect(snap()).toBe(states[i]);
    }
    expect(canUndo(doc)).toBe(false);
    // Redo everything.
    for (let i = 1; i < states.length; i++) {
      doc = redo(doc);
      expect(snap()).toBe(states[i]);
    }
    expect(canRedo(doc)).toBe(false);
  });

  it("a new action clears redo", () => {
    let doc = addObject(emptyDoc(), arrow("a"));
    doc = undo(doc);
    expect(canRedo(doc)).toBe(true);
    doc = addObject(doc, rect("b"));
    expect(canRedo(doc)).toBe(false);
  });

  it("an update that changes nothing adds no history", () => {
    const doc = addObject(emptyDoc(), arrow("a"));
    expect(updateObject(doc, arrow("a")).past).toHaveLength(1);
  });

  it("z-order commands", () => {
    let doc = emptyDoc();
    for (const id of ["a", "b", "c"]) doc = addObject(doc, rect(id));
    doc = bringToFront(doc, "a");
    expect(ids(doc)).toEqual(["b", "c", "a"]);
    doc = sendToBack(doc, "c");
    expect(ids(doc)).toEqual(["c", "b", "a"]);
    doc = undo(undo(doc));
    expect(ids(doc)).toEqual(["a", "b", "c"]);
  });

  it("undo and redo do nothing at the ends", () => {
    const doc = emptyDoc();
    expect(undo(doc)).toBe(doc);
    expect(redo(doc)).toBe(doc);
  });
});

describe("step numbering", () => {
  function numbers(doc: Doc) {
    const n = stepNumbers(doc.objects);
    return doc.objects.filter((o) => o.type === "step").map((o) => n.get(o.id));
  }

  it("numbers steps by creation order and renumbers after a delete", () => {
    let doc = emptyDoc();
    for (let i = 1; i <= 4; i++) doc = addObject(doc, step(`s${i}`, i));
    expect(numbers(doc)).toEqual([1, 2, 3, 4]);

    doc = removeObject(doc, "s2");
    expect(stepNumbers(doc.objects).get("s3")).toBe(2);
    expect(stepNumbers(doc.objects).get("s4")).toBe(3);

    doc = undo(doc);
    expect(stepNumbers(doc.objects).get("s2")).toBe(2);
    expect(stepNumbers(doc.objects).get("s4")).toBe(4);

    doc = redo(doc);
    expect(stepNumbers(doc.objects).get("s4")).toBe(3);
  });

  it("is not affected by z-order or other objects", () => {
    let doc = emptyDoc();
    doc = addObject(doc, step("s1", 1));
    doc = addObject(doc, rect("r"));
    doc = addObject(doc, step("s2", 2));
    doc = sendToBack(doc, "s2");
    expect(stepNumbers(doc.objects).get("s1")).toBe(1);
    expect(stepNumbers(doc.objects).get("s2")).toBe(2);
  });

  it("each new document starts counting at 1", () => {
    expect(emptyDoc().nextSeq).toBe(1);
  });
});

describe("geometry", () => {
  it("measures distance to a segment", () => {
    expect(distanceToSegment({ x: 50, y: 10 }, { x: 0, y: 0 }, { x: 100, y: 0 })).toBe(10);
    expect(distanceToSegment({ x: -30, y: 40 }, { x: 0, y: 0 }, { x: 100, y: 0 })).toBe(50);
  });

  it("hits a line near its stroke only", () => {
    expect(hits(arrow("a"), { x: 50, y: 5 }, 4)).toBe(true);
    expect(hits(arrow("a"), { x: 50, y: 20 }, 4)).toBe(false);
  });

  it("hits a rectangle on its outline, not inside", () => {
    const r = rect("r");
    expect(hits(r, { x: 10, y: 30 }, 4)).toBe(true);
    expect(hits(r, { x: 60, y: 35 }, 4)).toBe(false);
  });

  it("hits blur, text and steps anywhere inside", () => {
    const blur: BoxObject = { ...rect("b"), type: "blur" };
    expect(hits(blur, { x: 60, y: 35 }, 0)).toBe(true);
    expect(hits(step("s", 1), { x: 110, y: 110 }, 0)).toBe(true);
  });

  it("hits an ellipse on its outline", () => {
    const e: BoxObject = {
      ...rect("e"),
      type: "ellipse",
      rect: { x: 0, y: 0, width: 200, height: 100 },
    };
    expect(hits(e, { x: 100, y: 1 }, 4)).toBe(true);
    expect(hits(e, { x: 100, y: 50 }, 4)).toBe(false);
  });

  it("finds the topmost object", () => {
    const objects: Annotation[] = [
      { ...rect("under"), type: "blur" },
      { ...rect("over"), type: "redact" },
    ];
    expect(topmostAt(objects, { x: 50, y: 30 }, 0)?.id).toBe("over");
    expect(topmostAt(objects, { x: 500, y: 500 }, 0)).toBeNull();
  });

  it("moves every object type", () => {
    const pen: StrokeObject = {
      id: "p",
      type: "pen",
      style: STYLE,
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    };
    expect(translate(pen, 5, 5).points).toEqual([
      { x: 5, y: 5 },
      { x: 15, y: 15 },
    ]);
    expect(translate(arrow("a"), 1, 2).end).toEqual({ x: 101, y: 2 });
    expect(translate(step("s", 1), 1, 1).at).toEqual({ x: 101, y: 101 });
  });

  it("resizes boxes by handle, lines by endpoint, strokes by scaling", () => {
    expect(resizeObject(rect("r"), "se", { x: 210, y: 110 }).rect).toEqual({
      x: 10,
      y: 10,
      width: 200,
      height: 100,
    });
    expect(resizeObject(arrow("a"), "end", { x: 50, y: 50 }).end).toEqual({ x: 50, y: 50 });
    const pen: StrokeObject = {
      id: "p",
      type: "pen",
      style: STYLE,
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    };
    expect(resizeObject(pen, "se", { x: 20, y: 20 }).points).toEqual([
      { x: 0, y: 0 },
      { x: 20, y: 20 },
    ]);
  });

  it("scales text and steps from a corner, keeping the opposite corner in place", () => {
    const s = step("s", 1); // centre (100, 100)
    expect(handlesOf(s)).toEqual(["nw", "ne", "se", "sw"]);
    const before = bounds(s);
    // Drag the bottom-right corner 1.5 × as far from the top-left corner.
    const grown = resizeObject(s, "se", {
      x: before.x + before.width * 1.5,
      y: before.y + before.height * 1.5,
    });
    expect(grown.style.fontSize).toBe(48);
    expect(bounds(grown).x).toBe(before.x);
    expect(bounds(grown).y).toBe(before.y);

    const text: TextObject = {
      id: "t",
      type: "text",
      style: STYLE,
      at: { x: 50, y: 50 },
      text: "Hi",
    };
    const tb = bounds(text);
    // Top-left corner dragged up-left to double the size; bottom-right stays.
    const big = resizeObject(text, "nw", {
      x: tb.x + tb.width - 2 * tb.width,
      y: tb.y + tb.height - 2 * tb.height,
    });
    expect(big.style.fontSize).toBe(64);
    const bb = bounds(big);
    expect(bb.x + bb.width).toBeCloseTo(tb.x + tb.width);
    expect(bb.y + bb.height).toBeCloseTo(tb.y + tb.height);
    // Dragging onto the fixed corner never makes it vanish.
    const tiny = resizeObject(text, "se", { x: tb.x, y: tb.y });
    expect(tiny.style.fontSize).toBe(MIN_SCALED_FONT);
    // Other handles do nothing.
    expect(resizeObject(text, "n", { x: 0, y: 0 })).toBe(text);
  });

  it("finds handles of the selected object", () => {
    expect(handleAt(rect("r"), { x: 110, y: 60 }, 4)).toBe("se");
    expect(handleAt(arrow("a"), { x: 1, y: 1 }, 4)).toBe("start");
    expect(handleAt(step("s", 1), { x: 100, y: 100 }, 4)).toBeNull();
  });

  it("Shift constrains lines to 45° and boxes to squares", () => {
    expect(constrainLine({ x: 0, y: 0 }, { x: 100, y: 8 })).toEqual({ x: 100, y: 0 });
    expect(constrainLine({ x: 0, y: 0 }, { x: 3, y: 100 })).toEqual({ x: 0, y: 100 });
    const d = constrainLine({ x: 0, y: 0 }, { x: 100, y: 90 });
    expect(d.x).toBe(d.y);
    expect(boxFromDrag({ x: 0, y: 0 }, { x: 100, y: 40 }, true)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    expect(boxFromDrag({ x: 0, y: 0 }, { x: -40, y: 100 }, true)).toEqual({
      x: -100,
      y: 0,
      width: 100,
      height: 100,
    });
  });

  it("gives bounds for every type", () => {
    expect(bounds(arrow("a"))).toEqual({ x: 0, y: 0, width: 100, height: 0 });
    expect(bounds(step("s", 1)).width).toBeGreaterThan(0);
  });
});

describe("merged updates", () => {
  const withRect = () => addObject(emptyDoc(), rect("r"));
  const widen = (doc: Doc, w: number) => {
    const r = doc.objects[0] as BoxObject;
    return { ...r, style: { ...r.style, width: w } };
  };

  it("merges updates from the same gesture into one undo step", () => {
    let doc = withRect();
    for (const w of [5, 6, 7, 8]) doc = updateObject(doc, widen(doc, w), "wheel-1");
    expect(doc.past).toHaveLength(2); // add + one update
    expect(doc.objects[0].style.width).toBe(8);
    doc = undo(doc);
    expect(doc.objects[0].style.width).toBe(4);
  });

  it("does not merge across gestures or after another command", () => {
    let doc = withRect();
    doc = updateObject(doc, widen(doc, 5), "wheel-1");
    doc = updateObject(doc, widen(doc, 6), "wheel-2");
    expect(doc.past).toHaveLength(3);
    doc = updateObject(doc, widen(doc, 7), "wheel-2");
    doc = addObject(doc, arrow("a"));
    doc = updateObject(doc, widen(doc, 8), "wheel-2");
    expect(doc.past).toHaveLength(5);
  });

  it("does not merge after undo", () => {
    let doc = withRect();
    doc = updateObject(doc, widen(doc, 5), "k");
    doc = undo(doc);
    doc = updateObject(doc, widen(doc, 6), "k");
    expect(doc.past).toHaveLength(2);
    expect(undo(doc).objects[0].style.width).toBe(4);
  });
});
