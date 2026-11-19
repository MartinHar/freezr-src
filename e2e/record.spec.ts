import { expect, REGION, test } from "./support/fixtures";

// GIF recording (step 08). Viewport 1280 x 800 at device scale 2.
// `/?view=rec-control` and `/?view=rec-result` render those windows at
// their real window size (see e2e/harness/ipc.mock.ts for the mocked status).

test("the toolbar Record button counts down 3-2-1 over the selection, then records", async ({
  page,
  overlay,
  toolbar,
  ipc,
}) => {
  await overlay.select();
  const item = await toolbar.moreItem("Record GIF");
  await expect(item).toHaveAttribute("aria-keyshortcuts", /.+/);
  await item.click();

  const countdown = page.getByTestId("countdown");
  await expect(countdown).toContainText("3");
  // The number sits over the selection (CSS 100,100 – 700,500).
  const box = (await page.locator(".countdown-box").boundingBox())!;
  expect([box.x, box.y, box.width, box.height]).toEqual([100, 100, 600, 400]);
  await expect(countdown).toContainText("2");
  expect(await ipc.calls("startRecording")).toEqual([]);
  await expect(countdown).toBeHidden({ timeout: 4000 });
  expect(await ipc.calls("startRecording")).toEqual([[REGION, null]]);
});

test("Esc during the countdown goes back to the selection", async ({ page, overlay, ipc }) => {
  await page.clock.install();
  await overlay.select();
  await ipc.emit("record-hotkey");
  await expect(page.getByTestId("countdown")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("countdown")).toBeHidden();
  // Run the fake clock well past the 3 s countdown: nothing may start.
  await page.clock.runFor(5000);
  expect(await ipc.calls("startRecording")).toEqual([]);
  expect(await ipc.calls("cancelCapture")).toEqual([]);
  await expect(overlay.selection).toBeVisible();
});

test("the control fits its window: timer, Stop and Discard on one line", async ({ page, ipc }) => {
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
  expect(await ipc.calls("stopRecording")).toHaveLength(1);
});

test("the result window shows the GIF, its size, and saves", async ({ page, ipc }) => {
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
  expect(await ipc.calls("saveRecording")).toEqual([[false]]);
  await page.getByRole("button", { name: "Copy file" }).click();
  expect(await ipc.calls("copyRecordingFile")).toHaveLength(1);
});
