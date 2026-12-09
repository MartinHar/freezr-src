// Selecting recognised text on the frozen screen (SPEC F12), like Live Text:
// the words come by row in reading order; a selection is a range of word
// indices in that order, so a drag from one word to another takes every word
// in between, across lines.
import type { Point, Rect, Size } from "./selection";

export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A word with its row number, in reading order. */
export interface FlatWord extends OcrWord {
  row: number;
}

export function flattenRows(rows: OcrWord[][]): FlatWord[] {
  return rows.flatMap((words, row) => words.map((w) => ({ ...w, row })));
}

/**
 * The word a pointer at `p` (device pixels) points to: the row nearest
 * vertically, then in it the last word starting left of the pointer (the
 * first word when the pointer is left of the row). Null without words.
 */
export function wordIndexAt(words: FlatWord[], p: Point): number | null {
  if (words.length === 0) return null;
  let bestRow = -1;
  let bestDistance = Infinity;
  for (const w of words) {
    const d = p.y < w.y ? w.y - p.y : p.y > w.y + w.height ? p.y - (w.y + w.height) : 0;
    if (d < bestDistance) {
      bestDistance = d;
      bestRow = w.row;
    }
  }
  let index = -1;
  for (let i = 0; i < words.length; i++) {
    if (words[i].row !== bestRow) continue;
    if (index === -1 || words[i].x <= p.x) index = i;
  }
  return index;
}

/** The words `a`..`b` (either order) as text: spaces within a row, line breaks between rows. */
export function selectedText(words: FlatWord[], a: number, b: number): string {
  const [from, to] = a <= b ? [a, b] : [b, a];
  let text = "";
  for (let i = from; i <= to && i < words.length; i++) {
    if (i > from) text += words[i].row === words[i - 1].row ? " " : "\n";
    text += words[i].text;
  }
  return text;
}

/** The box around words `a`..`b`, grown by `pad` and kept inside the frame (whole pixels). */
export function selectionBounds(
  words: FlatWord[],
  a: number,
  b: number,
  pad: number,
  frame: Size,
): Rect {
  const [from, to] = a <= b ? [a, b] : [b, a];
  const picked = words.slice(from, to + 1);
  const left = Math.max(0, Math.floor(Math.min(...picked.map((w) => w.x)) - pad));
  const top = Math.max(0, Math.floor(Math.min(...picked.map((w) => w.y)) - pad));
  const right = Math.min(
    frame.width,
    Math.ceil(Math.max(...picked.map((w) => w.x + w.width)) + pad),
  );
  const bottom = Math.min(
    frame.height,
    Math.ceil(Math.max(...picked.map((w) => w.y + w.height)) + pad),
  );
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Index range of the row holding word `i` (double-click selects the line). */
export function rowRange(words: FlatWord[], i: number): [number, number] {
  const row = words[i].row;
  let a = i;
  let b = i;
  while (a > 0 && words[a - 1].row === row) a--;
  while (b < words.length - 1 && words[b + 1].row === row) b++;
  return [a, b];
}
