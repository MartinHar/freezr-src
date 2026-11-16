// Annotation object model. Pure data; every coordinate and size is in device
// pixels of the frozen frame (the same space the selection uses).

import type { Point, Rect, Size } from "../overlay/selection";

export type { Point, Rect, Size };

export type Tool =
  | "arrow"
  | "rect"
  | "ellipse"
  | "pen"
  | "text"
  | "highlighter"
  | "step"
  | "blur"
  | "redact"
  | "ruler"
  | "picker";

export interface Style {
  /** `#rrggbb` */
  color: string;
  /** Stroke width in device pixels. */
  width: number;
  /** Font size in device pixels (text and steps). */
  fontSize: number;
}

interface Base {
  id: string;
  style: Style;
}

/** Two-point objects. */
export interface LineObject extends Base {
  type: "arrow" | "ruler";
  start: Point;
  end: Point;
}

/** Objects defined by a rectangle. */
export interface BoxObject extends Base {
  type: "rect" | "ellipse" | "blur" | "redact";
  rect: Rect;
}

/** Freehand strokes. */
export interface StrokeObject extends Base {
  type: "pen" | "highlighter";
  points: Point[];
}

export interface TextObject extends Base {
  type: "text";
  /** Top-left of the first line. */
  at: Point;
  text: string;
}

export interface StepObject extends Base {
  type: "step";
  /** Centre of the circle. */
  at: Point;
  /** Creation order; the shown number is this step's rank among all steps. */
  seq: number;
}

export type Annotation = LineObject | BoxObject | StrokeObject | TextObject | StepObject;

export type AnnotationType = Annotation["type"];

/** What a pointer is over: an object's body, or one of its handles. */
export type HandleId = "start" | "end" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
