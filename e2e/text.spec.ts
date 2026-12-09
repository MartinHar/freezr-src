import { expect, frameColor, test } from "./support/fixtures";

// Copy text (step 14, SPEC F12). The harness mock records the flattened image
// sent to copyImageText and closes the overlay like Rust does. Recognition
// itself runs in Rust (tested there). Default selection: device 1200 x 800.

const SIZE = { width: 1200, height: 800, bytes: 1200 * 800 * 4 };

test("the bar's Copy text button sends the selection and closes", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.openEditor();
  const button = page.getByRole("button", { name: "Copy text" });
  await expect(button).toHaveAttribute("data-tooltip", /Copy text · (⇧⌘C|Shift\+Ctrl\+C)/);
  await button.click();
  expect(await ipc.calls("copyImageText")).toEqual([[SIZE, 1]]);
  expect(await ipc.calls("copyImage")).toEqual([]);
  await expect(overlay.editor).toBeHidden();
});

test("⇧⌘C copies the text, ⌘C still copies the image", async ({ page, overlay, ipc }) => {
  await overlay.openEditor();
  await page.keyboard.press("ControlOrMeta+Shift+c");
  expect(await ipc.calls("copyImageText")).toHaveLength(1);
  expect(await ipc.calls("copyImage")).toEqual([]);
});

test("ring toolbar: Copy text is in the More menu", async ({ page, overlay, ipc }) => {
  await overlay.open("arc");
  await overlay.drag([100, 100], [700, 500]);
  await expect(overlay.editor).toBeVisible();
  await page.getByRole("button", { name: "More tools" }).click();
  await page.getByRole("menuitem", { name: /Copy text/ }).click();
  expect(await ipc.calls("copyImageText")).toEqual([[SIZE, 1]]);
});

test("redacted text is not sent for recognition", async ({ page, overlay, ipc }) => {
  await overlay.openEditor();
  await page.keyboard.press("x"); // redact
  // CSS (150,150)–(300,250) → image (100,100)–(400,300).
  await overlay.drag([150, 150], [300, 250]);
  await page.keyboard.press("ControlOrMeta+Shift+c");
  expect(await ipc.calls("copyImageText")).toHaveLength(1);
  // A white grid line of the frame inside the redaction is gone from the
  // image sent for recognition; outside it the frame is unchanged.
  expect(frameColor(400, 350)).toEqual([255, 255, 255, 255]);
  expect(await ipc.exportedPixel(200, 150)).not.toEqual([255, 255, 255, 255]);
  expect(await ipc.exportedPixel(700, 600)).toEqual(frameColor(900, 800));
});

// Select text with the cursor (⌥⇧T). The harness reads FIXTURE_WORDS (device
// pixels, scale 2): row 1 "Hello" CSS x 100–190 and "world" 200–300 at y
// 100–130; row 2 "Second" 100–220, "line" 230–300, "here" 310–385 at y 160–190.

async function readyText(page: import("@playwright/test").Page) {
  const layer = page.getByTestId("text-select");
  await expect(layer).toHaveAttribute("data-status", "ready");
  return layer;
}

function selectedTexts(calls: unknown[][]) {
  return calls.map((c) => c[2]);
}

test("Copy text hotkey: the words get a highlight and a drag selects them", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.open();
  await ipc.emit("text-hotkey");
  const layer = await readyText(page);
  await expect(layer).toHaveAttribute("data-words", "5");
  // Read in Rust from the captured frame: the pixels are not sent back.
  expect(await ipc.calls("recognizeScreenWords")).toEqual([[1]]);
  expect(await ipc.calls("recognizeWords")).toEqual([]);
  await expect(page.getByText(/Drag over the text to select it/)).toBeVisible();
  // From inside "world" to inside "line".
  await page.mouse.move(210, 115);
  await page.mouse.down();
  await page.mouse.move(240, 150);
  await page.mouse.move(260, 175);
  await page.mouse.up();
  await expect(page.getByTestId("ocr-word-selected")).toHaveCount(3);
  await page.keyboard.press("ControlOrMeta+c");
  await expect
    .poll(async () => selectedTexts(await ipc.calls("copySelectedText")))
    .toEqual(["world\nSecond line"]);
  // No area selection or toolbar in this mode.
  expect(await ipc.calls("copyImageText")).toEqual([]);
});

test("⌘A selects all the text and the Copy button copies it", async ({ page, overlay, ipc }) => {
  await overlay.open();
  await ipc.emit("text-hotkey");
  await readyText(page);
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByTestId("ocr-word-selected")).toHaveCount(5);
  await page.getByTestId("text-copy").click();
  await expect
    .poll(async () => selectedTexts(await ipc.calls("copySelectedText")))
    .toEqual(["Hello world\nSecond line here"]);
});

test("Esc cancels the text selection without copying", async ({ page, overlay, ipc }) => {
  await overlay.open();
  await ipc.emit("text-hotkey");
  await readyText(page);
  await page.keyboard.press("Escape");
  await expect.poll(() => ipc.count("cancelCapture")).toBeGreaterThan(0);
  expect(await ipc.calls("copySelectedText")).toEqual([]);
});

test("no text on the screen: the hint says so", async ({ page, ipc }) => {
  await page.goto("/?words=none");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await ipc.emit("text-hotkey");
  await expect(page.getByTestId("text-select")).toHaveAttribute("data-status", "ready");
  await expect(page.getByText(/No text found on this screen/)).toBeVisible();
});

// ⌥⇧T with an area selected: the words inside the area are offered. The
// default selection is device (200,200) 1200 x 800, so the fixture words move
// by CSS (100,100): "world" CSS x 300–400, y 200–230; "line" 330–400, y 260–290.

test("area selected, then ⌥⇧T: select words inside the area and copy them", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.openEditor();
  await ipc.emit("text-hotkey");
  await readyText(page);
  expect(await ipc.calls("recognizeWords")).toEqual([[{ width: 1200, height: 800 }, 1]]);
  await expect(page.getByText(/Drag over the text to select it .* Esc back/)).toBeVisible();
  // The toolbar is out of the way while selecting words.
  await expect(page.getByRole("button", { name: "Copy text" })).toBeHidden();
  await page.mouse.move(310, 215);
  await page.mouse.down();
  await page.mouse.move(360, 275);
  await page.mouse.up();
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => ipc.calls("copySelectedText")).toEqual([[SIZE, 1, "world\nSecond line"]]);
  // ⌘C did not also copy the image.
  expect(await ipc.calls("copyImage")).toEqual([]);
});

test("area text selection: Esc goes back to the toolbar, the capture stays", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.openEditor();
  await ipc.emit("text-hotkey");
  await readyText(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("text-select")).toBeHidden();
  await expect(overlay.editor).toBeVisible();
  expect(await ipc.count("cancelCapture")).toBe(0);
  // Esc again cancels as usual.
  await page.keyboard.press("Escape");
  await expect.poll(() => ipc.count("cancelCapture")).toBe(1);
});

test("text in two columns: a drag down the left column skips the right one", async ({
  page,
  ipc,
}) => {
  // TABLE_WORDS (device px, scale 2): left column CSS x 100–180, right 500–630;
  // lines at CSS y 100, 150, 200.
  await page.goto("/?words=table");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await ipc.emit("text-hotkey");
  await readyText(page);
  await page.mouse.move(120, 112);
  await page.mouse.down();
  await page.mouse.move(130, 160);
  await page.mouse.move(140, 212);
  await page.mouse.up();
  await expect(page.getByTestId("ocr-word-selected")).toHaveCount(3);
  await page.keyboard.press("ControlOrMeta+c");
  await expect
    .poll(async () => selectedTexts(await ipc.calls("copySelectedText")))
    .toEqual(["Click\nonce\nCopy"]);
});

test("whole screen: without the frame in Rust, the pixels are sent instead", async ({
  page,
  ipc,
}) => {
  await page.goto("/?screenwords=none");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await ipc.emit("text-hotkey");
  await expect(page.getByTestId("text-select")).toHaveAttribute("data-words", "5");
  expect(await ipc.count("recognizeWords")).toBe(1);
});
