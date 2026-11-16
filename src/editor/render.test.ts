import { describe, expect, it } from "vitest";
import { renderAnnotations } from "./render";
import type { Annotation, Style } from "./types";

const STYLE: Style = { color: "#ff0000", width: 4, fontSize: 24 };

/** Records the drawing calls a renderer makes. */
function recordingContext() {
  const calls: { name: string; args: unknown[] }[] = [];
  const ctx = new Proxy(
    { calls },
    {
      get(target, prop) {
        if (prop === "calls") return target.calls;
        if (prop === "measureText") return () => ({ width: 100 });
        return (...args: unknown[]) => calls.push({ name: String(prop), args });
      },
      set() {
        return true;
      },
    },
  );
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const step = (id: string, seq: number): Annotation => ({
  id,
  type: "step",
  style: STYLE,
  at: { x: 0, y: 0 },
  seq,
});

const ruler: Annotation = {
  id: "r",
  type: "ruler",
  style: STYLE,
  start: { x: 0, y: 0 },
  end: { x: 480, y: 0 },
};

describe("renderAnnotations", () => {
  it("draws step numbers by creation order", () => {
    const { ctx, calls } = recordingContext();
    renderAnnotations(ctx, [step("b", 5), step("a", 2)], {
      source: null,
      scale: 1,
      includeRulers: true,
    });
    const texts = calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
    expect(texts).toEqual(["2", "1"]);
  });

  it("draws the ruler label with both units, or skips rulers when excluded", () => {
    const on = recordingContext();
    renderAnnotations(on.ctx, [ruler], { source: null, scale: 2, includeRulers: true });
    expect(
      on.calls.some((c) => c.name === "fillText" && String(c.args[0]).includes("480 device px")),
    ).toBe(true);

    const off = recordingContext();
    renderAnnotations(off.ctx, [ruler], { source: null, scale: 2, includeRulers: false });
    expect(off.calls.some((c) => c.name === "fillText")).toBe(false);
  });

  it("skips hidden objects (text being edited)", () => {
    const { ctx, calls } = recordingContext();
    const text: Annotation = {
      id: "t",
      type: "text",
      style: STYLE,
      at: { x: 0, y: 0 },
      text: "Hi",
    };
    renderAnnotations(ctx, [text], {
      source: null,
      scale: 1,
      includeRulers: true,
      hiddenIds: new Set(["t"]),
    });
    expect(calls.some((c) => c.name === "fillText")).toBe(false);
  });

  it("draws multi-line text one line per row", () => {
    const { ctx, calls } = recordingContext();
    const text: Annotation = {
      id: "t",
      type: "text",
      style: STYLE,
      at: { x: 10, y: 20 },
      text: "a\nb",
    };
    renderAnnotations(ctx, [text], { source: null, scale: 1, includeRulers: true });
    const rows = calls.filter((c) => c.name === "fillText").map((c) => c.args);
    expect(rows).toEqual([
      ["a", 10, 20],
      ["b", 10, 20 + 24 * 1.25],
    ]);
  });

  it("redact fills solid black", () => {
    const { ctx, calls } = recordingContext();
    renderAnnotations(
      ctx,
      [{ id: "x", type: "redact", style: STYLE, rect: { x: 1, y: 2, width: 3, height: 4 } }],
      { source: null, scale: 1, includeRulers: true },
    );
    expect(calls).toContainEqual({ name: "fillRect", args: [1, 2, 3, 4] });
  });
});
