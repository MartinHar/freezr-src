import { expect, test, type Page } from "@playwright/test";

// History tab (step 09) in the browser harness: `/?view=history` renders the
// real main window with fixture items from e2e/harness/ipc.mock.ts. The clock
// is fixed at noon, so the fixture has 3 items today, 2 yesterday and 2 on
// 14 Nov 2026.

const NOON = new Date("2026-11-17T12:00:00");
/** Edge runs on Windows CI: Ctrl, Del and Explorer instead of ⌘, ⌫ and Finder. */
const MAC = process.platform === "darwin";
const MOD = MAC ? "⌘" : "Ctrl+";

async function open(page: Page, fixture?: "empty" | "off") {
  await page.clock.install({ time: NOON });
  await page.goto(`/?view=history${fixture ? `&fixture=${fixture}` : ""}`);
}

function calls(page: Page, name: string) {
  return page.evaluate(
    (n) => window.__ipc.calls.filter((c) => c.name === n).map((c) => c.args),
    name,
  );
}

const cards = (page: Page) => page.locator(".hcard");
const card = (page: Page, time: string) =>
  page.locator(".hcard").filter({ has: page.locator(".hcard-meta", { hasText: time }) });

test("empty state names the capture shortcut", async ({ page }) => {
  await open(page, "empty");
  await expect(page.getByText(/No captures yet\. Press/)).toBeVisible();
  await expect(page.locator(".empty-state kbd")).toHaveText(MAC ? "⇧⌘X" : "Ctrl+Shift+X");
  await expect(cards(page)).toHaveCount(0);
});

test("groups captures under Today, Yesterday and dates, newest first", async ({ page }) => {
  await open(page);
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
  await expect(card(page, "09:15").locator(".hcard-badge")).toHaveText("GIF");
  await expect(card(page, "22:00").locator(".hcard-badge")).toHaveText("Scroll");
  await expect(card(page, "11:00").locator(".hcard-badge")).toHaveCount(0);
  await expect(card(page, "11:00")).toContainText("1280 × 720");
});

test("filter chips and date search narrow the grid", async ({ page }) => {
  await open(page);
  await expect(cards(page)).toHaveCount(7);
  await page.getByRole("button", { name: "Recordings" }).click();
  await expect(cards(page)).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Recordings" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Scrolls" }).click();
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Images" }).click();
  await expect(cards(page)).toHaveCount(4);
  await page.getByRole("button", { name: "All" }).click();
  await page.getByLabel("Search by date or time").fill("14 nov");
  await expect(cards(page)).toHaveCount(2);
  await page.getByLabel("Search by date or time").fill("09:15");
  await expect(cards(page)).toHaveCount(1);
  await page.getByLabel("Search by date or time").fill("1999");
  await expect(page.getByText("No captures match.")).toBeVisible();
  await page.getByRole("button", { name: "Show all captures" }).click();
  await expect(cards(page)).toHaveCount(7);
});

test("double-click opens the preview; arrows move; Esc closes", async ({ page }) => {
  await open(page);
  await card(page, "11:00").locator(".hcard-main").dblclick();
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
  await expect(card(page, "11:00").locator(".hcard-main")).toBeFocused();
  // Enter opens it again from the keyboard.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator(".preview-count")).toHaveText(/of 7/);
});

test("hover bar copies and shows tooltips with shortcuts", async ({ page }) => {
  await open(page);
  const c = card(page, "09:00").first();
  await c.hover();
  const copy = c.getByRole("button", { name: "Copy", exact: true });
  await expect(copy).toBeVisible();
  await expect(copy).toHaveAttribute("data-tooltip", `Copy · ${MOD}C`);
  await expect(c.getByRole("button", { name: "Delete" })).toHaveAttribute(
    "data-tooltip",
    MAC ? "Delete · ⌫" : "Delete · Del",
  );
  await copy.click();
  expect(await calls(page, "historyCopy")).toEqual([[5]]);
  await expect(page.getByRole("status")).toHaveText("Copied to clipboard");
  // GIFs have no "Open in editor".
  const gif = card(page, "09:15");
  await gif.hover();
  await expect(gif.getByRole("button", { name: "Open in editor" })).toHaveCount(0);
  await expect(gif.getByRole("button", { name: "Save as…" })).toBeVisible();
});

test("context menu deletes after confirmation, and Undo restores", async ({ page }) => {
  await open(page);
  await card(page, "11:00").click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    /Copy/,
    /Save as…/,
    /Open in editor/,
    MAC ? /Show in Finder/ : /Show in Explorer/,
    /Delete/,
  ]);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await menu.getByRole("menuitem", { name: /Delete/ }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Delete screenshot from 11:00?");
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeFocused();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(cards(page)).toHaveCount(6);
  expect(await calls(page, "historyDelete")).toEqual([[[7]]]);
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Capture deleted");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(cards(page)).toHaveCount(7);
  expect(await calls(page, "historyUndoDelete")).toEqual([[[7]]]);
  // Nothing was purged.
  await page.clock.runFor(6000);
  expect(await calls(page, "historyPurge")).toEqual([]);
});

test("keyboard: copy, delete with and without confirmation, purge after 5 s", async ({ page }) => {
  await open(page);
  await card(page, "11:00").locator(".hcard-main").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(card(page, "09:00").first().locator(".hcard-main")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+c");
  expect(await calls(page, "historyCopy")).toEqual([[5]]);

  // Delete asks; Esc cancels.
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toContainText("Delete screenshot from 09:00?");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(cards(page)).toHaveCount(7);

  // Shift+Delete skips the question.
  await page.keyboard.press("Shift+Delete");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(cards(page)).toHaveCount(6);
  expect(await calls(page, "historyPurge")).toEqual([]);
  await page.clock.runFor(5100);
  expect(await calls(page, "historyPurge")).toEqual([[[5]]]);
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("multi-select with Cmd+click and Shift+click for bulk delete and save", async ({ page }) => {
  await open(page);
  await card(page, "11:00").locator(".hcard-main").click();
  await card(page, "22:00")
    .locator(".hcard-main")
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".hcard[data-selected]")).toHaveCount(2);
  await card(page, "22:00").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText([
    /Save 2 captures to folder…/,
    /Delete 2 captures/,
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  // Shift+click selects the range.
  await card(page, "11:00").locator(".hcard-main").click();
  await card(page, "10:00")
    .locator(".hcard-main")
    .click({ modifiers: ["Shift"] });
  await expect(page.locator(".hcard[data-selected]")).toHaveCount(5);
  await page.keyboard.press("ControlOrMeta+s");
  expect(await calls(page, "historySaveAs")).toEqual([[[7, 6, 5, 4, 3]]]);
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toContainText("Delete 5 captures?");
  await page.keyboard.press("Enter");
  await expect(cards(page)).toHaveCount(2);
});

test("E opens an image in the editor; errors show as an alert", async ({ page }) => {
  await open(page);
  await card(page, "11:00").locator(".hcard-main").click();
  await page.keyboard.press("e");
  expect(await calls(page, "historyOpenInEditor")).toEqual([[7]]);
  await page.evaluate(() => {
    window.__ipc.failNext.historyCopy = "The file of this capture is missing.";
  });
  await page.keyboard.press("ControlOrMeta+c");
  await expect(page.getByRole("alert")).toHaveText("The file of this capture is missing.");
});

test("dragging a card starts a native file drag", async ({ page }) => {
  await open(page);
  const box = await card(page, "11:00").boundingBox();
  if (!box) throw new Error("no card");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  expect(await calls(page, "historyStartDrag")).toEqual([[7]]);
});

test("history off: the tab says why and can turn it back on", async ({ page }) => {
  await open(page, "off");
  await expect(page.getByRole("note")).toContainText("History is off");
  // Old items are still listed.
  await expect(cards(page)).toHaveCount(7);
  await page.getByRole("button", { name: "Turn history on" }).click();
  expect(await calls(page, "setSettings")).toEqual([[{ history: { enabled: true } }]]);
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("Settings → History: retention, usage, clear, don't keep history", async ({ page }) => {
  await open(page);
  await page.getByRole("tab", { name: "Settings" }).click();
  await page
    .getByRole("tablist", { name: "Settings sections" })
    .getByRole("tab", { name: "History" })
    .click();
  const group = page.getByRole("tabpanel", { name: "History" });
  await expect(group.getByLabel("Keep captures for")).toHaveValue("days30");
  await expect(group).toContainText("History uses");
  await expect(group).toContainText("(7 captures)");
  await group.getByLabel("Keep captures for").selectOption("last100");
  expect(await calls(page, "setSettings")).toEqual([[{ history: { retention: "last100" } }]]);
  await group.getByRole("button", { name: "Clear history…" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Clear history?");
  await page.getByRole("alertdialog").getByRole("button", { name: "Clear history" }).click();
  expect(await calls(page, "historyClear")).toHaveLength(1);
  await expect(group).toContainText("(0 captures)");
  await group.getByRole("checkbox", { name: "Don't keep history" }).check();
  const set = await calls(page, "setSettings");
  expect(set[set.length - 1]).toEqual([{ history: { enabled: false } }]);
});

test("selected items are deleted together from the selection bar or the hover bar", async ({
  page,
}) => {
  await open(page);
  await card(page, "11:00").locator(".hcard-main").click();
  await card(page, "09:15")
    .locator(".hcard-main")
    .click({ modifiers: ["ControlOrMeta"] });
  await card(page, "22:00")
    .locator(".hcard-main")
    .click({ modifiers: ["ControlOrMeta"] });
  const bar = page.getByRole("toolbar", { name: "Selected captures" });
  await expect(bar).toContainText("3 selected");
  await bar.getByRole("button", { name: "Delete 3" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Delete 3 captures?");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(cards(page)).toHaveCount(4);
  await expect(page.getByRole("status")).toContainText("3 captures deleted");
  await expect(bar).toHaveCount(0);

  // Hover bar on a selected card deletes the whole selection.
  await card(page, "10:00").locator(".hcard-main").click();
  await card(page, "12:00")
    .locator(".hcard-main")
    .click({ modifiers: ["Shift"] });
  const c = card(page, "12:00");
  await c.hover();
  await c.getByRole("button", { name: "Delete 2" }).click({ modifiers: ["Shift"] });
  await expect(cards(page)).toHaveCount(2);
  expect(await calls(page, "historyDelete")).toEqual([[[7, 6, 4]], [[3, 2]]]);

  // Deselect clears the selection.
  await card(page, "09:00").first().locator(".hcard-main").click();
  await card(page, "09:00")
    .last()
    .locator(".hcard-main")
    .click({ modifiers: ["ControlOrMeta"] });
  await page.getByRole("button", { name: "Deselect" }).click();
  await expect(page.locator(".hcard[data-selected]")).toHaveCount(0);
});

test.describe("at the default window size (880 × 620)", () => {
  test.use({ viewport: { width: 880, height: 620 } });

  test("every Settings section fits without scrolling", async ({ page }) => {
    await open(page);
    await page.getByRole("tab", { name: "Settings" }).click();
    const sections = page.getByRole("tablist", { name: "Settings sections" });
    for (const name of ["Shortcuts", "Saving", "Recording", "History", "Advanced"]) {
      await sections.getByRole("tab", { name }).click();
      await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
      const overflow = await page
        .locator(".tabpanel")
        .evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(overflow, name).toBeLessThanOrEqual(0);
    }
  });

  test("the shortcuts sheet stays inside the window and its list scrolls", async ({ page }) => {
    await open(page);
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

  test("? and the keyboard button open the shortcuts sheet", async ({ page }) => {
    await open(page);
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    // Typing ? in the search box does not open it.
    await page.keyboard.press("Escape");
    await page.getByLabel("Search by date or time").fill("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
  });
});
