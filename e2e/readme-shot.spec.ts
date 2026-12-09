import { expect, test } from "./support/fixtures";

// Makes docs/images/freezr.png (and text.png, window.png) for the README: Freezr's real overlay, editor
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

/** The checkout page as the frozen frame, with its words and window measured. */
async function demoScene(page: import("@playwright/test").Page) {
  await page.goto("/demo/checkout.html");
  const scene = await page.evaluate(() => {
    const dpr = window.devicePixelRatio;
    // Every word's box, one line per text node and screen row (like the OCR).
    const lines = new Map<
      string,
      { text: string; x: number; y: number; width: number; height: number }[]
    >();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode(), n++) {
      const text = node.textContent ?? "";
      for (const m of text.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const r = range.getBoundingClientRect();
        if (r.width === 0 || /^[•🔒]+$/u.test(m[0])) continue;
        const key = `${n}:${Math.round(r.top)}`;
        const word = {
          text: m[0],
          x: r.x * dpr,
          y: r.y * dpr,
          width: r.width * dpr,
          height: r.height * dpr,
        };
        lines.set(key, [...(lines.get(key) ?? []), word]);
      }
    }
    const rows = [...lines.values()].sort((a, b) => a[0].y - b[0].y || a[0].x - b[0].x);
    const w = document.getElementById("window")!.getBoundingClientRect();
    const win = { x: w.x * dpr, y: w.y * dpr, width: w.width * dpr, height: w.height * dpr };
    return { rows, win };
  });
  const frame = await page.screenshot();
  await page.route(
    (url) => url.pathname === "/demo-frame.png",
    (route) => route.fulfill({ body: frame, contentType: "image/png" }),
  );
  return scene;
}

test("README screenshot: select text with the cursor", async ({ page, ipc }) => {
  const { rows } = await demoScene(page);
  await page.addInitScript((r) => {
    (window as unknown as { __demoWords: unknown }).__demoWords = r;
  }, rows);
  await page.goto("/?toolbar=arc&frame=/demo-frame.png");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await ipc.emit("text-hotkey");
  await expect(page.getByTestId("text-select")).toHaveAttribute("data-status", "ready");
  // Down the order summary only: the payment form beside it is not taken.
  const scale = await page.evaluate(() => window.devicePixelRatio);
  const find = (text: string, nth = 0) => rows.flat().filter((x) => x.text === text)[nth];
  const from = find("Order");
  const to = find("$5.00");
  await page.mouse.move(from.x / scale + 2, from.y / scale + from.height / scale / 2);
  await page.mouse.down();
  await page.mouse.move(to.x / scale + 4, to.y / scale + to.height / scale / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByTestId("text-copy")).toBeVisible();
  await page.mouse.move(4, 4);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "docs/images/text.png" });
});

test("README screenshot: capture one window", async ({ page, ipc }) => {
  const { win } = await demoScene(page);
  await page.addInitScript((w) => {
    (window as unknown as { __demoWindows: unknown }).__demoWindows = [w];
  }, win);
  await page.goto("/?toolbar=arc&frame=/demo-frame.png");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await ipc.emit("window-hotkey");
  const scale = await page.evaluate(() => window.devicePixelRatio);
  const hint = page.getByTestId("window-hint");
  const p = { x: (win.x + win.width * 0.55) / scale, y: (win.y + win.height * 0.6) / scale };
  await expect(async () => {
    await page.mouse.move(p.x - 1, p.y);
    await page.mouse.move(p.x, p.y);
    await expect(hint).toBeVisible({ timeout: 200 });
  }).toPass();
  await page.waitForTimeout(400);
  await page.screenshot({ path: "docs/images/window.png" });
});
