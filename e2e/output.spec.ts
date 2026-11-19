import { expect, test, type Page } from "@playwright/test";

// Copy / save flows (step 06). Viewport 1280 x 800 at scale 2, so the frame is
// 2560 x 1600 device pixels. The harness mock records the flattened image in
// `window.__ipc.lastImage` and closes the overlay like Rust does.

const FRAME = { width: 2560, height: 1600 };

/** Fixture colour at a device pixel (same formula as e2e/harness/ipc.mock.ts). */
function fixture(x: number, y: number): number[] {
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

/** Select CSS (100,100)–(700,500): device (200,200), 1200 x 800. */
async function openEditor(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("editor")).toBeVisible();
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}

const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Annotation tools" });

async function calls(page: Page, name: string) {
  return page.evaluate(
    (n) => window.__ipc.calls.filter((c) => c.name === n).map((c) => c.args),
    name,
  );
}

/** RGBA of the exported image at (x, y), in the image's own coordinates. */
async function exported(page: Page, x: number, y: number): Promise<number[]> {
  return page.evaluate(
    ([x, y]) => {
      const img = window.__ipc.lastImage!;
      const i = (y * img.width + x) * 4;
      return Array.from(img.data.slice(i, i + 4));
    },
    [x, y],
  );
}

test("select → annotate → Copy sends the image at device-pixel size and closes", async ({
  page,
}) => {
  await openEditor(page);
  await drag(page, [200, 200], [400, 300]); // arrow (default tool)
  await toolbar(page).getByRole("button", { name: "Copy", exact: true }).click();

  const [[size, display]] = await calls(page, "copyImage");
  expect(size).toEqual({ width: 1200, height: 800, bytes: 1200 * 800 * 4 });
  expect(display).toBe(1);
  // Overlay closed (the mock sent capture-cancelled).
  await expect(page.getByTestId("editor")).toBeHidden();

  // Untouched pixels are exactly the frozen frame, including the grid lines.
  for (const [x, y] of [
    [1, 1],
    [0, 0],
    [1100, 700],
    [600, 650],
    [1199, 799],
  ]) {
    expect(await exported(page, x, y), `${x},${y}`).toEqual(fixture(200 + x, 200 + y));
  }
  // The arrow runs from image (200,200) to (600,400); its middle is drawn in.
  expect(await exported(page, 400, 300)).not.toEqual(fixture(600, 500));
});

test("⌘C copies too", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("ControlOrMeta+c");
  expect(await calls(page, "copyImage")).toHaveLength(1);
});

test("select → blur → ⌘S saves with the blur baked in", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("b");
  // CSS (300,300)–(500,400) → image (400,400)–(800,600).
  await drag(page, [300, 300], [500, 400]);
  await page.keyboard.press("ControlOrMeta+s");

  const [[size, display, saveAs]] = await calls(page, "saveImage");
  expect(size).toEqual({ width: 1200, height: 800, bytes: 1200 * 800 * 4 });
  expect(display).toBe(1);
  expect(saveAs).toBe(false);

  // The grid lines inside the blur are gone: no pixel on a grid line keeps
  // its white value (pixelation averages it with the coloured squares).
  for (const [x, y] of [
    [500, 410],
    [450, 500],
    [700, 550],
  ]) {
    const frameX = 200 + x;
    const frameY = 200 + y;
    expect(fixture(frameX, frameY)).toEqual([255, 255, 255, 255]);
    expect(await exported(page, x, y), `${x},${y}`).not.toEqual([255, 255, 255, 255]);
  }
  // Outside the blur nothing changed.
  expect(await exported(page, 100, 100)).toEqual(fixture(300, 300));
});

test("Save as… asks for a path (saveAs flag)", async ({ page }) => {
  await openEditor(page);
  await toolbar(page).getByRole("button", { name: "More save options" }).click();
  await page
    .getByRole("menu", { name: "Save options" })
    .getByRole("menuitem", { name: /^Save as…/ })
    .click();
  const [[, , saveAs]] = await calls(page, "saveImage");
  expect(saveAs).toBe(true);
});

test("a failed save keeps the overlay open and shows the error", async ({ page }) => {
  await openEditor(page);
  await drag(page, [200, 200], [400, 300]);
  await page.evaluate(() => {
    window.__ipc.failNext.saveImage =
      "Freezr can't save to ~/Locked. Choose another folder in Settings → Saving.";
  });
  await toolbar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Settings → Saving");
  await expect(page.getByTestId("editor")).toBeVisible();
  await expect(page.getByTestId("annotations")).toHaveAttribute("data-count", "1");
  // Trying again works and keeps the annotation.
  await toolbar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("editor")).toBeHidden();
  expect(await calls(page, "saveImage")).toHaveLength(2);
});

test("⌘S while typing a text annotation saves the typed text", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("t");
  await page.mouse.click(300, 300);
  await page.keyboard.type("Bug here");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => calls(page, "saveImage")).toHaveLength(1);
  // The text starts at CSS (300,300) → image (400,400): some pixels of its
  // first line differ from the frame.
  const changed = await page.evaluate(() => {
    const img = window.__ipc.lastImage!;
    let n = 0;
    for (let y = 400; y < 440; y++) {
      for (let x = 400; x < 600; x++) {
        // Frame pixel (200 + x, 200 + y): top-left quadrant, grid every 50.
        const grid = (200 + x) % 50 === 0 || (200 + y) % 50 === 0;
        const want = grid ? [255, 255, 255] : [220, 200, 60];
        const i = (y * img.width + x) * 4;
        if (want.some((v, k) => img.data[i + k] !== v)) n++;
      }
    }
    return n;
  });
  expect(changed).toBeGreaterThan(200);
});
