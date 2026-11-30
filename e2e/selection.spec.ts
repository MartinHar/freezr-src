import { expect, test } from "./support/fixtures";

// Viewport 1280 x 800 at device scale 2 (see playwright.config.ts):
// CSS pixel values below map to twice as many device pixels.

test("drag creates a selection with a device-pixel label", async ({ page, overlay, ipc }) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);

  expect(await overlay.selectionRect()).toEqual({ x: 200, y: 200, width: 600, height: 400 });
  await expect(page.getByTestId("selection-label")).toHaveText("600 × 400");
  expect(await ipc.count("claimSelection")).toBe(1);
});

test("dragging backwards works too", async ({ overlay }) => {
  await overlay.open();
  await overlay.drag([400, 300], [100, 100]);
  expect(await overlay.selectionRect()).toEqual({ x: 200, y: 200, width: 600, height: 400 });
});

test("a click without dragging does not create a selection", async ({ page, overlay }) => {
  await overlay.open();
  await page.mouse.click(300, 300);
  await expect(overlay.selection).toHaveCount(0);
});

test("the loupe is off until Z turns it on", async ({ page, overlay }) => {
  await overlay.open();
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(250, 200, { steps: 4 });
  await expect(page.getByTestId("loupe-coordinates")).toHaveCount(0);

  await page.keyboard.press("z");
  await expect(page.getByTestId("loupe-coordinates")).toHaveText("500, 400");
  await page.keyboard.press("z");
  await expect(page.getByTestId("loupe-coordinates")).toHaveCount(0);
  await page.keyboard.press("z");
  await expect(page.getByTestId("loupe-coordinates")).toHaveText("500, 400");
  // The editor opens on mouse-up; the loupe belongs to selecting.
  await page.mouse.up();
  await expect(page.getByTestId("loupe-coordinates")).toHaveCount(0);
});

test("handles resize the selection", async ({ page, overlay }) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);

  // Bottom-right handle.
  await overlay.drag([400, 300], [500, 350]);
  expect(await overlay.selectionRect()).toEqual({ x: 200, y: 200, width: 800, height: 500 });
  await expect(page.getByTestId("selection-label")).toHaveText("800 × 500");

  // Left edge handle (midpoint).
  await overlay.drag([100, 225], [50, 225]);
  expect(await overlay.selectionRect()).toEqual({ x: 100, y: 200, width: 900, height: 500 });
});

test("a selection cannot leave the display", async ({ overlay }) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);
  // Bottom-right handle dragged far past the screen edge.
  await overlay.drag([400, 300], [2000, 2000]);
  const r = await overlay.selectionRect();
  expect(r.x + r.width).toBe(2560);
  expect(r.y + r.height).toBe(1600);
});

test("arrow keys nudge by 1 device pixel, Shift by 10", async ({ page, overlay }) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  expect(await overlay.selectionRect()).toMatchObject({ x: 201, y: 201 });

  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowUp");
  expect(await overlay.selectionRect()).toMatchObject({ x: 191, y: 191, width: 600, height: 400 });
});

test("Cmd/Ctrl+A selects the whole display", async ({ page, overlay }) => {
  await overlay.open();
  await page.keyboard.press("ControlOrMeta+a");
  expect(await overlay.selectionRect()).toEqual({ x: 0, y: 0, width: 2560, height: 1600 });
  await expect(page.getByTestId("selection-label")).toHaveText("2560 × 1600");
});

test("Esc cancels the capture in one press, with the toolbar up or before selecting", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);
  await page.keyboard.press("Escape");
  expect(await ipc.count("cancelCapture")).toBe(1);

  await overlay.open();
  await page.keyboard.press("Escape");
  expect(await ipc.count("cancelCapture")).toBe(1); // new page: counted afresh
});

test("mouse-up shows the toolbar below the selection", async ({ overlay, toolbar }) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);

  await expect(overlay.selectionLayer).toHaveAttribute("data-phase", "editing");
  await expect(toolbar.root).toBeVisible();
  await expect(toolbar.root).toHaveAttribute("data-side", "below");
  const box = (await toolbar.root.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(300);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
});

test("with the toolbar up, the handles still resize and the arrows still move it", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);
  await expect(toolbar.root).toBeVisible();

  // Bottom-right handle sits at (400, 300) in CSS pixels.
  await overlay.drag([400, 300], [500, 350]);
  await expect(toolbar.root).toBeVisible();
  expect(await overlay.selectionRect()).toEqual({ x: 200, y: 200, width: 800, height: 500 });
  await expect(overlay.annotations).toHaveAttribute("data-count", "0");

  await page.keyboard.press("Shift+ArrowRight");
  expect(await overlay.selectionRect()).toEqual({ x: 210, y: 200, width: 800, height: 500 });
  await expect(toolbar.root).toBeVisible();
});

test("with the toolbar up, dragging the border moves the selection", async ({
  overlay,
  toolbar,
}) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);
  await expect(toolbar.root).toBeVisible();

  // Top border, away from the corner and midpoint handles.
  await overlay.drag([175, 100], [225, 140]);
  expect(await overlay.selectionRect()).toEqual({ x: 300, y: 280, width: 600, height: 400 });
  await expect(overlay.annotations).toHaveAttribute("data-count", "0");
  await expect(toolbar.root).toBeVisible();

  // Left border moves it back; the size never changes.
  await overlay.drag([150, 290], [100, 250]);
  expect(await overlay.selectionRect()).toEqual({ x: 200, y: 200, width: 600, height: 400 });
});

test("the toolbar goes above a selection at the bottom and stays on screen", async ({
  overlay,
  toolbar,
}) => {
  await overlay.open();
  await overlay.drag([900, 600], [1280, 800]);
  await expect(toolbar.root).toHaveAttribute("data-side", "above");
  const box = (await toolbar.root.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
});

test("double-click inside confirms", async ({ page, overlay }) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);
  await page.mouse.dblclick(250, 200);
  await expect(overlay.selectionLayer).toHaveAttribute("data-phase", "editing");
});

test("a selection started on another display clears this one", async ({ overlay, ipc }) => {
  await overlay.open();
  await overlay.drag([100, 100], [400, 300]);
  await ipc.emit("selection-claimed", 2);
  await expect(overlay.selection).toHaveCount(0);
});
