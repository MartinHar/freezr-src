import { expect, test } from "./support/fixtures";

// Step 11.3: pixel snapshots of the exported image, so rendering regressions in
// the editor (arrow, text, steps, blur) are caught. The exported image is
// compared, not a screenshot of the page, so window chrome and the toolbar do
// not matter. Baselines live in e2e/visual.spec.ts-snapshots/ and are made on
// macOS WebKit (text rendering differs per OS); other platforms skip.
// Update after an intended change: `npx playwright test e2e/visual.spec.ts --update-snapshots`.

test.skip(process.platform !== "darwin", "baselines are made on macOS WebKit");

for (const scale of [1, 2]) {
  test.describe(`at scale factor ${scale}`, () => {
    test.use({ deviceScaleFactor: scale });

    test("arrow, text, steps and blur export as before", async ({ overlay, ipc, page }) => {
      // Selection CSS (100,100)–(500,350): 400 × 250 CSS px.
      await overlay.select([100, 100], [500, 350]);
      await expect(overlay.editor).toBeVisible();

      await overlay.drag([130, 300], [300, 160]); // arrow (default tool)
      await page.keyboard.press("t");
      await page.mouse.click(320, 140);
      await page.keyboard.type("Sign in");
      await page.keyboard.press("Escape");
      await page.keyboard.press("n");
      for (const x of [150, 200, 250]) await page.mouse.click(x, 130);
      await page.keyboard.press("b");
      await overlay.drag([340, 220], [480, 330]);
      await expect(overlay.annotations).toHaveAttribute(
        "data-types",
        "arrow,text,step,step,step,blur",
      );
      // Deselect so no selection handles are involved.
      await page.keyboard.press("Escape");

      await page.keyboard.press("ControlOrMeta+c");
      const [[size]] = await ipc.calls<[{ width: number; height: number }]>("copyImage");
      expect(size).toMatchObject({ width: 400 * scale, height: 250 * scale });
      expect(await ipc.exportedPng()).toMatchSnapshot(`export-${scale}x.png`, {
        maxDiffPixelRatio: 0.001,
      });
    });
  });
}
