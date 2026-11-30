/**
 * Accent colour (Settings → Appearance).
 *
 * The user picks one colour. Every window derives readable variants from it
 * and overrides the accent tokens of `styles.css` with a `<style>` element:
 * - fills (buttons, switches, toolbar Copy/Save) use the colour itself, with
 *   white or black text, whichever reads better;
 * - accent text and focus rings are darkened (light theme) or lightened
 *   (dark theme) until they reach 4.5:1 on the window background;
 * - the dark toolbar's accent is lightened until it reaches 3:1 on it.
 * `null` removes the override: Freezr's default blues.
 */
import { getSettings, onAccentChanged } from "./ipc";

export interface AccentPreset {
  name: string;
  /** `null`: Freezr's default blue. */
  hex: string | null;
  /** Colour of the swatch. */
  swatch: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { name: "Blue", hex: null, swatch: "#0a84ff" },
  { name: "Purple", hex: "#af52de", swatch: "#af52de" },
  { name: "Pink", hex: "#ff2d55", swatch: "#ff2d55" },
  { name: "Red", hex: "#ff3b30", swatch: "#ff3b30" },
  { name: "Orange", hex: "#ff9500", swatch: "#ff9500" },
  { name: "Yellow", hex: "#ffcc00", swatch: "#ffcc00" },
  { name: "Green", hex: "#28cd41", swatch: "#28cd41" },
  { name: "Graphite", hex: "#8e8e93", swatch: "#8e8e93" },
];

type Rgb = [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
/** `--bg` (light), `--bg` / `--chrome-bg` (dark) in styles.css. */
const LIGHT_BG: Rgb = [255, 255, 255];
const DARK_BG: Rgb = [28, 28, 30];

export function isHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
}

function parse(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG relative luminance. */
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours (1–21). */
export function contrast(a: string, b: string): number {
  const la = luminance(parse(a));
  const lb = luminance(parse(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Move `hex` towards black or white (whichever is away from `bg`) in small
 * steps until it reaches `ratio` against `bg`.
 */
export function readableOn(hex: string, bg: Rgb, ratio: number): string {
  const towards = luminance(bg) > 0.5 ? BLACK : WHITE;
  const start = parse(hex);
  const bgHex = toHex(bg);
  for (let t = 0; t <= 1; t += 0.02) {
    const candidate = toHex(mix(start, towards, t));
    if (contrast(candidate, bgHex) >= ratio) return candidate;
  }
  return toHex(towards);
}

/** White or black text on a fill of `hex`, whichever has more contrast. */
export function textOn(hex: string): string {
  return contrast(hex, "#ffffff") >= contrast(hex, "#000000") ? "#ffffff" : "#000000";
}

export interface AccentTokens {
  light: Record<string, string>;
  dark: Record<string, string>;
}

/** CSS custom properties for an accent colour. */
export function accentTokens(hex: string): AccentTokens {
  const fill = hex.toLowerCase();
  const chrome = readableOn(fill, DARK_BG, 3);
  const shared = {
    "--accent-strong": fill,
    "--accent-strong-hover": toHex(mix(parse(fill), BLACK, 0.15)),
    "--on-accent": textOn(fill),
    "--chrome-accent": chrome,
    "--on-chrome-accent": textOn(chrome),
  };
  const lightText = readableOn(fill, LIGHT_BG, 4.5);
  const darkText = readableOn(fill, DARK_BG, 4.5);
  return {
    light: { ...shared, "--accent": lightText, "--focus": lightText },
    dark: { ...shared, "--accent": darkText, "--focus": darkText },
  };
}

/** The stylesheet text for an accent colour (empty for the default). */
export function accentCss(hex: string | null): string {
  if (!hex || !isHexColor(hex)) return "";
  const { light, dark } = accentTokens(hex);
  const block = (tokens: Record<string, string>) =>
    Object.entries(tokens)
      .map(([k, v]) => `${k}: ${v};`)
      .join(" ");
  return (
    `:root { ${block(light)} }\n` +
    `@media (prefers-color-scheme: dark) { :root { ${block(dark)} } }`
  );
}

const STYLE_ID = "freezr-accent";

/** Recolour this window. */
export function applyAccent(hex: string | null): void {
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ID;
    document.head.appendChild(el);
  }
  el.textContent = accentCss(hex);
}

/** At start-up of every window: apply the stored accent and follow changes. */
export function initAccent(): void {
  getSettings()
    .then((s) => applyAccent(s.appearance?.accent ?? null))
    .catch(() => {});
  onAccentChanged(applyAccent).catch(() => {});
}
