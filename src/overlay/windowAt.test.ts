import { describe, expect, it } from "vitest";
import { windowAt } from "./selection";

const FRONT = { x: 400, y: 300, width: 800, height: 600 };
const BACK = { x: 200, y: 200, width: 1600, height: 1000 };

describe("windowAt", () => {
  it("picks the front-most window containing the point", () => {
    expect(windowAt([FRONT, BACK], { x: 500, y: 400 })).toBe(FRONT);
    expect(windowAt([FRONT, BACK], { x: 250, y: 250 })).toBe(BACK);
  });

  it("includes the top-left edge and excludes the bottom-right edge", () => {
    expect(windowAt([FRONT], { x: 400, y: 300 })).toBe(FRONT);
    expect(windowAt([FRONT], { x: 1200, y: 900 })).toBeNull();
  });

  it("is null on the desktop or with no windows", () => {
    expect(windowAt([FRONT, BACK], { x: 10, y: 10 })).toBeNull();
    expect(windowAt([], { x: 500, y: 400 })).toBeNull();
  });
});
