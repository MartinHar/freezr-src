import { expect, test, type Page } from "@playwright/test";

// GIF recording (step 08). Viewport 1280 x 800 at device scale 2.
// `/?view=rec-control` and `/?view=rec-result` render those windows at
// their real window size (see e2e/harness/ipc.mock.ts for the mocked status).

async function ipcCalls(page: Page, name: string) {
  return page.evaluate(
    (n) => window.__ipc.calls.filter((c) => c.name === n).map((c) => c.args),
    name,
  );
}

async function select(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 5 });
  await page.mouse.up();
}

const REGION = { displayId: 1, x: 200, y: 200, width: 1200, height: 800 };

test("the toolbar Record button counts down 3-2-1 over the selection, then records", async ({
  page,
}) => {
  await select(page);
  await page
    .getByRole("toolbar", { name: "Annotation tools" })
    .getByRole("button", { name: "More tools" })
    .click();
  const item = page.getByRole("menuitem", { name: /^Record GIF/ });
  await expect(item).toHaveAttribute("aria-keyshortcuts", /.+/);
  await item.click();

  const countdown = page.getByTestId("countdown");
  await expect(countdown).toContainText("3");
  // The number sits over the selection (CSS 100,100 – 700,500).
  const box = (await page.locator(".countdown-box").boundingBox())!;
  expect([box.x, box.y, box.width, box.height]).toEqual([100, 100, 600, 400]);
  await expect(countdown).toContainText("2");
  expect(await ipcCalls(page, "startRecording")).toEqual([]);
  await expect(countdown).toBeHidden({ timeout: 4000 });
  expect(await ipcCalls(page, "startRecording")).toEqual([[REGION, null]]);
});

test("Esc during the countdown goes back to the selection", async ({ page }) => {
  await select(page);
  await page.evaluate(() => window.__ipc.emit("record-hotkey", null));
  await expect(page.getByTestId("countdown")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("countdown")).toBeHidden();
  await page.waitForTimeout(3500);
  expect(await ipcCalls(page, "startRecording")).toEqual([]);
  expect(await ipcCalls(page, "cancelCapture")).toEqual([]);
  await expect(page.getByTestId("selection")).toBeVisible();
});

test("the control fits its window: timer, Stop and Discard on one line", async ({ page }) => {
  // Same size as the control window (232 x 44).
  await page.setViewportSize({ width: 232, height: 44 });
  await page.goto("/?view=rec-control");
  const timer = page.getByRole("timer");
  // Longest realistic text: 0:59 / 5:00.
  await expect(timer).toHaveText("0:59 / 5:00");
  for (const el of [
    timer,
    page.getByRole("button", { name: /Stop/ }),
    page.getByRole("button", { name: "Discard recording" }),
  ]) {
    const box = (await el.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(232);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(44);
  }
  const cut = await timer.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(cut, "timer cut off").toBe(false);
  await page.getByRole("button", { name: /Stop/ }).click();
  expect(await ipcCalls(page, "stopRecording")).toHaveLength(1);
});

test("the result window shows the GIF, its size, and saves", async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 520 });
  await page.goto("/?view=rec-result");
  await expect(page.getByRole("img", { name: /Recorded GIF/ })).toBeVisible();
  await expect(page.getByTestId("rr-info")).toHaveText("800 × 600 · 10.2 s · 1.4 MB");
  await expect(page.getByText("Recording stopped at the 60 s limit.")).toBeVisible();
  for (const name of ["Discard", "Copy file", "Save as…", "Save"]) {
    const box = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
    expect(box.x + box.width, name).toBeLessThanOrEqual(560);
    expect(box.y + box.height, name).toBeLessThanOrEqual(520);
  }
  await page.keyboard.press("ControlOrMeta+s");
  expect(await ipcCalls(page, "saveRecording")).toEqual([[false]]);
  await page.getByRole("button", { name: "Copy file" }).click();
  expect(await ipcCalls(page, "copyRecordingFile")).toHaveLength(1);
});
