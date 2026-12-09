import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";

// Capture one window (step 15, SPEC F13). `?windows=1` gives the harness two
// app windows (device pixels, scale 2): a front one at (400,300) 800 x 600 =
// CSS (200,150)–(600,450), in front of a large one at (200,200) 1600 x 1000 =
// CSS (100,100)–(900,600).

const FRONT = { x: 400, y: 300, width: 800, height: 600 };
const BACK = { x: 200, y: 200, width: 1600, height: 1000 };

type Ipc = { emit: (event: string) => Promise<void> };

/** Open the overlay and press the Capture window hotkey (⌥⇧W). */
async function open(page: Page, ipc: Ipc) {
  await page.goto("/?windows=1");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await ipc.emit("window-hotkey");
}

/** Hover until the window list has arrived and the hint shows. */
async function hover(page: Page, x: number, y: number) {
  const hint = page.getByTestId("window-hint");
  await expect(async () => {
    await page.mouse.move(x - 1, y);
    await page.mouse.move(x, y);
    await expect(hint).toBeVisible({ timeout: 200 });
  }).toPass();
  return hint;
}

async function box(locator: ReturnType<Page["getByTestId"]>) {
  return {
    x: Number(await locator.getAttribute("data-x")),
    y: Number(await locator.getAttribute("data-y")),
    width: Number(await locator.getAttribute("data-width")),
    height: Number(await locator.getAttribute("data-height")),
  };
}

test("hovering highlights the front-most window under the pointer", async ({ page, ipc }) => {
  await open(page, ipc);
  const hint = await hover(page, 300, 250);
  expect(await box(hint)).toEqual(FRONT);
  await expect(page.getByTestId("selection-label")).toHaveText("800 × 600");
  // Only the large window is under (150, 120).
  await page.mouse.move(150, 120);
  await expect.poll(() => box(hint)).toEqual(BACK);
  // Empty desktop: no highlight.
  await page.mouse.move(1000, 700);
  await expect(hint).toBeHidden();
  await expect(page.getByText(/click a window/)).toBeVisible();
});

test("a click selects exactly that window and shows the toolbar", async ({
  page,
  overlay,
  ipc,
}) => {
  await open(page, ipc);
  await hover(page, 300, 250);
  await page.mouse.down();
  await page.mouse.up();
  await expect(overlay.editor).toBeVisible();
  expect(await overlay.selectionRect()).toEqual(FRONT);
  expect(await ipc.count("claimSelection")).toBe(1);
  // While the toolbar is up, hovering highlights nothing.
  await page.mouse.move(150, 120);
  await expect(page.getByTestId("window-hint")).toBeHidden();
});

test("dragging over a window still selects a free area", async ({ page, overlay, ipc }) => {
  await open(page, ipc);
  await hover(page, 300, 250);
  await overlay.drag([300, 250], [500, 400]);
  await expect(overlay.editor).toBeVisible();
  expect(await overlay.selectionRect()).toEqual({ x: 600, y: 500, width: 400, height: 300 });
});

test("a click on the empty desktop selects nothing", async ({ page, overlay, ipc }) => {
  await open(page, ipc);
  await hover(page, 300, 250);
  await page.mouse.move(1000, 700);
  await page.mouse.down();
  await page.mouse.up();
  await expect(overlay.selection).toBeHidden();
  await expect(overlay.editor).toBeHidden();
});

test("without the hotkey, hovering highlights no window", async ({ page, overlay }) => {
  await page.goto("/?windows=1");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.mouse.move(299, 250);
  await page.mouse.move(300, 250);
  await page.waitForTimeout(300);
  await expect(page.getByTestId("window-hint")).toBeHidden();
  // A click there selects nothing either.
  await page.mouse.down();
  await page.mouse.up();
  await expect(overlay.editor).toBeHidden();
  await expect(page.getByText(/Drag to select an area/)).toBeVisible();
});
