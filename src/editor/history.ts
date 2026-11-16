// Editor document with command-based undo / redo. Pure: every function
// returns a new document.

import type { Annotation, StepObject } from "./types";

export type Command =
  | { kind: "add"; object: Annotation; index: number }
  | { kind: "remove"; object: Annotation; index: number }
  | { kind: "update"; before: Annotation; after: Annotation }
  | { kind: "reorder"; id: string; from: number; to: number };

export interface Doc {
  objects: Annotation[];
  past: Command[];
  future: Command[];
  /** Next step sequence number (resets with each capture, i.e. each new Doc). */
  nextSeq: number;
  /** Next object id. */
  nextId: number;
  /** Gesture that made the last update, for merging (see `updateObject`). */
  mergeKey?: string;
}

export function emptyDoc(): Doc {
  return { objects: [], past: [], future: [], nextSeq: 1, nextId: 1 };
}

function applyCommand(objects: Annotation[], cmd: Command): Annotation[] {
  const next = objects.slice();
  switch (cmd.kind) {
    case "add":
      next.splice(Math.min(cmd.index, next.length), 0, cmd.object);
      return next;
    case "remove":
      return next.filter((o) => o.id !== cmd.object.id);
    case "update":
      return next.map((o) => (o.id === cmd.after.id ? cmd.after : o));
    case "reorder": {
      const i = next.findIndex((o) => o.id === cmd.id);
      if (i < 0) return objects;
      const [obj] = next.splice(i, 1);
      next.splice(Math.min(cmd.to, next.length), 0, obj);
      return next;
    }
  }
}

function invert(cmd: Command): Command {
  switch (cmd.kind) {
    case "add":
      return { kind: "remove", object: cmd.object, index: cmd.index };
    case "remove":
      return { kind: "add", object: cmd.object, index: cmd.index };
    case "update":
      return { kind: "update", before: cmd.after, after: cmd.before };
    case "reorder":
      return { kind: "reorder", id: cmd.id, from: cmd.to, to: cmd.from };
  }
}

/** Run a command and record it for undo. Clears the redo stack. */
export function execute(doc: Doc, cmd: Command): Doc {
  return {
    ...doc,
    objects: applyCommand(doc.objects, cmd),
    past: [...doc.past, cmd],
    future: [],
    mergeKey: undefined,
  };
}

export function canUndo(doc: Doc): boolean {
  return doc.past.length > 0;
}

export function canRedo(doc: Doc): boolean {
  return doc.future.length > 0;
}

export function undo(doc: Doc): Doc {
  const cmd = doc.past[doc.past.length - 1];
  if (!cmd) return doc;
  return {
    ...doc,
    objects: applyCommand(doc.objects, invert(cmd)),
    past: doc.past.slice(0, -1),
    mergeKey: undefined,
    future: [cmd, ...doc.future],
  };
}

export function redo(doc: Doc): Doc {
  const [cmd, ...rest] = doc.future;
  if (!cmd) return doc;
  return {
    ...doc,
    objects: applyCommand(doc.objects, cmd),
    past: [...doc.past, cmd],
    future: rest,
    mergeKey: undefined,
  };
}

/** Reserve a new object id. */
export function newId(doc: Doc): [string, Doc] {
  return [`a${doc.nextId}`, { ...doc, nextId: doc.nextId + 1 }];
}

/** Reserve the next step sequence number. */
export function newSeq(doc: Doc): [number, Doc] {
  return [doc.nextSeq, { ...doc, nextSeq: doc.nextSeq + 1 }];
}

// --- Convenience wrappers -------------------------------------------------

export function addObject(doc: Doc, object: Annotation): Doc {
  return execute(doc, { kind: "add", object, index: doc.objects.length });
}

export function removeObject(doc: Doc, id: string): Doc {
  const index = doc.objects.findIndex((o) => o.id === id);
  if (index < 0) return doc;
  return execute(doc, { kind: "remove", object: doc.objects[index], index });
}

/**
 * Replace an object; no-op (no history entry) when nothing changed.
 * With `mergeKey`, consecutive updates of the same object from the same
 * gesture (a scroll, a slider drag) become a single undo step.
 */
export function updateObject(doc: Doc, after: Annotation, mergeKey?: string): Doc {
  const current = doc.objects.find((o) => o.id === after.id);
  if (!current || JSON.stringify(current) === JSON.stringify(after)) return doc;
  const last = doc.past[doc.past.length - 1];
  if (
    mergeKey &&
    doc.mergeKey === mergeKey &&
    last?.kind === "update" &&
    last.after.id === after.id
  ) {
    const merged: Command = { kind: "update", before: last.before, after };
    return {
      ...doc,
      objects: applyCommand(doc.objects, merged),
      past: [...doc.past.slice(0, -1), merged],
      future: [],
      mergeKey,
    };
  }
  return { ...execute(doc, { kind: "update", before: current, after }), mergeKey };
}

export function bringToFront(doc: Doc, id: string): Doc {
  const from = doc.objects.findIndex((o) => o.id === id);
  const to = doc.objects.length - 1;
  if (from < 0 || from === to) return doc;
  return execute(doc, { kind: "reorder", id, from, to });
}

export function sendToBack(doc: Doc, id: string): Doc {
  const from = doc.objects.findIndex((o) => o.id === id);
  if (from <= 0) return doc;
  return execute(doc, { kind: "reorder", id, from, to: 0 });
}

/**
 * Number shown on each step: its rank by creation order among the steps that
 * exist now. Deleting one renumbers the rest; z-order does not matter.
 */
export function stepNumbers(objects: Annotation[]): Map<string, number> {
  const steps = objects.filter((o): o is StepObject => o.type === "step");
  steps.sort((a, b) => a.seq - b.seq);
  return new Map(steps.map((s, i) => [s.id, i + 1]));
}
