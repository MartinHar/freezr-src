import { describe, expect, it } from "vitest";
import { TOOLS, styleOf, toDeviceStyle, toolForKey } from "./tools";

describe("tools", () => {
  it("has the shortcuts from SPEC §4a rule 2, all different", () => {
    const keys = Object.fromEntries(TOOLS.map((t) => [t.id, t.key]));
    expect(keys).toEqual({
      arrow: "A",
      rect: "R",
      ellipse: "O",
      pen: "P",
      text: "T",
      highlighter: "H",
      step: "N",
      blur: "B",
      redact: "X",
      ruler: "M",
      picker: "I",
    });
    expect(new Set(TOOLS.map((t) => t.key)).size).toBe(TOOLS.length);
  });

  it("finds tools by key, case-insensitive", () => {
    expect(toolForKey("a")).toBe("arrow");
    expect(toolForKey("N")).toBe("step");
    expect(toolForKey("z")).toBeNull();
  });

  it("uses remembered styles over defaults", () => {
    expect(styleOf("arrow", undefined).color).toBe("#ff3b30");
    expect(styleOf("arrow", { arrow: { color: "#0a84ff", width: 8, fontSize: 20 } }).width).toBe(8);
  });

  it("scales styles to device pixels", () => {
    expect(toDeviceStyle({ color: "#fff", width: 4, fontSize: 20 }, 2)).toEqual({
      color: "#fff",
      width: 8,
      fontSize: 40,
    });
    expect(toDeviceStyle({ color: "#fff", width: 2, fontSize: 14 }, 1.25).width).toBe(3);
  });
});

describe("sizes", () => {
  it("changes width for strokes and font size for text and steps", async () => {
    const { sizeProp } = await import("./tools");
    expect(sizeProp("arrow")).toBe("width");
    expect(sizeProp("ruler")).toBe("width");
    expect(sizeProp("text")).toBe("fontSize");
    expect(sizeProp("step")).toBe("fontSize");
    expect(sizeProp("blur")).toBeNull();
    expect(sizeProp("picker")).toBeNull();
  });

  it("steps and clamps sizes within the tool's range", async () => {
    const { stepSize, clampSize } = await import("./tools");
    expect(stepSize("arrow", 4, 1)).toBe(5);
    expect(stepSize("arrow", 4, -10)).toBe(1);
    expect(stepSize("arrow", 23, 5)).toBe(24);
    expect(stepSize("text", 20, 2)).toBe(24);
    expect(stepSize("highlighter", 18, -1)).toBe(16);
    expect(clampSize("text", 500)).toBe(96);
    expect(clampSize("arrow", 0.2)).toBe(1);
  });

  it("converts a device style back to logical", async () => {
    const { toLogicalStyle } = await import("./tools");
    expect(toLogicalStyle({ color: "#000000", width: 8, fontSize: 40 }, 2)).toEqual({
      color: "#000000",
      width: 4,
      fontSize: 20,
    });
  });

  it("has a 40-colour palette without duplicates", async () => {
    const { PALETTE } = await import("./tools");
    expect(PALETTE).toHaveLength(40);
    expect(new Set(PALETTE.map((c) => c.value)).size).toBe(40);
  });
});
