import { expect, test, type Page } from "@playwright/test";

// Scrolling capture (step 07). Viewport 1280 x 800 at device scale 2.
// `/?view=scroll-editor` opens the editor window with a tall fixture of
// 800 x 3000 CSS (1600 x 6000 device) pixels, one band colour every 100 device
// rows (see e2e/harness/ipc.mock.ts). At 100 % the image is centred: 240 px
// from the left ((1280 - 800) / 2) and 64 px from the top of the scroll view
// (room for the docked toolbar).

const TALL = { width: 1600, height: 6000 };
const LEFT = 240;
const TOP = 64;

function tallColor(x: number, y: number): number[] {
  const band = Math.floor(y / 100);
  return [(band * 37) % 256, (band * 91 + x) % 256 >= 128 ? 200 : 120, 90, 255];
}

async function ipcCalls(page: Page, name: string) {
  return page.evaluate(
    (n) => window.__ipc.calls.filter((c) => c.name === n).map((c) => c.args),
    name,
  );
}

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

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}

const scrollView = (page: Page) => page.getByTestId("scroll-view");

async function scrollPos(page: Page): Promise<{ left: number; top: number }> {
  return scrollView(page).evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop }));
}

async function openScrollEditor(page: Page) {
  await page.goto("/?view=scroll-editor");
  await expect(page.getByTestId("scroll-editor")).toBeVisible();
  await expect(page.getByTestId("editor")).toBeVisible();
}

test("the tall image opens at full width with the toolbar docked on top", async ({ page }) => {
  await openScrollEditor(page);
  await expect(page.getByTestId("zoom-value")).toHaveText("100%");
  const toolbar = page.getByRole("toolbar", { name: "Annotation tools" });
  const box = (await toolbar.boundingBox())!;
  expect(box.y).toBeLessThan(TOP);
  // The Rust copy is freed once the image is drawn.
  expect(await ipcCalls(page, "releaseStitchedImage")).toEqual([[1]]);
  // No scrolling capture or GIF inside the scrolling capture editor.
  await toolbar.getByRole("button", { name: "More tools" }).click();
  await expect(page.getByRole("menu", { name: "More tools" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Scrolling capture/ })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /^Record GIF/ })).toHaveCount(0);
});

test("Copy turns into Copied for a moment without changing its width", async ({ page }) => {
  await openScrollEditor(page);
  const toolbar = page.getByRole("toolbar", { name: "Annotation tools" });
  const copy = toolbar.getByRole("button", { name: "Copy" });
  const before = (await copy.boundingBox())!.width;
  const barBefore = (await toolbar.boundingBox())!.width;
  await copy.click();
  const copied = toolbar.getByRole("button", { name: "Copied" });
  await expect(copied).toBeVisible();
  expect((await copied.boundingBox())!.width).toBe(before);
  expect((await toolbar.boundingBox())!.width).toBe(barBefore);
  await expect(toolbar.getByRole("button", { name: "Copy" })).toBeVisible({ timeout: 3000 });
});

test("the view scrolls and an annotation lands where it was drawn", async ({ page }) => {
  await openScrollEditor(page);
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 2500);
  await expect.poll(async () => (await scrollPos(page)).top).toBeGreaterThan(1000);
  // The plain wheel scrolls; it does not change the zoom.
  await expect(page.getByTestId("zoom-value")).toHaveText("100%");
  const { left, top } = await scrollPos(page);

  await page.keyboard.press("x"); // redact: a solid black box
  await drag(page, [440, 300], [540, 400]);
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => ipcCalls(page, "copyImage")).toHaveLength(1);
  const [info] = (await ipcCalls(page, "copyImage"))[0] as [{ width: number; height: number }];
  expect(info).toMatchObject(TALL);

  // Centre of the drag in device pixels of the image.
  const cx = Math.round((490 - LEFT + left) * 2);
  const cy = Math.round((350 - TOP + top) * 2);
  expect(await exported(page, cx, cy)).toEqual([0, 0, 0, 255]);
  // Just outside the box the image is untouched.
  const below = cy + 110;
  expect(await exported(page, cx, below)).toEqual(tallColor(cx, below));
  // Far away (top of the image) too.
  expect(await exported(page, 10, 10)).toEqual(tallColor(10, 10));
});

test("zoom keys change the zoom and drawing still maps to the right pixels", async ({ page }) => {
  await openScrollEditor(page);
  await page.keyboard.press("ControlOrMeta+Minus");
  await expect(page.getByTestId("zoom-value")).toHaveText("75%");
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(page.getByTestId("zoom-value")).toHaveText("67%");
  await page.keyboard.press("ControlOrMeta+Equal");
  await expect(page.getByTestId("zoom-value")).toHaveText("75%");

  const editor = (await page.getByTestId("editor").boundingBox())!;
  await page.keyboard.press("x");
  await drag(page, [500, 300], [560, 360]);
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => ipcCalls(page, "copyImage")).toHaveLength(1);
  const cx = Math.round(((530 - editor.x) / 0.75) * 2);
  const cy = Math.round(((330 - editor.y) / 0.75) * 2);
  expect(await exported(page, cx, cy)).toEqual([0, 0, 0, 255]);

  await page.keyboard.press("ControlOrMeta+0");
  await expect(page.getByTestId("zoom-value")).toHaveText("100%");
});

test("Esc closes the editor; with an object selected it first deselects", async ({ page }) => {
  await openScrollEditor(page);
  await page.keyboard.press("r");
  await drag(page, [400, 200], [500, 300]); // the new rectangle is selected
  await page.keyboard.press("Escape");
  expect(await ipcCalls(page, "closeScrollEditor")).toHaveLength(0);
  await page.keyboard.press("Escape");
  expect(await ipcCalls(page, "closeScrollEditor")).toHaveLength(1);
});

// --- Entering scroll mode from the overlay -------------------------------------

async function select(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await drag(page, [100, 100], [700, 500]);
}

const REGION = { displayId: 1, x: 200, y: 200, width: 1200, height: 800 };

test("the toolbar button starts scrolling capture with the selection", async ({ page }) => {
  await select(page);
  await page
    .getByRole("toolbar", { name: "Annotation tools" })
    .getByRole("button", { name: "More tools" })
    .click();
  const item = page.getByRole("menuitem", { name: /^Scrolling capture/ });
  await expect(item).toHaveAttribute("aria-keyshortcuts", /.+/);
  await item.click();
  expect(await ipcCalls(page, "startScrollingCapture")).toEqual([[REGION]]);
});

test("the scrolling hotkey before selecting: confirm the selection into scroll mode", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.evaluate(() => window.__ipc.emit("scroll-hotkey", null));
  await expect(page.getByTestId("scroll-hint")).toBeVisible();
  await drag(page, [100, 100], [700, 500]);
  await page.keyboard.press("Enter");
  expect(await ipcCalls(page, "startScrollingCapture")).toEqual([[REGION]]);
  await expect(page.getByTestId("editor")).toHaveCount(0);
});

test("the scrolling hotkey with a selection starts scroll mode at once", async ({ page }) => {
  await select(page);
  await page.evaluate(() => window.__ipc.emit("scroll-hotkey", null));
  expect(await ipcCalls(page, "startScrollingCapture")).toEqual([[REGION]]);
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
}) => {
  await openScrollEditor(page);
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  const view = (await scrollView(page).boundingBox())!;
  const image = (await page.getByTestId("editor").boundingBox())!;
  const leftGap = image.x - view.x;
  const rightGap = view.x + view.width - (image.x + image.width);
  expect(Math.abs(leftGap - rightGap)).toBeLessThan(2);
  // At 10 % the whole image fits: centred vertically below the toolbar too.
  await page.getByRole("button", { name: "Zoom out" }).click();
  for (let i = 0; i < 6; i++) await page.keyboard.press("ControlOrMeta+Minus");
  await expect(page.getByTestId("zoom-value")).toHaveText("10%");
  await expect
    .poll(async () => {
      const img = (await page.getByTestId("editor").boundingBox())!;
      return Math.round(img.y + img.height / 2);
    })
    .toBeGreaterThan(400);

  const toolbar = page.getByRole("toolbar", { name: "Annotation tools" });
  await expect(toolbar).toHaveAttribute("data-side", "docked");
  const arrow = toolbar.locator("[data-tooltip]").first();
  await arrow.hover();
  const tipTop = await arrow.evaluate((el) => {
    const tip = getComputedStyle(el, "::after");
    return tip.top;
  });
  // Below the button (top = 100% + 6px), not above it.
  expect(tipTop).not.toBe("auto");
});

test("in the editor window, scrolling over the Size control changes the size", async ({ page }) => {
  await openScrollEditor(page);
  const toolbar = page.getByRole("toolbar", { name: "Annotation tools" });
  const size = toolbar.getByRole("button", { name: /^Size \d/ });
  const before = Number((await size.textContent())?.match(/\d+/)?.[0]);
  await size.hover();
  await page.mouse.wheel(0, -100); // scroll up: bigger
  await expect
    .poll(async () => Number((await size.textContent())?.match(/\d+/)?.[0]))
    .toBeGreaterThan(before);
  // The view did not scroll.
  expect((await scrollPos(page)).top).toBe(0);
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
}) => {
  await openScrollEditor(page);
  const size = page
    .getByRole("toolbar", { name: "Annotation tools" })
    .getByRole("button", { name: /^Size \d/ });
  const sizeNow = async () => Number((await size.textContent())?.match(/\d+/)?.[0]);
  await page.keyboard.press("a");
  await drag(page, [500, 300], [700, 400]); // the new arrow is selected
  const before = await sizeNow();
  await page.mouse.move(600, 500);
  await page.mouse.wheel(0, -100); // up: bigger
  await expect.poll(sizeNow).toBeGreaterThan(before);
  expect((await scrollPos(page)).top).toBe(0);

  await page.keyboard.press("Escape"); // deselect
  const after = await sizeNow();
  await page.mouse.wheel(0, 800);
  await expect.poll(async () => (await scrollPos(page)).top).toBeGreaterThan(0);
  expect(await sizeNow()).toBe(after);
});

test("? opens the shortcuts sheet in the editor window; Esc closes only the sheet", async ({
  page,
}) => {
  await openScrollEditor(page);
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
  expect(await ipcCalls(page, "closeScrollEditor")).toHaveLength(0);
});
