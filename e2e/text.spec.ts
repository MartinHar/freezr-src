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

test("Copy text hotkey: the text is copied on mouse-up, without the toolbar", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.open();
  await ipc.emit("text-hotkey");
  await expect(page.getByTestId("scroll-hint")).toContainText("Copy text");
  await overlay.drag([100, 100], [700, 500]);
  await expect.poll(() => ipc.calls("copyImageText")).toEqual([[SIZE, 1]]);
  await expect(overlay.editor).toBeHidden();
});

test("Copy text hotkey with a selection being adjusted copies it at once", async ({
  page,
  overlay,
  ipc,
}) => {
  await overlay.open("arc");
  await ipc.emit("text-hotkey");
  await overlay.drag([100, 100], [700, 500]);
  await expect.poll(() => ipc.count("copyImageText")).toBe(1);
  // The hotkey again while the toolbar is up (normal capture) copies too.
  await overlay.open();
  await overlay.drag([100, 100], [700, 500]);
  await expect(overlay.editor).toBeVisible();
  await ipc.emit("text-hotkey");
  await expect.poll(() => ipc.count("copyImageText")).toBe(1);
  await expect(page.getByTestId("editor")).toBeHidden();
});

test("no text found: the message shows and the overlay stays", async ({ page, overlay, ipc }) => {
  await overlay.open();
  await ipc.emit("text-hotkey");
  await ipc.failNext(
    "copyImageText",
    "No text found here. Select an area with text, or use Copy for the image.",
  );
  await overlay.drag([100, 100], [700, 500]);
  await expect(page.getByRole("alert")).toContainText("No text found");
  await expect(overlay.selection).toBeVisible();
  // A new selection tries again.
  await overlay.drag([150, 150], [600, 400]);
  await expect.poll(() => ipc.count("copyImageText")).toBe(2);
});
