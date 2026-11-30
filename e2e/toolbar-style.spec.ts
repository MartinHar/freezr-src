import { expect, test } from "./support/fixtures";
import { SELECTION } from "./support/overlay";

// Settings → Toolbar: Arc fan, Radial bloom and Island. Each starts as a round
// button next to the selection that opens the tools by itself.

const sel = {
  x: SELECTION.from[0],
  y: SELECTION.from[1],
  right: SELECTION.to[0],
  bottom: SELECTION.to[1],
};

function outside(box: { x: number; y: number; width: number; height: number }) {
  return (
    box.x >= sel.right ||
    box.x + box.width <= sel.x ||
    box.y >= sel.bottom ||
    box.y + box.height <= sel.y
  );
}

for (const shape of ["arc", "radial"] as const) {
  test(`${shape}: opens by itself, closes on a tool pick and shows the options pill`, async ({
    page,
    overlay,
    toolbar,
    ipc,
  }) => {
    await overlay.open(shape);
    await overlay.drag(SELECTION.from, SELECTION.to);
    const hub = toolbar.button("Hide tools");
    await expect(hub).toBeVisible();
    await expect(toolbar.root).toHaveAttribute("data-phase", "open");
    // Every ring button is on screen and outside the selection.
    for (const name of [
      "Arrow",
      "Highlighter",
      "Text",
      "Numbered step",
      "Rectangle",
      "Blur",
      "More tools",
      "Undo",
      "Copy",
      "Save",
    ]) {
      const box = await toolbar.button(name).boundingBox();
      expect(box, name).not.toBeNull();
      expect(outside(box!), `${name} outside the selection`).toBe(true);
      expect(
        box!.x >= 0 && box!.y >= 0 && box!.x + box!.width <= 1280 && box!.y + box!.height <= 800,
      ).toBe(true);
    }
    await page.screenshot({ path: `test-results/ring-${shape}-open.png` });

    // Picking a tool closes the ring; the round button shows it with its options.
    await toolbar.button("Rectangle").click();
    await expect(toolbar.root).toHaveAttribute("data-phase", "closed");
    await expect(toolbar.button("Show tools")).toBeVisible();
    await expect(toolbar.button("Rectangle")).toHaveCount(0); // ring is inert, hidden from a11y
    await expect(toolbar.color).toBeVisible();
    await expect(toolbar.size).toBeVisible();
    await page.screenshot({ path: `test-results/ring-${shape}-closed.png` });

    // Draw, then reopen the ring and copy.
    await overlay.drag([200, 200], [400, 300]);
    await expect(overlay.annotations).toHaveAttribute("data-types", "rect");
    await expect(toolbar.button("Redo")).toBeVisible();
    await toolbar.button("Show tools").click();
    await expect(toolbar.root).toHaveAttribute("data-phase", "open");
    await toolbar.copy.click();
    expect(await ipc.count("copyImage")).toBe(1);
  });
}

// Martin's Esc rule: picker open → Esc cancels the capture; a tool picked and
// the toolbar collapsed → Esc opens the picker again.
for (const style of ["arc", "radial", "island"] as const) {
  test(`${style}: Esc cancels with the picker open, reopens it when collapsed`, async ({
    page,
    overlay,
    toolbar,
    ipc,
  }) => {
    // Picker open: one Esc returns to the screen.
    await overlay.open(style);
    await overlay.drag(SELECTION.from, SELECTION.to);
    await expect(toolbar.root).toHaveAttribute("data-phase", "open");
    await page.keyboard.press("Escape");
    expect(await ipc.count("cancelCapture")).toBe(1);

    // Collapsed (ring: pick a tool; island: its round button), something drawn.
    await overlay.open(style);
    await overlay.drag(SELECTION.from, SELECTION.to);
    await expect(toolbar.root).toHaveAttribute("data-phase", "open");
    if (style === "island") await toolbar.button("Hide tools").click();
    else await toolbar.button("Highlighter").click();
    await expect(toolbar.root).toHaveAttribute("data-phase", "closed");
    await overlay.drag([200, 200], [400, 220]);
    await expect(overlay.annotations).toHaveAttribute("data-count", "1");

    await page.keyboard.press("Escape"); // back to the picker, drawing kept
    await expect(toolbar.root).toHaveAttribute("data-phase", "open");
    await expect(overlay.annotations).toHaveAttribute("data-count", "1");
    expect(await ipc.count("cancelCapture")).toBe(0);

    await page.keyboard.press("Escape"); // picker open: cancel
    expect(await ipc.count("cancelCapture")).toBe(1);
  });
}

test("Esc closes an open menu first, and finishes a text being typed", async ({
  page,
  overlay,
  toolbar,
  ipc,
}) => {
  await overlay.open("arc");
  await overlay.drag(SELECTION.from, SELECTION.to);
  await toolbar.more.click();
  await expect(page.getByRole("menu", { name: "More tools" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "More tools" })).toHaveCount(0);
  expect(await ipc.count("cancelCapture")).toBe(0);

  await page.keyboard.press("t");
  await page.mouse.click(300, 250);
  await page.keyboard.type("Note");
  await page.keyboard.press("Escape");
  await expect(overlay.annotations).toHaveAttribute("data-types", "text");
  expect(await ipc.count("cancelCapture")).toBe(0);
  await page.keyboard.press("Escape");
  expect(await ipc.count("cancelCapture")).toBe(1);
});

test("arc: Save as… and the other tools are in More", async ({ page, overlay, toolbar, ipc }) => {
  await overlay.open("arc");
  await overlay.drag(SELECTION.from, SELECTION.to);
  await toolbar.more.click();
  const menu = page.getByRole("menu", { name: "More tools" });
  await expect(menu.getByRole("menuitem", { name: /^Pen/ })).toBeVisible();
  await menu.getByRole("menuitem", { name: /^Save as/ }).click();
  expect(await ipc.calls("saveImage")).toEqual([[expect.anything(), 1, true]]);
});

test("arc opens above when there is no room below", async ({ overlay, toolbar }) => {
  await overlay.open("arc");
  await overlay.drag([100, 300], [700, 790]);
  await expect(toolbar.root).toHaveAttribute("data-side", "up");
  const box = await toolbar.copy.boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(300);
});

test("island: the round button collapses the bar into a circle and opens it again", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.open("island");
  await overlay.drag(SELECTION.from, SELECTION.to);
  await expect(toolbar.root).toHaveAttribute("data-phase", "open");
  await expect(toolbar.copy).toBeVisible();
  await toolbar.button("Hide tools").click();
  await expect(toolbar.root).toHaveAttribute("data-phase", "closed");
  await expect(toolbar.copy).toHaveCount(0);
  await page.screenshot({ path: "test-results/ring-island-closed.png" });
  await toolbar.button("Show tools").click();
  await expect(toolbar.root).toHaveAttribute("data-phase", "open");
  await expect(toolbar.copy).toBeVisible();
});

test("Settings → Appearance saves the chosen toolbar style", async ({
  page,
  history,
  settings,
  ipc,
}) => {
  await history.open();
  await settings.open();
  await settings.section("Appearance");
  const group = page.getByRole("tabpanel", { name: "Appearance" });
  await expect(group.getByRole("radio", { name: /Island/ })).toBeChecked();
  await group.getByRole("radio", { name: /Radial bloom/ }).check();
  expect(await ipc.calls("setSettings")).toEqual([[{ annotation: { toolbarStyle: "radial" } }]]);
  await expect(group.getByRole("radio", { name: /Radial bloom/ })).toBeChecked();
  await page.screenshot({ path: "test-results/settings-toolbar.png" });
});

// Regression: a tooltip was drawn under the next ring button.
const RING_CASES = [
  { shape: "arc", from: SELECTION.from, to: SELECTION.to, side: "down" },
  { shape: "arc", from: [100, 300], to: [700, 790], side: "up" },
  { shape: "arc", from: [10, 10], to: [1270, 790], side: "inside" },
  { shape: "radial", from: SELECTION.from, to: SELECTION.to, side: "right" },
  { shape: "radial", from: [600, 100], to: [1270, 500], side: "left" },
  { shape: "radial", from: [10, 10], to: [1270, 790], side: "inside" },
] as const;

for (const c of RING_CASES) {
  test(`${c.shape} (${c.side}): every tooltip is on top of the ring and on screen`, async ({
    page,
    overlay,
    toolbar,
  }) => {
    await overlay.open(c.shape);
    await overlay.drag([...c.from], [...c.to]);
    await expect(toolbar.root).toHaveAttribute("data-side", c.side);
    await expect(toolbar.root).toHaveAttribute("data-phase", "open");
    // Let the tooltip take hits, so the element at a point inside it tells
    // whether it is on top (its own button) or covered (anything else).
    await page.addStyleTag({
      content: ".ring [data-tooltip]::after { pointer-events: auto !important; }",
    });
    const buttons = toolbar.root.locator(".ring-item > button");
    const n = await buttons.count();
    expect(n).toBe(10);
    for (let i = 0; i < n; i++) {
      const button = buttons.nth(i);
      const name = await button.getAttribute("aria-label");
      await page.mouse.move(640, 1); // hide the last tooltip (it takes hits here)
      await button.hover();
      const tip = await button.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el, "::after");
        // Tooltip size: its text in its font, plus 8 px padding each side.
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.font = s.font;
        const width = ctx.measureText(el.getAttribute("data-tooltip") ?? "").width + 16;
        const below = s.top !== "auto" && parseFloat(s.top) > 0;
        const h = el.closest(".ring-item")?.getAttribute("data-tip-h");
        const left =
          h === "start" ? r.left : h === "end" ? r.right - width : r.left + r.width / 2 - width / 2;
        const y = below ? r.bottom + 18 : r.top - 18; // 8 px gap + ~10 px into it
        // Five points across the tooltip, inset 3 px from its ends.
        const xs = [0, 0.25, 0.5, 0.75, 1].map((f) => left + 3 + f * (width - 6));
        const covered = xs.filter((x) => document.elementFromPoint(x, y) !== el);
        return {
          onTop: covered.length === 0,
          x: left,
          right: left + width,
          y,
          w: window.innerWidth,
          h: window.innerHeight,
        };
      });
      expect(tip.onTop, `${name}: tooltip covered`).toBe(true);
      expect(
        tip.x >= 0 && tip.right <= tip.w && tip.y > 0 && tip.y < tip.h,
        `${name}: on screen`,
      ).toBe(true);
    }
  });
}

test("Settings → Appearance: an accent colour recolours the window and is saved", async ({
  page,
  history,
  settings,
  ipc,
}) => {
  await history.open();
  await settings.open();
  await settings.section("Appearance");
  const group = page.getByRole("radiogroup", { name: "Accent colour" });
  await expect(group.getByRole("radio", { name: "Blue (default)" })).toBeChecked();
  const token = (name: string) =>
    page.evaluate(
      (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
      name,
    );

  await group.getByRole("radio", { name: "Pink" }).check();
  expect(await ipc.calls("setSettings")).toEqual([[{ appearance: { accent: "#ff2d55" } }]]);
  await expect(group.getByRole("radio", { name: "Pink" })).toBeChecked();
  expect(await token("--accent-strong")).toBe("#ff2d55");

  // A light accent gets dark text on its fills.
  await group.getByRole("radio", { name: "Yellow" }).check();
  expect(await token("--on-accent")).toBe("#000000");

  // Back to the default: the stylesheet's own blue.
  await group.getByRole("radio", { name: "Blue (default)" }).check();
  const calls = await ipc.calls("setSettings");
  expect(calls[calls.length - 1]).toEqual([{ appearance: { accent: null } }]);
  expect(await token("--accent-strong")).toBe("#2563eb");
});
