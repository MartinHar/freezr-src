import { expect, test } from "./support/fixtures";

// Viewport 1280 x 800 at device scale 2; the fixture frame has a white grid
// every 50 device pixels and coloured quadrants (see e2e/support/frames.ts).

test("every toolbar button has a tooltip; tools show their shortcut", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.openEditor();
  const buttons = toolbar.root.locator(":scope > .tb-group button");
  const count = await buttons.count();
  expect(count).toBeGreaterThan(10);
  for (let i = 0; i < count; i++) {
    const tip = await buttons.nth(i).getAttribute("data-tooltip");
    expect(tip, `button ${i}`).toBeTruthy();
  }
  // On the bar: five fixed tools and the slot (Blur until another is picked).
  for (const [name, key] of [
    ["Arrow", "A"],
    ["Highlighter", "H"],
    ["Text", "T"],
    ["Numbered step", "N"],
    ["Rectangle", "R"],
    ["Blur", "B"],
  ]) {
    await expect(toolbar.button(name)).toHaveAttribute("data-tooltip", `${name} · ${key}`);
  }
  // The rest are in "More tools", each with its letter.
  await toolbar.more.click();
  const menu = page.getByRole("menu", { name: "More tools" });
  for (const [name, key] of [
    ["Ellipse", "O"],
    ["Pen", "P"],
    ["Redact", "X"],
    ["Ruler", "M"],
    ["Color picker", "I"],
  ]) {
    await expect(menu.getByRole("menuitem", { name: new RegExp(`^${name}`) })).toHaveAttribute(
      "aria-keyshortcuts",
      key,
    );
  }
});

test("a tool from More takes the sixth slot; Blur moves into the menu", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.openEditor();
  await toolbar.more.click();
  const menu = page.getByRole("menu", { name: "More tools" });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await menu.getByRole("menuitem", { name: /^Ellipse/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(toolbar.button("Ellipse")).toHaveAttribute("aria-pressed", "true");
  await expect(toolbar.button("Blur")).toHaveCount(0);
  // A letter does the same: X puts Redact in the slot.
  await page.keyboard.press("x");
  await expect(toolbar.button("Redact")).toBeVisible();
  await toolbar.more.click();
  await expect(menu.getByRole("menuitem", { name: /^Blur/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Ellipse/ })).toBeVisible();
});

test("Undo / Redo appear only after the first annotation", async ({ page, overlay, toolbar }) => {
  await overlay.openEditor();
  await expect(toolbar.undo).toHaveCount(0);
  await overlay.drag([200, 200], [400, 300]);
  await expect(toolbar.undo).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+z");
  // Still shown: Redo is possible now.
  await expect(toolbar.redo).toBeEnabled();
});

test("letter shortcuts switch tools", async ({ page, overlay, toolbar }) => {
  await overlay.openEditor();
  const editor = overlay.editor;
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
  await expect(toolbar.button("Arrow")).toHaveAttribute("aria-pressed", "true");
});

test("draws an arrow, a rectangle and a blur", async ({ page, overlay }) => {
  await overlay.openEditor();
  await overlay.drag([200, 200], [400, 300]);
  await expect(overlay.annotations).toHaveAttribute("data-types", "arrow");
  await page.keyboard.press("r");
  await overlay.drag([450, 150], [600, 250]);
  await page.keyboard.press("b");
  await overlay.drag([150, 350], [300, 450]);
  await expect(overlay.annotations).toHaveAttribute("data-types", "arrow,rect,blur");
});

test("a tiny drag does not create a shape", async ({ page, overlay }) => {
  await overlay.openEditor();
  await page.mouse.click(300, 300);
  await expect(overlay.annotations).toHaveAttribute("data-count", "0");
});

test("adds text; typing does not switch tools; Esc finishes", async ({ page, overlay }) => {
  await overlay.openEditor();
  await page.keyboard.press("t");
  await page.mouse.click(300, 250);
  const field = page.getByRole("textbox", { name: "Text annotation" });
  await expect(field).toBeFocused();
  await page.keyboard.type("Bar");
  await page.keyboard.press("Enter");
  await page.keyboard.type("rope");
  await expect(overlay.editor).toHaveAttribute("data-tool", "text");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(overlay.annotations).toHaveAttribute("data-types", "text");
  // Still editing (Esc finished the text only).
  await expect(overlay.selectionLayer).toHaveAttribute("data-phase", "editing");
});

test("steps number themselves and renumber after a delete; undo/redo keep numbers", async ({
  page,
  overlay,
}) => {
  await overlay.openEditor();
  await page.keyboard.press("n");
  await page.mouse.click(200, 200);
  await page.mouse.click(300, 200);
  await page.mouse.click(400, 200);
  await expect(overlay.annotations).toHaveAttribute("data-steps", "1,2,3");

  // Select step 2 and delete it.
  await page.mouse.click(300, 200);
  await page.keyboard.press("Backspace");
  await expect(overlay.annotations).toHaveAttribute("data-steps", "1,2");
  await expect(overlay.annotations).toHaveAttribute("data-count", "2");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(overlay.annotations).toHaveAttribute("data-steps", "1,2,3");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(overlay.annotations).toHaveAttribute("data-steps", "1,2");

  // The next new step continues after the highest.
  await page.mouse.click(500, 200);
  await expect(overlay.annotations).toHaveAttribute("data-steps", "1,2,3");
});

test("undo and redo through a mixed sequence, by keyboard and toolbar", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.openEditor();
  await overlay.drag([200, 200], [300, 260]);
  await page.keyboard.press("r");
  await overlay.drag([350, 150], [450, 250]);
  await page.keyboard.press("n");
  await page.mouse.click(500, 400);
  await expect(overlay.annotations).toHaveAttribute("data-types", "arrow,rect,step");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(overlay.annotations).toHaveAttribute("data-types", "arrow,rect");
  await toolbar.undo.click();
  await expect(overlay.annotations).toHaveAttribute("data-types", "arrow");
  await toolbar.redo.click();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(overlay.annotations).toHaveAttribute("data-types", "arrow,rect,step");
  await expect(toolbar.redo).toBeDisabled();
});

test("objects can be moved after placing", async ({ page, overlay }) => {
  await overlay.openEditor();
  await page.keyboard.press("x");
  await overlay.drag([200, 200], [300, 300]);
  // Drag the redaction by its middle; it is one undo step.
  await overlay.drag([250, 250], [350, 300]);
  await expect(overlay.annotations).toHaveAttribute("data-count", "1");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(overlay.annotations).toHaveAttribute("data-count", "1");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(overlay.annotations).toHaveAttribute("data-count", "0");
});

test("the color picker copies the hex of the frozen-frame pixel", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.openEditor();
  await page.keyboard.press("i");
  // CSS (301, 251) = device (602, 502): top-left quadrant, not on the grid.
  await page.mouse.click(301, 251);
  await expect(page.getByTestId("picked-color")).toContainText("#DCC83C");
  await expect(page.getByTestId("picked-color")).toContainText("rgb(220, 200, 60)");
  expect(await ipc.calls("copyText")).toContainEqual(["#DCC83C"]);
  await expect(page.getByRole("status")).toContainText("Copied #DCC83C");
});

test("Esc cancels the capture in one press, even with an annotation selected", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.openEditor();
  await overlay.drag([200, 200], [400, 300]); // new arrow is selected
  await page.keyboard.press("Escape");
  expect(await ipc.count("cancelCapture")).toBe(1);
});

test("the colour palette sets and remembers a tool colour", async ({
  page,
  overlay,
  toolbar,
  ipc,
}) => {
  await overlay.openEditor();
  await toolbar.color.click();
  const palette = page.getByRole("dialog", { name: "Colors" });
  await expect(palette.getByRole("button")).toHaveCount(40);
  await palette.getByRole("button", { name: "Dark green" }).click();
  await expect(toolbar.color).toHaveAttribute("data-tooltip", "Color · Dark green");
  // Saved (debounced) for the arrow tool.
  await expect
    .poll(async () => JSON.stringify(await ipc.calls("setSettings")))
    .toContain('"arrow":{"color":"#1e7a35"');
  // Esc closes the palette only, not the editor.
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(overlay.selectionLayer).toHaveAttribute("data-phase", "editing");
});

test("a custom colour can be chosen", async ({ page, overlay, toolbar }) => {
  await overlay.openEditor();
  await toolbar.color.click();
  await page.getByLabel("Custom color").fill("#123456");
  await expect(page.getByRole("dialog", { name: "Colors" })).toContainText("#123456");
});

test("the size slider changes the size of the selected object as one undo step", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.openEditor();
  await overlay.drag([200, 200], [400, 300]); // arrow, selected
  const sizeButton = toolbar.size;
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
  await expect(overlay.annotations).toHaveAttribute("data-count", "1");
  // The arrow is back to 4 px (the tool keeps the remembered 12 px).
  await page.mouse.click(300, 250);
  await expect(sizeButton).toHaveText("Size 4px");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(overlay.annotations).toHaveAttribute("data-count", "0");
});

test("scrolling changes the text size", async ({ page, overlay, toolbar }) => {
  await overlay.openEditor();
  await page.keyboard.press("t");
  const sizeButton = toolbar.size;
  await expect(sizeButton).toContainText("20");
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, -100); // scroll up = bigger
  await expect(sizeButton).toContainText(/2[2-9]|[3-9][0-9]/);
  await expect(page.getByRole("status")).toContainText("Text size");
  // Scrolling over the toolbar does nothing.
  const before = await sizeButton.textContent();
  const box = (await toolbar.root.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  await expect(sizeButton).toHaveText(before!);
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, 400);
  await expect(sizeButton).toContainText(/1[0-9]/);
});

test("selecting an object shows its tool and style", async ({ page, overlay }) => {
  await overlay.openEditor();
  await page.keyboard.press("r");
  await overlay.drag([200, 200], [400, 300]);
  await page.keyboard.press("a"); // switch tool, deselects
  await page.mouse.click(200, 250); // click the rectangle's outline
  await expect(overlay.editor).toHaveAttribute("data-tool", "rect");
});

test("popovers stay fully on screen when the toolbar is near the bottom", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.select([40, 30], [1240, 700]);
  const bar = (await toolbar.root.boundingBox())!;
  expect(bar.y + bar.height).toBeGreaterThan(700); // toolbar sits below, near the edge

  for (const [button, dialog] of [
    [/^Color$/, "Colors"],
    [/^Size \d/, "Size"],
  ] as const) {
    await toolbar.button(button).click();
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

test("the size slider can be dragged, and scrolling over it changes the size", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.openEditor();
  await toolbar.size.click();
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

test("the overlay explains how to start, and the hint goes away once a region is selected", async ({
  page,
  overlay,
  mac,
}) => {
  await overlay.open();
  const hint = page.getByTestId("select-hint");
  await expect(hint).toHaveText(
    mac
      ? "Drag to select an area · ⌘A whole screen · ⌥⇧W window · ⌥⇧T copy text · Z magnifier · Esc cancel · ? all shortcuts"
      : "Drag to select an area · Ctrl+A whole screen · Alt+Shift+W window · Alt+Shift+T copy text · Z magnifier · Esc cancel · ? all shortcuts",
  );
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(400, 300, { steps: 3 });
  await expect(hint).toHaveCount(0);
});

test("size buttons have tooltips; Copy and Save stand out from the tools", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.openEditor();
  await toolbar.size.click();
  const dialog = page.getByRole("dialog", { name: "Size" });
  await expect(dialog.getByRole("button", { name: "Smaller" })).toHaveAttribute(
    "data-tooltip",
    "Smaller · scroll down",
  );
  await expect(dialog.getByRole("button", { name: "Bigger" })).toHaveAttribute(
    "data-tooltip",
    "Bigger · scroll up",
  );
  const bg = (name: string) =>
    toolbar.button(name).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await bg("Copy")).toBe("rgb(37, 99, 235)");
  expect(await bg("Save")).toBe("rgb(37, 99, 235)");
  expect(await bg("Arrow")).not.toBe("rgb(37, 99, 235)");
});

test("? opens the shortcuts cheat sheet in the overlay; Esc closes only the sheet", async ({
  page,
  overlay,
  toolbar,
  ipc,
}) => {
  await overlay.openEditor();
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("region", { name: "Tools" })).toContainText("Arrow");
  // Tool letters do nothing while the sheet is open.
  await page.keyboard.press("r");
  await expect(toolbar.button("Arrow")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  // The editor is still open (Esc did not also back out of it).
  await expect(overlay.editor).toBeVisible();
  expect(await ipc.calls("cancelCapture")).toEqual([]);
});

/** Selected drawing's box in device pixels, from the annotation canvas. */
async function selectedBox(overlay: { annotations: import("@playwright/test").Locator }) {
  const v = await overlay.annotations.getAttribute("data-selected-box");
  const [x, y, width, height] = (v ?? "").split(",").map(Number);
  return { x, y, width, height };
}

test("right-click selects any drawing, even a pen stroke, then its handles resize it", async ({
  page,
  overlay,
}) => {
  await overlay.openEditor();
  await page.keyboard.press("p");
  await overlay.drag([200, 200], [300, 260]);
  await page.keyboard.press("a"); // another tool: a left click would draw
  await page.mouse.click(600, 450, { button: "right" }); // empty space
  await expect(overlay.annotations).toHaveAttribute("data-selected", "");

  // Right-click on the stroke (its last point) selects it and switches to Pen.
  await page.mouse.click(300, 260, { button: "right" });
  await expect(overlay.annotations).toHaveAttribute("data-selected", "pen");
  await expect(overlay.editor).toHaveAttribute("data-tool", "pen");
  const before = await selectedBox(overlay);

  // Bottom-right handle (device → CSS: ÷ 2), dragged 50 CSS px further out.
  const se: [number, number] = [(before.x + before.width) / 2, (before.y + before.height) / 2];
  await overlay.drag(se, [se[0] + 50, se[1] + 50]);
  const after = await selectedBox(overlay);
  expect(after.x).toBe(before.x);
  expect(after.width).toBe(before.width + 100);
  expect(after.height).toBe(before.height + 100);
  await expect(overlay.annotations).toHaveAttribute("data-types", "pen");

  // Right-click on empty space deselects.
  await page.mouse.click(600, 450, { button: "right" });
  await expect(overlay.annotations).toHaveAttribute("data-selected", "");
});

test("right-click selects a text; dragging a corner makes it bigger", async ({ page, overlay }) => {
  await overlay.openEditor();
  await page.keyboard.press("t");
  await page.mouse.click(250, 250);
  await page.keyboard.type("Bug");
  await page.keyboard.press("Escape");
  await page.keyboard.press("p");
  await page.mouse.click(600, 450, { button: "right" });
  await page.mouse.click(260, 260, { button: "right" });
  await expect(overlay.annotations).toHaveAttribute("data-selected", "text");
  const before = await selectedBox(overlay);
  const se: [number, number] = [(before.x + before.width) / 2, (before.y + before.height) / 2];
  await overlay.drag(se, [se[0] + 40, se[1] + 40]);
  const after = await selectedBox(overlay);
  expect(after.height).toBeGreaterThan(before.height);
  expect(after.width).toBeGreaterThan(before.width);
  // The top-left corner stays put.
  expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
});
