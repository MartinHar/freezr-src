// Selecting recognised text on the frozen screen (SPEC F12), like Live Text.
// The words come line by line in reading order (top to bottom, left to right;
// text side by side, such as table columns, is separate lines). A drag from
// word A to word B takes the words in between in that order, but only on
// lines in the column(s) of A and B: lines that do not overlap them
// horizontally (the other column of a table, a sidebar) are skipped.
import type { Point, Rect, Size } from "./selection";

export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A word with its line number, in reading order. */
export interface FlatWord extends OcrWord {
  row: number;
}

export function flattenRows(rows: OcrWord[][]): FlatWord[] {
  return rows.flatMap((words, row) => words.map((w) => ({ ...w, row })));
}

/** The box around each line, by line number. */
function lineBoxes(
  words: FlatWord[],
): Map<number, { left: number; right: number; top: number; bottom: number }> {
  const boxes = new Map<number, { left: number; right: number; top: number; bottom: number }>();
  for (const w of words) {
    const b = boxes.get(w.row);
    if (!b) boxes.set(w.row, { left: w.x, right: w.x + w.width, top: w.y, bottom: w.y + w.height });
    else {
      b.left = Math.min(b.left, w.x);
      b.right = Math.max(b.right, w.x + w.width);
      b.top = Math.min(b.top, w.y);
      b.bottom = Math.max(b.bottom, w.y + w.height);
    }
  }
  return boxes;
}

/**
 * The word a pointer at `p` (device pixels) points to: the nearest line (a
 * line under the pointer wins), then in it the last word starting left of
 * the pointer (the first word when the pointer is left of the line). Null
 * without words.
 */
export function wordIndexAt(words: FlatWord[], p: Point): number | null {
  if (words.length === 0) return null;
  let bestRow = -1;
  let bestDistance = Infinity;
  for (const [row, b] of lineBoxes(words)) {
    const dx = p.x < b.left ? b.left - p.x : p.x > b.right ? p.x - b.right : 0;
    const dy = p.y < b.top ? b.top - p.y : p.y > b.bottom ? p.y - b.bottom : 0;
    // Vertical distance counts more: the pointer is usually beside a line's end.
    const d = dx + 3 * dy;
    if (d < bestDistance) {
      bestDistance = d;
      bestRow = row;
    }
  }
  let index = -1;
  for (let i = 0; i < words.length; i++) {
    if (words[i].row !== bestRow) continue;
    if (index === -1 || words[i].x <= p.x) index = i;
  }
  return index;
}

/**
 * The indices of the words selected by a drag from word `a` to word `b`
 * (either order): every word between them in reading order whose line
 * overlaps, horizontally, the lines of `a` or `b`.
 */
export function selectedIndices(words: FlatWord[], a: number, b: number): number[] {
  const [from, to] = a <= b ? [a, b] : [b, a];
  if (from < 0 || to >= words.length) return [];
  const boxes = lineBoxes(words);
  const first = boxes.get(words[from].row)!;
  const last = boxes.get(words[to].row)!;
  const left = Math.min(first.left, last.left);
  const right = Math.max(first.right, last.right);
  const picked: number[] = [];
  for (let i = from; i <= to; i++) {
    const box = boxes.get(words[i].row)!;
    if (box.right > left && box.left < right) picked.push(i);
  }
  return picked;
}

/** The selected words as text: spaces within a line, line breaks between lines. */
export function selectedText(words: FlatWord[], a: number, b: number): string {
  let text = "";
  let prev: FlatWord | null = null;
  for (const i of selectedIndices(words, a, b)) {
    if (prev) text += words[i].row === prev.row ? " " : "\n";
    text += words[i].text;
    prev = words[i];
  }
  return text;
}

/** The box around the selected words, grown by `pad` and kept inside the frame (whole pixels). */
export function selectionBounds(
  words: FlatWord[],
  a: number,
  b: number,
  pad: number,
  frame: Size,
): Rect {
  const picked = selectedIndices(words, a, b).map((i) => words[i]);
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
