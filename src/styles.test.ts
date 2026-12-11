/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// SPEC §4a rule 4 / step 10.3: one set of design tokens, no gradients,
// glass or decorative animation. Tokens are defined only in the :root blocks.
const css = readFileSync(resolve(__dirname, "styles.css"), "utf8");
const firstRule = css.indexOf("@media (prefers-reduced-motion");
const rules = css.slice(firstRule).replace(/\/\*[\s\S]*?\*\//g, "");

describe("styles.css design tokens", () => {
  it("defines the token sets in :root", () => {
    const tokens = css.slice(0, firstRule);
    for (const name of ["--space-2", "--radius", "--text-md", "--accent-strong", "--chrome-bg"]) {
      expect(tokens).toContain(`${name}:`);
    }
  });

  it("uses no raw hex colours outside the token blocks", () => {
    expect(rules.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
  });

  it("uses only radius tokens (or 50% for circles)", () => {
    const radii = [...rules.matchAll(/border-radius:\s*([^;]+);/g)].map((m) => m[1].trim());
    const ok = (part: string) => /^var\(--radius[a-z-]*\)$/.test(part) || part === "0";
    expect(radii.filter((r) => r !== "50%" && !r.split(/\s+/).every(ok))).toEqual([]);
  });

  it("uses only type-scale tokens for font sizes", () => {
    const sizes = [...rules.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(sizes.filter((s) => !/^var\(--text-[a-z]+\)$/.test(s) && s !== "inherit")).toEqual([]);
  });

  it("has no gradients or glass effects", () => {
    expect(rules).not.toMatch(/gradient\(|backdrop-filter/);
  });

  it("animates only briefly: no looping animation, durations from the motion tokens", () => {
    expect(rules).not.toMatch(/infinite/);
    const animations = [...rules.matchAll(/animation:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(animations.filter((a) => a !== "none !important" && !/var\(--dur-\d\)/.test(a))).toEqual(
      [],
    );
  });
});
