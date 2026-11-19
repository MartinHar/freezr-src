import { expect, SETTINGS_SECTIONS, test } from "./support/fixtures";

// Main window, Settings tab, in the browser harness (`/?view=history`, clock
// fixed at noon; see support/history.ts).

test("Settings → History: retention, usage, clear, don't keep history", async ({
  page,
  history,
  settings,
  ipc,
}) => {
  await history.open();
  await settings.open();
  await settings.section("History");
  const group = page.getByRole("tabpanel", { name: "History" });
  await expect(group.getByLabel("Keep captures for")).toHaveValue("days30");
  await expect(group).toContainText("History uses");
  await expect(group).toContainText("(7 captures)");
  await group.getByLabel("Keep captures for").selectOption("last100");
  expect(await ipc.calls("setSettings")).toEqual([[{ history: { retention: "last100" } }]]);
  await group.getByRole("button", { name: "Clear history…" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Clear history?");
  await page.getByRole("alertdialog").getByRole("button", { name: "Clear history" }).click();
  expect(await ipc.calls("historyClear")).toHaveLength(1);
  await expect(group).toContainText("(0 captures)");
  await group.getByRole("checkbox", { name: "Don't keep history" }).check();
  const set = await ipc.calls("setSettings");
  expect(set[set.length - 1]).toEqual([{ history: { enabled: false } }]);
});

test.describe("at the default window size (880 × 620)", () => {
  test.use({ viewport: { width: 880, height: 620 } });

  test("every Settings section fits without scrolling", async ({ history, settings }) => {
    await history.open();
    await settings.open();
    for (const name of SETTINGS_SECTIONS) {
      await settings.section(name);
      const overflow = await settings.panel.evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(overflow, name).toBeLessThanOrEqual(0);
    }
  });
});
