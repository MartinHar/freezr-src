import { expect, REGION, TALL, tallColor, test, TOP } from "./support/fixtures";

// Scrolling capture (step 07). Viewport 1280 x 800 at device scale 2.
// `/?view=scroll-editor` opens the editor window with a tall fixture of
// 800 x 3000 CSS (1600 x 6000 device) pixels, one band colour every 100 device
// rows (see e2e/harness/ipc.mock.ts and e2e/support/scroll.ts).

test("the tall image opens at full width with the toolbar docked on top", async ({
  page,
  toolbar,
  ipc,
  scrollEditor,
}) => {
  await scrollEditor.open();
  await expect(scrollEditor.zoomValue).toHaveText("100%");
  const box = (await toolbar.root.boundingBox())!;
  expect(box.y).toBeLessThan(TOP);
  // The Rust copy is freed once the image is drawn.
  expect(await ipc.calls("releaseStitchedImage")).toEqual([[1]]);
  // No scrolling capture or GIF inside the scrolling capture editor.
  await toolbar.root.getByRole("button", { name: "More tools" }).click();
  await expect(page.getByRole("menu", { name: "More tools" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Scrolling capture/ })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /^Record GIF/ })).toHaveCount(0);
});

test("Copy turns into Copied for a moment without changing its width", async ({
  toolbar,
  scrollEditor,
}) => {
  await scrollEditor.open();
  const copy = toolbar.root.getByRole("button", { name: "Copy", exact: true });
  const before = (await copy.boundingBox())!.width;
  const barBefore = (await toolbar.root.boundingBox())!.width;
  await copy.click();
  const copied = toolbar.root.getByRole("button", { name: "Copied" });
  await expect(copied).toBeVisible();
  expect((await copied.boundingBox())!.width).toBe(before);
  expect((await toolbar.root.boundingBox())!.width).toBe(barBefore);
  await expect(toolbar.root.getByRole("button", { name: "Copy", exact: true })).toBeVisible({
    timeout: 3000,
  });
});

test("the view scrolls and an annotation lands where it was drawn", async ({
  page,
  overlay,
  ipc,
  scrollEditor,
}) => {
  await scrollEditor.open();
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 2500);
  await expect.poll(async () => (await scrollEditor.scrollPos()).top).toBeGreaterThan(1000);
  // The plain wheel scrolls; it does not change the zoom.
  await expect(scrollEditor.zoomValue).toHaveText("100%");
  await page.keyboard.press("x"); // redact: a solid black box
  await overlay.drag([440, 300], [540, 400]);
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => ipc.calls("copyImage")).toHaveLength(1);
  const [info] = (await ipc.calls("copyImage"))[0] as [{ width: number; height: number }];
  expect(info).toMatchObject(TALL);

  // Centre of the drag in device pixels of the image, measured from where the
  // image is on screen (classic scrollbars on Linux shift it a little).
  const editor = (await overlay.editor.boundingBox())!;
  const cx = Math.round((490 - editor.x) * 2);
  const cy = Math.round((350 - editor.y) * 2);
  expect(await ipc.exportedPixel(cx, cy)).toEqual([0, 0, 0, 255]);
  // Just outside the box the image is untouched.
  const below = cy + 110;
  expect(await ipc.exportedPixel(cx, below)).toEqual(tallColor(cx, below));
  // Far away (top of the image) too.
  expect(await ipc.exportedPixel(10, 10)).toEqual(tallColor(10, 10));
});

test("zoom keys change the zoom and drawing still maps to the right pixels", async ({
  page,
  overlay,
  ipc,
  scrollEditor,
}) => {
  await scrollEditor.open();
  await page.keyboard.press("ControlOrMeta+Minus");
  await expect(scrollEditor.zoomValue).toHaveText("75%");
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(scrollEditor.zoomValue).toHaveText("67%");
  await page.keyboard.press("ControlOrMeta+Equal");
  await expect(scrollEditor.zoomValue).toHaveText("75%");

  const editor = (await overlay.editor.boundingBox())!;
  await page.keyboard.press("x");
  await overlay.drag([500, 300], [560, 360]);
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => ipc.calls("copyImage")).toHaveLength(1);
  const cx = Math.round(((530 - editor.x) / 0.75) * 2);
  const cy = Math.round(((330 - editor.y) / 0.75) * 2);
  expect(await ipc.exportedPixel(cx, cy)).toEqual([0, 0, 0, 255]);

  await page.keyboard.press("ControlOrMeta+0");
  await expect(scrollEditor.zoomValue).toHaveText("100%");
});

test("Esc closes the editor; with an object selected it first deselects", async ({
  page,
  overlay,
  ipc,
  scrollEditor,
}) => {
  await scrollEditor.open();
  await page.keyboard.press("r");
  await overlay.drag([400, 200], [500, 300]); // the new rectangle is selected
  await page.keyboard.press("Escape");
  expect(await ipc.calls("closeScrollEditor")).toHaveLength(0);
  await page.keyboard.press("Escape");
  expect(await ipc.calls("closeScrollEditor")).toHaveLength(1);
});

// --- Entering scroll mode from the overlay -------------------------------------

test("the toolbar button starts scrolling capture with the selection", async ({
  page,
  overlay,
  toolbar,
  ipc,
}) => {
  await overlay.select();
  await toolbar.more.click();
  const item = page.getByRole("menuitem", { name: /^Scrolling capture/ });
  await expect(item).toHaveAttribute("aria-keyshortcuts", /.+/);
  await item.click();
  expect(await ipc.calls("startScrollingCapture")).toEqual([[REGION]]);
});

test("the scrolling hotkey before selecting: confirm the selection into scroll mode", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.open();
  await ipc.emit("scroll-hotkey");
  await expect(page.getByTestId("scroll-hint")).toBeVisible();
  await overlay.drag([100, 100], [700, 500]);
  await page.keyboard.press("Enter");
  expect(await ipc.calls("startScrollingCapture")).toEqual([[REGION]]);
  await expect(overlay.editor).toHaveCount(0);
});

test("the scrolling hotkey with a selection starts scroll mode at once", async ({
  overlay,
  ipc,
}) => {
  await overlay.select();
  await ipc.emit("scroll-hotkey");
  expect(await ipc.calls("startScrollingCapture")).toEqual([[REGION]]);
});

test("panel buttons keep their key and label inside the button", async ({ page }) => {
  // Same size as the panel window (280 x 380).
  await page.setViewportSize({ width: 280, height: 380 });
  await page.goto("/?view=scroll-panel");
  await expect(page.getByRole("alert")).toHaveText(/No overlap found/);
  const buttons = page.getByTestId("scroll-panel").getByRole("button");
  await expect(buttons).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    const button = (await buttons.nth(i).boundingBox())!;
    for (const part of ["kbd", ".sp-key-label"]) {
      const box = (await buttons.nth(i).locator(part).boundingBox())!;
      expect(box.x, `button ${i} ${part}`).toBeGreaterThanOrEqual(button.x);
      expect(box.x + box.width, `button ${i} ${part}`).toBeLessThanOrEqual(
        button.x + button.width + 0.5,
      );
      // One line: the label is not taller than the button.
      expect(box.height).toBeLessThanOrEqual(button.height);
    }
    // The label is not cut off.
    const cut = await buttons
      .nth(i)
      .locator(".sp-key-label")
      .evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(cut, `button ${i} label cut off`).toBe(false);
  }
});

test("the image stays centred when zoomed out, and the toolbar tooltips open below it", async ({
  page,
  overlay,
  toolbar,
  scrollEditor,
}) => {
  await scrollEditor.open();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  const view = (await scrollEditor.scrollView.boundingBox())!;
  const image = (await overlay.editor.boundingBox())!;
  const leftGap = image.x - view.x;
  const rightGap = view.x + view.width - (image.x + image.width);
  expect(Math.abs(leftGap - rightGap)).toBeLessThan(2);
  // At 10 % the whole image fits: centred vertically below the toolbar too.
  await page.getByRole("button", { name: "Zoom out" }).click();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ControlOrMeta+Minus");
  await expect(scrollEditor.zoomValue).toHaveText("10%");
  await expect
    .poll(async () => {
      const img = (await overlay.editor.boundingBox())!;
      return Math.round(img.y + img.height / 2);
    })
    .toBeGreaterThan(400);

  await expect(toolbar.root).toHaveAttribute("data-side", "docked");
  const arrow = toolbar.root.locator("[data-tooltip]").first();
  await arrow.hover();
  const tipTop = await arrow.evaluate((el) => {
    const tip = getComputedStyle(el, "::after");
    return tip.top;
  });
  // Below the button (top = 100% + 6px), not above it.
  expect(tipTop).not.toBe("auto");
});

test("in the editor window, scrolling over the Size control changes the size", async ({
  page,
  toolbar,
  scrollEditor,
}) => {
  await scrollEditor.open();
  const size = toolbar.size;
  const before = Number((await size.textContent())?.match(/\d+/)?.[0]);
  await size.hover();
  await page.mouse.wheel(0, -100); // scroll up: bigger
  await expect
    .poll(async () => Number((await size.textContent())?.match(/\d+/)?.[0]))
    .toBeGreaterThan(before);
  // The view did not scroll.
  expect((await scrollEditor.scrollPos()).top).toBe(0);
  // The slider in the popover can be dragged here too.
  await size.click();
  const slider = page.getByRole("dialog", { name: "Size" }).getByRole("slider", { name: "Size" });
  const value = Number(await slider.inputValue());
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 4, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(Number(await slider.inputValue())).toBeLessThan(value);
});

test("in the editor window, the wheel resizes a just-drawn arrow, and scrolls once deselected", async ({
  page,
  overlay,
  toolbar,
  scrollEditor,
}) => {
  await scrollEditor.open();
  const size = toolbar.size;
  const sizeNow = async () => Number((await size.textContent())?.match(/\d+/)?.[0]);
  await page.keyboard.press("a");
  await overlay.drag([500, 300], [700, 400]); // the new arrow is selected
  const before = await sizeNow();
  await page.mouse.move(600, 500);
  await page.mouse.wheel(0, -100); // up: bigger
  await expect.poll(sizeNow).toBeGreaterThan(before);
  expect((await scrollEditor.scrollPos()).top).toBe(0);

  await page.keyboard.press("Escape"); // deselect
  const after = await sizeNow();
  await page.mouse.wheel(0, 800);
  await expect.poll(async () => (await scrollEditor.scrollPos()).top).toBeGreaterThan(0);
  expect(await sizeNow()).toBe(after);
});

test("? opens the shortcuts sheet in the editor window; Esc closes only the sheet", async ({
  page,
  ipc,
  scrollEditor,
}) => {
  await scrollEditor.open();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
  expect(await ipc.calls("closeScrollEditor")).toHaveLength(0);
});
