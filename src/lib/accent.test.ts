import { describe, expect, it } from "vitest";
import { ACCENT_PRESETS, accentCss, accentTokens, contrast, isHexColor, textOn } from "./accent";

describe("accent colour", () => {
  it("accepts only #rrggbb", () => {
    expect(isHexColor("#FF2d55")).toBe(true);
    for (const bad of ["ff2d55", "#ff2d5", "#gg0000", "red", ""])
      expect(isHexColor(bad)).toBe(false);
  });

  it("computes WCAG contrast", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBeCloseTo(1, 5);
  });

  it("picks white text on dark fills and black on light ones", () => {
    expect(textOn("#2563eb")).toBe("#ffffff");
    expect(textOn("#ffcc00")).toBe("#000000");
  });

  it("keeps every derived colour readable, for every preset and odd picks", () => {
    const picks = [
      ...ACCENT_PRESETS.flatMap((p) => (p.hex ? [p.hex] : [])),
      "#ffffff",
      "#000000",
      "#1c1c1e",
      "#00ffff",
    ];
    for (const hex of picks) {
      const { light, dark } = accentTokens(hex);
      expect(contrast(light["--accent"], "#ffffff"), `${hex} light text`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrast(dark["--accent"], "#1c1c1e"), `${hex} dark text`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light["--chrome-accent"], "#1c1c1e"), `${hex} chrome`).toBeGreaterThanOrEqual(
        3,
      );
      expect(
        contrast(light["--on-accent"], light["--accent-strong"]),
        `${hex} text on fill`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(light["--on-chrome-accent"], light["--chrome-accent"]),
        `${hex} text on chrome fill`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses the picked colour itself for fills", () => {
    expect(accentTokens("#FF2D55").light["--accent-strong"]).toBe("#ff2d55");
  });

  it("writes no override for the default or an invalid value", () => {
    expect(accentCss(null)).toBe("");
    expect(accentCss("pink")).toBe("");
    const css = accentCss("#ff2d55");
    expect(css).toContain("--accent-strong: #ff2d55;");
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });
});
