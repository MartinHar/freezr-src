import { expect, test } from "./support/fixtures";

// History tab (step 09) in the browser harness: `/?view=history` renders the
// real main window with fixture items from e2e/harness/ipc.mock.ts. The clock
// is fixed at noon, so the fixture has 3 items today, 2 yesterday and 2 on
// 14 Nov 2026. Settings → History tests live in settings.spec.ts.

test("empty state names the capture shortcut", async ({ page, history, mac }) => {
  await history.open("empty");
  await expect(page.getByText(/No captures yet\. Press/)).toBeVisible();
  await expect(page.locator(".empty-state kbd")).toHaveText(mac ? "⇧⌘X" : "Ctrl+Shift+X");
  await expect(history.cards).toHaveCount(0);
});

test("groups captures under Today, Yesterday and dates, newest first", async ({
  page,
  history,
}) => {
  await history.open();
  await expect(page.locator(".day-header")).toHaveText([/^Today/, /^Yesterday/, /^14 Nov 2026/]);
  await expect(page.locator(".day-count")).toHaveText(["3", "2", "2"]);
  await expect(page.locator(".hcard-meta > span:first-child")).toHaveText([
    "11:00",
    "09:15",
    "09:00",
    "22:00",
    "10:00",
    "12:00",
    "09:00",
  ]);
  // Badge only for GIF and Scroll.
  await expect(history.card("09:15").locator(".hcard-badge")).toHaveText("GIF");
  await expect(history.card("22:00").locator(".hcard-badge")).toHaveText("Scroll");
  await expect(history.card("11:00").locator(".hcard-badge")).toHaveCount(0);
  await expect(history.card("11:00")).toContainText("1280 × 720");
});

test("filter chips and date search narrow the grid", async ({ page, history }) => {
  await history.open();
  await expect(history.cards).toHaveCount(7);
  await page.getByRole("button", { name: "Recordings" }).click();
  await expect(history.cards).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Recordings" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Scrolls" }).click();
  await expect(history.cards).toHaveCount(1);
  await page.getByRole("button", { name: "Images" }).click();
  await expect(history.cards).toHaveCount(4);
  await page.getByRole("button", { name: "All" }).click();
  await history.search.fill("14 nov");
  await expect(history.cards).toHaveCount(2);
  await history.search.fill("09:15");
  await expect(history.cards).toHaveCount(1);
  await history.search.fill("1999");
  await expect(page.getByText("No captures match.")).toBeVisible();
  await page.getByRole("button", { name: "Show all captures" }).click();
  await expect(history.cards).toHaveCount(7);
});

test("double-click opens the preview; arrows move; Esc closes", async ({ page, history }) => {
  await history.open();
  await history.card("11:00").locator(".hcard-main").dblclick();
  await expect(
    page.getByRole("dialog", { name: /Preview of screenshot from Today 11:00/ }),
  ).toBeVisible();
  const preview = page.getByRole("dialog");
  await expect(preview.locator(".preview-count")).toHaveText("1 of 7");
  await page.keyboard.press("ArrowRight");
  await expect(preview.locator(".preview-count")).toHaveText("2 of 7");
  await expect(page.getByRole("dialog")).toHaveAccessibleName(/recording from Today 09:15/);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(preview.locator(".preview-count")).toHaveText("1 of 7");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(history.card("11:00").locator(".hcard-main")).toBeFocused();
  // Enter opens it again from the keyboard.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator(".preview-count")).toHaveText(/of 7/);
});

test("hover bar copies and shows tooltips with shortcuts", async ({ page, history, ipc, mac }) => {
  await history.open();
  const c = history.card("09:00").first();
  await c.hover();
  const copy = c.getByRole("button", { name: "Copy", exact: true });
  await expect(copy).toBeVisible();
  await expect(copy).toHaveAttribute("data-tooltip", `Copy · ${mac ? "⌘" : "Ctrl+"}C`);
  await expect(c.getByRole("button", { name: "Delete" })).toHaveAttribute(
    "data-tooltip",
    mac ? "Delete · ⌫" : "Delete · Del",
  );
  await copy.click();
  expect(await ipc.calls("historyCopy")).toEqual([[5]]);
  await expect(page.getByRole("status")).toHaveText("Copied to clipboard");
  // GIFs have no "Open in editor".
  const gif = history.card("09:15");
  await gif.hover();
  await expect(gif.getByRole("button", { name: "Open in editor" })).toHaveCount(0);
  await expect(gif.getByRole("button", { name: "Save as…" })).toBeVisible();
});

test("context menu deletes after confirmation, and Undo restores", async ({
  page,
  history,
  ipc,
  mac,
}) => {
  await history.open();
  await history.card("11:00").click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    /^Copy⌘C|^CopyCtrl\+C/,
    /Copy text/,
    /Save as…/,
    /Open in editor/,
    mac ? /Show in Finder/ : /Show in Explorer/,
    /Delete/,
  ]);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await menu.getByRole("menuitem", { name: /Delete/ }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Delete screenshot from 11:00?");
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeFocused();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(history.cards).toHaveCount(6);
  expect(await ipc.calls("historyDelete")).toEqual([[[7]]]);
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Capture deleted");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(history.cards).toHaveCount(7);
  expect(await ipc.calls("historyUndoDelete")).toEqual([[[7]]]);
  // Nothing was purged.
  await page.clock.runFor(6000);
  expect(await ipc.calls("historyPurge")).toEqual([]);
});

test("keyboard: copy, delete with and without confirmation, purge after 5 s", async ({
  page,
  history,
  ipc,
  mod,
}) => {
  await history.open();
  await history.card("11:00").locator(".hcard-main").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(history.card("09:00").first().locator(".hcard-main")).toBeFocused();
  await page.keyboard.press(`${mod}+c`);
  expect(await ipc.calls("historyCopy")).toEqual([[5]]);

  // Delete asks; Esc cancels.
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toContainText("Delete screenshot from 09:00?");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(history.cards).toHaveCount(7);

  // Shift+Delete skips the question.
  await page.keyboard.press("Shift+Delete");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(history.cards).toHaveCount(6);
  expect(await ipc.calls("historyPurge")).toEqual([]);
  await page.clock.runFor(5100);
  expect(await ipc.calls("historyPurge")).toEqual([[[5]]]);
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("multi-select with Cmd+click and Shift+click for bulk delete and save", async ({
  page,
  history,
  ipc,
  mod,
}) => {
  await history.open();
  await history.card("11:00").locator(".hcard-main").click();
  await history
    .card("22:00")
    .locator(".hcard-main")
    .click({ modifiers: [mod] });
  await expect(page.locator(".hcard[data-selected]")).toHaveCount(2);
  await history.card("22:00").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText([
    /Save 2 captures to folder…/,
    /Delete 2 captures/,
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  // Shift+click selects the range.
  await history.card("11:00").locator(".hcard-main").click();
  await history
    .card("10:00")
    .locator(".hcard-main")
    .click({ modifiers: ["Shift"] });
  await expect(page.locator(".hcard[data-selected]")).toHaveCount(5);
  await page.keyboard.press(`${mod}+s`);
  expect(await ipc.calls("historySaveAs")).toEqual([[[7, 6, 5, 4, 3]]]);
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toContainText("Delete 5 captures?");
  await page.keyboard.press("Enter");
  await expect(history.cards).toHaveCount(2);
});

test("E opens an image in the editor; errors show as an alert", async ({
  page,
  history,
  ipc,
  mod,
}) => {
  await history.open();
  await history.card("11:00").locator(".hcard-main").click();
  await page.keyboard.press("e");
  expect(await ipc.calls("historyOpenInEditor")).toEqual([[7]]);
  await ipc.failNext("historyCopy", "The file of this capture is missing.");
  await page.keyboard.press(`${mod}+c`);
  await expect(page.getByRole("alert")).toHaveText("The file of this capture is missing.");
});

test("dragging a card starts a native file drag", async ({ page, history, ipc }) => {
  await history.open();
  const box = await history.card("11:00").boundingBox();
  if (!box) throw new Error("no card");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  expect(await ipc.calls("historyStartDrag")).toEqual([[7]]);
});

test("history off: the tab says why and can turn it back on", async ({ page, history, ipc }) => {
  await history.open("off");
  await expect(page.getByRole("note")).toContainText("History is off");
  // Old items are still listed.
  await expect(history.cards).toHaveCount(7);
  await page.getByRole("button", { name: "Turn history on" }).click();
  expect(await ipc.calls("setSettings")).toEqual([[{ history: { enabled: true } }]]);
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("selected items are deleted together from the selection bar or the hover bar", async ({
  page,
  history,
  ipc,
  mod,
}) => {
  await history.open();
  await history.card("11:00").locator(".hcard-main").click();
  await history
    .card("09:15")
    .locator(".hcard-main")
    .click({ modifiers: [mod] });
  await history
    .card("22:00")
    .locator(".hcard-main")
    .click({ modifiers: [mod] });
  const bar = page.getByRole("toolbar", { name: "Selected captures" });
  await expect(bar).toContainText("3 selected");
  await bar.getByRole("button", { name: "Delete 3" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Delete 3 captures?");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(history.cards).toHaveCount(4);
  await expect(page.getByRole("status")).toContainText("3 captures deleted");
  await expect(bar).toHaveCount(0);

  // Hover bar on a selected card deletes the whole selection.
  await history.card("10:00").locator(".hcard-main").click();
  await history
    .card("12:00")
    .locator(".hcard-main")
    .click({ modifiers: ["Shift"] });
  const c = history.card("12:00");
  await c.hover();
  await c.getByRole("button", { name: "Delete 2" }).click({ modifiers: ["Shift"] });
  await expect(history.cards).toHaveCount(2);
  expect(await ipc.calls("historyDelete")).toEqual([[[7, 6, 4]], [[3, 2]]]);

  // Deselect clears the selection.
  await history.card("09:00").first().locator(".hcard-main").click();
  await history
    .card("09:00")
    .last()
    .locator(".hcard-main")
    .click({ modifiers: [mod] });
  await page.getByRole("button", { name: "Deselect" }).click();
  await expect(page.locator(".hcard[data-selected]")).toHaveCount(0);
});

test.describe("at the default window size (880 × 620)", () => {
  test.use({ viewport: { width: 880, height: 620 } });

  test("the shortcuts sheet stays inside the window and its list scrolls", async ({
    page,
    history,
  }) => {
    await history.open();
    await page.keyboard.press("?");
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    const box = (await sheet.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(620);
    const body = sheet.locator(".sheet-body");
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const area = (await body.boundingBox())!;
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await page.mouse.wheel(0, 600);
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    // The last section can be reached.
    await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(sheet.getByRole("region", { name: "Help" })).toBeInViewport();
  });

  test("? and the keyboard button open the shortcuts sheet", async ({ page, history }) => {
    await history.open();
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    // Typing ? in the search box does not open it.
    await page.keyboard.press("Escape");
    await history.search.fill("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
  });
});

test("Copy text: hover bar, menu and ⇧⌘C; not offered for GIFs", async ({
  page,
  history,
  ipc,
  mod,
}) => {
  await history.open();
  const c = history.card("09:00").first();
  await c.hover();
  await c.getByRole("button", { name: "Copy text" }).click();
  expect(await ipc.calls("historyCopyText")).toEqual([[5]]);
  await expect(page.getByRole("status")).toHaveText("Text copied");

  await history.card("11:00").click({ button: "right" });
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: /Copy text/ })
    .click();
  expect(await ipc.calls("historyCopyText")).toEqual([[5], [7]]);

  await history.card("11:00").locator(".hcard-main").click();
  await page.keyboard.press(`Shift+${mod}+c`);
  expect(await ipc.calls("historyCopyText")).toEqual([[5], [7], [7]]);
  expect(await ipc.calls("historyCopy")).toEqual([]);

  const gif = history.card("09:15");
  await gif.hover();
  await expect(gif.getByRole("button", { name: "Copy text" })).toHaveCount(0);
  await ipc.failNext(
    "historyCopyText",
    "No text found here. Select an area with text, or use Copy for the image.",
  );
  await c.hover();
  await c.getByRole("button", { name: "Copy text" }).click();
  await expect(page.getByRole("alert")).toContainText("No text found");
});
