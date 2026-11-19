// Fixture images of the harness mock, mirrored here so tests can compare pixels.
// Viewport 1280 x 800 at device scale 2 (playwright.config.ts): CSS values map
// to twice as many device pixels.

export const FRAME = { width: 2560, height: 1600 };

/** Frozen-frame colour at a device pixel: four quadrants and a white grid every 50 px. */
export function frameColor(x: number, y: number): number[] {
  const grid = x % 50 === 0 || y % 50 === 0;
  const left = x < FRAME.width / 2;
  const top = y < FRAME.height / 2;
  return [
    grid ? 255 : left ? 220 : 40,
    grid ? 255 : top ? 200 : 60,
    grid ? 255 : left === top ? 60 : 220,
    255,
  ];
}

/** Tall scrolling-capture fixture: 800 x 3000 CSS (1600 x 6000 device) px, one band every 100 rows. */
export const TALL = { width: 1600, height: 6000 };

export function tallColor(x: number, y: number): number[] {
  const band = Math.floor(y / 100);
  return [(band * 37) % 256, (band * 91 + x) % 256 >= 128 ? 200 : 120, 90, 255];
}

/** Edge runs on Windows CI: Ctrl, Del and Explorer instead of ⌘, ⌫ and Finder. */
export const MAC = process.platform === "darwin";
