import { describe, expect, it } from "vitest";
import {
  flattenRows,
  rowRange,
  selectedText,
  selectionBounds,
  wordIndexAt,
  type OcrWord,
} from "./textSelect";

function w(text: string, x: number, y: number, width = 100, height = 40): OcrWord {
  return { text, x, y, width, height };
}

// Two rows: "Hello world" at y 100, "Second line here" at y 200.
const WORDS = flattenRows([
  [w("Hello", 100, 100), w("world", 220, 100)],
  [w("Second", 100, 200), w("line", 220, 200), w("here", 340, 200)],
]);

describe("text selection", () => {
  it("numbers rows in reading order", () => {
    expect(WORDS.map((x) => x.row)).toEqual([0, 0, 1, 1, 1]);
  });

  it("finds the word under or nearest the pointer", () => {
    expect(wordIndexAt(WORDS, { x: 150, y: 120 })).toBe(0);
    expect(wordIndexAt(WORDS, { x: 250, y: 120 })).toBe(1);
    // Between the words of row 1: the word to the left.
    expect(wordIndexAt(WORDS, { x: 330, y: 220 })).toBe(3);
    // Left of a row: its first word; far right: its last word.
    expect(wordIndexAt(WORDS, { x: 10, y: 210 })).toBe(2);
    expect(wordIndexAt(WORDS, { x: 2000, y: 210 })).toBe(4);
    // Above everything: the first row; below: the last row.
    expect(wordIndexAt(WORDS, { x: 230, y: 0 })).toBe(1);
    expect(wordIndexAt(WORDS, { x: 230, y: 900 })).toBe(3);
    expect(wordIndexAt([], { x: 0, y: 0 })).toBeNull();
  });

  it("copies a range with spaces in a row and line breaks between rows", () => {
    expect(selectedText(WORDS, 1, 3)).toBe("world\nSecond line");
    expect(selectedText(WORDS, 3, 1)).toBe("world\nSecond line");
    expect(selectedText(WORDS, 0, 4)).toBe("Hello world\nSecond line here");
    expect(selectedText(WORDS, 2, 2)).toBe("Second");
  });

  it("bounds the selection with padding inside the frame", () => {
    expect(selectionBounds(WORDS, 1, 3, 10, { width: 1000, height: 1000 })).toEqual({
      x: 90,
      y: 90,
      width: 240,
      height: 160,
    });
    expect(selectionBounds(WORDS, 0, 0, 200, { width: 250, height: 250 })).toEqual({
      x: 0,
      y: 0,
      width: 250,
      height: 250,
    });
  });

  it("double-click range is the whole row", () => {
    expect(rowRange(WORDS, 3)).toEqual([2, 4]);
    expect(rowRange(WORDS, 0)).toEqual([0, 1]);
  });
});
