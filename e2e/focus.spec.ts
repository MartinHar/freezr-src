import { expect, test, type Page } from "@playwright/test";

// Step 10.7: complete Tab order and a visible focus ring.
// WebKit only moves Tab through buttons with Alt+Tab unless "full keyboard
// access" is on, so the walk uses the browser's sequential focus directly.

const TAB = process.platform === "darwin" ? "Alt+Tab" : "Tab";

/** Press Tab `n` times; return the accessible name (or tag) of each focused element. */
async function walk(page: Page, n: number): Promise<string[]> {
  const names: string[] = [];
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(TAB);
    names.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return "(body)";
        return el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName;
      }),
    );
  }
  return names;
}

async function focusRingWidth(page: Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const style = getComputedStyle(el);
    return style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth);
  });
}

test("overlay toolbar: Tab reaches every tool, then Copy and Save, with a focus ring", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("editor")).toBeVisible();

  const toolbar = page.getByRole("toolbar", { name: "Annotation tools" });
  const count = await toolbar.getByRole("button").count();
  const names = await walk(page, count + 2);
  // Left to right as on screen: tools, More, options, then the primary actions.
  expect(names.slice(0, 7)).toEqual([
    "Arrow",
    "Rectangle",
    "Text",
    "Numbered step",
    "Pen",
    "Blur",
    "More tools",
  ]);
  const copy = names.indexOf("Copy");
  expect(names.slice(copy, copy + 3)).toEqual(["Copy", "Save", "More save options"]);
  expect(await focusRingWidth(page)).toBeGreaterThanOrEqual(2);
});

test("main window: Tab goes top bar → content, every stop shows a focus ring", async ({ page }) => {
  await page.goto("/?view=history");
  await expect(page.locator(".hcard").first()).toBeVisible();
  const names = await walk(page, 8);
  expect(names[0]).toBe("History");
  expect(names).toContain("Keyboard shortcuts");
  expect(names).not.toContain("(body)");

  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByRole("tab", { name: "Settings" }).focus();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press(TAB);
    expect(await focusRingWidth(page)).toBeGreaterThanOrEqual(2);
  }
});

test("keyboard only: capture → arrow → step → move → copy", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a"); // whole screen
  await expect(page.getByTestId("editor")).toBeVisible();
  const annotations = page.getByTestId("annotations");

  await page.keyboard.press("a");
  await page.keyboard.press("Enter"); // arrow in the middle, selected
  await expect(annotations).toHaveAttribute("data-types", "arrow");
  await page.keyboard.press("Shift+ArrowRight"); // move it 10 px
  await page.keyboard.press("Escape"); // deselect

  await page.keyboard.press("n");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter"); // a second step, next to the first
  await expect(annotations).toHaveAttribute("data-types", "arrow,step,step");

  await page.keyboard.press("ControlOrMeta+c");
  await expect
    .poll(() =>
      page.evaluate(() => window.__ipc.calls.filter((c) => c.name === "copyImage").length),
    )
    .toBe(1);
});

test("Enter on a focused toolbar button presses the button, it does not place", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByTestId("editor")).toBeVisible();
  const rect = page
    .getByRole("toolbar", { name: "Annotation tools" })
    .getByRole("button", { name: "Rectangle", exact: true });
  await rect.focus();
  await page.keyboard.press("Enter");
  await expect(rect).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("annotations")).toHaveAttribute("data-count", "0");
});
