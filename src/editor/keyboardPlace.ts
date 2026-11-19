// Keyboard placement (SPEC §4a rule 7, step 10.10): Enter adds the current
// tool's annotation in the middle of the selection, so a capture can be
// annotated without a mouse. The new object is then moved with the arrow keys.

import { stepRadius } from "./geometry";
import type { Annotation, Point, Rect, Style, Tool } from "./types";

export type Placement =
  | { kind: "object"; object: Annotation }
  /** Text: open the text field here. */
  | { kind: "text"; at: Point }
  | null;

/**
 * What Enter places for `tool` inside `selection` (device pixels).
 * `steps` is how many step markers already exist, so new ones line up to the
 * right of the first instead of stacking.
 */
export function placeByKeyboard(
  tool: Tool,
  selection: Rect,
  style: Style,
  id: string,
  seq: number,
  steps: number,
): Placement {
  const cx = selection.x + selection.width / 2;
  const cy = selection.y + selection.height / 2;
  const w = Math.max(8, Math.round(selection.width / 3));
  const h = Math.max(8, Math.round(selection.height / 3));
  const center = { x: Math.round(cx), y: Math.round(cy) };

  switch (tool) {
    case "arrow":
    case "ruler":
      // From the lower left towards the centre.
      return {
        kind: "object",
        object: {
          id,
          type: tool,
          start: { x: Math.round(cx - w / 2), y: Math.round(cy + h / 2) },
          end: center,
          style,
        },
      };
    case "rect":
    case "ellipse":
    case "blur":
    case "redact":
      return {
        kind: "object",
        object: {
          id,
          type: tool,
          rect: { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), width: w, height: h },
          style,
        },
      };
    case "pen":
    case "highlighter":
      return {
        kind: "object",
        object: {
          id,
          type: tool,
          points: [
            { x: Math.round(cx - w / 2), y: center.y },
            { x: Math.round(cx + w / 2), y: center.y },
          ],
          style,
        },
      };
    case "step": {
      const r = stepRadius(style.fontSize);
      const min = selection.x + r;
      const max = selection.x + selection.width - r;
      const x = Math.min(Math.max(center.x + steps * 3 * r, min), Math.max(min, max));
      return { kind: "object", object: { id, type: "step", at: { x, y: center.y }, seq, style } };
    }
    case "text":
      return { kind: "text", at: { x: Math.round(cx - w / 2), y: center.y } };
    case "picker":
      return null;
  }
}
