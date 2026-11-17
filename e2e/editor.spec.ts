import { expect, test, type Page } from "@playwright/test";

// Viewport 1280 x 800 at device scale 2; the fixture frame has a white grid
// every 50 device pixels and coloured quadrants (see e2e/harness/ipc.mock.ts).

async function openEditor(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor")).toBeVisible();
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}

const canvas = (page: Page) => page.getByTestId("annotations");
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Annotation tools" });

async function ipcCalls(page: Page, name: string) {
  return page.evaluate(
    (n) => window.__ipc.calls.filter((c) => c.name === n).map((c) => c.args),
    name,
  );
}

test("every toolbar button has a tooltip; tools show their shortcut", async ({ page }) => {
  await openEditor(page);
  const buttons = toolbar(page).getByRole("button");
  const count = await buttons.count();
  expect(count).toBeGreaterThan(15);
  for (let i = 0; i < count; i++) {
    const tip = await buttons.nth(i).getAttribute("data-tooltip");
    expect(tip, `button ${i}`).toBeTruthy();
  }
  for (const [name, key] of [
    ["Arrow", "A"],
    ["Rectangle", "R"],
    ["Ellipse", "O"],
    ["Pen", "P"],
    ["Text", "T"],
    ["Highlighter", "H"],
    ["Numbered step", "N"],
    ["Blur", "B"],
    ["Redact", "X"],
    ["Ruler", "M"],
    ["Color picker", "I"],
  ]) {
    await expect(toolbar(page).getByRole("button", { name, exact: true })).toHaveAttribute(
      "data-tooltip",
      `${name} · ${key}`,
    );
  }
});

test("letter shortcuts switch tools", async ({ page }) => {
  await openEditor(page);
  const editor = page.getByTestId("editor");
  await expect(editor).toHaveAttribute("data-tool", "arrow");
  for (const [key, tool] of [
    ["r", "rect"],
    ["o", "ellipse"],
    ["p", "pen"],
    ["h", "highlighter"],
    ["t", "text"],
    ["n", "step"],
    ["b", "blur"],
    ["x", "redact"],
    ["m", "ruler"],
    ["i", "picker"],
    ["a", "arrow"],
  ]) {
    await page.keyboard.press(key);
    await expect(editor).toHaveAttribute("data-tool", tool);
  }
  await expect(toolbar(page).getByRole("button", { name: "Arrow", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("draws an arrow, a rectangle and a blur", async ({ page }) => {
  await openEditor(page);
  await drag(page, [200, 200], [400, 300]);
  await expect(canvas(page)).toHaveAttribute("data-types", "arrow");
  await page.keyboard.press("r");
  await drag(page, [450, 150], [600, 250]);
  await page.keyboard.press("b");
  await drag(page, [150, 350], [300, 450]);
  await expect(canvas(page)).toHaveAttribute("data-types", "arrow,rect,blur");
});

test("a tiny drag does not create a shape", async ({ page }) => {
  await openEditor(page);
  await page.mouse.click(300, 300);
  await expect(canvas(page)).toHaveAttribute("data-count", "0");
});

test("adds text; typing does not switch tools; Esc finishes", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("t");
  await page.mouse.click(300, 250);
  const field = page.getByRole("textbox", { name: "Text annotation" });
  await expect(field).toBeFocused();
  await page.keyboard.type("Bar");
  await page.keyboard.press("Enter");
  await page.keyboard.type("rope");
  await expect(page.getByTestId("editor")).toHaveAttribute("data-tool", "text");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(canvas(page)).toHaveAttribute("data-types", "text");
  // Still editing (Esc finished the text only).
  await expect(page.getByTestId("selection-layer")).toHaveAttribute("data-phase", "editing");
});

test("steps number themselves and renumber after a delete; undo/redo keep numbers", async ({
  page,
}) => {
  await openEditor(page);
  await page.keyboard.press("n");
  await page.mouse.click(200, 200);
  await page.mouse.click(300, 200);
  await page.mouse.click(400, 200);
  await expect(canvas(page)).toHaveAttribute("data-steps", "1,2,3");

  // Select step 2 and delete it.
  await page.mouse.click(300, 200);
  await page.keyboard.press("Backspace");
  await expect(canvas(page)).toHaveAttribute("data-steps", "1,2");
  await expect(canvas(page)).toHaveAttribute("data-count", "2");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas(page)).toHaveAttribute("data-steps", "1,2,3");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(canvas(page)).toHaveAttribute("data-steps", "1,2");

  // The next new step continues after the highest.
  await page.mouse.click(500, 200);
  await expect(canvas(page)).toHaveAttribute("data-steps", "1,2,3");
});

test("undo and redo through a mixed sequence, by keyboard and toolbar", async ({ page }) => {
  await openEditor(page);
  await drag(page, [200, 200], [300, 260]);
  await page.keyboard.press("r");
  await drag(page, [350, 150], [450, 250]);
  await page.keyboard.press("n");
  await page.mouse.click(500, 400);
  await expect(canvas(page)).toHaveAttribute("data-types", "arrow,rect,step");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas(page)).toHaveAttribute("data-types", "arrow,rect");
  await toolbar(page).getByRole("button", { name: "Undo" }).click();
  await expect(canvas(page)).toHaveAttribute("data-types", "arrow");
  await toolbar(page).getByRole("button", { name: "Redo" }).click();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(canvas(page)).toHaveAttribute("data-types", "arrow,rect,step");
  await expect(toolbar(page).getByRole("button", { name: "Redo" })).toBeDisabled();
});

test("objects can be moved after placing", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("x");
  await drag(page, [200, 200], [300, 300]);
  // Drag the redaction by its middle; it is one undo step.
  await drag(page, [250, 250], [350, 300]);
  await expect(canvas(page)).toHaveAttribute("data-count", "1");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas(page)).toHaveAttribute("data-count", "1");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas(page)).toHaveAttribute("data-count", "0");
});

test("the color picker copies the hex of the frozen-frame pixel", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("i");
  // CSS (301, 251) = device (602, 502): top-left quadrant, not on the grid.
  await page.mouse.click(301, 251);
  await expect(page.getByTestId("picked-color")).toContainText("#DCC83C");
  await expect(page.getByTestId("picked-color")).toContainText("rgb(220, 200, 60)");
  expect(await ipcCalls(page, "copyText")).toContainEqual(["#DCC83C"]);
  await expect(page.getByRole("status")).toContainText("Copied #DCC83C");
});

test("Esc deselects first, then goes back to adjusting the selection", async ({ page }) => {
  await openEditor(page);
  await drag(page, [200, 200], [400, 300]); // new arrow is selected
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("selection-layer")).toHaveAttribute("data-phase", "editing");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("selection-layer")).toHaveAttribute("data-phase", "selecting");
});

test("the colour palette sets and remembers a tool colour", async ({ page }) => {
  await openEditor(page);
  await toolbar(page).getByRole("button", { name: "Color", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Colors" });
  await expect(palette.getByRole("button")).toHaveCount(40);
  await palette.getByRole("button", { name: "Dark green" }).click();
  await expect(toolbar(page).getByRole("button", { name: "Color", exact: true })).toHaveAttribute(
    "data-tooltip",
    "Color · Dark green",
  );
  // Saved (debounced) for the arrow tool.
  await expect
    .poll(async () => JSON.stringify(await ipcCalls(page, "setSettings")))
    .toContain('"arrow":{"color":"#1e7a35"');
  // Esc closes the palette only, not the editor.
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(page.getByTestId("selection-layer")).toHaveAttribute("data-phase", "editing");
});

test("a custom colour can be chosen", async ({ page }) => {
  await openEditor(page);
  await toolbar(page).getByRole("button", { name: "Color", exact: true }).click();
  await page.getByLabel("Custom color").fill("#123456");
  await expect(page.getByRole("dialog", { name: "Colors" })).toContainText("#123456");
});

test("the size slider changes the size of the selected object as one undo step", async ({
  page,
}) => {
  await openEditor(page);
  await drag(page, [200, 200], [400, 300]); // arrow, selected
  const sizeButton = toolbar(page).getByRole("button", { name: "Size", exact: true });
  await expect(sizeButton).toContainText("4");
  await sizeButton.click();
  const dialog = page.getByRole("dialog", { name: "Size" });
  await dialog.getByRole("button", { name: "Bigger" }).click();
  await dialog.getByRole("button", { name: "Bigger" }).click();
  await dialog.getByRole("slider", { name: "Size" }).fill("12");
  await expect(sizeButton).toContainText("12");

  // Add + one merged update.
  await page.keyboard.press("Escape"); // close the popover
  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas(page)).toHaveAttribute("data-count", "1");
  // The arrow is back to 4 px (the tool keeps the remembered 12 px).
  await page.mouse.click(300, 250);
  await expect(sizeButton).toHaveText("4px");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas(page)).toHaveAttribute("data-count", "0");
});

test("scrolling changes the text size", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("t");
  const sizeButton = toolbar(page).getByRole("button", { name: "Size", exact: true });
  await expect(sizeButton).toContainText("20");
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, -100); // scroll up = bigger
  await expect(sizeButton).toContainText(/2[2-9]|[3-9][0-9]/);
  await expect(page.getByRole("status")).toContainText("Text size");
  // Scrolling over the toolbar does nothing.
  const before = await sizeButton.textContent();
  const box = (await toolbar(page).boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  await expect(sizeButton).toHaveText(before!);
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, 400);
  await expect(sizeButton).toContainText(/1[0-9]/);
});

test("selecting an object shows its tool and style", async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press("r");
  await drag(page, [200, 200], [400, 300]);
  await page.keyboard.press("a"); // switch tool, deselects
  await page.mouse.click(200, 250); // click the rectangle's outline
  await expect(page.getByTestId("editor")).toHaveAttribute("data-tool", "rect");
});

test("popovers stay fully on screen when the toolbar is near the bottom", async ({ page }) => {
  await page.goto("/");
  await page.mouse.move(40, 30);
  await page.mouse.down();
  await page.mouse.move(1240, 700, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("Enter");
  const bar = (await toolbar(page).boundingBox())!;
  expect(bar.y + bar.height).toBeGreaterThan(700); // toolbar sits below, near the edge

  for (const [button, dialog] of [
    ["Color", "Colors"],
    ["Size", "Size"],
  ]) {
    await toolbar(page).getByRole("button", { name: button, exact: true }).click();
    const pop = page.getByRole("dialog", { name: dialog });
    await expect(pop).toBeVisible();
    const box = (await pop.boundingBox())!;
    expect(box.y, `${dialog} top`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${dialog} bottom`).toBeLessThanOrEqual(800);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    await page.keyboard.press("Escape");
  }
});

test("the size slider can be dragged, and scrolling over it changes the size", async ({ page }) => {
  await openEditor(page);
  await toolbar(page).getByRole("button", { name: "Size", exact: true }).click();
  const slider = page.getByRole("dialog", { name: "Size" }).getByRole("slider", { name: "Size" });
  const before = Number(await slider.inputValue());
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const dragged = Number(await slider.inputValue());
  expect(dragged).toBeGreaterThan(before);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 100); // scroll down: smaller
  await expect.poll(async () => Number(await slider.inputValue())).toBeLessThan(dragged);
});
