import { expect, frameColor as fixture, test } from "./support/fixtures";

// Copy / save flows (step 06). Viewport 1280 x 800 at scale 2, so the frame is
// 2560 x 1600 device pixels. The harness mock records the flattened image in
// `window.__ipc.lastImage` and closes the overlay like Rust does. The default
// selection is CSS (100,100)–(700,500): device (200,200), 1200 x 800.

test("select → annotate → Copy sends the image at device-pixel size and closes", async ({
  overlay,
  toolbar,
  ipc,
}) => {
  await overlay.openEditor();
  await overlay.drag([200, 200], [400, 300]); // arrow (default tool)
  await toolbar.copy.click();

  const [[size, display]] = await ipc.calls("copyImage");
  expect(size).toEqual({ width: 1200, height: 800, bytes: 1200 * 800 * 4 });
  expect(display).toBe(1);
  // Overlay closed (the mock sent capture-cancelled).
  await expect(overlay.editor).toBeHidden();

  // Untouched pixels are exactly the frozen frame, including the grid lines.
  for (const [x, y] of [
    [1, 1],
    [0, 0],
    [1100, 700],
    [600, 650],
    [1199, 799],
  ]) {
    expect(await ipc.exportedPixel(x, y), `${x},${y}`).toEqual(fixture(200 + x, 200 + y));
  }
  // The arrow runs from image (200,200) to (600,400); its middle is drawn in.
  expect(await ipc.exportedPixel(400, 300)).not.toEqual(fixture(600, 500));
});

test("⌘C copies too", async ({ page, overlay, ipc }) => {
  await overlay.openEditor();
  await page.keyboard.press("ControlOrMeta+c");
  expect(await ipc.calls("copyImage")).toHaveLength(1);
});

test("select → blur → ⌘S saves with the blur baked in", async ({ page, overlay, ipc }) => {
  await overlay.openEditor();
  await page.keyboard.press("b");
  // CSS (300,300)–(500,400) → image (400,400)–(800,600).
  await overlay.drag([300, 300], [500, 400]);
  await page.keyboard.press("ControlOrMeta+s");

  const [[size, display, saveAs]] = await ipc.calls("saveImage");
  expect(size).toEqual({ width: 1200, height: 800, bytes: 1200 * 800 * 4 });
  expect(display).toBe(1);
  expect(saveAs).toBe(false);

  // The grid lines inside the blur are gone: no pixel on a grid line keeps
  // its white value (the blur is drawn without any detail of the frame).
  for (const [x, y] of [
    [500, 410],
    [450, 500],
    [700, 550],
  ]) {
    const frameX = 200 + x;
    const frameY = 200 + y;
    expect(fixture(frameX, frameY)).toEqual([255, 255, 255, 255]);
    expect(await ipc.exportedPixel(x, y), `${x},${y}`).not.toEqual([255, 255, 255, 255]);
  }
  // Outside the blur nothing changed.
  expect(await ipc.exportedPixel(100, 100)).toEqual(fixture(300, 300));
});

test("Save as… asks for a path (saveAs flag)", async ({ page, overlay, toolbar, ipc }) => {
  await overlay.openEditor();
  await toolbar.button("More save options").click();
  await page
    .getByRole("menu", { name: "Save options" })
    .getByRole("menuitem", { name: /^Save as…/ })
    .click();
  const [[, , saveAs]] = await ipc.calls("saveImage");
  expect(saveAs).toBe(true);
});

test("a failed save keeps the overlay open and shows the error", async ({
  page,
  overlay,
  toolbar,
  ipc,
}) => {
  await overlay.openEditor();
  await overlay.drag([200, 200], [400, 300]);
  await ipc.failNext(
    "saveImage",
    "Freezr can't save to ~/Locked. Choose another folder in Settings → Saving.",
  );
  await toolbar.save.click();
  await expect(page.getByRole("alert")).toContainText("Settings → Saving");
  await expect(overlay.editor).toBeVisible();
  await expect(overlay.annotations).toHaveAttribute("data-count", "1");
  // Trying again works and keeps the annotation.
  await toolbar.save.click();
  await expect(overlay.editor).toBeHidden();
  expect(await ipc.calls("saveImage")).toHaveLength(2);
});

test("⌘S while typing a text annotation saves the typed text", async ({ page, overlay, ipc }) => {
  await overlay.openEditor();
  await page.keyboard.press("t");
  await page.mouse.click(300, 300);
  await page.keyboard.type("Bug here");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => ipc.calls("saveImage")).toHaveLength(1);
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

test("full editor flow (SPEC §8): arrow, text, 3 steps, blur → delete step 2 → export", async ({
  page,
  overlay,
  ipc,
}) => {
  const { annotations } = overlay;
  await overlay.openEditor();

  await overlay.drag([200, 200], [400, 300]); // arrow (default tool)
  await page.keyboard.press("t");
  await page.mouse.click(150, 420);
  await page.keyboard.type("Login");
  await page.keyboard.press("Escape");

  await page.keyboard.press("n");
  for (const x of [310, 380, 450]) await page.mouse.click(x, 210);
  await expect(annotations).toHaveAttribute("data-steps", "1,2,3");

  await page.keyboard.press("b");
  await overlay.drag([500, 300], [650, 450]);
  await expect(annotations).toHaveAttribute("data-types", "arrow,text,step,step,step,blur");

  // Delete step 2: the last one renumbers to 2.
  await page.keyboard.press("n");
  await page.mouse.click(380, 210);
  await page.keyboard.press("Backspace");
  await expect(annotations).toHaveAttribute("data-steps", "1,2");
  await expect(annotations).toHaveAttribute("data-types", "arrow,text,step,step,blur");

  await page.keyboard.press("ControlOrMeta+c");
  const [[size]] = await ipc.calls("copyImage");
  expect(size).toEqual({ width: 1200, height: 800, bytes: 1200 * 800 * 4 });

  // Where step 2 was (CSS 380,210 → device 760,420 → image 560,220) is the plain frame again.
  expect(await ipc.exportedPixel(560, 220)).toEqual(fixture(760, 420));
  // Step 1 and the blurred area are baked in.
  expect(await ipc.exportedPixel(420, 220)).not.toEqual(fixture(620, 420));
  expect(await ipc.exportedPixel(950, 550)).not.toEqual(fixture(1150, 750));
});
