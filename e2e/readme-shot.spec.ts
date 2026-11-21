import { expect, test } from "./support/fixtures";

// Makes docs/images/freezr.png for the README: Freezr's real overlay, editor
// and Arc toolbar over a made-up checkout page (e2e/harness/demo/), with a bug
// marked up the way a tester would. Not part of the normal run:
//   README_SHOT=1 npx playwright test e2e/readme-shot.spec.ts
test.skip(!process.env.README_SHOT, "set README_SHOT=1 to make the README screenshot");

type Box = { x: number; y: number; width: number; height: number };

test("README screenshot", async ({ page, overlay, toolbar }) => {
  // 1. The scene, as the frozen frame.
  await page.goto("/demo/checkout.html");
  const box = async (id: string): Promise<Box> => (await page.locator(`#${id}`).boundingBox())!;
  const [win, email, card, pay, summary, bulbs, shipping, total, value] = await Promise.all(
    ["window", "email", "card", "pay", "summary", "bulbs", "shipping", "total", "total-value"].map(
      box,
    ),
  );
  const frame = await page.screenshot();
  await page.route(
    (url) => url.pathname === "/demo-frame.png",
    (route) => route.fulfill({ body: frame, contentType: "image/png" }),
  );

  // 2. Freezr: select the page area of the browser window.
  await page.goto("/?toolbar=arc&frame=/demo-frame.png");
  await expect(overlay.selectionLayer).toBeVisible();
  const top = win.y + 50; // just under the browser's address bar
  // Down to just under the Pay button, where the note goes; the Arc opens below.
  await overlay.drag([win.x + 8, top], [win.x + win.width - 8, pay.y + pay.height + 64]);
  await expect(toolbar.root).toHaveAttribute("data-phase", "open");
  const m = page.mouse;
  const drag = async (from: [number, number], to: [number, number]) => {
    await m.move(...from);
    await m.down();
    await m.move(...to, { steps: 8 });
    await m.up();
  };

  // Blur the personal data.
  await page.keyboard.press("b");
  for (const f of [email, card]) {
    await drag([f.x + 4, f.y + 4], [f.x + f.width - 4, f.y + f.height - 4]);
  }
  // Steps to reproduce: 1 add two bulbs, 2 shipping is shown, 3 the total.
  await page.keyboard.press("n");
  for (const f of [bulbs, shipping, total]) {
    await m.click(summary.x - 18, f.y + f.height / 2); // in the gap left of the summary
  }
  // Highlight the wrong total.
  await page.keyboard.press("h");
  await drag(
    [total.x + 2, total.y + total.height / 2 + 6],
    [total.x + total.width - 2, total.y + total.height / 2 + 6],
  );
  // Say what is wrong, and point at it.
  await page.keyboard.press("t");
  const note = { x: pay.x, y: pay.y + pay.height + 24 };
  await m.click(note.x, note.y);
  await page.keyboard.type("Shipping not added: total should be $56.00");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape"); // deselect the text, so the arrow drag cannot move it
  await page.keyboard.press("a");
  // From just after the note (starting on it would select it) to the total.
  await drag([note.x + 560, note.y + 8], [value.x - 10, value.y + value.height / 2 + 4]);
  // A click on empty space deselects the arrow (no handles in the picture).
  await m.click(pay.x + 300, pay.y - 150);
  await expect(overlay.annotations).toHaveAttribute(
    "data-types",
    "blur,blur,step,step,step,highlighter,text,arrow",
  );

  // 3. The Arc toolbar open under the selection, pointer out of the way.
  if ((await toolbar.root.getAttribute("data-phase")) !== "open")
    await toolbar.button("Show tools").click();
  await m.move(4, 4);
  await expect(toolbar.root).toHaveAttribute("data-phase", "open");
  await page.waitForTimeout(800);
  await page.screenshot({ path: "docs/images/freezr.png" });
});
